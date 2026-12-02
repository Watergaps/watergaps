"""lakes.json: a lake summary per river, so the page can rank rivers by their lakes.

For each profile: its top candidate pour points (the page's candidate table: basin
outlets ranked by spill x lake area, at the river's automatic plug size) and the
published pour point, each with

    km     where on the river
    d      spill depth, m (how high the lake can rise behind the plug)
    a      lake area just below the spill level, km2
    v      lake volume at the page's default level (2 m below spill), km3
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

    python3 -m wgprofile.lakes [--out out] [--workers 2]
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


def _volume(Z, row, col, i, r_m, res, level):
    """(volume km3, leaked) of the lake behind a plug of radius r_m at station i filled
    to ``level``: the page's flood fill from the river just upstream of the plug. If
    that lake gets around the plug (it reaches the river just downstream), the volume
    is at the highest level, found by bisection, that stays behind it."""
    sp = SpillParams(res_m=res)
    ku, kd = seed_stations(row, col, i, r_m, sp)
    if ku is None or kd is None:
        return None, False
    h, w = Z.shape
    su, sd = (row[ku], col[ku]), (row[kd], col[kd])
    if not all(0 <= q[0] < h and 0 <= q[1] < w for q in (su, sd)):
        return None, False
    rr, cc = np.ogrid[0:h, 0:w]
    plug = (rr - row[i]) ** 2 + (cc - col[i]) ** 2 <= (r_m / res) ** 2
    near = lambda q: (slice(max(0, q[0] - 1), q[0] + 2), slice(max(0, q[1] - 1), q[1] + 2))

    def fill(lv):
        m = (Z < lv) & ~plug
        m[near(su)] = True
        lab, _ = ndimage.label(m)
        lk = lab == lab[su]
        return lk, bool(lk[near(sd)].any())

    lk, leaked = fill(level)
    if leaked:
        lo, hi = float(Z[near(su)].min()), level
        lk = None
        for _ in range(10):
            mid = (lo + hi) / 2
            m2, lk2 = fill(mid)
            if lk2:
                hi = mid
            else:
                lo, lk = mid, m2
        if lk is None:
            return None, True
        level = lo
    return float(np.clip(level - Z[lk], 0, None).sum()) * res * res / 1e9, leaked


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
        v = None
        if bo:
            # an unbounded pass-3 result is no lake: its volume is just what fills the window
            v = bo.get("vol_km3") if bo.get("status") == "bounded" else None
            if bo.get("res_m", 0) >= 90:
                flags += "c"
        elif not unbounded and d and d > 2 and fine is not None:
            v, leaked = _volume(*fine, i, r, g["res_m"], prof["bed"][i] + d - 2)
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
    with ProcessPoolExecutor(workers) as ex:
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
    log(f"lakes.json: {len(lakes)} rivers, {errs} errors, {time.time() - t0:.0f}s")
    return dst


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, default=Path(os.environ.get("WGPROFILE_OUT", "out")))
    ap.add_argument("--workers", type=int, default=2)
    a = ap.parse_args()
    write_lakes(a.out, a.workers)


if __name__ == "__main__":
    main()
