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
