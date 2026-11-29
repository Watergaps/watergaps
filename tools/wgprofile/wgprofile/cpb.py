"""Circular point buffer (CPB) metrics, after Lee (2026), "Worldwide water gaps: Using
relative elevation modelling to identify transverse drainages", Progress in Physical
Geography, doi:10.1177/03091333261480927.

The published method samples a river every 10 km and summarises the terrain in
a circle (20 km across) around each point:
- REM-AE: mean elevation in the circle minus the river point's elevation;
- REM-ME: modal elevation in the circle minus the river point's elevation;
- ASP: mean slope, in percent.

A point is a TD candidate when REM-AE > 100 m, REM-ME > 50 m or ASP > 12%
(raw or moving average). Here the same metrics are computed every
``step_m`` along our snapped river line, for several radii. Each circle is
also split into its left and right halves (looking downstream), so the
"land on both sides" requirement can be applied: one high valley wall is
enough to trip the symmetric circle (the paper's "wall effect" false
positives).

The circle is sampled on a regular ``grid_m`` grid (90 m by default, the
paper's DEM resolution). Slope uses central differences over ±``slope_h_m``.
Slope depends on resolution: on 10 m data a ±45 m step reads ~6% steeper than
the published values; ±110 m matches them (checked on 23 points in California).
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class CPBParams:
    step_m: float = 1000           # one buffer centre per km of river
    radii_m: tuple = tuple(range(500, 10001, 500))   # a ladder for the radius slider: 0.5-10 km
    grid_m: float = 90             # sampling grid inside the circle
    slope_h_m: float = 110         # central-difference half-step; calibrated so ASP matches
                                   # the published values (~90 m DEM) to within ~1% slope
    mode_bin_m: float = 1.0        # bin width for the modal elevation


def _mode(z: np.ndarray, bin_m: float) -> float:
    z = z[np.isfinite(z)]
    if z.size == 0:
        return np.nan
    b = np.round(z / bin_m).astype(np.int64)
    vals, counts = np.unique(b, return_counts=True)
    return float(vals[np.argmax(counts)] * bin_m)


def _r(v, nd=0):
    return None if not np.isfinite(v) else (round(float(v), nd) if nd else int(round(float(v))))


def cpb_metrics(xy: np.ndarray, s_m: np.ndarray, bed: np.ndarray, left: np.ndarray,
                to_ll, mosaic, cp: CPBParams = CPBParams()) -> dict:
    """xy: (n,2) station UTM coords; s_m: distance along river; bed: river bed
    elevation per station; left: (n,2) unit left normals; to_ll: UTM->lon/lat
    transformer; mosaic.sample(lon, lat)."""
    station_m = float(s_m[1] - s_m[0]) if len(s_m) > 1 else cp.step_m
    every = max(1, int(round(cp.step_m / station_m)))
    idx = np.arange(0, len(s_m), every)

    R = max(cp.radii_m)
    g = np.arange(-R, R + 1e-6, cp.grid_m)
    DX, DY = np.meshgrid(g, g)
    D = np.hypot(DX, DY)
    inside = D <= R
    dx, dy, d = DX[inside], DY[inside], D[inside]
    h = cp.slope_h_m

    # Per radius: AE and ASP for the whole circle and each half; ME (a mode, not
    # additive) for the whole circle only. Size grows linearly with the number of radii.
    out = {r: {"ae": {"all": [], "l": [], "r": []}, "asp": {"all": [], "l": [], "r": []}, "me": {"all": []}}
           for r in cp.radii_m}
    for i in idx:
        x0, y0 = xy[i]
        # Local affine UTM -> lon/lat around the centre (exact to < 1 m over 10 km).
        (lo0, la0), = [to_ll.transform(x0, y0)]
        lo_e, la_e = to_ll.transform(x0 + 1000, y0)
        lo_n, la_n = to_ll.transform(x0, y0 + 1000)
        ax, ay = (lo_e - lo0) / 1000, (lo_n - lo0) / 1000
        bx, by = (la_e - la0) / 1000, (la_n - la0) / 1000

        def z_at(ox, oy):
            return mosaic.sample(lo0 + ax * ox + ay * oy, la0 + bx * ox + by * oy)

        z = z_at(dx, dy)
        gx = (z_at(dx + h, dy) - z_at(dx - h, dy)) / (2 * h)
        gy = (z_at(dx, dy + h) - z_at(dx, dy - h)) / (2 * h)
        slope = np.hypot(gx, gy) * 100.0
        side = dx * left[i, 0] + dy * left[i, 1]   # > 0: left of the river
        base = bed[i]
        for r in cp.radii_m:
            m = d <= r
            for half, hm in (("all", m), ("l", m & (side > 0)), ("r", m & (side < 0))):
                zz, ss = z[hm], slope[hm]
                with np.errstate(all="ignore"):
                    out[r]["ae"][half].append(_r(np.nanmean(zz) - base))
                    out[r]["asp"][half].append(_r(np.nanmean(ss), 1))
                    if half == "all":
                        out[r]["me"]["all"].append(_r(_mode(zz, cp.mode_bin_m) - base))
    return {
        "step_m": cp.step_m, "grid_m": cp.grid_m, "slope_h_m": cp.slope_h_m,
        "i": [int(v) for v in idx],
        "radii_m": list(cp.radii_m),
        "by_radius": {str(r): out[r] for r in cp.radii_m},
    }
