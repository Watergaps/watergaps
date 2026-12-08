"""Whole rivers, for the public view: the rivers of the TD watersheds (the dataset's
endorheic and exorheic stream layers) that cross at least one TD, source to mouth.

Per river (``STREAM_INDEX_NO``; each appears twice in the layers, as identical lines):
- the river's line traced along the valley floor (``trace_line``): the dataset's line is
  HydroSHEDS, a ~450 m staircase that cuts across meanders and climbs valley walls, so
  profiles drawn along it seemed to run uphill. The trace is refine.route_river (as the lake
  pass), in ``PIECE_M`` pieces, on USGS 3DEP 10 m bare earth where 3DEP covers the river,
  else Copernicus GLO-30;
- the river bed along it: the lowest ground within ``CHANNEL_M`` of a point every
  ``station_m`` (200 m, coarser for long rivers so a river has at most ``MAX_STATIONS``
  points), from the same elevation data (Copernicus tiles not on disk are read remotely,
  window by window, at about 120 m);
- where the dataset's line falls on the traced one (``line_src``: the dataset's line every
  ``step_km``, with the traced km of each point), so its TDs and segments, given along the
  dataset's line, are placed by location (tds.py);
- a summary for the river list: length, source and mouth elevations, drop, gradient,
  endorheic or not, trunk or tributary, how many TDs are on it, and the highest point of
  the bed (the top of the page's sea-level slider).

Long rivers are read in pieces of ``CHUNK_M`` along the line, so no window is large.
"""
from __future__ import annotations

import math
import warnings

import numpy as np
from pyproj import Geod

from . import __version__
from .dem import Filled, Mosaic
from .refine import RouteParams, _resample, breach_river, route_river

FORMAT = 2                    # 2: no s_km (even spacing), 4-decimal coordinates (cross-sections, dropped at CODE_REV 3)
CODE_REV = 4                  # bump when compute() changes its results: rivers are redone (part of the inputs hash)
STATION_M = 200
MAX_STATIONS = 3000
CHANNEL_M = 90                # river bed: the lowest ground within this of the line
CHUNK_M = 25_000
# Tiles not on disk are read remotely at about 120 m, from the files' 4x overviews: ~16x
# fewer bytes (a read fetches whole ~30 km blocks), 4-8x faster; the river bed moves
# 2-4 m (95%) against 30 m. The TDs' own areas are on disk and read at 30 m.
REMOTE_RES_DEG = 0.0011
GEOD = Geod(ellps="WGS84")
LABEL = ("Copernicus GLO-30 DSM (ESA; includes vegetation and buildings): 30 m around the TDs, "
         "about 120 m elsewhere")
LABEL_3DEP = "USGS 3DEP 1/3 arc-second (~10 m bare earth; gaps from Copernicus GLO-30)"
# The trace (trace_line): as the lake pass (30 m grid, 1.5 km either side of the dataset's
# line, retraced 4 km wide where it climbs a sill), a piece at a time; each piece runs on
# OVERLAP_M into the next and is cut where the next starts.
TRACE = True
BREACH = True                 # cut plugs in gorges narrower than the DEM (refine.breach_river)
ROUTE = RouteParams()
PIECE_M = 30_000
OVERLAP_M = 4_000
TRACE_PAD_M = 4_600           # the trace's elevation window around a piece (the 4 km retrace + margin)
MAX_LINE_SRC = 500            # line_src: the dataset's line every km, or coarser so at most this many points


def slug(stream_id: str) -> str:
    return "r_" + "_".join(p for p in stream_id.replace(" ", "").split("-") if p)


def _clean(v):
    if v is None:
        return None
    if isinstance(v, float) and math.isnan(v):
        return None
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.floating,)):
        return None if np.isnan(v) else float(v)
    return v


