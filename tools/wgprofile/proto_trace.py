"""Prototype (not part of the pipeline): whole rivers traced along the valley floor, with
USGS 3DEP 10 m where it covers the river, else Copernicus GLO-30.

For each river: its line as the rivers pass has it (the dataset's HydroSHEDS line, source to
mouth, out_rivers/rivers/<slug>.json), traced piece by piece with refine.route_river (as the
lake pass traces its windows), then profiled by rivers.compute along the traced line and its
TDs placed on it (tds.annotate). Output in the rivers pass's format, into out_proto/, so the
page shows it: ?rivers=tools/wgprofile/out_proto/

Doesn't take the data folder's run lock (reads only), so it can run beside another run.

    python3 proto_trace.py --data "/Volumes/SSK SSD/wgdata" "70814357 - 396" ...
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import time
import warnings
from pathlib import Path

import numpy as np
from pyproj import Transformer

from wgprofile import rivers as RV, tds
from wgprofile.dem import Filled, Mosaic, TileStore, USGS3DEPStore
from wgprofile.fetch import fetch_layers
from wgprofile.lakewin import epsg_for
from wgprofile.refine import RouteParams, _resample, route_river

PIECE_M = 30_000         # traced piece by piece (a routing grid over a whole river would be huge)
OVERLAP_M = 4_000        # each piece runs on this far into the next; it is cut where the next starts
ROUTE = RouteParams()    # as the lake pass: 30 m grid, 1.5 km either side, retraced 4 km where it climbs a sill
CHANNEL_M = 90


def ground_fn(sample, step=200):
    ang = np.linspace(0, 2 * np.pi, 12, endpoint=False)
    rr = np.linspace(0, CHANNEL_M, 4)[1:]
    dx = np.concatenate([[0], (rr[:, None] * np.cos(ang)).ravel()])
    dy = np.concatenate([[0], (rr[:, None] * np.sin(ang)).ravel()])

    def ground(line):
        p = _resample(np.asarray(line), step)
        with np.errstate(all="ignore"), warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            return np.nanmin(sample(p[:, 0:1] + dx, p[:, 1:2] + dy), axis=1)
    return ground


def trace(lon, lat, store, cop, log):
    """The river (lon/lat arrays, source -> mouth) traced along the valley floor."""
    out_lon, out_lat, infos = [], [], []
    to_utm = Transformer.from_crs(4326, epsg_for(float(np.mean(lon)), float(np.mean(lat))), always_xy=True)
    to_ll = Transformer.from_crs(to_utm.target_crs, 4326, always_xy=True)
    X, Y = (np.asarray(v) for v in to_utm.transform(lon, lat))
    seg = np.hypot(np.diff(X), np.diff(Y))
    cum = np.concatenate([[0], np.cumsum(seg)])
    start_xy = None
    a = 0.0
    while a < cum[-1] - 1:
        b = min(cum[-1], a + PIECE_M)
        e = min(cum[-1], b + OVERLAP_M)
        m = (cum >= a) & (cum <= e)
        xy = np.column_stack([X[m], Y[m]])
        if start_xy is not None:
            xy = np.vstack([start_xy, xy[1:]])
        if len(xy) < 3:
            break
        pad = 4000 + 600
        lo, la = to_ll.transform(xy[:, 0], xy[:, 1])
        dlat = pad / 110_540
        dlon = pad / (111_320 * math.cos(math.radians(float(np.max(np.abs(la))) + dlat)))
        box = (float(np.min(lo)) - dlon, float(np.min(la)) - dlat, float(np.max(lo)) + dlon, float(np.max(la)) + dlat)
        mos = Mosaic(store, *box, remote=True)
        if store.key != "cop30":
            mos = Filled(mos, lambda box=box: Mosaic(cop, *box, remote=True))

        def sample(XX, YY):
            l1, l2 = to_ll.transform(np.asarray(XX, float), np.asarray(YY, float))
            return mos.sample(np.asarray(l1), np.asarray(l2))

        line, info = route_river(xy, sample, ROUTE, ground_fn(sample))
        line = np.asarray(line)
        infos.append(info)
        if e > b + 1:      # cut where the next piece starts: the traced point nearest the line at b
            kb = int(np.argmin(np.abs(cum - b)))
            d = np.hypot(line[:, 0] - X[kb], line[:, 1] - Y[kb])
            # only the last part of the piece (a river can pass near itself)
            tail0 = int(len(line) * 0.6)
            cut = tail0 + int(np.argmin(d[tail0:]))
            keep, start_xy = line[:cut + 1], line[cut]
        else:
            keep, start_xy = line, None
        if out_lon:
            keep = keep[1:]
        l1, l2 = to_ll.transform(keep[:, 0], keep[:, 1])
        out_lon += list(l1); out_lat += list(l2)
        a = b
    return np.array(out_lon), np.array(out_lat), infos


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--src", type=Path, default=Path("out_rivers"))
    ap.add_argument("--out", type=Path, default=Path("out_proto"))
    ap.add_argument("ids", nargs="+")
    a = ap.parse_args()
    log = lambda *m: print(time.strftime("%H:%M:%S"), *m, flush=True)
    cop, s3 = TileStore(a.data, log), USGS3DEPStore(a.data, log)
    lay = fetch_layers(a.data, log=log)
    info = tds.load(lay["reach"], lay["pp"], lay.get("segments"))
    (a.out / "rivers").mkdir(parents=True, exist_ok=True)
    idx_path = a.out / "rivers.json"
    rows = {r["id"]: r for r in (json.loads(idx_path.read_text())["rivers"] if idx_path.exists() else [])}
    for rid in a.ids:
        t0 = time.time()
        old = json.loads((a.src / "rivers" / f"{RV.slug(rid)}.json").read_text())
        lon, lat = np.asarray(old["lon"], float), np.asarray(old["lat"], float)
        box = (lon.min() - 0.06, lat.min() - 0.06, lon.max() + 0.06, lat.max() + 0.06)
        store = s3 if s3.covers(box) else cop
        tl, ta, infos = trace(lon, lat, store, cop, log)
        t1 = time.time()
        river = {"id": rid, "meta": old["meta"], "coords": np.column_stack([tl, ta]), "tds": (old.get("summary") or {}).get("tds", 0)}
        prof = RV.compute(river, store)
        prof["dem"] = store.label + ("; gaps from Copernicus GLO-30" if store is s3 else "")
        prof["line"] = "traced along the valley floor (prototype)"
        prof["trace"] = {"pieces": len(infos), "retraced": sum(1 for i in infos if i.get("retraced")),
                         "max_sill_m": max((i.get("sill_m", 0) for i in infos), default=0)}
        tds.annotate(prof, info.get(rid))
        text = json.dumps(prof, separators=(",", ":"), allow_nan=False)
        (a.out / "rivers" / f"{RV.slug(rid)}.json").write_text(text)
        rows[rid] = RV.list_row(prof)
        b0, b1 = np.array([v for v in old["bed"] if v is not None], float), np.array([v for v in prof["bed"] if v is not None], float)
        rise = lambda b: float(np.max(b - np.minimum.accumulate(b))) if len(b) else 0.0
        ups = lambda b: float(np.sum(np.clip(np.diff(b), 0, None)))
        log(f"{rid}: {store.key}; traced {t1 - t0:.0f}s, profiled {time.time() - t1:.0f}s; "
            f"length {old['summary']['len_km']} -> {prof['summary']['len_km']} km; "
            f"largest rise above the bed upstream {rise(b0):.0f} -> {rise(b1):.0f} m; "
            f"total climbing {ups(b0):.0f} -> {ups(b1):.0f} m; {prof['trace']}")
    idx = {"format": RV.FORMAT, "kind": "rivers", "rivers": list(rows.values())}
    idx_path.write_text(json.dumps(idx, separators=(",", ":")))
    (a.out / "manifest.json").write_text(json.dumps({"format": RV.FORMAT, "kind": "rivers",
        "version": hashlib.sha1(idx_path.read_bytes()).hexdigest()[:12], "count": len(rows)}))


if __name__ == "__main__":
    main()
