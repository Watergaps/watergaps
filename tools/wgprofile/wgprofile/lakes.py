"""lakes.json: a lake summary per TD (the lake pass's output, lakewin.py), so a page can rank TDs by
their lakes.

For each lake profile: its top candidate pour points (the page's candidate table: basin
outlets ranked by spill x lake area, at the river's automatic plug size) and the
published pour point, each with

    km     where on the river
    d, a, v   the lake's depth (m, at its deepest drawn point), area (km2) and volume (km3),
           all at one level: the fullest lake that stays behind the plug on the grid the
           page draws it on (HOLD_BELOW: 0.5, 1 or 2 m below the spill level), as the
           page opens it. A lake that never closes: the search's depth and area (lower
           bounds), no volume
    f      quality flags, a string of letters:
             e  the lake reaches the edge of the terrain searched, or never closes:
                area and volume are lower bounds (depth may be too)
             w  the river just upstream runs through an existing lake or reservoir:
                Copernicus records a water body as one flat surface, so a patch of
                >= 2 km2 at exactly one height on the river means water. Depth and
                volume are measured from that surface: the real ones are larger
             s  shallow (< 15 m): within forest-canopy and DEM noise
             c  measured on a coarse grid (pass 3, >= 90 m cells): depth +-10-30 m
             g  the search area includes terrain Copernicus withholds (Armenia,
                Azerbaijan), read as sea: water may seem to escape there, so the
                spill level, area, depth and volume may all be too low
             x  on the page's terrain (coarser than the spill search's) the lake at
                the default level leaks around the plug: the volume is at the
                highest level that stays behind it, a lower bound

Run it on finished profiles at any time (it only reads them and writes lakes.json):

    python3 -m wgprofile.lakes [--out out_lakes] [--workers 2]
"""
from __future__ import annotations

import argparse
import io
import json
import os
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image
from pyproj import Transformer
from scipy import ndimage

from .biglake import _stretches
from .dem import touches_withheld
from .lakewin import bed_at
from .net import write_atomic
from .spill import SpillParams, seed_stations

SHALLOW_M = 15
FLAT_KM2 = 2         # a patch of one height this big, on the river just upstream, flags 'w'
FLAT_LOOK_KM = 25    # how far upstream of the plug to look for it
TOP_N = 3


def _grid(out: Path, g: dict):
    """Elevations (m) of a terrain PNG written by spill.terrain_png."""
    px = np.asarray(Image.open(io.BytesIO((out / g["file"]).read_bytes())).convert("RGBA"))
    return (px[..., 0].astype(np.int32) << 8 | px[..., 1].astype(np.int32)) - int(g["z_offset"])


def _rowcol(prof, g):
    tr = Transformer.from_crs("EPSG:4326", f"EPSG:{g['epsg']}", always_xy=True)
    x, y = tr.transform(np.asarray(prof["lon"]), np.asarray(prof["lat"]))
    return np.round((g["y1"] - y) / g["res_m"]).astype(int), np.round((x - g["x0"]) / g["res_m"]).astype(int)


def _withheld(g: dict) -> bool:
    """Whether a terrain grid (UTM, as stored in a profile) covers withheld terrain."""
    to_ll = Transformer.from_crs(f"EPSG:{g['epsg']}", "EPSG:4326", always_xy=True)
    x0, y1, w, h, res = g["x0"], g["y1"], g["w"], g["h"], g["res_m"]
    e = np.linspace(0, 1, 33)
    xs = np.concatenate([x0 + e * w * res, x0 + w * res + 0 * e, x0 + e * w * res, x0 + 0 * e])
    ys = np.concatenate([y1 + 0 * e, y1 - e * h * res, y1 - h * res + 0 * e, y1 - e * h * res])
    lon, lat = to_ll.transform(xs, ys)
    return touches_withheld(min(lon), min(lat), max(lon), max(lat))


# The level a lake is shown and measured at (the page, wgp-core.js heldLevel, uses the
# same rule): the highest of these depths below the spill level that stays behind the
# plug on the grid it is drawn on; if even the last gets around, the highest level that
# holds, by bisection.
HOLD_BELOW = (0.5, 1, 2)


