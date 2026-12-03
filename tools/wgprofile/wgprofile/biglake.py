"""Pass 3 of the lake pass (lakewin.py): very large lakes. For a TD's top outlets whose lake still reaches
the edge of the flood test's search window after the wider pass, grow the window
until the lake is bounded, on a coarser grid as it grows.

The rule is the flood test's (spill.py): the spill level is the lowest water level
at which the river just upstream of the plug connects to the river just
downstream of it, without crossing the plug. Here water that reaches the sea has
also escaped (it gets back to the river below the plug, or is lost for good), and so
has water that reaches open low ground: ground more than ``low_escape_m`` below the
river just downstream of the plug that leads on, without crossing the plug, to the
edge of the window or the sea. That water has tipped over into lower land that
drains away somewhere else (a lowland next to a plateau), so it is no longer held
behind the plug. Closed hollows (pits, quarries, karst basins, lakes) don't count:
water fills them as part of the lake. The
window grows (``BigParams.halves_m``) until every outlet's lake just below its
spill level stays inside the window, or the largest window is reached (status
"unbounded": a basin bigger than that).

Elevation: Copernicus GLO-30 read at lower resolution (cloud-optimised GeoTIFF
overviews: a few MB per tile instead of ~35), from local tiles where we have them.
It is a surface model everywhere, also where the profile itself uses 3DEP.

The largest grid used is saved like the normal terrain grid (spill.terrain_png),
as ``terrain/<slug>_big.png``, so the page can draw these lakes and keep the
water-level slider.
"""
from __future__ import annotations

import math
import os
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from pyproj import Transformer
from scipy import ndimage

from .spill import SpillParams, seed_stations, terrain_png


@dataclass(frozen=True)
class BigParams:
    top_n: int = 3                                  # outlets per river, ranked as on the page
    # basin outlet rule (profile.js opt.bSmin, bAmin, bRatio)
    min_spill_m: float = 20
    min_lake_km2: float = 3
    min_ratio: float = 0.1
    halves_m: tuple = (90e3, 135e3, 200e3, 275e3, 350e3, 450e3, 600e3)   # window half-sizes tried, in order
    max_cells: int = 4000                           # grid side at most this many cells (sets the resolution)
    min_res_m: float = 90
    sea_km2: float = 25                             # sea = connected area at <= 1 m at least this big
    low_escape_m: float = 10                        # escaped: the lake reaches open ground this far below the river just downstream
    precision_m: float = 1.0


BP = BigParams()


def _stretches(spill: dict, radius_m: int, bp: BigParams = BP) -> list[tuple[int, int, int]]:
    """Runs of points that qualify as basin outlets at this plug size, as (first, last,
    outlet) with outlet = the point with the largest lake, ranked by spill x lake area
    at the outlet: the page's candidate table."""
    r = str(radius_m)
    sd, la, NO = spill["depth"][r], spill["lake_km2"][r], spill["no_escape"]
    ok = [d is not None and d != NO and a is not None and d >= bp.min_spill_m and a >= bp.min_lake_km2
          and a / max(d, 1) >= bp.min_ratio for d, a in zip(sd, la)]
    runs, j = [], 0
    while j < len(ok):
        if ok[j]:
            a = j
            while j + 1 < len(ok) and ok[j + 1]:
                j += 1
            runs.append((a, j, max(range(a, j + 1), key=lambda q: la[q] or 0)))
        j += 1
    runs.sort(key=lambda t: -(sd[t[2]] or 0) * (la[t[2]] or 0))
    return runs


def top_outlets(spill: dict, radius_m: int, bp: BigParams = BP) -> list[int]:
    """Indices (into spill["i"]) of the river's top basin outlets at this plug size."""
    return [t[2] for t in _stretches(spill, radius_m, bp)[:bp.top_n]]


def needs_big(prof: dict, bp: BigParams = BP) -> list[int]:
    """Points whose lake reached the edge of the wider window, in the river's top
    stretches (all of a stretch's points share one lake: growing only its best point
    would just promote a neighbour with a stale value)."""
    s = prof["spill"]
    if s["win_m"] < SpillParams().wide_win_m:
        return []
    r = str(s.get("auto_plug_m", s["radii_m"][0]))
    out = []
    for a, b, _ in _stretches(s, int(r), bp)[:bp.top_n]:
        out += [k for k in range(a, b + 1) if s["edge"][r][k]]
    return out


