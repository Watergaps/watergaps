"""Whole rivers, for the public view: every river of the TD watersheds (the dataset's
endorheic and exorheic stream layers), source to mouth.

Per river (``STREAM_INDEX_NO``; each appears twice in the layers, as identical lines):
- the river bed along its whole length: the lowest ground within ``CHANNEL_M`` of a point
  every ``station_m`` (200 m, coarser for long rivers so a river has at most
  ``MAX_STATIONS`` points), from Copernicus GLO-30: tiles on disk where we have them, the
  rest read remotely, window by window (no whole-tile downloads);
- cross-sections (+-``XS_HALF_M``) at regular intervals (at most ``MAX_XSECS`` per river);
- a summary for the river list: length, source and mouth elevations, drop, gradient,
  endorheic or not, trunk or tributary, how many TDs are on it, and the highest ground
  seen (the top of the page's sea-level slider).

Long rivers are read in pieces of ``CHUNK_M`` along the line, so no window is large.
"""
from __future__ import annotations

import json
import math
import warnings
from pathlib import Path

import numpy as np
from pyproj import Geod

from . import __version__
from .dem import Mosaic

FORMAT = 1
STATION_M = 200
MAX_STATIONS = 3000
CHANNEL_M = 90                # river bed: the lowest ground within this of the line
XS_HALF_M = 4000
XS_STEP_M = 100
MAX_XSECS = 400
CHUNK_M = 25_000
# Tiles not on disk are read remotely at about 120 m, from the files' 4x overviews: ~16x
# fewer bytes (a read fetches whole ~30 km blocks), 4-8x faster; the river bed moves
# 2-4 m (95%) against 30 m. The TDs' own areas are on disk and read at 30 m.
REMOTE_RES_DEG = 0.0011
GEOD = Geod(ellps="WGS84")
LABEL = ("Copernicus GLO-30 DSM (ESA; includes vegetation and buildings): 30 m around the TDs, "
         "about 120 m elsewhere")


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


