"""Shared helpers: synthetic terrain, so the tests need no downloads."""
import numpy as np
import pytest
from shapely import line_locate_point, distance, points
from shapely.geometry import LineString


def valley(centre: LineString, floor0: float = 100.0, fall_per_m: float = 0.002,
           wall_m: float = 60.0, width_m: float = 250.0):
    """Elevation function z(X, Y) for a valley along ``centre`` (UTM metres):
    the floor falls steadily downstream, walls rise ``wall_m`` within ~``width_m``."""
    def z(X, Y):
        X, Y = np.asarray(X, float), np.asarray(Y, float)
        p = points(X.ravel(), Y.ravel())
        s = line_locate_point(centre, p)
        d = distance(centre, p)
        out = floor0 - fall_per_m * s + wall_m * (1 - np.exp(-(d / width_m) ** 2))
        return out.reshape(X.shape)
    return z


def staircase(centre: LineString, step_m: float = 450.0, offset_m: float = 250.0) -> np.ndarray:
    """A HydroSHEDS-like copy of ``centre``: vertices every ``step_m``, pushed
    alternately ``offset_m`` to each side."""
    s = np.arange(0, centre.length + 1e-6, step_m)
    pts = np.array([centre.interpolate(v).coords[0] for v in s])
    d = np.gradient(pts, axis=0)
    n = np.column_stack([-d[:, 1], d[:, 0]]) / np.hypot(*d.T)[:, None]
    sign = np.where(np.arange(len(pts)) % 2 == 0, 1.0, -1.0)
    sign[0] = sign[-1] = 0.0
    return pts + n * (offset_m * sign)[:, None]


@pytest.fixture
def max_offset():
    def f(line_xy, centre: LineString, step_m: float = 50.0) -> float:
        line = LineString(line_xy)
        return max(centre.distance(line.interpolate(t)) for t in np.arange(0, line.length, step_m))
    return f