# ------------------------------------------------------------------ elevation
class LowRes:
    """Copernicus GLO-30 at ``n`` cells per 1-degree tile, cached as .npy (int16)."""

    def __init__(self, store, data: Path, log=print):
        self.store, self.log = store, log
        self.dir = Path(data) / "dem_lowres"

    def tile(self, la: int, lo: int, n: int) -> np.ndarray | None:
        name = self.store.tile_name(la, lo)
        if name not in self.store.existing():
            return None                                    # ocean
        f = self.dir / str(n) / f"{name}.npy"
        if f.exists():
            return np.load(f)
        import rasterio
        from rasterio.enums import Resampling
        src = str(self.store.path(name)) if self.store.have(name) else "/vsicurl/" + self.store.url(name)
        for attempt in range(4):
            try:
                with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="3",
                                  GDAL_HTTP_RETRY_DELAY="2"):
                    with rasterio.open(src) as ds:
                        z = ds.read(1, out_shape=(n, n), resampling=Resampling.average)
                break
            except Exception as e:  # network: retry, then give up on this TD for this run
                if attempt == 3:
                    raise
                self.log(f"  low-res tile {name}: {type(e).__name__}; retrying")
                time.sleep(5 * (attempt + 1))
        z = np.round(z).astype(np.int16)
        f.parent.mkdir(parents=True, exist_ok=True)
        tmp = f.with_name(f"{f.stem}.{os.getpid()}.tmp.npy")   # own name per process: workers may fetch the same tile
        np.save(tmp, z)
        tmp.replace(f)
        return z

    def sample(self, lon: np.ndarray, lat: np.ndarray, n: int) -> np.ndarray:
        """Nearest-cell elevation at lon/lat; NaN over the ocean."""
        out = np.full(lon.shape, np.nan, np.float32)
        la_i, lo_i = np.floor(lat).astype(int), np.floor(lon).astype(int)
        cells, inv = np.unique(np.stack([la_i.ravel(), lo_i.ravel()], 1), axis=0, return_inverse=True)
        inv = inv.reshape(lat.shape)
        for j, (la, lo) in enumerate(cells):
            la, lo = int(la), int(lo)
            sel = inv == j
            z = self.tile(la, lo, n)
            if z is None:
                continue
            r = np.clip(((la + 1 - lat[sel]) * n).astype(int), 0, n - 1)
            c = np.clip(((lon[sel] - lo) * n).astype(int), 0, n - 1)
            out[sel] = z[r, c]
        return out


def _tile_n(res_m: float) -> int:
    """Cells per tile for a grid of res_m: about two tile cells per grid cell."""
    for n in (1200, 600, 400, 300, 200, 120):
        if 111_000 / n >= res_m / 2.2:
            return n
    return 120


# ------------------------------------------------------------------ the flood
def _grid(prof, low: LowRes, half_m: float, bp: BigParams):
    """A UTM grid (the profile's zone) around the river, half-size half_m."""
    epsg = prof["spill"]["grid"]["epsg"]
    to_utm = Transformer.from_crs(4326, epsg, always_xy=True)
    to_ll = Transformer.from_crs(epsg, 4326, always_xy=True)
    x, y = to_utm.transform(prof["lon"], prof["lat"])
    x, y = np.asarray(x), np.asarray(y)
    side = max(x.max() - x.min(), y.max() - y.min()) + 2 * half_m
    res = max(bp.min_res_m, math.ceil(side / bp.max_cells / 30) * 30)
    x0, x1 = x.min() - half_m, x.max() + half_m
    y0, y1 = y.min() - half_m, y.max() + half_m
    gx = np.arange(x0, x1, res)
    gy = np.arange(y1, y0, -res)
    GX, GY = np.meshgrid(gx, gy)
    lon, lat = to_ll.transform(GX.ravel(), GY.ravel())
    Z = low.sample(np.asarray(lon), np.asarray(lat), _tile_n(res)).reshape(GX.shape)
    ocean = ~np.isfinite(Z)
    Z[ocean] = -SpillParams().z_offset
    row = np.round((y1 - y) / res).astype(int)
    col = np.round((x - x0) / res).astype(int)
    geo = {"x0": float(x0), "y1": float(y1), "res_m": float(res), "w": int(Z.shape[1]), "h": int(Z.shape[0])}
    return Z, row, col, geo


def _sea(Z: np.ndarray, res: float, bp: BigParams) -> np.ndarray:
    lab, n = ndimage.label(Z <= 1)
    if n == 0:
        return np.zeros(Z.shape, bool)
    size = np.bincount(lab.ravel()) * res * res / 1e6
    big = size >= bp.sea_km2
    big[0] = False
    return big[lab]


