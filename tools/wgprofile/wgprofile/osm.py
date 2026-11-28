"""OpenStreetMap waterways: a street-level river line (and name) for each TD.

The TD reach comes from HydroSHEDS (~450 m grid). OSM usually maps the same
river to a few metres. For each TD we:
1. fetch every waterway within ``corridor_m`` of the reach (one Overpass call,
   cached in ``data/osm/<slug>.json``; failures are not cached and retry next
   run);
2. build a graph of the OSM ways. Small gaps (reservoirs, culverts, mapping
   breaks) are bridged with expensive straight links;
3. find the cheapest path from the reach's start to its end. Edges far from
   the reach cost more, so the path follows the reach's river rather than a
   neighbouring stream;
4. accept the path only if it clearly is the same river: similar length,
   close to the reach throughout, and mostly real OSM ways. Otherwise the
   caller falls back to snapping the reach onto the DEM.
"""
from __future__ import annotations

import json
import time
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import requests
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra
from scipy.spatial import cKDTree
from shapely.geometry import LineString, Point

from .net import UA, write_atomic

ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]
KINDS = "river|stream|canal|creek"


# ---------------------------------------------------------------- fetch
def fetch(data: Path, rec: dict, corridor_m: float = 1500, log=print) -> bool:
    """Cache the OSM waterways around one TD's reach. True if cached."""
    p = Path(data) / "osm" / f"{rec['slug']}.json"
    if p.exists():
        return True
    coords = np.asarray(rec["coords"])
    # thin the polyline to ~1 km vertices for the query
    keep = [0]
    for i in range(1, len(coords)):
        a, b = coords[keep[-1]], coords[i]
        if np.hypot((a[0] - b[0]) * 85_000, (a[1] - b[1]) * 111_000) > 1000:
            keep.append(i)
    keep.append(len(coords) - 1)
    poly = ",".join(f"{coords[i][1]:.5f},{coords[i][0]:.5f}" for i in keep)
    q = (f'[out:json][timeout:120];way["waterway"~"^({KINDS})$"](around:{corridor_m:.0f},{poly});'
         f'out body;>;out skel qt;')
    for url in ENDPOINTS:
        try:
            r = requests.post(url, data={"data": q}, headers={"User-Agent": UA}, timeout=(10, 150))
            if r.status_code != 200:
                log(f"  osm {rec['slug']}: {url.split('/')[2]} HTTP {r.status_code}")
                continue
            js = r.json()
            if "remark" in js and "error" in js["remark"].lower():
                log(f"  osm {rec['slug']}: {js['remark'][:80]}")
                continue
            els = js.get("elements", [])
        except (requests.RequestException, ValueError) as e:
            log(f"  osm {rec['slug']}: {url.split('/')[2]} {type(e).__name__}")
            continue
        nodes = {e["id"]: (e["lon"], e["lat"]) for e in els if e["type"] == "node"}
        ways = [{"id": e["id"], "nodes": e["nodes"], "name": e.get("tags", {}).get("name"),
                 "kind": e.get("tags", {}).get("waterway")} for e in els if e["type"] == "way"]
        write_atomic(p, json.dumps({"nodes": {str(k): v for k, v in nodes.items()}, "ways": ways,
                                    "fetched": time.time()}, separators=(",", ":")))
        time.sleep(1.0)  # be polite to the public servers
        return True
    return False


def cache_path(data: Path, slug: str) -> Path:
    return Path(data) / "osm" / f"{slug}.json"


