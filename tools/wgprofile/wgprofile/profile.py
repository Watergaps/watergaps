"""Stage 4: compute one TD's elevation profile from its river line and the DEM.

Ported from the Salinas prototype (watergap.py ``profile_from_line``):
- stations every ``station_m`` along the river;
- the river bed is the lowest ground near the line (HydroSHEDS lines can sit a
  couple of hundred metres off the true channel), then a running minimum
  downstream;
- transects perpendicular to a smoothed valley axis, ±``half_width_m``;
- the land on each side is measured two ways:
  - pct: 90th percentile of the transect;
  - crest: first prominent ridge crest;
- both-sides envelope = min(left, right): land higher on only one side is not
  a watergap;
- valley width = wall-to-wall distance at ``wall_rise_m`` above the bed.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass

import numpy as np
from pyproj import Transformer
from scipy.ndimage import gaussian_filter1d
from scipy.signal import find_peaks
from shapely.geometry import LineString
from shapely.ops import transform as shp_transform

from . import __version__
from .dem import Mosaic
from .refine import RefineParams, refine_line
from .cpb import CPBParams, cpb_metrics
from .spill import SpillParams, build_grid, spill_series, terrain_png

PROFILE_FORMAT = 5


@dataclass(frozen=True)
class Params:
    station_m: float = 200
    axis_smoothing_m: float = 1500
    half_width_m: float = 4000
    transect_step_m: float = 30
    channel_radius_m: float = 60   # line is snapped to the DEM channel first
    side_percentile: float = 90
    crest_prominence_m: float = 20
    crest_smoothing_m: float = 100
    along_smoothing_m: float = 600
    wall_rise_m: float = 30
    xsec_every_m: float = 1000
    xsec_step_m: float = 100


P = Params()


def corridor_m() -> float:
    """How far from the river line the DEM must reach (cross-lines and buffers)."""
    return max(P.half_width_m, max(CPBParams().radii_m)) + 1500


def tiles_buffer_m() -> float:
    """How far from the river the DEM tiles must reach (incl. the spill search window)."""
    return max(corridor_m(), SpillParams().win_m + 2500)


_PAPER = None


def paper_stats(data_dir) -> dict:
    """Per-point buffer stats from the dataset's published CSV, keyed by
    DATABASE_INDEX_NO (empty if the CSV isn't in data/zenodo/)."""
    global _PAPER
    if _PAPER is None:
        import csv
        from pathlib import Path
        _PAPER = {}
        f = Path(data_dir) / "zenodo" / "td_stats.csv"
        if f.exists():
            with open(f, newline="", encoding="utf-8", errors="replace") as fh:
                for row in csv.DictReader(fh):
                    def num(k):
                        try:
                            return round(float(row[k]), 1)
                        except (TypeError, ValueError):
                            return None
                    _PAPER[row["DATABASE_INDEX_NO"]] = {
                        "ae": num("AE-ELEV_DEM"), "me": num("ME-ELEV_DEM"), "asp": num("AVG_SLOPE_PCT"),
                        "elev": num("ELEVATION"), "avg": num("AVG_ELEV_M")}
    return _PAPER


def params_for(dem_key: str) -> tuple[Params, RefineParams]:
    """Finer channel search on the 10 m bare-earth DEM."""
    if dem_key == "3dep":
        from dataclasses import replace
        return replace(P, channel_radius_m=30), RefineParams(step_m=10, out_smoothing_m=25)
    return P, RefineParams()


def inputs_hash(line_rec: dict) -> str:
    p, rp = params_for(line_rec["dem"])
    h = hashlib.sha1()
    h.update(line_rec["dem"].encode())
    h.update(json.dumps({k: line_rec[k] for k in ("coords", "pp", "checkpoints", "meta")},
                        sort_keys=True).encode())
    h.update(json.dumps(asdict(p), sort_keys=True).encode())
    h.update(json.dumps(asdict(rp), sort_keys=True).encode())
    h.update(json.dumps(asdict(CPBParams()), sort_keys=True).encode())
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


def _ridge_crest(z: np.ndarray, offs: np.ndarray, p: Params):
    sig = p.crest_smoothing_m / p.transect_step_m
    fill = np.nanmin(z) if np.isfinite(z).any() else 0.0
    zs = gaussian_filter1d(np.nan_to_num(z, nan=fill), sig, axis=1, mode="nearest")
    h, d = np.empty(len(z)), np.empty(len(z))
    for i, row in enumerate(zs):
        peaks, _ = find_peaks(row, prominence=p.crest_prominence_m)
        k = int(peaks[0]) if len(peaks) else int(np.argmax(row))
        h[i], d[i] = row[k], offs[k]
    return h, d


def _wall_distance(z, bed, offs, p: Params):
    sig = p.crest_smoothing_m / p.transect_step_m
    zs = gaussian_filter1d(np.nan_to_num(z, nan=-1e9), sig, axis=1, mode="nearest")
    above = zs - bed[:, None] >= p.wall_rise_m
    return np.where(above.any(axis=1), offs[np.argmax(above, axis=1)], p.half_width_m)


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

    # Snap the generalized HydroSHEDS line onto the channel in the DEM, then
    # place the pour point and checkpoints on the snapped line.
    snapped = LineString(refine_line(np.asarray(river.coords), sample, rp))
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
    sig_s = p.along_smoothing_m / p.station_m

    def smooth(a):
        a = np.asarray(a, float)
        good = np.isfinite(a)
        if not good.any():
            return a
        filled = np.interp(np.arange(len(a)), np.flatnonzero(good), a[good])
        return gaussian_filter1d(filled, sig_s, mode="nearest")

    def method(left, right, extra=None):
        L, R = smooth(left), smooth(right)
        out = {"left": _ints(L), "right": _ints(R), "envelope": _ints(np.minimum(L, R))}
        out.update(extra or {})
        return out

    with np.errstate(all="ignore"):
        pct = method(np.nanpercentile(zl, p.side_percentile, axis=1),
                     np.nanpercentile(zr, p.side_percentile, axis=1))
    (cl, dl), (cr, dr) = _ridge_crest(zl, offs, p), _ridge_crest(zr, offs, p)
    crest = method(cl, cr, {"left_dist_m": _ints(dl), "right_dist_m": _ints(dr)})
    bed_f = np.nan_to_num(bed, nan=np.nanmin(bed))
    vw = smooth(_wall_distance(zl, bed_f, offs, p)) + smooth(_wall_distance(zr, bed_f, offs, p))

    # Circular point buffers (the published method), every km, several radii.
    bed_for_cpb = np.where(np.isfinite(bed), bed, np.nanmin(bed))
    cpb = cpb_metrics(xy, s, bed_for_cpb, np.column_stack([lx, ly]), to_ll, mosaic)
    # Spill depth (the flood test) on a coarser grid over a wider area.
    sp = SpillParams()
    Zs, geo, srow, scol = build_grid(
        xy, to_ll, lambda a, b, c, d: Mosaic(store, a, b, c, d, res_deg=sp.res_m / 111_000 / 2), sp)
    spill = spill_series(Zs, srow, scol, bed_for_cpb, p.station_m, sp)
    spill["grid"] = {**geo, "epsg": epsg, "z_offset": sp.z_offset, "file": f"terrain/{line_rec['slug']}.png"}
    png = terrain_png(Zs, sp)
    paper = paper_stats(store.dir.parent)
    for c in checkpoints:
        if c.get("dbi") in paper:
            c["paper"] = paper[c["dbi"]]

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
        "methods": {"pct": pct, "crest": crest},
        "valley_width_m": _ints(vw),
        "pp": {**pp_rec, "i": i_pp},
        "clipped": line_rec["clipped"],
        "line": "TD reach (HydroSHEDS) snapped to the DEM channel within 1.2 km",
        "checkpoints": checkpoints,
        "cpb": cpb,
        "spill": spill,
        "_terrain_png": png,
        "xsec": {
            "offsets_m": _ints(offs[dec - 1::dec]),
            "rows": [{"i": i, "l": _ints(zl[i, dec - 1::dec]), "r": _ints(zr[i, dec - 1::dec]),
                      "tip_l": tip(i, +1), "tip_r": tip(i, -1)} for i in xs_idx],
        },
    }