def compute(river: dict, store) -> dict:
    """One river's profile (see the module doc)."""
    coords = np.asarray(river["coords"], float)
    length = _densify(coords, 1000)[3]
    spacing = max(STATION_M, math.ceil(length / MAX_STATIONS / 50) * 50)
    s, lon, lat, length = _densify(coords, spacing)
    n = len(s)
    # direction along the river (smoothed over ~1 km) and the left normal
    k = max(1, int(round(1000 / spacing)))
    e_, n_ = _offsets(lat, 1.0, 1.0)
    dx = np.gradient(lon) / e_
    dy = np.gradient(lat) / n_
    if k > 1:
        ker = np.ones(2 * k + 1) / (2 * k + 1)
        dx, dy = np.convolve(dx, ker, "same"), np.convolve(dy, ker, "same")
    norm = np.hypot(dx, dy)
    norm[norm == 0] = 1
    lx, ly = -dy / norm, dx / norm                          # left, in metres east / north
    # the bed: lowest of a ring of points around each station
    ang = np.linspace(0, 2 * np.pi, 12, endpoint=False)
    rr = np.array([0.0, CHANNEL_M / 2, CHANNEL_M])
    ring_e = np.concatenate([[0], (rr[1:, None] * np.cos(ang)).ravel()])
    ring_n = np.concatenate([[0], (rr[1:, None] * np.sin(ang)).ravel()])
    every = max(1, int(math.ceil(max(1000, length / MAX_XSECS) / spacing)))
    xs_idx = list(range(0, n, every))
    if xs_idx[-1] != n - 1:
        xs_idx.append(n - 1)
    offs = np.arange(XS_STEP_M, XS_HALF_M + 1, XS_STEP_M)
    bed = np.full(n, np.nan)
    xl = {i: None for i in xs_idx}
    xr = {i: None for i in xs_idx}
    per = max(1, int(CHUNK_M / spacing))
    xs_set = set(xs_idx)
    for a in range(0, n, per):
        b = min(n, a + per)
        lo_, la_ = lon[a:b], lat[a:b]
        de, dn = _offsets(la_, XS_HALF_M + 200, XS_HALF_M + 200)
        box = (float((lo_ - de).min()), float((la_ - dn).min()), float((lo_ + de).max()), float((la_ + dn).max()))
        m = Mosaic(store, *box, remote=True, remote_res_deg=REMOTE_RES_DEG)
        ce, cn = _offsets(la_[:, None], ring_e[None, :], ring_n[None, :])
        with np.errstate(all="ignore"), warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)          # all-NaN rings: no data there
            bed[a:b] = np.nanmin(m.sample(lo_[:, None] + ce, la_[:, None] + cn), axis=1)
        for i in range(a, b):
            if i not in xs_set:
                continue
            for side, store_ in ((1, xl), (-1, xr)):
                oe, on = _offsets(lat[i], side * lx[i] * offs, side * ly[i] * offs)
                store_[i] = m.sample(lon[i] + oe, lat[i] + on)
    # source to mouth: rivers run downhill (the lines are mostly drawn that way; check)
    head, tail = bed[: max(1, n // 20)], bed[-max(1, n // 20):]
    if np.isfinite(head).any() and np.isfinite(tail).any() and np.nanmedian(head) < np.nanmedian(tail):
        river = dict(river, coords=river["coords"][::-1])
        return compute(river, store)
    ints = lambda a: [None if not np.isfinite(v) else int(round(float(v))) for v in a]
    fin = bed[np.isfinite(bed)]
    # source and mouth: the first / last km that has data (a river can start or end where
    # the DEM has none: a mouth over open water, a source over a withheld tile)
    k = max(1, int(1000 / spacing))
    src = float(np.median(fin[:k])) if fin.size else None
    mouth = float(np.median(fin[-k:])) if fin.size else None
    top = float(np.nanmax(fin)) if fin.size else 0.0
    for i in xs_idx:
        for arr in (xl[i], xr[i]):
            if arr is not None and np.isfinite(arr).any():
                top = max(top, float(np.nanmax(arr)))
    m_ = river["meta"]
    tip = lambda i, side: [round(float(lon[i] + _offsets(lat[i], side * lx[i] * XS_HALF_M, 0)[0]), 5),
                           round(float(lat[i] + _offsets(lat[i], 0, side * ly[i] * XS_HALF_M)[1]), 5)]
    drop = None if src is None or mouth is None else round(src - mouth)
    return {
        "format": FORMAT, "kind": "river", "id": river["id"], "meta": m_,
        "dem": LABEL, "generator": f"wgprofile {__version__}", "station_m": spacing,
        "s_km": [round(float(v) / 1000, 2) for v in s],
        "lon": [round(float(v), 5) for v in lon], "lat": [round(float(v), 5) for v in lat],
        "bed": ints(bed),
        "xsec": {"offsets_m": [int(o) for o in offs],
                 "rows": [{"i": i, "l": ints(xl[i]), "r": ints(xr[i]), "tip_l": tip(i, 1), "tip_r": tip(i, -1)} for i in xs_idx]},
        "summary": {"len_km": round(length / 1000, 1), "src": None if src is None else round(src), "mouth": None if mouth is None else round(mouth),
                    "drop": drop, "grad": None if drop is None or length < 1 else round(drop / (length / 1000), 2),
                    "endo": bool(m_.get("ENDORHEIC")), "rank": m_.get("STREAM_RANK"), "tds": river.get("tds", 0), "top": round(top)},
    }


def list_row(prof: dict) -> dict:
    """What the river list shows for one river (list.json)."""
    m, sm = prof["meta"], prof["summary"]
    return {"id": prof["id"], "name": m.get("RIVER_NAME") or m.get("NAME") or None, "main": m.get("MAIN_RIV_NAME"),
            "basin": m.get("MAIN_BAS_NAME"), "cont": m.get("CONTINENT"),
            "lon": prof["lon"][len(prof["lon"]) // 2], "lat": prof["lat"][len(prof["lat"]) // 2], **sm}


def write(out: Path, prof: dict, slug_: str) -> None:
    from .net import write_atomic
    write_atomic(out / "rivers" / f"{slug_}.json", json.dumps(prof, separators=(",", ":")))
