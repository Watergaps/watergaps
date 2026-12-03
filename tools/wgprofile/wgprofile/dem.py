"""DEM sources: tile indexes, verified downloads, and sampling.

Copernicus GLO-30 DSM: global, 30 m, 1x1 degree GeoTIFF tiles on a public AWS S3
bucket. A surface model: tree canopy and buildings count as ground. Tiles are named for
their south-west corner; all-ocean tiles don't exist (``tileList.txt`` lists the ones
that do). A tile on disk is read from disk; one that isn't can be read window by window
over the network (``Mosaic(..., remote=True)``).
"""
from __future__ import annotations

import hashlib
import math
import re
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import numpy as np
import rasterio
import requests
from rasterio.enums import Resampling
from rasterio.windows import from_bounds
from affine import Affine
from scipy.ndimage import map_coordinates

from .net import UA, TIMEOUT, NotFound, download, retry, write_atomic


def _cells(lon0, lat0, lon1, lat1):
    for la in range(math.floor(lat0), math.floor(lat1) + 1):
        for lo in range(math.floor(lon0), math.floor(lon1) + 1):
            yield la, lo


class TileStore:
    """Local cache of Copernicus GLO-30 tiles under ``<data>/dem``."""
    key = "cop30"
    label = "Copernicus GLO-30 DSM (ESA, 30 m; includes vegetation and buildings)"
    res_m = 30
    BASE = "https://copernicus-dem-30m.s3.amazonaws.com/"

    def __init__(self, data: Path, log=print):
        self.dir = Path(data) / "dem"
        self.dir.mkdir(parents=True, exist_ok=True)
        self.log = log
        self._existing: set[str] | None = None

    @staticmethod
    def tile_name(la: int, lo: int) -> str:
        ns = f"N{la:02d}" if la >= 0 else f"S{-la:02d}"
        ew = f"E{lo:03d}" if lo >= 0 else f"W{-lo:03d}"
        return f"Copernicus_DSM_COG_10_{ns}_00_{ew}_00_DEM"

    def tiles_for_bounds(self, lon0, lat0, lon1, lat1) -> list[str]:
        return [self.tile_name(la, lo) for la, lo in _cells(lon0, lat0, lon1, lat1)]

    def url(self, name: str) -> str:
        return f"{self.BASE}{name}/{name}.tif"

    def existing(self) -> set[str]:
        """Names of all tiles that exist (ocean tiles don't)."""
        if self._existing is None:
            p = download(self.BASE + "tileList.txt", self.dir / "tileList.txt", log=self.log)
            self._existing = {ln.strip() for ln in p.read_text().splitlines() if ln.strip()}
        return self._existing

    def covers(self, bounds) -> bool:
        return True  # global; missing tiles are ocean

    def path(self, name: str) -> Path:
        return self.dir / f"{name}.tif"

    def have(self, name: str) -> bool:
        return self.path(name).exists()

    def fetch(self, name: str) -> Path:
        url = self.url(name)
        # S3's ETag for a single-part upload is the file's MD5: a real checksum.
        def head():
            r = requests.head(url, headers={"User-Agent": UA}, timeout=TIMEOUT)
            if r.status_code in (403, 404):
                raise NotFound(name)
            # Anything but 200 (a 5xx, a proxy page) has no trustworthy size or checksum:
            # retry rather than download unverified.
            if r.status_code != 200:
                raise requests.HTTPError(f"HEAD {name}: HTTP {r.status_code}")
            return r
        h = retry(head, f"HEAD {name}", log=self.log)
        etag = h.headers.get("ETag", "").strip('"')
        size = int(h.headers.get("Content-Length", 0))

        def verify(p: Path) -> None:
            if size and p.stat().st_size != size:
                raise ValueError(f"size {p.stat().st_size} != {size}")
            if etag and "-" not in etag:
                md5 = hashlib.md5()
                with open(p, "rb") as f:
                    for chunk in iter(lambda: f.read(1 << 22), b""):
                        md5.update(chunk)
                if md5.hexdigest() != etag:
                    raise ValueError("md5 mismatch")
            with rasterio.open(p) as ds:
                ds.read(1, window=((0, 1), (0, 1)))
                ds.read(1, window=((ds.height - 1, ds.height), (ds.width - 1, ds.width)))

        return download(url, self.path(name), verify=verify, log=self.log)

    def fetch_many(self, names: list[str], workers: int = 3) -> dict[str, str]:
        """Download missing tiles, ``workers`` at a time. Returns {name: error} for failures."""
        todo = [n for n in names if not self.have(n)]
        errors: dict[str, str] = {}
        done = 0
        lock = threading.Lock()
        with ThreadPoolExecutor(max_workers=workers) as ex:
            futs = {ex.submit(self.fetch, n): n for n in todo}
            for f in as_completed(futs):
                n = futs[f]
                with lock:
                    done += 1
                    try:
                        f.result()
                        mb = self.path(n).stat().st_size / 1e6
                        self.log(f"  [{done}/{len(todo)}] {n} ({mb:.0f} MB)")
                    except Exception as e:  # recorded, retried next run
                        errors[n] = f"{type(e).__name__}: {e}"
                        self.log(f"  [{done}/{len(todo)}] {n} FAILED: {errors[n][:120]}")
        return errors


