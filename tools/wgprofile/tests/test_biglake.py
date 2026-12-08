"""Pass 3 (biglake.py): spill level and lake on a grown window, on synthetic terrain."""
import numpy as np

from wgprofile.biglake import BigParams, _outlet, _sea, top_outlets

RES = 100.0


def basin(saddle_m=None, open_west=False):
    """A 200x200 plateau (100 m) with a basin floor at 10 m (rows 20-80, cols 10-90)
    drained east by a 1-cell channel at 5 m along row 50 to the grid edge.
    saddle_m: a notch in the basin's north rim at that height, leading to a sea in rows 0-5."""
    Z = np.full((200, 200), 100.0, np.float32)
    Z[20:81, 0 if open_west else 10:91] = 10
    Z[50, 90:] = 5
    if saddle_m is not None:
        Z[0:6, :] = -1000                     # the sea
        Z[6:19, 50] = 0.0 + saddle_m - 10     # a valley from the sea up to the notch
        Z[19, 50] = saddle_m                  # the notch in the rim
    row = np.full(200, 50)
    col = np.arange(200)
    return Z, row, col


def run(Z, row, col, k=100, r_m=500, hi0=None):
    """hi0: the finer pass's spill level (None = no way around within its window)."""
    bp = BigParams(sea_km2=5)                 # the test sea is 12 km²
    return _outlet(Z, _sea(Z, RES, bp), row, col, k, r_m, RES, float(Z[50, k]), hi0, bp)


def test_escape_over_a_saddle_to_the_sea():
    Z, row, col = basin(saddle_m=40)
    o = run(Z, row, col)
    assert abs(o["level"] - 40) <= 1.0          # the lake overflows at the notch
    assert not o["edge"]
    assert 45 < o["area"] < 55                  # the basin floor (61 x 81 cells of 1 ha)
    assert o["vol"] > 0


def test_no_low_way_out_fills_to_the_plateau():
    Z, row, col = basin()
    o = run(Z, row, col)
    assert abs(o["level"] - 100) <= 1.0         # only over the plateau itself
    assert not o["edge"]                        # the lake just below that is the basin


def test_lake_past_the_grid_edge_is_flagged():
    Z, row, col = basin(open_west=True)
    assert run(Z, row, col)["edge"]             # the caller grows the window


def test_top_outlets_ranks_like_the_page():
    NO = 9999
    spill = {"no_escape": NO, "depth": {"500": [0, 30, 30, 5, 60, 60, 0, 25]},
             "lake_km2": {"500": [0, 10, 20, 1, 50, 40, 0, 2]}}
    # stretches: [1,2] -> best lake at 2 (30 x 20); [4,5] -> 4 (60 x 50); 7 fails lake >= 3
    assert top_outlets(spill, 500) == [4, 2]


def test_never_above_the_finer_pass():
    # The finer pass found a way around at 25 m (a path this coarse grid can't see):
    # the true spill level is at most that.
    Z, row, col = basin(saddle_m=40)
    o = run(Z, row, col, hi0=25.0)
    assert o["level"] == 25.0 and o["capped"]
    assert not o["edge"]


def test_a_lower_way_out_far_away_wins():
    Z, row, col = basin(saddle_m=40)
    o = run(Z, row, col, hi0=80.0)            # the finer window only saw a way out at 80 m
    assert abs(o["level"] - 40) <= 1.0 and not o["capped"]


def test_escape_into_a_lowland_next_door():
    # No sea: a notch at 40 m in the basin's north rim leads down to a lowland at
    # -50 m (well below the river below the plug, at 5 m) that drains elsewhere.
    # Water that gets there is no longer held: the lake spills at the notch, not at
    # the plateau.
    Z, row, col = basin()
    Z[0:6, :] = -50                           # the lowland
    Z[6:19, 50] = 30                          # a valley down from the notch
    Z[19, 50] = 40                            # the notch
    bp = BigParams(sea_km2=1e9)               # too small to be sea: only the new rule applies
    o = _outlet(Z, _sea(Z, RES, bp), row, col, 100, 500, RES, float(Z[50, 100]), None, bp)
    assert abs(o["level"] - 40) <= 1.0
    assert not o["edge"] and 45 < o["area"] < 55
    # without the rule (no ground counts as low) the lake would fill to the plateau
    o = _outlet(Z, _sea(Z, RES, bp), row, col, 100, 500, RES, float(Z[50, 100]), None, BigParams(sea_km2=1e9, low_escape_m=1e9))
    assert abs(o["level"] - 100) <= 1.0


def test_closed_hollow_is_not_an_escape():
    # A pit far below the river below the plug, inside the basin, is closed: water
    # fills it as part of the lake, which still fills to the plateau.
    Z, row, col = basin()
    Z[30:33, 30:33] = -80
    assert abs(run(Z, row, col)["level"] - 100) <= 1.0


def test_a_plug_the_water_gets_straight_around_is_marked():
    # A plug on a sill in a side channel (Amguema km 34): the river goes round the
    # sill, so at the level of the channel just downstream the water is already round.
    # _measure says so ("around"), and the pass then drops the candidate.
    from wgprofile.biglake import _measure
    Z = np.full((200, 200), 100.0, np.float32)
    Z[20:81, :] = 10                           # a floor 6 km wide
    Z[49:52, 96:115] = 30                      # a narrow sill under the plug and just downstream
    row, col = np.full(200, 50), np.arange(200)
    prof = {"spill": {"i": [100], "depth": {"500": [5]}, "no_escape": 9999}, "bed": [10.0] * 200}
    geo = {"res_m": RES}
    o = _measure(prof, Z, _sea(Z, RES, BigParams()), row, col, geo, 0, 500, BigParams())
    assert o == {"around": True}


def test_the_pass_drops_a_candidate_the_water_gets_around(monkeypatch):
    # big_lakes end to end with the grid work stubbed: an outlet marked "around" by
    # _grow is no longer a candidate, and nothing expects it to have a measured lake.
    from wgprofile import biglake
    s = {"i": [10, 20], "radii_m": [1000], "auto_plug_m": 1000, "no_escape": 9999, "win_m": 60000,
         "depth": {"1000": [25, 30]}, "lake_km2": {"1000": [3000.0, 50.0]}, "edge": {"1000": [1, 0]},
         "grid": {"epsg": 32601}}
    prof = {"spill": s, "bed": [65.0] * 30}
    calls = []
    monkeypatch.setattr(biglake, "needs_big", lambda p, bp=None: [0] if not calls else [])
    monkeypatch.setattr(biglake, "LowRes", lambda *a, **k: None)
    monkeypatch.setattr(biglake, "_grow", lambda *a: calls.append(1) or {0: {"around": True, "win_m": 90e3, "res_m": 90.0}})
    assert biglake.big_lakes(prof, "x", None, None) is None
    assert s["depth"]["1000"][0] == 0 and s["lake_km2"]["1000"][0] == 0 and s["edge"]["1000"][0] == 0
    assert s["big"]["around"] == [0] and s["big"]["outlets"] == []
