"""Spill depth: how far water would have to rise to get around a plug in the river.

For a point k on the river, plug the valley with a disc of radius r centred on
the channel. The spill level is the lowest water level at which the river just
upstream of the plug connects to the river just downstream of it without
crossing the plug (cells below the level, 4-connected). spill depth(k) =
spill level - river bed at k.

- Where the river cuts through high ground, water dammed upstream must rise a
  long way before it finds another way round: spill depth is large.
- In an open valley water simply walks around the plug: spill depth is ~0.

This is a computable version of the visual check used to verify TDs (flood the
land upstream until it overflows, and see whether it overflows through the gap
or around it). It is computed on a ``res_m`` grid over the river's bounding box
plus ``win_m``, searching up to ``win_m`` from each test point; a value of
``NO_ESCAPE`` means the water could not get around within that window.

The same grid is saved as a 16-bit PNG (elevation + 1000 m in the red/green
bytes) so the web page can draw the lake that backs up behind a plug.
"""
from __future__ import annotations

import io
from dataclasses import dataclass

import numpy as np
from scipy import ndimage

NO_ESCAPE = 9999


@dataclass(frozen=True)
class SpillParams:
    step_m: float = 1000                      # one test point per km of river
    radii_m: tuple = (500, 1000, 1500, 2000, 3000)
    res_m: float = 60                         # grid resolution
    win_m: float = 30000                      # search window half-size around each point
    seed_gap_m: float = 300                   # seeds sit this far outside the plug
    precision_m: float = 1.0                  # binary-search precision of the spill level
    wide_win_m: float = 60000                 # second pass for rivers whose lakes hit the window edge
    wide_min_spill_m: float = 20              # ...counting only points that really pond
    wide_trigger: str = "auto plug only"      # ...at the TD's auto plug size (lakewin.auto_plug_m)
    z_offset: int = 1000                      # PNG encoding: value = elevation + offset


def build_grid(xy: np.ndarray, to_ll, store_mosaic_factory, sp: SpillParams):
    """Sample the DEM onto a UTM grid covering the river plus the search window.

    xy: (n,2) station UTM coords. store_mosaic_factory(lon0, lat0, lon1, lat1) -> Mosaic.
    Returns Z (rows north->south), geo dict, and station row/col indices.
    """
    pad = sp.win_m + 2000
    x0, x1 = xy[:, 0].min() - pad, xy[:, 0].max() + pad
    y0, y1 = xy[:, 1].min() - pad, xy[:, 1].max() + pad
    gx = np.arange(x0, x1, sp.res_m)
    gy = np.arange(y1, y0, -sp.res_m)
    GX, GY = np.meshgrid(gx, gy)
    lon, lat = to_ll.transform(GX.ravel(), GY.ravel())
    lon, lat = np.asarray(lon), np.asarray(lat)
    mos = store_mosaic_factory(lon.min(), lat.min(), lon.max(), lat.max())
    Z = mos.sample(lon, lat).reshape(GX.shape).astype(np.float32)
    Z[~np.isfinite(Z)] = -sp.z_offset          # ocean / no data: water escapes freely
    col = np.round((xy[:, 0] - x0) / sp.res_m).astype(int)
    row = np.round((y1 - xy[:, 1]) / sp.res_m).astype(int)
    geo = {"x0": float(x0), "y1": float(y1), "res_m": sp.res_m, "w": int(Z.shape[1]), "h": int(Z.shape[0])}
    return Z, geo, row, col


def seed_stations(row, col, k, r_m, sp: SpillParams):
    """The river stations just upstream and downstream of a plug at station k:
    the nearest ones at least ``r_m + seed_gap_m`` from the plug centre in a
    straight line. (A fixed distance along the river is not enough: in a tight
    meander the river 800 m upstream can still be inside the plug.)
    None where the river doesn't get that far from the plug."""
    need = ((r_m + sp.seed_gap_m) / sp.res_m - 0.5) ** 2   # half a cell of slack for rounding
    d2 = (np.asarray(row) - row[k]) ** 2 + (np.asarray(col) - col[k]) ** 2
    up = np.flatnonzero(d2[:k] >= need)
    down = np.flatnonzero(d2[k + 1:] >= need)
    return (int(up[-1]) if len(up) else None), (int(k + 1 + down[0]) if len(down) else None)