def _outlet(Z, sea, row, col, k_station, r_m, res, bed, hi0, bp: BigParams, beds=None):
    """Spill level for a plug at station k_station on this grid: returns dict or None
    (not testable). hi0 = the wider pass's level: the search starts below it.
    beds: the profile's river bed per station (30 m DEM), for the height of the river
    just downstream of the plug; without it, that is read from this (coarser) grid."""
    sp = SpillParams(res_m=res)
    ku, kd = seed_stations(row, col, k_station, r_m, sp)
    if ku is None or kd is None:
        return None
    h, w = Z.shape
    su, sd = (row[ku], col[ku]), (row[kd], col[kd])
    if not all(0 <= s[0] < h and 0 <= s[1] < w for s in (su, sd)):
        return None
    rr, cc = np.ogrid[0:h, 0:w]
    plug = (rr - row[k_station]) ** 2 + (cc - col[k_station]) ** 2 <= (r_m / res) ** 2
    box = lambda s: (slice(max(0, s[0] - 1), s[0] + 2), slice(max(0, s[1] - 1), s[1] + 2))

    def lake(level):
        m = (Z < level) & ~plug
        m[box(su)] = True
        m[box(sd)] = True
        lab, _ = ndimage.label(m)
        return lab, lab == lab[su]

    # Open low ground: well below the river just downstream, and leading on (not
    # through the plug) to the window's edge or the sea.
    z_down = float(beds[kd]) if beds is not None and beds[kd] is not None else float(Z[box(sd)].min())
    low_lab, _ = ndimage.label((Z < z_down - bp.low_escape_m) & ~plug)
    open_ids = np.unique(np.concatenate([low_lab[0], low_lab[-1], low_lab[:, 0], low_lab[:, -1], low_lab[sea]]))
    low = np.isin(low_lab, open_ids[open_ids > 0])

    def escapes(level):
        lab, lk = lake(level)
        return lab[su] == lab[sd] or bool((lk & sea).any()) or bool((lk & low).any())

    lo = max(float(Z[box(su)].min()), float(Z[box(sd)].min()))
    if escapes(lo):
        return {"level": lo, "lake": None}
    capped = False
    if hi0 is not None and math.isfinite(hi0):
        # The wider pass found a way around at hi0 on its finer grid, so the true spill
        # level is at most that: a bigger window can only find a lower way out farther
        # away. If this coarser grid sees no way out by then (cells too big for the path
        # around the plug), keep hi0.
        hi = hi0
        if not escapes(hi + bp.precision_m):
            capped = True
            lo = max(lo, hi - bp.precision_m)
    else:                         # no way around within the wider window at all
        hi = float(Z.max()) + 1
        if not escapes(hi):
            hi = math.inf
    if math.isfinite(hi) and not capped:
        while hi - lo > bp.precision_m:
            mid = (lo + hi) / 2
            lo, hi = (lo, mid) if escapes(mid) else (mid, hi)
    elif not math.isfinite(hi):
        lo = float(Z.max())
    _, lk = lake(lo)
    edge = bool(lk[0].any() or lk[-1].any() or lk[:, 0].any() or lk[:, -1].any())
    area = float(lk.sum()) * res * res / 1e6
    vol = float(np.clip(lo - Z[lk], 0, None).sum()) * res * res / 1e9
    return {"level": hi, "held": lo, "area": area, "vol": vol, "edge": edge, "bed": bed, "capped": capped}


def _grow(prof, low, todo, r, bp):
    """Grow the window until each outlet in ``todo`` is bounded (or the largest
    window / the grid resolution stops it). Returns {k: result}."""
    s = prof["spill"]
    todo, res_by_k = list(todo), {}
    for half in bp.halves_m:
        Z, row, col, geo = _grid(prof, low, half, bp)
        sea = _sea(Z, geo["res_m"], bp)
        for k in list(todo):
            o = _measure(prof, Z, sea, row, col, geo, k, r, bp)
            if o is not None and o.get("around"):
                # The water gets straight around the plug. On a grid fine enough for
                # the plug (radius at least 4 cells) that is the terrain, not the
                # cells: the plug holds nothing (e.g. it sits on a sill in a side
                # channel, the river going round it), so it is no candidate.
                if r / geo["res_m"] >= 4 and k not in res_by_k:
                    res_by_k[k] = {"around": True, "win_m": half, "res_m": geo["res_m"]}
                todo.remove(k)
                continue
            if o is None:
                # Not testable, or the water gets straight around the plug: on a coarse
                # grid that means the plug is too small for the cells. A bigger window
                # can't make a lake disappear, so keep the last window's result and stop.
                todo.remove(k)
                continue
            res_by_k[k] = {**o, "win_m": half}
            if not o["edge"]:
                todo.remove(k)
        if not todo:
            break
    return res_by_k


