"""Stage 4: compute one TD's elevation profile from its river line and the DEM.

Ported from the Salinas prototype (watergap.py ``profile_from_line``):
- stations every ``station_m`` along the river;
- the river bed is the lowest ground near the line (HydroSHEDS lines can sit a
  couple of hundred metres off the true channel), then a running minimum
  downstream;
- cross-sections perpendicular to a smoothed valley axis, ±``half_width_m``,
  every ``xsec_every_m``;
- the flood test (spill depth, see spill.py) every km.

Earlier versions also computed side heights and valley width along the river
(v1) and circular point buffer metrics (v2); see git tag algos-v1-v2-v3.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import replace, asdict, dataclass

import numpy as np
from pyproj import Transformer
from scipy.ndimage import gaussian_filter1d
from shapely.geometry import LineString
from shapely.ops import transform as shp_transform

from . import __version__
from .dem import Mosaic
from .refine import RouteParams, route_river
from .spill import SpillParams, build_grid, needs_wide, spill_series, terrain_png

PROFILE_FORMAT = 9


@dataclass(frozen=True)
class Params:
    station_m: float = 200
    axis_smoothing_m: float = 1500
    half_width_m: float = 4000
    transect_step_m: float = 30
    channel_radius_m: float = 60   # line is snapped to the DEM channel first
    xsec_every_m: float = 1000
    xsec_step_m: float = 100


P = Params()




def bed_at(prof: dict, i: int) -> float | None:
    """The river bed at station i; where the DEM had no data there (e.g. a 3DEP river at
    the Canadian border), interpolated from the nearest stations that have one."""
    bed = prof["bed"]
    if bed[i] is not None:
        return float(bed[i])
    lo = next((j for j in range(i - 1, -1, -1) if bed[j] is not None), None)
    hi = next((j for j in range(i + 1, len(bed)) if bed[j] is not None), None)
    if lo is None and hi is None:
        return None
    if lo is None or hi is None:
        return float(bed[lo if hi is None else hi])
    return bed[lo] + (bed[hi] - bed[lo]) * (i - lo) / (hi - lo)


class NoDemData(ValueError):
    """The DEM has no data along the river (e.g. Copernicus withholds Armenia and
    Azerbaijan). Permanent for these inputs: retrying can't help until they change."""

def corridor_m() -> float:
    """How far from the river line the DEM must reach (cross-sections)."""
    return P.half_width_m + 1500


def tile_bounds(rec: dict, wide: bool = False) -> tuple[float, float, float, float]:
    """lon0, lat0, lon1, lat1 the DEM tiles must cover for this river: the flood test's
    UTM grid square (spill.build_grid: the river +- the search window), grown by how far
    the traced river may stray from the dataset's line, then mapped back to degrees
    along its edges. A buffer in degrees around the line falls short of that square
    towards the pole and away from the zone's central meridian (where the square is
    turned against north), so tiles it needs went undownloaded."""
    sp = SpillParams()
    pad = (sp.wide_win_m if wide else sp.win_m) + 2000 + corridor_m()
    to_utm = Transformer.from_crs(4326, rec["epsg"], always_xy=True)
    to_ll = Transformer.from_crs(rec["epsg"], 4326, always_xy=True)
    a = np.asarray(rec["coords"], float)
    x, y = to_utm.transform(a[:, 0], a[:, 1])
    x0, x1, y0, y1 = min(x) - pad, max(x) + pad, min(y) - pad, max(y) + pad
    e = np.linspace(0, 1, 65)
    ex = np.concatenate([x0 + e * (x1 - x0), x1 + 0 * e, x1 - e * (x1 - x0), x0 + 0 * e])
    ey = np.concatenate([y0 + 0 * e, y0 + e * (y1 - y0), y1 + 0 * e, y1 - e * (y1 - y0)])
    lon, lat = to_ll.transform(ex, ey)
    m = 0.01                                 # a little slack for the bilinear edge
    return float(np.min(lon)) - m, float(np.min(lat)) - m, float(np.max(lon)) + m, float(np.max(lat)) + m


def tiles_buffer_m(wide: bool = False) -> float:
    """How far from the river the DEM tiles must reach (incl. the spill search window;
    ``wide``: the second pass's wider window, see spill.needs_wide)."""
    sp = SpillParams()
    return max(corridor_m(), (sp.wide_win_m if wide else sp.win_m) + 2500)


def params_for(dem_key: str) -> tuple[Params, RouteParams]:
    """Finer channel search on the 10 m bare-earth DEM."""
    if dem_key == "3dep":
        from dataclasses import replace
        return replace(P, channel_radius_m=30), RouteParams(res_m=10, out_smoothing_m=25)
    return P, RouteParams()


