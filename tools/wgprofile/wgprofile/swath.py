"""The swath average elevation, computed by us, for the rivers the dataset has none for.

Lee (2026) gives, per 10 km segment of a river, its relative elevation: the average ground
height in a circle around the segment's point (20 km across), minus the river's height there.
It covers only streams with at least 20 segments (about 200 km and longer), so about 2,280 of
the published rivers have no swath line. For those we compute the average ground ourselves, by
the same method:

- the ground: Copernicus GLO-30 averaged down to ``LOWRES_N`` cells per 1-degree tile (about
  900 m; ``biglake.LowRes``, cached under dem_lowres/). An average over a 20 km circle needs
  nothing finer, and the cells are true means (average resampling), not samples.
- the circle: ``PATTERN_N`` points spread evenly over a disc ``D_KM`` across around each point
  of the river, every ``STEP_KM`` along it; their mean is the swath average there.
- the sea: where the circle reaches open sea (no Copernicus tile) it is left out of the mean
  (``SEA``), so the line is the average of the ground. Coastal water inside a tile is in the
  tile (Copernicus gives it a height near 0).

Checked against the dataset on every segment it has numbers for (138,713 on 2,912 rivers): our
average at each segment's point differs from the dataset's (its segment height plus its relative
elevation) by 2.0 m in the median, 5.5 m at the 90th percentile, 13 m at the 99th; correlation
0.99996. The few over 100 m (0.08%) are in the steepest high mountains. A 40 km or a 10 km
circle is off by 16-19 m in the median, so "20 km" is the diameter.

What we store is the average ground itself (m above sea level), not relative to the bed: the
page draws it as it is, and the "above the river" figure is the line minus the page's bed.
The dataset's own numbers stay where it has them (tds.py); ours are only added where it has
none (``add``).
"""
from __future__ import annotations

import math

import numpy as np

from .rivers import _offsets

D_KM = 20.0          # the circle's diameter (the dataset's, for 10 km segments)
STEP_KM = 1.0        # one value every km along the river
PATTERN_N = 256      # points per circle
LOWRES_N = 120       # cells per 1-degree tile of the averaged Copernicus (~900 m)
SEA = None           # open sea (no tile): left out of the mean (a height: counted as that)
CHUNK = 400          # river points per read


def disc(d_m: float, n: int = PATTERN_N):
    """Offsets (m east, m north) of n points spread evenly over a disc d_m across (a
    sunflower pattern: equal area per point, no rings or gaps)."""
    k = np.arange(n) + 0.5
    r = (d_m / 2) * np.sqrt(k / n)
    a = k * math.pi * (3 - math.sqrt(5))
    return r * np.cos(a), r * np.sin(a)


def averages(low, lon, lat, d_km: float = D_KM, sea=SEA) -> np.ndarray:
    """The mean ground in a circle d_km across around each (lon, lat); NaN where nothing is
    known (all sea, with sea=None)."""
    lon, lat = np.asarray(lon, float), np.asarray(lat, float)
    de, dn = disc(d_km * 1000)
    out = np.full(len(lon), np.nan)
    for a in range(0, len(lon), CHUNK):
        b = min(len(lon), a + CHUNK)
        ox, oy = _offsets(lat[a:b, None], de[None, :], dn[None, :])
        px = lon[a:b, None] + ox
        px = (px + 180) % 360 - 180                      # across the 180° meridian
        z = low.sample(px, lat[a:b, None] + oy, LOWRES_N).astype(float)
        if sea is not None:
            z = np.where(np.isnan(z), sea, z)
        with np.errstate(all="ignore"):
            cnt = np.isfinite(z).sum(1)
            out[a:b] = np.where(cnt > 0, np.nansum(z, 1) / np.maximum(cnt, 1), np.nan)
    return out


def line(prof: dict, low, d_km: float = D_KM, step_km: float = STEP_KM) -> dict:
    """The swath block for a profile: {"step_km", "d_km", "z": [m or None, every step_km from
    the source, the last at the river's end]}."""
    lon, lat = np.asarray(prof["lon"], float), np.asarray(prof["lat"], float)
    s = np.arange(len(lon)) * prof["station_m"] / 1000.0
    s[-1] = prof["summary"]["len_km"]                  # the last station is at the river's end
    at = np.append(np.arange(0, s[-1], step_km), s[-1])
    z = averages(low, np.interp(at, s, lon), np.interp(at, s, lat), d_km)
    return {"step_km": step_km, "d_km": d_km,
            "z": [None if not np.isfinite(v) else int(round(float(v))) for v in z]}


PARAMS = f"{D_KM}|{STEP_KM}|{PATTERN_N}|{LOWRES_N}|{SEA}"


def add(prof: dict, low, params: str = PARAMS) -> bool:
    """Our swath line on a profile the dataset gives no relative elevation for (and none on
    one it does: its own numbers stay). Recomputed when the line or the method changed.
    Returns whether the profile changed."""
    td = prof.get("td") or {}
    if any(v is not None for v in td.get("rel") or []):
        if "swath" in prof:
            del prof["swath"]
            return True
        return False
    key = f"{params}|{prof.get('dem_key')}|{len(prof['lon'])}|{prof['lon'][0]}|{prof['lat'][0]}|{prof['lon'][-1]}|{prof['lat'][-1]}"
    if (prof.get("swath") or {}).get("key") == key:
        return False
    prof["swath"] = {**line(prof, low), "key": key}
    return True