def _measure(prof, Z, sea, row, col, geo, k, r, bp):
    from .lakewin import bed_at
    s = prof["spill"]
    i = s["i"][k]
    bed = bed_at(prof, i)
    d = s["depth"][str(r)][k]
    if bed is None or d is None:
        return None
    o = _outlet(Z, sea, row, col, i, r, geo["res_m"], bed, None if d == s["no_escape"] else bed + d, bp,
                beds=prof["bed"])
    if o is not None and o.get("lake") is None and "area" not in o:
        return {"around": True}            # escapes at the river's own level
    if o is None or o.get("area") is None:
        return None
    return {**o, "res_m": geo["res_m"]}


def _apply(s, r, k, o):
    """Store a bounded result where the page ranks outlets."""
    depth = int(round(o["level"] - o["bed"])) if math.isfinite(o["level"]) else s["no_escape"]
    if not o["edge"]:
        s["depth"][str(r)][k] = depth
        s["lake_km2"][str(r)][k] = round(o["area"], 2)
        s["edge"][str(r)][k] = 0
    return depth


def big_lakes(prof: dict, slug: str, data: Path, store, log=print, bp: BigParams = BP, rounds: int = 3):
    """Grow the window for the outlets in needs_big(prof). Updates prof["spill"]
    (outlets' depth, lake area and edge at the auto plug size, and spill["big"]) and
    returns the PNG of the grid used, or None when there was nothing to do.

    New spill levels can change which outlets rank in the top three, so this repeats
    (up to ``rounds``) for outlets that newly qualify. Finally every outlet is measured
    again on one grid, the largest needed, so the numbers stored and the lake the page
    draws on that grid agree."""
    s = prof["spill"]
    r = int(s.get("auto_plug_m", s["radii_m"][0]))
    # Start from the finer pass's own values (kept in spill.big.fine), so running this
    # again never caps against its own earlier output.
    fine = (s.get("big") or {}).get("fine")
    if fine and int(fine["r"]) == r:
        for key in ("depth", "lake_km2", "edge"):
            s[key][str(r)] = list(fine[key])
    else:
        fine = {"r": r, **{key: list(s[key][str(r)]) for key in ("depth", "lake_km2", "edge")}}
    s.pop("big", None)
    if not needs_big(prof, bp):
        return None
    low = LowRes(store, data, log)
    found = {}
    for _ in range(rounds):
        todo = [k for k in needs_big(prof, bp) if k not in found]
        if not todo:
            break
        got = _grow(prof, low, todo, r, bp)
        for k in todo:
            found[k] = got.get(k)
            if got.get(k) and not got[k].get("around"):
                _apply(s, r, k, got[k])
    around = sorted(k for k, o in found.items() if o and o.get("around"))
    for k in around:                       # holds nothing: not a candidate
        s["depth"][str(r)][k], s["lake_km2"][str(r)][k], s["edge"][str(r)][k] = 0, 0, 0
    results = {k: o for k, o in found.items() if o and not o.get("around")}
    if not results:
        if around:
            s["big"] = {"outlets": [], "around": around, "fine": fine}
        return None
    # One grid for all: the largest window any outlet needed.
    half = max(o["win_m"] for o in results.values())
    Z, row, col, geo = _grid(prof, low, half, bp)
    sea = _sea(Z, geo["res_m"], bp)
    outlets = []
    for k, o in sorted(results.items()):
        o2 = _measure(prof, Z, sea, row, col, geo, k, r, bp)
        if o2 is not None and not o2.get("around") and (o2["edge"] <= o["edge"]):
            o = {**o2, "win_m": half}
        depth = _apply(s, r, k, o)
        outlets.append({"k": k, "r": r, "depth": depth, "lake_km2": round(o["area"], 1),
                        "vol_km3": round(o["vol"], 2), "win_m": o["win_m"], "res_m": o["res_m"],
                        "status": "bounded" if not o["edge"] else "unbounded"})
    s["big"] = {
        "grid": {**geo, "epsg": s["grid"]["epsg"], "z_offset": SpillParams().z_offset,
                 "file": f"terrain/{slug}_big.png",
                 "dem": "Copernicus GLO-30 (surface model), resampled"},
        "outlets": outlets,
        "around": around,    # outlets where the water gets straight around the plug
        "win_m": half,
        "fine": fine,        # the finer pass's values at this plug size, before this pass
    }
    return terrain_png(Z)
