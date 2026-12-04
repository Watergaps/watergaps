"""The flood test: spill depth behind a plug in the river."""
import numpy as np

from wgprofile.spill import NO_ESCAPE, SpillParams, spill_series

SP = SpillParams(radii_m=(500,), win_m=6000, res_m=60)
STATION = 200


def terrain():
    """River flowing east along y = 0 over 30 km in a 3 km-wide flat floodplain.
    A 400 m ridge crosses the valley at 14-16 km, cut by a 300 m-wide gorge."""
    x = np.arange(0, 30000, SP.res_m)
    y = np.arange(9000, -9000, -SP.res_m)            # rows north -> south
    X, Y = np.meshgrid(x, y)
    floor = 200 - 0.002 * X
    Z = floor + np.where(np.abs(Y) < 1500, 0, 0.05 * (np.abs(Y) - 1500))
    ridge = (X >= 14000) & (X <= 16000) & (np.abs(Y) > 150)
    Z = np.where(ridge, np.maximum(Z, 400), Z).astype(np.float32)
    s = np.arange(0, 30000, STATION)
    col = np.round(s / SP.res_m).astype(int)
    row = np.full(len(s), int(round(9000 / SP.res_m)))
    bed = 200 - 0.002 * s
    return Z, row, col, bed, s


def depth_at(res, s, km):
    k = int(np.argmin(np.abs(np.asarray(res["i"]) * STATION - km * 1000)))
    return res["depth"]["500"][k], res["lake_km2"]["500"][k]


def test_gorge_is_deep_and_open_valley_is_shallow():
    Z, row, col, bed, s = terrain()
    res = spill_series(Z, row, col, bed, STATION, SP)
    gorge, lake = depth_at(res, s, 15)
    assert gorge != NO_ESCAPE and gorge > 150      # must rise to the ridge (~370 m above the bed)
    assert lake > 1                                # and backs up a lake
    open_valley, _ = depth_at(res, s, 6)
    assert open_valley < 10                        # water walks around the plug


def test_slot_canyon_water_must_top_the_walls():
    Z, row, col, bed, s = terrain()
    Z = Z.copy()
    Z[np.abs(np.arange(Z.shape[0]) - row[0]) > 3, :] = 5000   # walls everywhere but the canyon
    res = spill_series(Z, row, col, bed, STATION, SP)
    d, _ = depth_at(res, s, 6)
    assert 4500 < d < NO_ESCAPE


def test_seeds_sit_outside_the_plug_in_a_tight_meander():
    from wgprofile.spill import seed_stations
    # Stations every 200 m around a hairpin of radius 300 m: 800 m upstream along
    # the river is still within 500 m of the plug centre.
    t = np.arange(0, np.pi, 200 / 300)
    xy = np.concatenate([np.column_stack([-np.arange(3000, 0, -200), np.zeros(15)]),
                         np.column_stack([300 * np.sin(t), 300 - 300 * np.cos(t)]),
                         np.column_stack([-np.arange(0, 3000, 200), np.full(15, 600.0)])])
    row, col = np.round(xy[:, 1] / SP.res_m).astype(int), np.round(xy[:, 0] / SP.res_m).astype(int)
    k = 15 + len(t) // 2                       # plug at the tip of the bend
    ku, kd = seed_stations(row, col, k, 500, SP)
    need = (500 + SP.seed_gap_m) / SP.res_m - 0.5
    for s in (ku, kd):
        assert np.hypot(row[s] - row[k], col[s] - col[k]) >= need
    assert k - ku > 4 and kd - k > 4            # further along the river than on a straight reach


def test_seeds_on_a_straight_reach_are_plug_plus_gap_away():
    from wgprofile.spill import seed_stations
    row = np.zeros(40, int); col = np.round(np.arange(40) * STATION / SP.res_m).astype(int)
    ku, kd = seed_stations(row, col, 20, 500, SP)
    assert (20 - ku, kd - 20) == (4, 4)


def test_lake_touching_the_window_edge_asks_for_the_wide_pass():
    from dataclasses import replace
    from wgprofile.spill import needs_wide
    Z, row, col, bed, s = terrain()
    res = spill_series(Z, row, col, bed, STATION, SP)   # 6 km window: the lake behind the gorge fills the floodplain past it
    k_gorge = int(np.argmin(np.abs(np.asarray(res["i"]) * STATION - 15000)))
    k_open = int(np.argmin(np.abs(np.asarray(res["i"]) * STATION - 6000)))
    assert res["edge"]["500"][k_gorge] == 1
    assert res["edge"]["500"][k_open] == 0
    assert needs_wide(res, sp=SP) and needs_wide(res, 500, SP)
    assert not needs_wide(res, 1000, SP)   # no lakes measured at that size
    # already at the wide window: no further pass
    assert not needs_wide({**res, "win_m": SP.wide_win_m}, sp=SP)
    # an edge-touching lake that barely ponds doesn't count
    shallow = {**res, "depth": {"500": [5 if d is not None else None for d in res["depth"]["500"]]}}
    assert not needs_wide(shallow, sp=SP)


def test_small_lake_stays_inside_the_window():
    Z, row, col, bed, s = terrain()
    big = SpillParams(radii_m=(500,), win_m=30000, res_m=60)
    res = spill_series(Z, row, col, bed, STATION, big)
    k = int(np.argmin(np.abs(np.asarray(res["i"]) * STATION - 6000)))
    assert res["edge"]["500"][k] == 0


def test_water_that_reaches_the_sea_runs_off():
    # A low saddle (30 m above the floor) leads from the lake behind the gorge to the sea
    # (no elevation, as build_grid marks it) to the north: the water spills there, long
    # before it tops the ridge. Without the sea the gorge holds ~370 m.
    Z, row, col, bed, s = terrain()
    Z = Z.copy()
    r0 = row[0]
    Z[: r0 - 80, :] = -SP.z_offset                           # the sea, 4.8 km north (inside the 6 km search)
    xs = slice(int(10000 / SP.res_m), int(10000 / SP.res_m) + 3)
    Z[r0 - 80: r0 - 20, xs] = 200 - 0.002 * 10000 + 30      # the saddle's floor, north of the valley
    res = spill_series(Z, row, col, bed, STATION, SP)
    gorge, _ = depth_at(res, s, 15)
    assert 25 <= gorge <= 45
