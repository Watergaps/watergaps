"""Stage 2: one river line per TD, clipped to a window around the pour point.

The TD reach in the dataset is the whole stream the TD sits on (sometimes
thousands of km), with the pour point and the 5/10 km checkpoints on it. We
orient the line source -> mouth, then keep ``up_km`` upstream and
``down_km`` downstream of the pour point.
"""
from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pyogrio
from pyproj import Transformer
from shapely.geometry import LineString, Point
from shapely.ops import substring, transform as shp_transform

from .fetch import layer_path


@dataclass
class Window:
    up_km: float = 60.0
    down_km: float = 40.0
    min_km: float = 8.0  # skip if the clipped line is shorter than this


def slug(td_id: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", td_id.lower()).strip("_")


def utm_epsg(lon: float, lat: float) -> int:
    zone = int((lon + 180) // 6) % 60 + 1
    return (32600 if lat >= 0 else 32700) + zone


def _clean(v):
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return None
    return v.item() if hasattr(v, "item") else v


def build_lines(data: Path, bbox: tuple[float, float, float, float] | None,
                win: Window = Window(), log=print) -> list[dict]:
    """Return one record per pour point in ``bbox`` (all if None)."""
    pp = pyogrio.read_dataframe(layer_path(data, "pp"), bbox=bbox)
    if pp.empty:
        return []
    ids = set(pp.TD_INDEX_NO)
    # Reaches and checkpoints are joined by TD id. Read them with a bbox that
    # is generous enough to include the whole reach of every selected TD.
    reach = _read_for_ids(layer_path(data, "reach"), ids)
    reach = reach.drop_duplicates("TD_INDEX_NO").set_index("TD_INDEX_NO")
    import pandas as pd
    cps = pd.concat([_read_for_ids(layer_path(data, k), ids) for k in ("up", "down")] + [pp])
    cps_by_td = dict(tuple(cps.groupby("TD_INDEX_NO")))

    out = []
    for _, row in pp.iterrows():
        td = row.TD_INDEX_NO
        rec = {"id": td, "slug": slug(td)}
        if td not in reach.index:
            out.append({**rec, "status": "skip", "reason": "no TD reach line"})
            continue
        line_ll: LineString = reach.loc[td].geometry
        epsg = utm_epsg(row.geometry.x, row.geometry.y)
        fwd = Transformer.from_crs(4326, epsg, always_xy=True)
        back = Transformer.from_crs(epsg, 4326, always_xy=True)
        line = shp_transform(fwd.transform, line_ll)
        pp_xy = Point(fwd.transform(row.geometry.x, row.geometry.y))
        s_pp = line.project(pp_xy)

        mine = cps_by_td.get(td, cps.iloc[0:0])
        checkpoints = []
        for _, c in mine.iterrows():
            cxy = Point(fwd.transform(c.geometry.x, c.geometry.y))
            checkpoints.append({
                "rel": _clean(c.PP_RELAT) or "PP",
                "sgmt": _clean(c.SGMT_INDEX),
                "elev": None if _clean(c.ELEVATION) is None else round(float(c.ELEVATION), 1),
                "dem": _clean(c.DEM),
                "lon": round(c.geometry.x, 6), "lat": round(c.geometry.y, 6),
                "dbi": _clean(c.DATABASE_INDEX_NO),
                "s": line.project(cxy),
                "off": cxy.distance(line),
            })
        # Orientation: checkpoints are numbered source -> mouth (SGMT_INDEX).
        flip = _needs_flip(checkpoints)
        if flip is None:
            out.append({**rec, "status": "skip", "reason": "cannot orient reach (no checkpoints)"})
            continue
        if flip:
            line = LineString(list(line.coords)[::-1])
            s_pp = line.length - s_pp
            for c in checkpoints:
                c["s"] = line.length - c["s"]
        a = max(0.0, s_pp - win.up_km * 1000)
        b = min(line.length, s_pp + win.down_km * 1000)
        if b - a < win.min_km * 1000:
            out.append({**rec, "status": "skip", "reason": f"reach only {(b - a) / 1000:.1f} km"})
            continue
        clip = substring(line, a, b)
        clip_ll = shp_transform(back.transform, clip)
        for c in checkpoints:
            c["s_km"] = round((c.pop("s") - a) / 1000, 2)
            c["off_m"] = round(c.pop("off"))
        checkpoints = [c for c in checkpoints if 0 <= c["s_km"] <= (b - a) / 1000]
        checkpoints.sort(key=lambda c: c["s_km"])
        r = reach.loc[td]
        out.append({
            **rec, "status": "ok", "epsg": epsg,
            "coords": [[round(x, 6), round(y, 6)] for x, y in clip_ll.coords],
            "pp": {"lon": round(row.geometry.x, 6), "lat": round(row.geometry.y, 6),
                   "s_km": round((s_pp - a) / 1000, 2),
                   "elev": None if _clean(row.ELEVATION) is None else round(float(row.ELEVATION), 1),
                   "dem": _clean(row.DEM)},
            "clipped": {"up": a > 0, "down": b < line.length,
                        "reach_km": round(line.length / 1000, 1)},
            "checkpoints": checkpoints,
            "meta": {k: _clean(r.get(k)) for k in (
                "RIVER_NAME", "MAIN_RIV_NAME", "MAIN_BAS_NAME", "CONTINENT", "STREAM_RANK",
                "ID_METHOD", "PT_SPACING", "ENDORHEIC", "GLACIAL", "DAM_NAME")},
        })
    return out


def _needs_flip(cps: list[dict]) -> bool | None:
    """True if SGMT_INDEX decreases along the line direction."""
    pairs = [(c["s"], c["sgmt"]) for c in cps if c["sgmt"] is not None]
    if len(pairs) < 2:
        return None
    s, g = np.array(pairs, dtype=float).T
    if np.ptp(s) == 0 or np.ptp(g) == 0:
        return None
    return bool(np.corrcoef(s, g)[0, 1] < 0)


def _read_for_ids(path, ids: set):
    """Rows whose TD_INDEX_NO is in ``ids``. A SQL filter for small sets,
    else read everything and filter here (GDAL rejects huge IN clauses)."""
    if len(ids) <= 200:
        return pyogrio.read_dataframe(path, where=_in_clause("TD_INDEX_NO", ids))
    df = pyogrio.read_dataframe(path)
    return df[df.TD_INDEX_NO.isin(ids)]


def _in_clause(col: str, values) -> str:
    vals = ",".join("'" + str(v).replace("'", "''") + "'" for v in values)
    return f'"{col}" IN ({vals})'


def bounds_with_buffer(coords: list, buf_m: float) -> tuple[float, float, float, float]:
    a = np.asarray(coords)
    lat_mid = float(a[:, 1].mean())
    dlat = buf_m / 111_320
    dlon = buf_m / (111_320 * max(0.1, math.cos(math.radians(lat_mid))))
    return (float(a[:, 0].min() - dlon), float(a[:, 1].min() - dlat),
            float(a[:, 0].max() + dlon), float(a[:, 1].max() + dlat))


def write_line(data: Path, rec: dict) -> Path:
    from .net import write_atomic
    p = Path(data) / "lines" / f"{rec['slug']}.json"
    write_atomic(p, json.dumps(rec, sort_keys=True))
    return p