def load_rivers(layers: dict) -> list[dict]:
    """The rivers of the endorheic and exorheic stream layers (``layers``: key -> path; keys
    "endo", "exo", and "reach" for the TD count), one record per STREAM_INDEX_NO."""
    import pyogrio
    tds = {}
    if layers.get("reach"):
        r = pyogrio.read_dataframe(layers["reach"], columns=["STREAM_INDEX_NO", "TD_INDEX_NO"], read_geometry=False)
        r = r[r["TD_INDEX_NO"].notna()]
        tds = r.groupby("STREAM_INDEX_NO")["TD_INDEX_NO"].nunique().to_dict()
    out = {}
    for key in ("endo", "exo"):
        df = pyogrio.read_dataframe(layers[key])
        for _, row in df.iterrows():
            sid = row.get("STREAM_INDEX_NO")
            if not sid or row.geometry is None:
                continue
            rec = out.get(sid)
            if rec is None:
                rec = out[sid] = {"id": sid, "slug": slug(sid), "coords": [list(map(float, c[:2])) for c in row.geometry.coords],
                                  "meta": {}, "tds": int(tds.get(sid, 0))}
            for k in ("RIVER_NAME", "MAIN_RIV_NAME", "MAIN_BAS_NAME", "CONTINENT", "STREAM_RANK", "ENDORHEIC", "GLACIAL", "NAME"):
                v = _clean(row.get(k))
                if v not in (None, "") and rec["meta"].get(k) in (None, ""):
                    rec["meta"][k] = v
    return sorted(out.values(), key=lambda r: r["id"])


def _densify(coords: np.ndarray, spacing: float):
    """Points every ``spacing`` metres along a lon/lat line (geodesic), and their distances."""
    lon, lat = coords[:, 0], coords[:, 1]
    if len(lon) == 2:   # one segment: pyproj takes size-1 arrays as scalars (deprecated in NumPy)
        seg = np.array([GEOD.inv(float(lon[0]), float(lat[0]), float(lon[1]), float(lat[1]))[2]])
    else:
        _, _, seg = GEOD.inv(lon[:-1], lat[:-1], lon[1:], lat[1:])
    cum = np.concatenate([[0], np.cumsum(seg)])
    s = np.arange(0, cum[-1] + 1e-6, spacing)
    if cum[-1] - s[-1] > spacing / 4:
        s = np.append(s, cum[-1])
    return s, np.interp(s, cum, lon), np.interp(s, cum, lat), cum[-1]


def _offsets(lat, east_m, north_m):
    """Metres east / north to degrees at latitude ``lat``."""
    return east_m / (111_320 * np.cos(np.radians(lat))), north_m / 110_540


def _ring():
    """Offsets (m east, m north) of the points whose lowest is the bed at a station."""
    ang = np.linspace(0, 2 * np.pi, 12, endpoint=False)
    rr = np.array([0.0, CHANNEL_M / 2, CHANNEL_M])
    return (np.concatenate([[0], (rr[1:, None] * np.cos(ang)).ravel()]),
            np.concatenate([[0], (rr[1:, None] * np.sin(ang)).ravel()]))


def _bed_at(store, lon, lat):
    """The river bed (lowest ground within CHANNEL_M) at points lon/lat (arrays)."""
    ring_e, ring_n = _ring()
    de, dn = _offsets(lat, CHANNEL_M + 200, CHANNEL_M + 200)
    m = Mosaic(store, float((lon - de).min()), float((lat - dn).min()), float((lon + de).max()), float((lat + dn).max()),
               remote=True, remote_res_deg=REMOTE_RES_DEG)
    ce, cn = _offsets(lat[:, None], ring_e[None, :], ring_n[None, :])
    with np.errstate(all="ignore"), warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)              # all-NaN rings: no data there
        return np.nanmin(m.sample(lon[:, None] + ce, lat[:, None] + cn), axis=1)


