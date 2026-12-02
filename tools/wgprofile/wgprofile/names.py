"""Stage 5 (optional): a river name from OpenStreetMap when the TD data has none.

For each profile without a RIVER_NAME, ask Overpass for named waterways
within ``radius_m`` of the snapped river line, ±``span_km`` around the pour
point. Each sample point votes for the nearest named way. Results, including
"no name found", are cached in ``data/names/``. Failures are not cached, so
they retry on the next run and never fail the batch.
"""
from __future__ import annotations

import json
import math
import time
from collections import Counter
from pathlib import Path

import requests

from .net import UA, write_atomic

ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]


def _dist_m(a, b):
    kx = 111_320 * math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * 111_320)


def lookup(prof: dict, radius_m: float = 150, span_km: float = 3.0, log=print) -> dict | None:
    """Return {"name": str|None, "votes": {...}} or None if Overpass failed."""
    s, i_pp = prof["s_km"], prof["pp"]["i"]
    idx = [k for k in range(len(s)) if abs(s[k] - s[i_pp]) <= span_km][::3]  # ~600 m apart
    pts = [(prof["lon"][k], prof["lat"][k]) for k in idx]
    poly = ",".join(f"{la:.5f},{lo:.5f}" for lo, la in pts)
    q = (f'[out:json][timeout:60];way["waterway"~"^(river|stream|canal|creek)$"]["name"]'
         f'(around:{radius_m:.0f},{poly});out tags geom;')
    for url in ENDPOINTS:
        try:
            # read timeout above the query's own [timeout:60], so slow answers aren't abandoned
            r = requests.post(url, data={"data": q}, headers={"User-Agent": UA}, timeout=(10, 75))
            if r.status_code != 200:
                if r.status_code in (429, 503, 504):      # busy: back off before the next server
                    time.sleep(min(60.0, float(r.headers.get("Retry-After") or 10)))
                continue
            j = r.json()
            # Overpass reports a query that failed on the server (timed out, out of
            # memory) as HTTP 200 with a "remark" and no elements: that is a failure,
            # not "no named river here", and must not be cached as one.
            if "error" in str(j.get("remark", "")).lower():
                log(f"  Overpass {url.split('/')[2]}: {j['remark'][:80]}")
                time.sleep(5.0)
                continue
            els = j.get("elements", [])
            break
        except (requests.RequestException, ValueError):
            time.sleep(5.0)
            continue
    else:
        return None
    votes = Counter()
    for p in pts:
        best, bd = None, radius_m * 1.5
        for e in els:
            for g in e.get("geometry", []):
                d = _dist_m(p, (g["lon"], g["lat"]))
                if d < bd:
                    best, bd = e["tags"]["name"], d
        if best:
            votes[best] += 1
    name = None
    if votes:
        top, n = votes.most_common(1)[0]
        if n >= max(2, len(pts) // 3):  # a real match along the river, not a crossing
            name = top
    return {"name": name, "votes": dict(votes), "source": "OpenStreetMap"}


def name_for(data: Path, slug: str, prof: dict, log=print) -> str | None:
    """Cached OSM name for one profile (None if unknown or unavailable)."""
    p = Path(data) / "names" / f"{slug}.json"
    if p.exists():
        return json.loads(p.read_text())["name"]
    res = lookup(prof, log=log)
    if res is None:
        return None  # Overpass down: try again next run
    write_atomic(p, json.dumps(res))
    time.sleep(1.0)  # be polite to the public Overpass servers
    return res["name"]