def _held(Z, row, col, i, r_m, res, spill_level):
    """(level, lake mask, leaked) for a plug of radius r_m at station i: the lake at the
    held level (HOLD_BELOW) below ``spill_level``, filled from the river just upstream of
    the plug as the page does. leaked: it took the bisection (on this grid the water gets
    around the plug even 2 m below the spill level). None if the seeds are off the grid."""
    sp = SpillParams(res_m=res)
    ku, kd = seed_stations(row, col, i, r_m, sp)
    if ku is None or kd is None:
        return None
    h, w = Z.shape
    su, sd = (row[ku], col[ku]), (row[kd], col[kd])
    if not all(0 <= q[0] < h and 0 <= q[1] < w for q in (su, sd)):
        return None
    rr, cc = np.ogrid[0:h, 0:w]
    plug = (rr - row[i]) ** 2 + (cc - col[i]) ** 2 <= (r_m / res) ** 2
    near = lambda q: (slice(max(0, q[0] - 1), q[0] + 2), slice(max(0, q[1] - 1), q[1] + 2))

    sea = Z <= -sp.z_offset + 1                      # no elevation: the sea; reaching it is a leak

    def fill(lv):
        m = (Z < lv) & ~plug & ~sea
        m[near(su)] = True
        lab, _ = ndimage.label(m)
        lk = lab == lab[su]
        return lk, bool(lk[near(sd)].any() or ndimage.binary_dilation(lk)[sea].any())

    for below in HOLD_BELOW:
        lk, leaks = fill(spill_level - below)
        if not leaks:
            return spill_level - below, lk, False
    lo, hi, lk = float(Z[near(su)].min()), spill_level - HOLD_BELOW[-1], None
    for _ in range(12):
        mid = (lo + hi) / 2
        m2, leaks = fill(mid)
        if leaks:
            hi = mid
        else:
            lo, lk = mid, m2
    return lo, (lk if lk is not None else np.zeros(Z.shape, bool)), True


def _volume_km3(Z, lk, level, res):
    return float(np.clip(level - Z[lk], 0, None).sum()) * res * res / 1e9


