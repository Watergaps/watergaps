"""The lake pass (optional: ``wgprofile rivers --lakes``): for each TD, the flood test of the
earlier per-TD pipeline (spill.py, biglake.py), on a window of the TD's river around its
pour point, for the page's hidden lab view and lakes.json.

Per TD (one "lake profile", out_lakes/profiles/<slug>.json, + terrain/<slug>.png):
- the window: the river's own line (the whole-river profile's stations, so the lab view
  places it on the river exactly: ``river_i``) from ``UP_KM`` upstream to ``DOWN_KM``
  downstream of the pour point, resampled every ``STATION_M``;
- the river bed along it at full resolution (USGS 3DEP 10 m where it covers the whole
  search area, else Copernicus GLO-30; gaps in 3DEP filled from Copernicus), made to
  fall monotonically (water runs downhill), and cross-sections every km (for the plug size);
- the flood test every km (spill.spill_series): how high water would rise behind a plug
  before it got around, and the lake's area, for several plug sizes; a second pass with
  the wider window when a real lake reaches the window's edge (spill.needs_wide); a third,
  coarser pass growing the window for very large lakes (biglake.big_lakes).

The format is the earlier pipeline's (elevation_profile_lakes branch), so its published
data and this pass's are read the same way.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import warnings
from dataclasses import asdict, replace

import numpy as np

from . import __version__
from .spill import SpillParams, build_grid, needs_wide, spill_series, terrain_png

FORMAT = 1
LAKES_REV = 1                 # bump when the results change: every lake profile is redone
UP_KM, DOWN_KM = 60, 40
MIN_KM = 8                    # a shorter window (a short river) is skipped
STATION_M = 200
CHANNEL_M = 60                # river bed: the lowest ground within this of the line
XS_HALF_M = 4000
XS_STEP_M = 100
XS_EVERY_M = 1000
SP = SpillParams()            # the flood test's settings (tests use a smaller, coarser one)


class NoDemData(ValueError):
    """The DEM has no data along the river (e.g. Copernicus withholds Armenia and
    Azerbaijan). Permanent for these inputs."""


def lake_slug(td_id: str) -> str:
    """'70814357 - 18 - 15 - Poss TD' -> '70814357_18_15_poss_td' (the earlier pipeline's names)."""
    return re.sub(r"[^a-z0-9]+", "_", str(td_id).lower()).strip("_")


def river_km(prof: dict) -> np.ndarray:
    """Each station's km from the source (a format-2 river profile stores only the spacing)."""
    if "s_km" in prof:
        return np.asarray(prof["s_km"], float)
    n = len(prof["lon"])
    s = np.arange(n) * prof["station_m"] / 1000.0
    s[-1] = prof["summary"]["len_km"]
    return np.minimum(s, prof["summary"]["len_km"])


def _params() -> dict:
    return {"rev": LAKES_REV, "up": UP_KM, "down": DOWN_KM, "station_m": STATION_M, "channel_m": CHANNEL_M,
            "xs": [XS_HALF_M, XS_STEP_M, XS_EVERY_M], "spill": asdict(SP)}


def windows(river: dict) -> list[dict]:
    """The lake windows of a river profile (with its "td" block): one per TD with a pour
    point (else the middle of its reach)."""
    td = river.get("td") or {}
    s = river_km(river)
    lon, lat = np.asarray(river["lon"], float), np.asarray(river["lat"], float)
    out = []
    for r in td.get("reaches") or []:
        pp = r["pp"] if r.get("pp") is not None else (r["from"] + r["to"]) / 2
        a, b = max(float(s[0]), pp - UP_KM), min(float(s[-1]), pp + DOWN_KM)
        if b - a < MIN_KM:
            continue
        k = np.arange(a, b, STATION_M / 1000.0)
        if b - k[-1] > STATION_M / 4000.0:
            k = np.append(k, b)
        w = {"id": r["id"], "river": river["id"], "slug": lake_slug(r["id"]),
             "lon": [round(float(v), 5) for v in np.interp(k, s, lon)],
             "lat": [round(float(v), 5) for v in np.interp(k, s, lat)],
             "s_km": [round(float(v - a), 2) for v in k],
             "pp_km": round(pp - a, 2), "clipped": {"up": round(pp - a, 2), "down": round(b - pp, 2), "reach_km": round(b - a, 2)},
             "method": r.get("method"), "sp": asdict(SP)}
        # the nearest river station to each point: where the lab view draws it
        w["river_i"] = [int(np.argmin(np.abs(s - v))) for v in k]
        w["hash"] = hashlib.sha1(json.dumps([w["lon"], w["lat"], w["pp_km"], _params()]).encode()).hexdigest()[:16]
        out.append(w)
    return out


def epsg_for(lon: float, lat: float) -> int:
    zone = int((lon + 180) // 6) % 60 + 1
    return (32600 if lat >= 0 else 32700) + zone


def bed_at(prof: dict, i: int) -> float | None:
    """The river bed at station i; where the DEM had no data there, interpolated from the
    nearest stations that have one."""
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


def auto_plug_m(prof: dict) -> int:
    """Plug radius for this TD: a plug only works if it spans the valley floor. Floor
    half-width = how far from the channel the ground stays within 5 m of the bed, averaged
    over both sides; the median over the cross-sections (upper median). Radius = the
    smallest precomputed one >= 1.5 x that, never below the smallest (wgp-core.autoPlug has
    the same rule)."""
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


def _ints(a):
    return [None if not np.isfinite(v) else int(round(float(v))) for v in a]


def _box(lon, lat, pad_m):
    lat0, lat1 = float(np.min(lat)), float(np.max(lat))
    dlat = pad_m / 110_540
    dlon = pad_m / (111_320 * max(0.05, math.cos(math.radians(max(abs(lat0), abs(lat1)) + dlat))))
    return float(np.min(lon)) - dlon, lat0 - dlat, float(np.max(lon)) + dlon, lat1 + dlat


def _sp(win: dict) -> SpillParams:
    """The flood test's settings, as the run chose them (carried by the window to the workers)."""
    d = dict(win.get("sp") or asdict(SP))
    d["radii_m"] = tuple(d["radii_m"])
    return SpillParams(**d)


def choose_store(stores: dict, win: dict):
    """USGS 3DEP where it covers the TD's whole search area, else Copernicus (as the earlier pipeline)."""
    s3 = stores.get("3dep")
    if s3 is not None and (s3.dir / "tiles.txt").exists():   # listed once by the run (cli._lakes_stage)
        try:
            if s3.covers(_box(win["lon"], win["lat"], _sp(win).win_m + 2000)):
                return s3
        except Exception:                                   # no listing (offline): Copernicus
            pass
    return stores["cop30"]


def compute(win: dict, stores: dict, wide: bool = False) -> tuple[dict, bytes]:
    """One TD's lake profile and its terrain PNG. ``wide``: the flood test's wider window."""
    from pyproj import Transformer
    from .dem import Filled, Mosaic
    sp = _sp(win)
    if wide:
        sp = replace(sp, win_m=sp.wide_win_m)
    store = choose_store(stores, win)

    def mosaic(lo0, la0, lo1, la1, res_deg=None):
        m = Mosaic(store, lo0, la0, lo1, la1, res_deg=res_deg, remote=True, remote_res_deg=res_deg)
        if store.key == "cop30":
            return m
        return Filled(m, lambda: Mosaic(stores["cop30"], lo0, la0, lo1, la1, res_deg=res_deg, remote=True, remote_res_deg=res_deg))

    lon, lat = np.asarray(win["lon"], float), np.asarray(win["lat"], float)
    n = len(lon)
    epsg = epsg_for(float(lon.mean()), float(lat.mean()))
    to_utm = Transformer.from_crs(4326, epsg, always_xy=True)
    to_ll = Transformer.from_crs(epsg, 4326, always_xy=True)
    x, y = (np.asarray(v) for v in to_utm.transform(lon, lat))
    xy = np.stack([x, y], 1)
    corridor = mosaic(*_box(lon, lat, XS_HALF_M + 500))

    def sample(X, Y):
        lo_, la_ = to_ll.transform(np.asarray(X, float), np.asarray(Y, float))
        return corridor.sample(np.asarray(lo_), np.asarray(la_))

    # the bed: the lowest ground within CHANNEL_M of each station, then falling only
    ang = np.linspace(0, 2 * np.pi, 16, endpoint=False)
    rr = np.linspace(0, CHANNEL_M, 5)[1:]
    dx = np.concatenate([[0], (rr[:, None] * np.cos(ang)).ravel()])
    dy = np.concatenate([[0], (rr[:, None] * np.sin(ang)).ravel()])
    with np.errstate(all="ignore"), warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        bed_raw = np.nanmin(sample(x[:, None] + dx, y[:, None] + dy), axis=1)
    if np.isnan(bed_raw).mean() > 0.2:
        raise NoDemData(f"{np.isnan(bed_raw).mean():.0%} of the river has no DEM data")
    bed = np.fmin.accumulate(np.where(np.isnan(bed_raw), np.inf, bed_raw))
    bed[np.isinf(bed)] = np.nan
    # cross-sections every XS_EVERY_M (and at the pour point), for the plug size
    k = max(1, int(round(1000 / STATION_M)))
    gx, gy = np.gradient(x), np.gradient(y)
    ker = np.ones(2 * k + 1) / (2 * k + 1)
    gx, gy = np.convolve(gx, ker, "same"), np.convolve(gy, ker, "same")
    norm = np.hypot(gx, gy)
    norm[norm == 0] = 1
    lx, ly = -gy / norm, gx / norm
    i_pp = int(np.argmin(np.abs(np.asarray(win["s_km"]) - win["pp_km"])))
    xs_idx = sorted(set(range(0, n, max(1, int(round(XS_EVERY_M / STATION_M))))) | {i_pp})
    offs = np.arange(XS_STEP_M, XS_HALF_M + 1, XS_STEP_M)
    ix = np.asarray(xs_idx)
    zl = sample(x[ix, None] + lx[ix, None] * offs, y[ix, None] + ly[ix, None] * offs)
    zr = sample(x[ix, None] - lx[ix, None] * offs, y[ix, None] - ly[ix, None] * offs)

    def tip(i, sign):
        a = to_ll.transform(x[i] + sign * lx[i] * XS_HALF_M, y[i] + sign * ly[i] * XS_HALF_M)
        return [round(float(a[0]), 5), round(float(a[1]), 5)]

    # the flood test, on a coarser grid over a wider area
    bed_f = np.where(np.isfinite(bed), bed, np.nanmin(bed))
    Zs, geo, srow, scol = build_grid(xy, to_ll, lambda a, b, c, d: mosaic(a, b, c, d, res_deg=sp.res_m / 111_000 / 2), sp)
    spill = spill_series(Zs, srow, scol, bed_f, STATION_M, sp)
    spill["grid"] = {**geo, "epsg": epsg, "z_offset": sp.z_offset, "file": f"terrain/{win['slug']}.png"}
    fill = store.key != "cop30"
    prof = {
        "format": FORMAT, "kind": "lake", "id": win["id"], "river": win["river"], "river_i": win["river_i"],
        "meta": {"ID_METHOD": win.get("method")},
        "dem": store.label + (" (gaps filled from Copernicus GLO-30)" if fill else ""),
        "dem_key": store.key, "dem_fill": "cop30" if fill else None,
        "dem_gaps": {"grid": round(float((Zs <= -sp.z_offset + 1).mean()), 4), "bed": int(np.isnan(bed_raw).sum())},
        "generator": f"wgprofile {__version__}", "params": _params(),
        "station_m": STATION_M, "s_km": win["s_km"], "lon": win["lon"], "lat": win["lat"],
        "bed": _ints(bed), "bed_raw": _ints(bed_raw),
        "pp": {"s_km": win["pp_km"], "i": i_pp, "lon": win["lon"][i_pp], "lat": win["lat"][i_pp]},
        "clipped": win["clipped"],
        "line": "the TD's river (the dataset's stream line), as in its whole-river profile",
        "spill": spill,
        "xsec": {"offsets_m": [int(o) for o in offs],
                 "rows": [{"i": int(i), "l": _ints(zl[j]), "r": _ints(zr[j]), "tip_l": tip(i, 1), "tip_r": tip(i, -1)}
                          for j, i in enumerate(xs_idx)]},
    }
    spill["auto_plug_m"] = auto_plug_m(prof)
    spill["needs_wide"] = needs_wide(spill, spill["auto_plug_m"], sp)
    return prof, terrain_png(Zs, sp)


def run(win: dict, stores: dict, data, log=lambda *a: None) -> tuple[dict, bytes, bytes | None]:
    """All three passes for one TD: (lake profile, terrain PNG, large-lake PNG or None)."""
    from .biglake import big_lakes
    prof, png = compute(win, stores)
    if prof["spill"]["needs_wide"]:
        prof, png = compute(win, stores, wide=True)
    big = big_lakes(prof, win["slug"], data, stores["cop30"], log=log)
    return prof, png, big
