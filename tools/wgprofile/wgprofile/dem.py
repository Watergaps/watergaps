"""DEM sources: tile indexes, verified downloads, and sampling.

Copernicus GLO-30 DSM: global, 30 m, 1x1 degree GeoTIFF tiles on a public AWS S3
bucket. A surface model: tree canopy and buildings count as ground. Tiles are named for
their south-west corner; all-ocean tiles don't exist (``tileList.txt`` lists the ones
that do). A tile on disk is read from disk; one that isn't can be read window by window
over the network (``Mosaic(..., remote=True)``).

USGS 3DEP 1/3 arc-second (``USGS3DEPStore``): ~10 m bare earth, US only, tiles named for
their north-west corner. Only the optional lake pass (lakewin.py) uses it, where it
covers a TD's whole search area, as the earlier per-TD pipeline did.
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.windows import Window, from_bounds
from affine import Affine
from scipy.ndimage import map_coordinates

from .net import TIMEOUT, UA, download, retry, write_atomic


# 1-degree cells (lat, lon of the south-west corner) whose Copernicus GLO-30 tiles are
# withheld from the public release (Armenia, Azerbaijan). They are absent from tileList.txt
# like all-sea tiles, so a Mosaic reads them as sea: water in the flood test "escapes"
# there. Lakes whose search area touches one are flagged (lakes.py, flag "g").
WITHHELD_COP30 = frozenset([
    (38, 45), (38, 46), (38, 48), (38, 49),
    (39, 44), (39, 45), (39, 46), (39, 47), (39, 48), (39, 49),
    (40, 43), (40, 44), (40, 45), (40, 46), (40, 47), (40, 48), (40, 49), (40, 50),
    (41, 43), (41, 44), (41, 45), (41, 46), (41, 47), (41, 48), (41, 49),
])


def touches_withheld(lon0, lat0, lon1, lat1) -> bool:
    """Whether a lon/lat box overlaps a withheld Copernicus cell."""
    return any(la + 1 > lat0 and la < lat1 and lo + 1 > lon0 and lo < lon1 for la, lo in WITHHELD_COP30)


def _cells(lon0, lat0, lon1, lat1):
    for la in range(math.floor(lat0), math.floor(lat1) + 1):
        for lo in range(math.floor(lon0), math.floor(lon1) + 1):
            yield la, lo


class TileStore:
    """Local cache of Copernicus GLO-30 tiles under ``<data>/dem``."""
    key = "cop30"
    label = "Copernicus GLO-30 DSM (ESA, 30 m; includes vegetation and buildings)"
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

    def path(self, name: str) -> Path:
        return self.dir / f"{name}.tif"

    def have(self, name: str) -> bool:
        return self.path(name).exists()

    def covers(self, bounds) -> bool:
        return True  # global; missing tiles are ocean


class USGS3DEPStore(TileStore):
    """USGS 3DEP 1/3 arc-second tiles: on disk under ``<data>/dem3dep``, else read remotely."""
    key = "3dep"
    label = "USGS 3DEP 1/3 arc-second (~10 m bare earth)"
    BASE = "https://prd-tnm.s3.amazonaws.com/"
    PREFIX = "StagedProducts/Elevation/13/TIFF/current/"

    def __init__(self, data: Path, log=print):
        super().__init__(data, log)
        self.dir = Path(data) / "dem3dep"
        self.dir.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def tile_name(la: int, lo: int) -> str:  # cell = SW corner; 3DEP names the NW corner
        top = la + 1
        ns = f"n{top:02d}" if top >= 0 else f"s{-top:02d}"
        ew = f"w{-lo:03d}" if lo < 0 else f"e{lo:03d}"
        return ns + ew

    def url(self, name: str) -> str:
        return f"{self.BASE}{self.PREFIX}{name}/USGS_13_{name}.tif"

    def path(self, name: str) -> Path:
        return self.dir / f"{name}.tif"

    def existing(self) -> set[str]:
        """The tiles that exist (the bucket's listing, cached in tiles.txt)."""
        if self._existing is None:
            p = self.dir / "tiles.txt"
            if not p.exists():
                import re
                import requests
                names, tok = [], None
                while True:
                    params = {"list-type": "2", "prefix": self.PREFIX, "delimiter": "/", "max-keys": "1000"}
                    if tok:
                        params["continuation-token"] = tok

                    def page(params=params):
                        r = requests.get(self.BASE, params=params, headers={"User-Agent": UA}, timeout=TIMEOUT)
                        r.raise_for_status()
                        return r
                    r = retry(page, "3DEP tile list", log=self.log)
                    names += re.findall(re.escape(self.PREFIX) + r"([^<]+)/</Prefix>", r.text)
                    m = re.search(r"<NextContinuationToken>([^<]+)<", r.text)
                    if not m:
                        break
                    tok = m.group(1)
                write_atomic(p, "\n".join(names))
            self._existing = set(p.read_text().split())
        return self._existing

    def covers(self, bounds) -> bool:
        """Whether every tile under ``bounds`` exists (3DEP has no sea tiles: a gap is the border or the coast)."""
        ex = self.existing()
        return all(n in ex for n in self.tiles_for_bounds(*bounds))


def stores(data: Path, log=print) -> dict:
    return {"cop30": TileStore(data, log)}


class Filled:
    """Sample ``first``, and ``second`` where it has no data (3DEP beyond the border).
    Copernicus records the sea as exactly 0 m: that stays no data (sea), as in ``first``."""

    def __init__(self, first, second_factory):
        self.first, self.second_factory, self.second = first, second_factory, None

    def sample(self, lon, lat):
        z = self.first.sample(lon, lat)
        gap = ~np.isfinite(z)
        if gap.any():
            if self.second is None:
                self.second = self.second_factory()
            f = self.second.sample(np.asarray(lon, float)[gap], np.asarray(lat, float)[gap])
            f[f == 0] = np.nan
            z[gap] = f
        return z


class Mosaic:
    """In-memory lon/lat DEM covering one bbox, read from local tiles."""

    def __init__(self, store: TileStore, lon0, lat0, lon1, lat1, res_deg: float | None = None,
                 remote: bool = False, remote_res_deg: float | None = None):
        """``res_deg``: read at about this cell size (degrees) by averaging, to keep
        memory small over large areas; None reads at the tiles' own resolution.
        ``remote``: read an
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
                elif name in store.existing():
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
                col0, row0 = max(0, math.floor(w.col_off)), max(0, math.floor(w.row_off))
                col1 = min(ds.width, math.ceil(w.col_off + w.width))
                row1 = min(ds.height, math.ceil(w.row_off + w.height))
                if col1 <= col0 or row1 <= row0:
                    continue
                w = Window(col0, row0, col1 - col0, row1 - row0)
                tr = ds.window_transform(w)
                factor = (rdeg / abs(ds.transform.a)) if rdeg else 1.0
                if factor > 1.5:
                    oh, ow = max(1, int(w.height / factor)), max(1, int(w.width / factor))
                    m = ds.read(1, window=w, out_shape=(oh, ow), masked=True,
                                resampling=Resampling.average)
                    arr = m.astype(np.float32).filled(np.nan)
                    tr = tr @ Affine.scale(w.width / ow, w.height / oh)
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