def _epsg(lon: float, lat: float) -> int:
    return (32600 if lat >= 0 else 32700) + int((lon + 180) // 6) % 60 + 1


def _box(lon, lat, pad_m):
    lat0, lat1 = float(np.min(lat)), float(np.max(lat))
    dlat = pad_m / 110_540
    dlon = pad_m / (111_320 * max(0.05, math.cos(math.radians(max(abs(lat0), abs(lat1)) + dlat))))
    return float(np.min(lon)) - dlon, lat0 - dlat, float(np.max(lon)) + dlon, lat1 + dlat


def choose_store(lon, lat, cop, s3=None):
    """USGS 3DEP where it covers the whole river (and a margin), else Copernicus. 3DEP only
    with its tile listing on disk (dem3dep/tiles.txt, made by the lake pass): no network
    listing from a worker."""
    if s3 is not None and (s3.dir / "tiles.txt").exists():
        try:
            if s3.covers(_box(lon, lat, TRACE_PAD_M)):
                return s3
        except Exception:
            pass
    return cop


def _mosaic(store, cop, box, res_deg=None):
    """Elevation over a box from ``store`` (3DEP gaps, beyond the border, filled from Copernicus)."""
    m = Mosaic(store, *box, remote=True, remote_res_deg=res_deg)
    if store is cop:
        return m
    return Filled(m, lambda: Mosaic(cop, *box, remote=True, remote_res_deg=res_deg))


def trace_line(lon, lat, store, cop):
    """The river (lon/lat arrays, source -> mouth) traced along the valley floor, a piece at
    a time: (lon, lat, [trace info per piece])."""
    from pyproj import Transformer
    to_utm = Transformer.from_crs(4326, _epsg(float(np.mean(lon)), float(np.mean(lat))), always_xy=True)
    to_ll = Transformer.from_crs(to_utm.target_crs, 4326, always_xy=True)
    xy0 = np.column_stack([np.asarray(v, float) for v in to_utm.transform(lon, lat)])
    if len(xy0) >= 2:                                            # a point every 100 m, whatever the dataset's vertices
        end = xy0[-1]
        xy0 = _resample(xy0, 100)
        if np.hypot(*(xy0[-1] - end)) > 1:
            xy0 = np.vstack([xy0, end])
    X, Y = xy0[:, 0], xy0[:, 1]
    cum = np.concatenate([[0], np.cumsum(np.hypot(np.diff(X), np.diff(Y)))])
    ang = np.linspace(0, 2 * np.pi, 12, endpoint=False)
    rr = np.linspace(0, CHANNEL_M, 4)[1:]
    gx = np.concatenate([[0], (rr[:, None] * np.cos(ang)).ravel()])
    gy = np.concatenate([[0], (rr[:, None] * np.sin(ang)).ravel()])
    out_x, out_y, infos, start, a = [], [], [], None, 0.0
    while a < cum[-1] - 1:
        b = min(cum[-1], a + PIECE_M)
        e = min(cum[-1], b + OVERLAP_M)
        m = (cum >= a) & (cum <= e)
        xy = np.column_stack([X[m], Y[m]])
        if start is not None:
            xy = np.vstack([start, xy[1:]]) if len(xy) else start[None]
        if len(xy) < 3:                                  # a last sliver: keep the dataset's points
            keep = xy if start is None else xy[1:]
            out_x += list(keep[:, 0]); out_y += list(keep[:, 1])
            break
        lo_, la_ = to_ll.transform(xy[:, 0], xy[:, 1])
        mos = _mosaic(store, cop, _box(np.asarray(lo_), np.asarray(la_), TRACE_PAD_M))

        def sample(XX, YY, mos=mos):
            l1, l2 = to_ll.transform(np.asarray(XX, float), np.asarray(YY, float))
            return mos.sample(np.asarray(l1), np.asarray(l2))

        def ground_of(smp):
            def ground(line):
                p = _resample(np.asarray(line), STATION_M)
                with np.errstate(all="ignore"), warnings.catch_warnings():
                    warnings.simplefilter("ignore", RuntimeWarning)
                    return np.nanmin(smp(p[:, 0:1] + gx, p[:, 1:2] + gy), axis=1)
            return ground

        if BREACH:
            line, info, _, cuts = breach_river(xy, sample, ROUTE, ground_of, STATION_M)
            for c in cuts:
                cl, ca = to_ll.transform(c["xy"][:, 0], c["xy"][:, 1])
                info.setdefault("cuts", []).append({"lon": list(np.asarray(cl)), "lat": list(np.asarray(ca)),
                                                    "plug_m": c["plug_m"], "cut_m": c["cut_m"]})
        else:
            line, info = route_river(xy, sample, ROUTE, ground_of(sample))
        line = np.asarray(line, float)
        infos.append(info)
        if e > b + 1:            # cut where the next piece starts: the traced point nearest the line at b
            kb = int(np.argmin(np.abs(cum - b)))
            d = np.hypot(line[:, 0] - X[kb], line[:, 1] - Y[kb])
            t0 = int(len(line) * 0.6)                      # in the piece's last part (a river can pass near itself)
            cut = t0 + int(np.argmin(d[t0:]))
            keep, start = line[:cut + 1], line[cut]
        else:
            keep, start = line, None
        if out_x:
            keep = keep[1:]
        out_x += list(keep[:, 0]); out_y += list(keep[:, 1])
        a = b
    l1, l2 = to_ll.transform(np.asarray(out_x), np.asarray(out_y))
    return np.asarray(l1, float), np.asarray(l2, float), infos


def line_src(src: np.ndarray, lon, lat, s_km) -> dict:
    """Where the dataset's line (src: lon/lat, oriented) falls on the profile's: the dataset's
    line every step_km, and for each point the km of the nearest station (never going back
    upstream, so a meander passing near itself doesn't send a point to the wrong loop)."""
    from scipy.spatial import cKDTree
    total = _densify(src, 1000)[3] / 1000
    step = max(1.0, math.ceil(total / MAX_LINE_SRC))
    _, slon, slat, _ = _densify(src, step * 1000)
    k = 111_320 * math.cos(math.radians(float(np.mean(lat))))
    tree = cKDTree(np.column_stack([np.asarray(lon) * k, np.asarray(lat) * 110_540]))
    j = tree.query(np.column_stack([slon * k, slat * 110_540]))[1]
    s = np.maximum.accumulate(np.asarray(s_km, float)[j])
    return {"step_km": step, "lon": [round(float(v), 4) for v in slon], "lat": [round(float(v), 4) for v in slat],
            "s": [round(float(v), 2) for v in s]}


def bridge_plugs(bed, lon, lat, s, cuts) -> list:
    """Where the trace cut through a plug (a gorge narrower than the DEM's cells: refine.
    breach_river), the DEM's ground is the gorge's rim, not its floor: the bed there is
    bridged (a straight line between the floor on either side), in place. Returns the
    plugs: [[from km, to km, metres cut]]."""
    from scipy.spatial import cKDTree
    if not cuts:
        return []
    k = 111_320 * math.cos(math.radians(float(np.mean(lat))))
    st = cKDTree(np.column_stack([lon * k, lat * 110_540]))
    out = []
    for c in cuts:
        near = sorted(set(j for js in st.query_ball_point(np.column_stack([np.asarray(c["lon"]) * k, np.asarray(c["lat"]) * 110_540]), CHANNEL_M + 30) for j in js))
        if not near:
            continue
        i0, i1 = near[0], near[-1]
        a, b = max(0, i0 - 1), min(len(bed) - 1, i1 + 1)
        if np.isfinite(bed[a]) and np.isfinite(bed[b]) and b > a:
            bed[a:b + 1] = np.linspace(bed[a], min(bed[a], bed[b]), b - a + 1)
        out.append([round(float(s[i0]) / 1000, 2), round(float(s[i1]) / 1000, 2), c["cut_m"]])
    return out


def runs_backwards(coords: np.ndarray, store) -> bool:
    """Whether a line is drawn mouth first: its first few km lower than its last few (a few
    points at each end, read before the whole river is, which is then read once)."""
    s, lon, lat, length = _densify(coords, max(200.0, min(1000.0, _densify(coords, 1000)[3] / 50)))
    k = max(1, min(len(s) // 4, 10))
    head, tail = _bed_at(store, lon[:k], lat[:k]), _bed_at(store, lon[-k:], lat[-k:])
    return bool(np.isfinite(head).any() and np.isfinite(tail).any() and np.nanmedian(head) < np.nanmedian(tail))


def compute(river: dict, store, s3=None) -> dict:
    """One river's profile (see the module doc). store: Copernicus (TileStore); s3: USGS 3DEP
    (USGS3DEPStore), used where it covers the river."""
    cop = store
    coords = np.asarray(river["coords"], float)
    if runs_backwards(coords, cop):                   # source to mouth: rivers run downhill
        coords = coords[::-1]
    src_line = coords
    store = choose_store(coords[:, 0], coords[:, 1], cop, s3)
    trace, cuts = None, []
    if TRACE and len(coords) >= 2:
        tl, ta, infos = trace_line(coords[:, 0], coords[:, 1], store, cop)
        if len(tl) >= 2:
            coords = np.column_stack([tl, ta])
            trace = {"pieces": len(infos), "retraced": sum(1 for i in infos if i.get("retraced")),
                     "max_sill_m": max((i.get("sill_m", 0) for i in infos), default=0)}
            cuts = [c for i in infos for c in i.get("cuts", [])]
    length = _densify(coords, 1000)[3]
    spacing = max(STATION_M, math.ceil(length / MAX_STATIONS / 50) * 50)
    s, lon, lat, length = _densify(coords, spacing)
    n = len(s)
    # the bed: lowest of a ring of points around each station, read a chunk at a time
    ring_e, ring_n = _ring()
    bed = np.full(n, np.nan)
    per = max(1, int(CHUNK_M / spacing))
    for a in range(0, n, per):
        b = min(n, a + per)
        lo_, la_ = lon[a:b], lat[a:b]
        de, dn = _offsets(la_, CHANNEL_M + 200, CHANNEL_M + 200)
        box = (float((lo_ - de).min()), float((la_ - dn).min()), float((lo_ + de).max()), float((la_ + dn).max()))
        m = _mosaic(store, cop, box, REMOTE_RES_DEG)
        ce, cn = _offsets(la_[:, None], ring_e[None, :], ring_n[None, :])
        with np.errstate(all="ignore"), warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)          # all-NaN rings: no data there
            bed[a:b] = np.nanmin(m.sample(lo_[:, None] + ce, la_[:, None] + cn), axis=1)
    plugs = bridge_plugs(bed, lon, lat, s, cuts)
    ints = lambda a: [None if not np.isfinite(v) else int(round(float(v))) for v in a]
    fin = bed[np.isfinite(bed)]
    # source and mouth: the first / last km that has data (a river can start or end where
    # the DEM has none: a mouth over open water, a source over a withheld tile)
    k = max(1, int(1000 / spacing))
    src = float(np.median(fin[:k])) if fin.size else None
    mouth = float(np.median(fin[-k:])) if fin.size else None
    top = float(np.nanmax(fin)) if fin.size else 0.0
    m_ = river["meta"]
    drop = None if src is None or mouth is None else round(src - mouth)
    return {
        "format": FORMAT, "kind": "river", "id": river["id"], "meta": m_,
        "dem": LABEL if store is cop else LABEL_3DEP, "dem_key": store.key, "generator": f"wgprofile {__version__}",
        "line": "traced" if trace else "dataset",       # the line: traced along the valley floor, or the dataset's own
        **({"trace": trace} if trace else {}),
        "station_m": spacing,                     # stations every station_m from the source; the last at len_km
        "lon": [round(float(v), 4) for v in lon], "lat": [round(float(v), 4) for v in lat],
        "bed": ints(bed),
        **({"line_src": line_src(src_line, lon, lat, s / 1000)} if trace else {}),
        **({"plugs": plugs} if plugs else {}),
        "summary": {"len_km": round(length / 1000, 1), "src": None if src is None else round(src), "mouth": None if mouth is None else round(mouth),
                    "drop": drop, "grad": None if drop is None or length < 1 else round(drop / (length / 1000), 2),
                    "endo": bool(m_.get("ENDORHEIC")), "rank": m_.get("STREAM_RANK"), "tds": river.get("tds", 0), "top": round(top)},
    }


def list_row(prof: dict) -> dict:
    """What the river list shows for one river (list.json)."""
    m, sm = prof["meta"], prof["summary"]
    return {"id": prof["id"], "name": m.get("RIVER_NAME") or m.get("NAME") or None, "main": m.get("MAIN_RIV_NAME"),
            "basin": m.get("MAIN_BAS_NAME"), "cont": m.get("CONTINENT"),
            "lon": prof["lon"][len(prof["lon"]) // 2], "lat": prof["lat"][len(prof["lat"]) // 2],
            # its extent [west, south, east, north] (0.01°), so the list can tell which rivers cross the map view
            "bb": [round(min(prof["lon"]) - 0.005, 2), round(min(prof["lat"]) - 0.005, 2),
                   round(max(prof["lon"]) + 0.005, 2), round(max(prof["lat"]) + 0.005, 2)], **sm}
