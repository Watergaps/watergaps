"""route_line / route_river (refine.py): the river line traced along the valley floor
(the lake pass, lakewin.compute). Synthetic valleys, no downloads."""
import numpy as np
from shapely.geometry import LineString

import pytest
from shapely import distance, line_locate_point, points

from wgprofile.refine import _resample as _rs, route_line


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


def _resample(xy, spacing):
    return None, _rs(xy, spacing)


def test_follows_a_straight_valley(max_offset):
    centre = LineString([(0, 0), (15000, 0)])
    out = route_line(staircase(centre), valley(centre))
    assert LineString(out).is_simple
    assert max_offset(out, centre) < 100


def test_hairpin_does_not_loop(max_offset):
    # A tight U-turn: the two legs are 1 km apart, closer than the search band.
    # The old row-by-row snap folded back on itself at turns like this.
    arc = [(8000 + 500 * np.sin(a), 500 - 500 * np.cos(a)) for a in np.linspace(0, np.pi, 25)]
    centre = LineString([(0, 0)] + arc + [(0, 1000)])
    out = route_line(staircase(centre), valley(centre))
    assert LineString(out).is_simple
    assert max_offset(out, centre) < 150


def test_stays_out_of_a_lower_valley_next_door(max_offset):
    # A parallel valley 1.1 km away whose floor is 30 m lower, behind a ridge.
    # The old snap picked the lowest ground across the band and jumped into it.
    ours = LineString([(0, 0), (15000, 0)])
    other = LineString([(0, 1100), (15000, 1100)])
    za, zb = valley(ours), valley(other, floor0=70.0)
    z = lambda X, Y: np.minimum(za(X, Y), zb(X, Y))
    line = staircase(ours)
    line[5:15, 1] += 400          # the dataset's line drifts toward the other valley
    out = route_line(line, z)
    assert max_offset(out, ours) < 150


def test_steep_reach_keeps_to_the_channel(max_offset):
    # 8% fall: the river 450 m ahead is 36 m lower than the channel here, so a
    # "lowest ground nearby" floor alone would make the channel look high.
    arc = [(5000 + 1500 * np.sin(a), 1500 - 1500 * np.cos(a)) for a in np.linspace(0, np.pi / 2, 20)]
    centre = LineString([(0, 0)] + arc + [(6500, 6000)])
    out = route_line(staircase(centre), valley(centre, floor0=900.0, fall_per_m=0.08))
    assert max_offset(out, centre) < 150


def test_no_data_returns_the_input():
    centre = LineString([(0, 0), (5000, 0)])
    xy = staircase(centre)
    out = route_line(xy, lambda X, Y: np.full(np.shape(X), np.nan))
    assert np.array_equal(out, xy)


def test_a_sill_on_the_trace_sends_it_round_the_real_meander(max_offset):
    # The river loops 3 km north (beyond the 1.5 km search band); the dataset's line cuts
    # straight across it, along a side channel over a 30 m sill. The first trace takes
    # the side channel; the sill sends it round the loop on the wider retrace.
    from wgprofile.refine import route_river, sill
    loop = [(7000 + 3000 * (1 - np.cos(a)), 3000 * np.sin(a) * 1.0) for a in np.linspace(0, np.pi, 30)]
    real = LineString([(0, 0), (6000, 0)] + [(x, y) for x, y in loop] + [(14000, 0), (20000, 0)])
    zr = valley(real)
    z_in, z_out = float(zr(6000, 0)), float(zr(14000, 0))
    side = LineString([(6000, 0), (14000, 0)])
    zs0 = valley(side, floor0=z_in, fall_per_m=(z_in - z_out) / 8000)

    def zs(X, Y):
        X = np.asarray(X, float)
        return zs0(X, Y) + 30 * np.exp(-((X - 10000) / 1500) ** 2)
    z = lambda X, Y: np.minimum(zr(X, Y), zs(X, Y))
    line = staircase(LineString([(0, 0), (20000, 0)]))

    def ground(l):
        _, xy = _resample(np.asarray(l), 200)
        return z(xy[:, 0], xy[:, 1])
    first = route_line(line, z)
    assert sill(ground(first))[0] > 20                 # the side channel's sill
    out, info = route_river(line, z, __import__("wgprofile.refine").refine.RouteParams(), ground)
    assert info.get("retraced") and info["sill_m"] < 5
    assert max_offset(out, real) < 200


def test_a_trace_without_a_sill_is_not_retraced():
    from wgprofile.refine import RouteParams, route_river
    centre = LineString([(0, 0), (15000, 0)])
    z = valley(centre)

    def ground(l):
        _, xy = _resample(np.asarray(l), 200)
        return z(xy[:, 0], xy[:, 1])
    out, info = route_river(staircase(centre), z, RouteParams(), ground)
    assert "retraced" not in info and info["sill_m"] < 1


@pytest.mark.parametrize("thick, cut", [(300, True), (3000, False)])
def test_a_wall_across_the_valley_is_cut_when_it_is_thin(thick, cut):
    # A gorge narrower than the DEM's cells reads as a wall across the valley: 60 m high
    # here, with the valley lower beyond it and no way round. A thin wall is cut (the
    # gorge) and the trace runs straight through; a wall kilometres thick is not.
    from wgprofile.refine import RouteParams, breach_river, sill
    centre = LineString([(0, 0), (15000, 0)])
    zv = valley(centre)

    def z(X, Y):
        X = np.asarray(X, float)
        return zv(X, Y) + 60 * (np.abs(X - 8000) < thick / 2)

    def ground_of(smp):
        def ground(l):
            _, xy = _resample(np.asarray(l), 200)
            return smp(xy[:, 0], xy[:, 1])
        return ground
    line, info, _, cuts = breach_river(staircase(centre), z, RouteParams(), ground_of, 200)
    assert bool(cuts) == cut
    if cut:
        assert sill(ground_of(_)(line))[0] < 10 and 200 <= cuts[0]["plug_m"] <= 600 and cuts[0]["cut_m"] > 50
    else:
        assert info["breach"][-1]["skip"].startswith("plug")
