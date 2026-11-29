"""route_line: the river line traced along the valley floor."""
import numpy as np
from shapely.geometry import LineString

from wgprofile.refine import route_line

from conftest import staircase, valley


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