def _spill_level(Z, row, col, k, r_m, station_m, sp: SpillParams):
    """(spill level, lake area in km2 just below it, whether that lake touches the
    edge of the search window). The spill level: the lowest at which water behind the plug
    gets around it to the river below, or reaches the sea. Level NaN = not testable here,
    inf = no way around within the window (area None, edge True). A lake that touches the edge may be
    bigger than measured, and its spill level could be lower outside the window."""
    ku, kd = seed_stations(row, col, k, r_m, sp)
    if ku is None or kd is None:
        return np.nan, None, False
    w = int(sp.win_m / sp.res_m)
    r0, c0 = row[k], col[k]
    ra, rb = max(0, r0 - w), min(Z.shape[0], r0 + w + 1)
    ca, cb = max(0, c0 - w), min(Z.shape[1], c0 + w + 1)
    z = Z[ra:rb, ca:cb]
    rr, cc = np.ogrid[ra:rb, ca:cb]
    plug = (rr - r0) ** 2 + (cc - c0) ** 2 <= (r_m / sp.res_m) ** 2
    su = (row[ku] - ra, col[ku] - ca)
    sd = (row[kd] - ra, col[kd] - ca)
    for s in (su, sd):
        if not (0 <= s[0] < z.shape[0] and 0 <= s[1] < z.shape[1]):
            return np.nan, None, False
    box = lambda s: (slice(max(0, s[0] - 1), s[0] + 2), slice(max(0, s[1] - 1), s[1] + 2))
    zu, zd = float(z[box(su)].min()), float(z[box(sd)].min())

    def labels(level):
        m = (z < level) & ~plug
        m[box(su)] = True
        m[box(sd)] = True
        lab, _ = ndimage.label(m)
        return lab

    # The sea (cells with no elevation: the ocean, as build_grid marks it) is a way out too:
    # water that reaches it runs off instead of rising behind the plug. (So is ground the
    # DEM withholds, which is rare and only near Armenia and Azerbaijan.)
    sea = z <= -sp.z_offset + 1

    def connected(level):
        lab = labels(level)
        return lab[su] == lab[sd] or bool(sea.any() and (lab[sea] == lab[su]).any())

    lo, hi = max(zu, zd), float(z.max())
    if connected(lo):
        return lo, 0.0, False
    if not connected(hi + 1):
        return np.inf, None, True
    while hi - lo > sp.precision_m:
        mid = (lo + hi) / 2
        if connected(mid):
            hi = mid
        else:
            lo = mid
    # The lake just below the spill level: cells connected to the upstream seed.
    lab = labels(lo)
    lake = lab == lab[su]
    area = float(lake.sum()) * sp.res_m ** 2 / 1e6
    edge = bool(lake[0].any() or lake[-1].any() or lake[:, 0].any() or lake[:, -1].any())
    return hi, area, edge


def spill_series(Z, row, col, bed, station_m, sp: SpillParams = SpillParams()) -> dict:
    """Spill depth every ``step_m`` for each plug radius."""
    every = max(1, int(round(sp.step_m / station_m)))
    idx = np.arange(0, len(row), every)
    depth, area, edges = {}, {}, {}
    for r in sp.radii_m:
        vals, areas, eds = [], [], []
        for k in idx:
            lv, a, e = _spill_level(Z, row, col, int(k), r, station_m, sp)
            if np.isnan(lv) or not np.isfinite(bed[k]):
                vals.append(None); areas.append(None); eds.append(0)
            elif np.isinf(lv):
                vals.append(NO_ESCAPE); areas.append(None); eds.append(1)
            else:
                vals.append(int(round(lv - bed[k]))); areas.append(round(a, 2)); eds.append(int(e))
        depth[str(r)] = vals
        area[str(r)] = areas
        edges[str(r)] = eds
    return {"step_m": sp.step_m, "i": [int(v) for v in idx], "radii_m": list(sp.radii_m),
            "depth": depth, "lake_km2": area, "edge": edges, "no_escape": NO_ESCAPE,
            "win_m": sp.win_m, "res_m": sp.res_m}


def needs_wide(spill: dict, radius_m: int | None = None, sp: SpillParams = SpillParams()) -> bool:
    """True when some point that really ponds (spill >= wide_min_spill_m, or no way
    around at all) has a lake touching the edge of the search window: the river
    should get a second pass with ``wide_win_m``. ``radius_m``: only look at that
    plug size (the river's auto size; other sizes are what-ifs on the page)."""
    if spill["win_m"] >= sp.wide_win_m:
        return False
    for r, eds in spill["edge"].items():
        if radius_m is not None and int(r) != int(radius_m):
            continue
        for e, d in zip(eds, spill["depth"][r]):
            if e and d is not None and d >= sp.wide_min_spill_m:
                return True
    return False


def terrain_png(Z: np.ndarray, sp: SpillParams = SpillParams()) -> bytes:
    """16-bit elevation PNG for the web page: value = round(z) + offset, R = high byte, G = low byte."""
    from PIL import Image
    v = np.clip(np.round(Z) + sp.z_offset, 0, 65535).astype(np.uint32)
    rgba = np.zeros(Z.shape + (4,), np.uint8)
    rgba[..., 0] = (v >> 8) & 255
    rgba[..., 1] = v & 255
    rgba[..., 3] = 255
    buf = io.BytesIO()
    Image.fromarray(rgba, "RGBA").save(buf, format="PNG", optimize=True)
    return buf.getvalue()