def inputs_hash(line_rec: dict) -> str:
    p, rp = params_for(line_rec["dem"])
    h = hashlib.sha1()
    h.update(line_rec["dem"].encode())
    h.update(json.dumps({k: line_rec[k] for k in ("coords", "pp", "checkpoints", "meta")},
                        sort_keys=True).encode())
    h.update(json.dumps(asdict(p), sort_keys=True).encode())
    # Fields added later, at their "off" value, leave the hash (and so every profile) as it was.
    h.update(json.dumps({k: v for k, v in asdict(rp).items() if not (k == "climb_m" and v == 0)},
                        sort_keys=True).encode())
    h.update(json.dumps(asdict(SpillParams()), sort_keys=True).encode())
    h.update(f"{__version__}/{PROFILE_FORMAT}".encode())
    return h.hexdigest()[:16]


def _resample(xy: np.ndarray, spacing: float):
    seg = np.hypot(*np.diff(xy, axis=0).T)
    cum = np.concatenate([[0], np.cumsum(seg)])
    s = np.arange(0, cum[-1] + 1e-6, spacing)
    return s, np.column_stack([np.interp(s, cum, xy[:, 0]), np.interp(s, cum, xy[:, 1])])


def _ints(a):
    return [None if not np.isfinite(v) else int(round(float(v))) for v in a]