def stores(data: Path, log=print) -> dict:
    return {"cop30": TileStore(data, log)}


class Mosaic:
    """In-memory lon/lat DEM covering one bbox, read from local tiles."""

    def __init__(self, store: TileStore, lon0, lat0, lon1, lat1, res_deg: float | None = None,
                 missing_ok: bool = False, remote: bool = False, remote_res_deg: float | None = None):
        """``res_deg``: read at about this cell size (degrees) by averaging, to keep
        memory small over large areas; None reads at the tiles' own resolution.
        ``missing_ok``: skip undownloaded tiles instead of raising. ``remote``: read an
        undownloaded tile's window straight from its cloud-optimised file (HTTP ranges),
        at ``remote_res_deg`` if given: coarser reads come from the file's overviews,
        fetching far fewer bytes (a read fetches whole ~30 km blocks)."""
        self.parts = []
        for name in store.tiles_for_bounds(lon0, lat0, lon1, lat1):
            p, rdeg = store.path(name), res_deg
            if not p.exists():
                if name in store.existing() and remote:
                    p = store.url(name)            # not downloaded: read just this window over the network
                    rdeg = max(res_deg or 0, remote_res_deg or 0) or None
                elif name in store.existing() and not missing_ok:
                    raise FileNotFoundError(f"DEM tile not downloaded: {name}")
                else:
                    continue  # ocean
            with rasterio.open(p) as ds:
                l, b, r, t = ds.bounds
                # Copernicus tiles are offset half a pixel: a box ending just past a degree
                # line (within that half pixel) meets the next tile's name but not its data.
                if min(lon1, r) <= max(lon0, l) or min(lat1, t) <= max(lat0, b):
                    continue
                w = from_bounds(max(lon0, l), max(lat0, b), min(lon1, r), min(lat1, t), ds.transform)
                w = w.round_offsets().round_lengths()
                tr = ds.window_transform(w)
                factor = (rdeg / abs(ds.transform.a)) if rdeg else 1.0
                if factor > 1.5:
                    oh, ow = max(1, int(w.height / factor)), max(1, int(w.width / factor))
                    m = ds.read(1, window=w, out_shape=(oh, ow), masked=True,
                                resampling=Resampling.average)
                    arr = m.astype(np.float32).filled(np.nan)
                    tr = tr * Affine.scale(w.width / ow, w.height / oh)
                else:
                    arr = ds.read(1, window=w, boundless=True, fill_value=np.nan).astype(np.float32)
                    nd = ds.nodata
                    if nd is not None:
                        arr[arr == nd] = np.nan
            self.parts.append((arr, tr))

    def sample(self, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        """Bilinear sample at lon/lat (any shape). NaN outside the data (ocean)."""
        lon, lat = np.asarray(lon, float), np.asarray(lat, float)
        out = np.full(lon.shape, np.nan, dtype=np.float32)
        todo = np.ones(lon.shape, bool)
        for arr, tr in self.parts:
            col = (lon - tr.c) / tr.a - 0.5
            row = (lat - tr.f) / tr.e - 0.5
            # Up to one pixel past the edge (clamped to the edge pixel): windows
            # rounded to whole pixels can leave a sliver between neighbouring
            # tiles, which would otherwise read as no data along every seam.
            inside = todo & (col >= -1.5) & (row >= -1.5) & \
                (col <= arr.shape[1] + 0.5) & (row <= arr.shape[0] + 0.5)
            if not inside.any():
                continue
            out[inside] = map_coordinates(arr, [row[inside], col[inside]], order=1, mode="nearest")
            todo &= ~inside
        return out
