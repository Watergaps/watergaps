"""Snap a generalized river line onto the real channel in the 30 m DEM.

The TD reach lines come from HydroSHEDS (15 arc-seconds, ~450 m grid). They
are staircases that cut across meanders and can sit hundreds of metres off
the channel. Profiles drawn along them climb valley walls and mis-place the
pour point.

Method (a "seam" through the valley floor):
1. Build a curvilinear grid that follows a smoothed copy of the input line:
   one row every ``step_m`` along it, columns every ``step_m`` across it,
   out to ±``half_width_m``.
2. Cost of a cell = its height above the lowest cell in its row (the valley
   floor ≈ 0), plus a small penalty for distance from the input line, so the
   path doesn't wander into a parallel valley.
3. Dynamic programming finds the cheapest path from the first row to the
   last that moves at most ``max_shift`` columns per row.
4. That path, lightly smoothed, is the refined river line.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.ndimage import gaussian_filter1d


@dataclass(frozen=True)
class RefineParams:
    step_m: float = 30
    half_width_m: float = 1200
    axis_smoothing_m: float = 600
    max_shift: int = 2          # columns per row (~63° off-axis at 1:1 spacing)
    shift_cost_m: float = 1.0   # per column moved, in metres of "height"
    offset_cost_m_per_km: float = 4.0
    out_smoothing_m: float = 45


def _resample(xy, spacing):
    seg = np.hypot(*np.diff(xy, axis=0).T)
    cum = np.concatenate([[0], np.cumsum(seg)])
    s = np.arange(0, cum[-1] + 1e-6, spacing)
    return np.column_stack([np.interp(s, cum, xy[:, 0]), np.interp(s, cum, xy[:, 1])])


def refine_line(xy: np.ndarray, sample, rp: RefineParams = RefineParams()) -> np.ndarray:
    """xy: (n, 2) UTM metres, oriented source -> mouth.
    sample(X, Y) -> elevations. Returns the refined line as (m, 2) UTM metres."""
    pts = _resample(xy, rp.step_m)
    sig = rp.axis_smoothing_m / rp.step_m
    ax = gaussian_filter1d(pts[:, 0], sig, mode="nearest")
    ay = gaussian_filter1d(pts[:, 1], sig, mode="nearest")
    tx, ty = np.gradient(ax), np.gradient(ay)
    tn = np.hypot(tx, ty)
    tn[tn == 0] = 1
    nx, ny = -ty / tn, tx / tn
    offs = np.arange(-rp.half_width_m, rp.half_width_m + 1e-6, rp.step_m)
    # Centre the grid on the input line itself (not the smoothed axis), so
    # offset 0 is always "where the dataset's line is".
    X = pts[:, 0:1] + nx[:, None] * offs
    Y = pts[:, 1:2] + ny[:, None] * offs
    z = sample(X, Y).astype(float)
    if np.isnan(z).all():
        return xy
    rowmin = np.nanmin(np.where(np.isnan(z), np.inf, z), axis=1, keepdims=True)
    rowmin[np.isinf(rowmin)] = 0
    cost = np.where(np.isnan(z), 1e6, z - rowmin)
    cost += rp.offset_cost_m_per_km * np.abs(offs)[None, :] / 1000

    # Dynamic programming, row by row
    n, m = cost.shape
    acc = cost[0].copy()
    back = np.zeros((n, m), dtype=np.int8)
    shifts = range(-rp.max_shift, rp.max_shift + 1)
    for i in range(1, n):
        best = np.full(m, np.inf)
        arg = np.zeros(m, dtype=np.int8)
        for d in shifts:
            prev = np.full(m, np.inf)
            if d >= 0:
                prev[d:] = acc[:m - d]
            else:
                prev[:d] = acc[-d:]
            cand = prev + rp.shift_cost_m * abs(d)
            better = cand < best
            best[better] = cand[better]
            arg[better] = d
        acc = best + cost[i]
        back[i] = arg
    col = np.empty(n, dtype=int)
    col[-1] = int(np.argmin(acc))
    for i in range(n - 1, 0, -1):
        col[i - 1] = col[i] - back[i, col[i]]

    path = np.column_stack([X[np.arange(n), col], Y[np.arange(n), col]])
    s = rp.out_smoothing_m / rp.step_m
    path = np.column_stack([gaussian_filter1d(path[:, 0], s, mode="nearest"),
                            gaussian_filter1d(path[:, 1], s, mode="nearest")])
    return path
