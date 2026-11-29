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
from dataclasses import asdict, dataclass

import numpy as np
from pyproj import Transformer
from scipy.ndimage import gaussian_filter1d
from shapely.geometry import LineString
from shapely.ops import transform as shp_transform

from . import __version__
from .dem import Mosaic
from .refine import RouteParams, route_line
from .spill import SpillParams, build_grid, spill_series, terrain_png

PROFILE_FORMAT = 7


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


def corridor_m() -> float:
    """How far from the river line the DEM must reach (cross-sections)."""
    return P.half_width_m + 1500


def tiles_buffer_m() -> float:
    """How far from the river the DEM tiles must reach (incl. the spill search window)."""
    return max(corridor_m(), SpillParams().win_m + 2500)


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
    h.update(json.dumps(asdict(rp), sort_keys=True).encode())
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


def compute(line_rec: dict, store) -> dict:
    p, rp = params_for(store.key)
    epsg = line_rec["epsg"]
    to_utm = Transformer.from_crs(4326, epsg, always_xy=True)
    to_ll = Transformer.from_crs(epsg, 4326, always_xy=True)
    river = shp_transform(to_utm.transform, LineString(line_rec["coords"]))

    # One DEM mosaic for the whole corridor
    from .lines import bounds_with_buffer
    mosaic = Mosaic(store, *bounds_with_buffer(line_rec["coords"], corridor_m()))

    def sample(X, Y):
        lon, lat = to_ll.transform(X, Y)
        return mosaic.sample(np.asarray(lon), np.asarray(lat))

    # Trace the generalized HydroSHEDS line along the valley floor in the DEM,
    # then place the pour point and checkpoints on the traced line.
    snapped = LineString(route_line(np.asarray(river.coords), sample, rp))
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


    # River bed: lowest ground within channel_radius_m of each station
    ang = np.linspace(0, 2 * np.pi, 16, endpoint=False)
    rr = np.linspace(0, p.channel_radius_m, 5)[1:]
    dx = np.concatenate([[0], (rr[:, None] * np.cos(ang)).ravel()])
    dy = np.concatenate([[0], (rr[:, None] * np.sin(ang)).ravel()])
    with np.errstate(all="ignore"):
        bed_raw = np.nanmin(sample(xy[:, 0:1] + dx, xy[:, 1:2] + dy), axis=1)
    if np.isnan(bed_raw).mean() > 0.2:
        raise ValueError(f"{np.isnan(bed_raw).mean():.0%} of the river has no DEM data")
    bed = np.fmin.accumulate(np.where(np.isnan(bed_raw), np.inf, bed_raw))
    bed[np.isinf(bed)] = np.nan

    offs = np.arange(p.transect_step_m, p.half_width_m + 1e-6, p.transect_step_m)
    zl = sample(xy[:, 0:1] + lx[:, None] * offs, xy[:, 1:2] + ly[:, None] * offs)
    zr = sample(xy[:, 0:1] - lx[:, None] * offs, xy[:, 1:2] - ly[:, None] * offs)
    bed_f = np.where(np.isfinite(bed), bed, np.nanmin(bed))
    # Spill depth (the flood test) on a coarser grid over a wider area.
    sp = SpillParams()
    Zs, geo, srow, scol = build_grid(
        xy, to_ll, lambda a, b, c, d: Mosaic(store, a, b, c, d, res_deg=sp.res_m / 111_000 / 2), sp)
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

    return {
        "format": PROFILE_FORMAT,
        "id": line_rec["id"],
        "meta": line_rec["meta"],
        "dem": store.label,
        "dem_key": store.key,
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