def _water_upstream(Z, row, col, i, res, step_m):
    """Whether the river within FLAT_LOOK_KM upstream of station i crosses a patch of
    >= FLAT_KM2 at exactly one height (how Copernicus records lakes and reservoirs)."""
    h, w = Z.shape
    n = int(FLAT_LOOK_KM * 1000 / step_m)
    need = FLAT_KM2 * 1e6 / (res * res)
    half = int(4000 / res)                      # look within 4 km of each river point
    seen = set()
    for j in range(i, max(-1, i - n), -max(1, int(1000 / step_m))):   # every ~1 km
        r0, c0 = int(row[j]), int(col[j])
        if not (0 <= r0 < h and 0 <= c0 < w):
            continue
        z0 = int(Z[r0, c0])
        if (z0, r0 // half, c0 // half) in seen:
            continue
        seen.add((z0, r0 // half, c0 // half))
        a, b = max(0, r0 - half), max(0, c0 - half)
        win = Z[a:r0 + half + 1, b:c0 + half + 1] == z0
        lab, _ = ndimage.label(win)
        if (lab == lab[r0 - a, c0 - b]).sum() >= need:
            return True
    return False


def summarize(prof: dict, out: Path) -> dict | None:
    s = prof.get("spill")
    if not s or not s.get("i"):
        return None
    r = int(s.get("auto_plug_m", s["radii_m"][0]))
    R, NO = str(r), s["no_escape"]
    skm = prof["s_km"]
    step_m = round((skm[1] - skm[0]) * 1000) if len(skm) > 1 else 200
    ks = [t[2] for t in _stretches(s, r)[:TOP_N]]
    pp = prof.get("pp") or {}
    kp = None
    if pp.get("s_km") is not None:
        kp = min(range(len(s["i"])), key=lambda k: abs(skm[s["i"][k]] - pp["s_km"]))
    big = {o["k"]: o for o in ((s.get("big") or {}).get("outlets") or []) if int(o["r"]) == r}
    grids = {}
    gap = any(_withheld(g) for g in (s.get("grid"), (s.get("big") or {}).get("grid")) if g)

    def grid(g):
        if g["file"] not in grids:
            grids[g["file"]] = (_grid(out, g), *_rowcol(prof, g))
        return grids[g["file"]]

    def lake(k):
        i = s["i"][k]
        d, a, e = s["depth"][R][k], s["lake_km2"][R][k], s["edge"][R][k]
        flags = ""
        unbounded = d is None or d == NO
        bo = big.get(k)
        if unbounded or e or (bo and bo.get("status") != "bounded"):
            flags += "e"
        g = s.get("grid")
        fine = grid(g) if g and (out / g["file"]).exists() else None
        if fine is not None and _water_upstream(*fine, i, g["res_m"], step_m):
            flags += "w"
        if not unbounded and d < SHALLOW_M:
            flags += "s"
        # Area, depth and volume of one lake: the held level (HOLD_BELOW) on the grid
        # the page draws it on (the large-lake grid for a pass-3 outlet). Not for a lake
        # that never closes (no volume; the search's area is a lower bound).
        v = None
        gg = (s.get("big") or {}).get("grid") if bo else g
        if bo and bo.get("res_m", 0) >= 90:
            flags += "c"
        b = bed_at(prof, i)
        if not unbounded and b is not None and (not bo or bo.get("status") == "bounded") and gg and (out / gg["file"]).exists():
            hold = _held(*grid(gg), i, r, gg["res_m"], b + d)
            if hold is not None:
                level, lk, leaked = hold
                a = round(float(lk.sum()) * gg["res_m"] ** 2 / 1e6, 2)
                # deepest point of the drawn lake, as the page's Depth chip shows it
                d = max(0, int(round(level - float(grid(gg)[0][lk].min())))) if lk.any() else 0
                v = _volume_km3(grid(gg)[0], lk, level, gg["res_m"])
                if leaked:
                    flags += "x"
        if gap:
            flags += "g"
        return {"km": round(skm[i], 1), "d": None if unbounded else d, "a": a,
                "v": None if v is None else round(v, 3 if v < 10 else 1), "f": flags}

    res = {"c": [lake(k) for k in ks]}
    if kp is not None:
        res["p"] = {**lake(kp), "km": round(pp["s_km"], 1)}
    return res


def _one(args):
    path, out = args
    try:
        prof = json.loads(Path(path).read_text())
        return prof["id"], summarize(prof, Path(out)), None
    except Exception as e:                                # one bad profile never stops the rest
        return Path(path).stem, None, f"{type(e).__name__}: {e}"


def write_lakes(out: Path, workers: int = 2, log=print) -> Path:
    t0 = time.time()
    files = sorted((out / "profiles").glob("*.json"))
    lakes, errs = {}, 0
    from .cli import MP_CONTEXT, _worker_init
    with ProcessPoolExecutor(workers, mp_context=MP_CONTEXT, initializer=_worker_init) as ex:
        for n, (pid, sm, err) in enumerate(ex.map(_one, [(str(f), str(out)) for f in files], chunksize=8), 1):
            if err:
                errs += 1
                log(f"  {pid}: {err}")
            elif sm:
                lakes[pid] = sm
            if n % 250 == 0:
                log(f"  {n}/{len(files)} ({time.time() - t0:.0f}s)")
    dst = out / "lakes.json"
    write_atomic(dst, json.dumps({"format": 1, "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                                  "lakes": lakes}, separators=(",", ":")))
    log(f"lakes.json: {len(lakes)} TDs, {errs} errors, {time.time() - t0:.0f}s")
    return dst


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, default=Path(os.environ.get("WGPROFILE_OUT", "out_lakes")))
    ap.add_argument("--workers", type=int, default=2)
    a = ap.parse_args()
    write_lakes(a.out, a.workers)


if __name__ == "__main__":
    main()