# ---------------------------------------------------------------- match
def match(osm: dict, reach_xy: np.ndarray, to_utm, *, gap_m: float = 800,
          free_m: float = 300, bridge_factor: float = 4.0) -> dict:
    """Path through the OSM waterways that follows the reach.

    reach_xy: (n, 2) UTM metres, source -> mouth.
    Returns {"ok": bool, "reason": str, "xy": (m, 2) array, "name": str|None, ...}.
    """
    ids = list(osm["nodes"].keys())
    if len(ids) < 2 or not osm["ways"]:
        return {"ok": False, "reason": "no OSM waterways near the reach"}
    index = {k: i for i, k in enumerate(ids)}
    ll = np.array([osm["nodes"][k] for k in ids])
    X, Y = to_utm.transform(ll[:, 0], ll[:, 1])
    P = np.column_stack([X, Y])
    reach = LineString(reach_xy)

    def far(i, j):  # extra cost for straying from the reach (beyond free_m)
        m = (P[i] + P[j]) / 2
        return max(0.0, reach.distance(Point(m)) - free_m)

    rows, cols, w = [], [], []
    edge_name = {}
    deg = Counter()
    for way in osm["ways"]:
        seq = [index[str(n)] for n in way["nodes"] if str(n) in index]
        for a, b in zip(seq, seq[1:]):
            L = float(np.hypot(*(P[a] - P[b])))
            c = L * (1 + far(a, b) / 100)
            rows += [a, b]; cols += [b, a]; w += [c, c]
            edge_name[(a, b)] = edge_name[(b, a)] = way["name"]
        if seq:
            deg[seq[0]] += 1; deg[seq[-1]] += 1
    # Bridge gaps: connect way ends to any node within gap_m, at a premium.
    tree = cKDTree(P)
    ends = list(deg)
    for a in ends:
        for b in tree.query_ball_point(P[a], gap_m):
            if b == a:
                continue
            L = float(np.hypot(*(P[a] - P[b])))
            if L < 1:
                continue
            c = L * bridge_factor * (1 + far(a, b) / 100)
            rows += [a, b]; cols += [b, a]; w += [c, c]
    n = len(P)
    G = coo_matrix((w, (rows, cols)), shape=(n, n)).tocsr()

    # Start/end: nodes nearest the reach's ends (within 1 km)
    d0, s0 = tree.query(reach_xy[0])
    d1, s1 = tree.query(reach_xy[-1])
    if d0 > 1000 or d1 > 1000:
        return {"ok": False, "reason": f"OSM waterways don't reach the reach ends ({d0:.0f} m / {d1:.0f} m)"}
    dist, pred = dijkstra(G, indices=s0, return_predecessors=True)
    if not np.isfinite(dist[s1]):
        return {"ok": False, "reason": "OSM waterways are not connected along the reach"}
    path = [s1]
    while path[-1] != s0:
        path.append(pred[path[-1]])
    path = path[::-1]
    xy = P[path]

    # Quality checks
    line = LineString(xy)
    seg = np.hypot(*np.diff(xy, axis=0).T)
    real = np.array([(a, b) in edge_name for a, b in zip(path, path[1:])])
    bridged = float(seg[~real].sum() / max(1.0, seg.sum()))
    ratio = line.length / reach.length
    sample = [reach.interpolate(t, normalized=True) for t in np.linspace(0, 1, 60)]
    offs = np.array([line.distance(q) for q in sample])
    stats = {"length_ratio": round(ratio, 2), "bridged_frac": round(bridged, 3),
             "median_off_m": round(float(np.median(offs))), "p95_off_m": round(float(np.percentile(offs, 95)))}
    problems = []
    if not 0.85 <= ratio <= 1.8:
        problems.append(f"length ratio {ratio:.2f}")
    if bridged > 0.15:
        problems.append(f"{bridged:.0%} bridged")
    if stats["p95_off_m"] > 700:
        problems.append(f"strays {stats['p95_off_m']} m from the reach")
    # Name: length-weighted vote over the path's real edges
    votes = defaultdict(float)
    for (a, b), L in zip(zip(path, path[1:]), seg):
        nm = edge_name.get((a, b))
        if nm:
            votes[nm] += L
    name = max(votes, key=votes.get) if votes and max(votes.values()) > 0.3 * seg.sum() else None
    return {"ok": not problems, "reason": "; ".join(problems) or "ok", "xy": xy,
            "name": name, "stats": stats}
