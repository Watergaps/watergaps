"""The TDs on each river, for its profile: where each TD reach and its pour point are (km from
the source), and the relative elevation of the river's segments.

Sources (the site's published data, fetched by fetch.py):
- ``TD reach.fgb``: one line per TD. Its ends, placed on the river (the nearest station),
  give the reach's km range.
- ``pour points into the td.fgb``: one point per TD (its pour point, PP), placed the same way.
- ``stream_profiles.json``: per river, its segments in order from the source, each
  ``[SGMT_INDEX, elevation, relative elevation, transverse (0/1), pour point (0/1)]``.
  Segment k spans ((k-1) * spacing, k * spacing) km from the source, its point in the middle
  (checked against the pour points: within 0.1 km). Relative elevation (Lee 2026) is the
  average ground height in a circle around the segment's point (20 km across at 10 km
  spacing, 10 km at 5 km) minus the river's height there: how high the land around stands
  above the river. Not every river has segments.
  Since December 2026 some rivers number their segments from 0 (read the same way, from the
  first), and some pour points give no spacing or one that doesn't fit the segments (then 5 or
  10 km, whichever fits the river's length). Segments that don't cover the river either way
  (their count times the spacing under 0.7 or over 1.3 of the dataset line's length) are left
  out: they can't be placed.
  The segments' own elevation is not kept: it is HydroSHEDS (~450 m cells), too coarse for a
  river bed; the page adds the relative elevation to the profile's bed instead.

None of this needs the terrain: ``annotate`` adds it to a profile already computed, so a
change here never recomputes a river (cli.cmd_rivers runs it over every profile).
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np


def _spacing_km(v) -> float | None:
    """'10 km' -> 10.0."""
    try:
        return float(str(v).split()[0])
    except (ValueError, IndexError):
        return None


def _segments(pts: list) -> dict:
    """One river's segments from stream_profiles.json, numbered from 0 or from 1: {"rel": [m or
    None per segment], "tr": [0/1 per segment]}, in order from the source."""
    base = 0 if min(int(q[0]) for q in pts) == 0 else 1
    n = max(int(q[0]) for q in pts) - base + 1
    rel, tr = [None] * n, [0] * n
    for q in pts:
        k = int(q[0]) - base
        if 0 <= k < n:
            rel[k] = None if q[2] is None or not math.isfinite(float(q[2])) else int(round(float(q[2])))
            tr[k] = 1 if int(q[3]) == 1 else 0
    return {"rel": rel, "tr": tr}


def load(reach: Path, pps: Path, segments: Path | None) -> dict:
    """Everything known about the TDs, by river (STREAM_INDEX_NO):
    {"reaches": [{"id", "coords", "method"}], "pp": {td id: (lon, lat)}, "seg": {"km", "rel", "tr"}}."""
    import geopandas as gpd
    out: dict = {}
    r = gpd.read_file(reach, columns=["STREAM_INDEX_NO", "TD_INDEX_NO", "ID_METHOD"])
    for sid, td, method, geom in zip(r["STREAM_INDEX_NO"], r["TD_INDEX_NO"], r["ID_METHOD"], r.geometry):
        if geom is None or geom.is_empty:
            continue
        line = geom if geom.geom_type == "LineString" else max(geom.geoms, key=lambda g: g.length)
        out.setdefault(sid, {}).setdefault("reaches", []).append(
            {"id": td, "coords": [tuple(c[:2]) for c in line.coords], "method": method if isinstance(method, str) and method else None})
    p = gpd.read_file(pps, columns=["STREAM_INDEX_NO", "TD_INDEX_NO", "PT_SPACING"])
    for sid, td, sp, geom in zip(p["STREAM_INDEX_NO"], p["TD_INDEX_NO"], p["PT_SPACING"], p.geometry):
        if geom is not None and not geom.is_empty:
            out.setdefault(sid, {}).setdefault("pp", {})[td] = (geom.x, geom.y)
            if out[sid].get("spacing") is None:          # the first pour point with a spacing
                out[sid]["spacing"] = _spacing_km(sp)
    if segments is not None and Path(segments).exists():
        for sid, pts in json.loads(Path(segments).read_text()).items():
            if not pts or sid not in out:
                continue
            out[sid]["seg"] = dict(_segments(pts), km=out[sid].get("spacing"))   # km None: block() infers it
    return out


def _stations_km(prof: dict) -> np.ndarray:
    n = len(prof["lon"])
    if "s_km" in prof:
        return np.asarray(prof["s_km"], float)
    s = np.arange(n) * prof["station_m"] / 1000.0
    s[-1] = prof["summary"]["len_km"]
    return np.minimum(s, prof["summary"]["len_km"])


def block(prof: dict, info: dict | None) -> dict | None:
    """The profile's "td" block (None: no TD known on this river):
    {"reaches": [{"id", "from", "to", "pp", "method"}] (km from the source, sorted),
     "seg_km": spacing, "rel": [m per segment], "tr": [0/1 per segment]} (the last three
    only for rivers with segments), and on a traced river "seg_edges": the km of each
    segment's ends on it.

    The TDs and segments are given along the dataset's line. On a river whose profile follows
    a line traced along the valley floor (rivers.trace_line), they are placed through its
    line_src (the dataset's line, and where each of its points falls on the traced one): a
    traced river is longer or shorter than the dataset's, so a segment's km on the dataset's
    line is not its km on the traced one."""
    if not info:
        return None
    lon, lat = np.asarray(prof["lon"], float), np.asarray(prof["lat"], float)
    s = _stations_km(prof)
    coslat = np.cos(np.radians(np.nanmean(lat))) if lat.size else 1.0

    src = prof.get("line_src")
    if src:
        slon, slat, ss = (np.asarray(src[k], float) for k in ("lon", "lat", "s"))

        def at(x, y):
            return round(float(ss[np.argmin(((slon - x) * coslat) ** 2 + (slat - y) ** 2)]), 1)
    else:
        def at(x, y):
            return round(float(s[np.argmin(((lon - x) * coslat) ** 2 + (lat - y) ** 2)]), 1)

    reaches = []
    for r in info.get("reaches", []):
        a, b = at(*r["coords"][0]), at(*r["coords"][-1])
        pp = info.get("pp", {}).get(r["id"])
        reaches.append({"id": r["id"], "from": min(a, b), "to": max(a, b),
                        "pp": at(*pp) if pp else None, "method": r["method"]})
    for td, pp in info.get("pp", {}).items():                 # a pour point without a reach line
        if not any(r["id"] == td for r in reaches):
            k = at(*pp)
            reaches.append({"id": td, "from": k, "to": k, "pp": k, "method": None})
    out: dict = {"reaches": sorted(reaches, key=lambda r: (r["from"], r["id"]))}
    seg = _fit(info.get("seg"), float(src["s"][-1]) if src else float(s[-1]))
    if seg:
        out.update({"seg_km": seg["km"], "rel": seg["rel"], "tr": seg["tr"]})
        if src:                    # each segment's ends, from the dataset's km to the traced one
            skm = np.arange(len(ss)) * float(src["step_km"])
            edges = np.interp(np.arange(len(seg["rel"]) + 1) * float(seg["km"]), skm, ss)
            out["seg_edges"] = [round(float(min(v, s[-1])), 2) for v in edges]
    return out if out["reaches"] or seg else None


COVER = (0.7, 1.3)   # segments x spacing, as a share of the river's length on the dataset's line


def _fit(seg: dict | None, length_km: float) -> dict | None:
    """The segments with their spacing: the pour points' (seg["km"]) if the segments then cover
    the river (see COVER), else 5 or 10 km, whichever covers it best; None when neither does
    (the segments can't be placed)."""
    if not seg or not seg.get("rel") or not length_km:
        return None
    n = len(seg["rel"])
    fits = lambda c: COVER[0] <= n * c / length_km <= COVER[1]
    for km in ([seg["km"]] if seg.get("km") else []) + sorted((5.0, 10.0), key=lambda c: abs(length_km / n - c)):
        if fits(km):
            return dict(seg, km=km)
    return None


def annotate(prof: dict, info: dict | None) -> bool:
    """Set prof["td"]; whether it changed."""
    b = block(prof, info)
    if prof.get("td") == b:
        return False
    if b is None:
        prof.pop("td", None)
    else:
        prof["td"] = b
    return True