def compute(line_rec: dict, store, wide: bool = False, fill=None) -> dict:
    """One TD's profile. ``wide``: run the flood test with the wider search window
    (SpillParams.wide_win_m); the caller does this when a normal run's result has
    ``spill.needs_wide`` (and has fetched the extra DEM tiles). ``fill``: a second DEM
    store for the cells ``store`` has no data for (3DEP beyond the US border).
    prof["dem_gaps"]: the share of the flood-test grid and the number of river
    stations with no data (after the fill): the caller fills 3DEP rivers that have any."""
    p, rp = params_for(store.key)
    epsg = line_rec["epsg"]
    to_utm = Transformer.from_crs(4326, epsg, always_xy=True)
    to_ll = Transformer.from_crs(epsg, 4326, always_xy=True)
    river = shp_transform(to_utm.transform, LineString(line_rec["coords"]))

    # One DEM mosaic for the whole corridor
    from .lines import bounds_with_buffer
    mosaic = Mosaic(store, *bounds_with_buffer(line_rec["coords"], corridor_m()), fill=fill)

    def sample(X, Y):
        lon, lat = to_ll.transform(X, Y)
        return mosaic.sample(np.asarray(lon), np.asarray(lat))

    # Trace the generalized HydroSHEDS line along the valley floor in the DEM,
    # then place the pour point and checkpoints on the traced line.
    # River bed: lowest ground within channel_radius_m of each station
    ang = np.linspace(0, 2 * np.pi, 16, endpoint=False)
    rr = np.linspace(0, p.channel_radius_m, 5)[1:]
    dx = np.concatenate([[0], (rr[:, None] * np.cos(ang)).ravel()])
    dy = np.concatenate([[0], (rr[:, None] * np.sin(ang)).ravel()])

    def ground(line):
        _, sxy = _resample(np.asarray(line), p.station_m)
        with np.errstate(all="ignore"):
            return np.nanmin(sample(sxy[:, 0:1] + dx, sxy[:, 1:2] + dy), axis=1)
    route, trace = route_river(np.asarray(river.coords), sample, rp, ground)
    snapped = LineString(route)
    s, xy = _resample(np.asarray(snapped.coords), p.station_m)
    n = len(s)
    from shapely.geometry import Point

    def place(lon_, lat_):
        q = Point(*to_utm.transform(lon_, lat_))
        return round(snapped.project(q) / 1000, 2), round(snapped.distance(q))
    pp_rec = dict(line_rec["pp"])
    pp_rec["s_km"], pp_rec["snap_m"] = place(pp_rec["lon"], pp_rec["lat"])
    checkpoints = []
    for c in line_rec["checkpoints"]:
        c = dict(c)
        c["s_km"], c["snap_m"] = place(c["lon"], c["lat"])
        checkpoints.append(c)

    sig = p.axis_smoothing_m / p.station_m
    ax = gaussian_filter1d(xy[:, 0], sig, mode="nearest")
    ay = gaussian_filter1d(xy[:, 1], sig, mode="nearest")
    tx, ty = np.gradient(ax), np.gradient(ay)
    tn = np.hypot(tx, ty)
    tn[tn == 0] = 1
    lx, ly = -ty / tn, tx / tn  # left normal, looking downstream


    bed_raw = ground(snapped.coords)
    if np.isnan(bed_raw).mean() > 0.2:
        raise NoDemData(f"{np.isnan(bed_raw).mean():.0%} of the river has no DEM data")
    bed = np.fmin.accumulate(np.where(np.isnan(bed_raw), np.inf, bed_raw))
    bed[np.isinf(bed)] = np.nan

    offs = np.arange(p.transect_step_m, p.half_width_m + 1e-6, p.transect_step_m)
    zl = sample(xy[:, 0:1] + lx[:, None] * offs, xy[:, 1:2] + ly[:, None] * offs)
    zr = sample(xy[:, 0:1] - lx[:, None] * offs, xy[:, 1:2] - ly[:, None] * offs)
    bed_f = np.where(np.isfinite(bed), bed, np.nanmin(bed))
    # Spill depth (the flood test) on a coarser grid over a wider area.
    sp = SpillParams()
    if wide:
        sp = replace(sp, win_m=sp.wide_win_m)
    Zs, geo, srow, scol = build_grid(
        xy, to_ll, lambda a, b, c, d: Mosaic(store, a, b, c, d, res_deg=sp.res_m / 111_000 / 2, fill=fill), sp)
    gaps = {"grid": round(float((Zs <= -sp.z_offset + 1).mean()), 4), "bed": int(np.isnan(bed_raw).sum())}
    spill = spill_series(Zs, srow, scol, bed_f, p.station_m, sp)
    spill["grid"] = {**geo, "epsg": epsg, "z_offset": sp.z_offset, "file": f"terrain/{line_rec['slug']}.png"}
    png = terrain_png(Zs, sp)

    lon, lat = to_ll.transform(xy[:, 0], xy[:, 1])
    every = max(1, int(round(p.xsec_every_m / p.station_m)))
    dec = max(1, int(round(p.xsec_step_m / p.transect_step_m)))
    xs_idx = list(range(0, n, every))
    # also the station nearest the pour point
    i_pp = int(np.argmin(np.abs(s / 1000 - pp_rec["s_km"])))
    if i_pp not in xs_idx:
        xs_idx = sorted(xs_idx + [i_pp])

    def tip(i, sign):
        a = to_ll.transform(xy[i, 0] + sign * lx[i] * p.half_width_m,
                            xy[i, 1] + sign * ly[i] * p.half_width_m)
        return [round(a[0], 5), round(a[1], 5)]

    prof = {
        "format": PROFILE_FORMAT,
        "id": line_rec["id"],
        "meta": line_rec["meta"],
        "dem": store.label + (" (gaps filled from Copernicus GLO-30)" if fill is not None else ""),
        "dem_key": store.key,
        "dem_fill": fill.key if fill is not None else None,
        "dem_gaps": gaps,
        "trace": trace,       # sill_m: largest rise of the ground along it; retraced: see refine.route_river
        "generator": f"wgprofile {__version__}",
        "params": asdict(p),
        "station_m": p.station_m,
        "s_km": [round(float(v) / 1000, 2) for v in s],
        "lon": [round(float(v), 5) for v in lon],
        "lat": [round(float(v), 5) for v in lat],
        "bed": _ints(bed),
        "bed_raw": _ints(bed_raw),
        "pp": {**pp_rec, "i": i_pp},
        "clipped": line_rec["clipped"],
        "line": "TD reach (HydroSHEDS) traced along the valley floor in the DEM, within 1.5 km",
        "checkpoints": checkpoints,
        "spill": spill,
        "_terrain_png": png,
        "xsec": {
            "offsets_m": _ints(offs[dec - 1::dec]),
            "rows": [{"i": i, "l": _ints(zl[i, dec - 1::dec]), "r": _ints(zr[i, dec - 1::dec]),
                      "tip_l": tip(i, +1), "tip_r": tip(i, -1)} for i in xs_idx],
        },
    }
    # The plug size the page opens this river with; only lakes at that size decide
    # whether the flood test needs the wider window.
    spill["auto_plug_m"] = auto_plug_m(prof)
    spill["needs_wide"] = needs_wide(spill, spill["auto_plug_m"])
    return prof


def auto_plug_m(prof: dict) -> int:
    """Plug radius for this river: a plug only works if it spans the valley floor.
    Floor half-width = how far from the channel the ground stays within 5 m of the
    bed, averaged over both sides; take the median over the cross-sections (upper
    median). Radius = the smallest precomputed one >= 1.5 x that, never below the
    smallest. (profile.js uses this stored value; it has the same rule as a fallback.)"""
    offs = prof["xsec"]["offsets_m"]
    hws = []
    for r in prof["xsec"]["rows"]:
        b = prof["bed"][r["i"]]
        if b is None:
            continue
        hw = 0.0
        for side in ("l", "r"):
            z, j = r[side], 0
            while j < len(z) and z[j] is not None and z[j] <= b + 5:
                j += 1
            hw += (offs[j] if j < len(offs) else offs[-1]) / 2
        hws.append(hw)
    hws.sort()
    med = hws[len(hws) // 2] if hws else 0
    radii = prof["spill"]["radii_m"]
    i = 0
    while i < len(radii) - 1 and radii[i] < 1.5 * med:
        i += 1
    return int(radii[i])
