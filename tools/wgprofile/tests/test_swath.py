"""swath.py: our swath average line, for the rivers the dataset has none for."""
import numpy as np

from wgprofile import swath as SW


class Ground:
    """A stand-in for biglake.LowRes: the ground as a function of lon/lat; NaN = open sea."""

    def __init__(self, f):
        self.f = f

    def sample(self, lon, lat, n):
        return self.f(np.asarray(lon, float), np.asarray(lat, float)).astype(np.float32)


def prof(n=41, station_m=500, lon0=10.0, lat0=0.0, rel=None):
    """A river running east along lat0, n stations station_m apart."""
    lon = lon0 + np.arange(n) * station_m / 111_320
    return {"lon": lon.round(5).tolist(), "lat": [lat0] * n, "station_m": station_m, "dem_key": "cop30",
            "summary": {"len_km": (n - 1) * station_m / 1000}, "td": {"rel": rel} if rel is not None else {}}


def test_disc_fills_the_circle_evenly():
    e, n = SW.disc(20_000, 2000)
    r = np.hypot(e, n)
    assert r.max() <= 10_000
    assert abs(np.mean(r < 10_000 / np.sqrt(2)) - 0.5) < 0.01     # half the area inside r/sqrt(2)
    assert abs(e.mean()) < 100 and abs(n.mean()) < 100           # centred


def test_a_plateau_averages_to_its_height():
    z = SW.averages(Ground(lambda lo, la: np.full(lo.shape, 812.0)), [10.0, 10.5], [45.0, 45.0])
    assert np.allclose(z, 812)


def test_a_v_valley_averages_to_its_mean_slope():
    # ground rising 10 m per km either side of the river (lat 0): over a 20 km circle the mean
    # distance from the river is 4.24 km (4 r / 3 pi for a half disc), so about 42 m
    g = Ground(lambda lo, la: np.abs(la) * 110.54 * 10)
    z = SW.averages(g, [10.0], [0.0])
    assert 40 < z[0] < 45


def test_open_sea_is_left_out():
    # land (100 m) north of the river, open sea (no tile) south: the mean is the land's
    g = Ground(lambda lo, la: np.where(la >= 0, 100.0, np.nan))
    assert np.allclose(SW.averages(g, [10.0], [0.0]), 100)
    assert np.isnan(SW.averages(Ground(lambda lo, la: np.full(lo.shape, np.nan)), [10.0], [0.0])[0])


def test_the_line_every_km_to_the_river_end():
    p = prof(n=41, station_m=500)                        # 20 km
    out = SW.line(p, Ground(lambda lo, la: 300 + (lo - 10.0) * 1000))
    assert out["step_km"] == 1 and out["d_km"] == 20
    assert len(out["z"]) == 21                           # km 0, 1, ... 20
    assert out["z"][0] < out["z"][-1]                    # follows the ground along the river


def test_only_where_the_dataset_has_no_relative_elevation():
    g = Ground(lambda lo, la: np.full(lo.shape, 500.0))
    p = prof()
    assert SW.add(p, g) and p["swath"]["z"][0] == 500
    assert not SW.add(p, g)                              # up to date: nothing to do
    p["lon"][-1] += 0.01                                 # the line changed (e.g. traced): redone
    assert SW.add(p, g)
    q = prof(rel=[12, None, 30])                         # the dataset has numbers: its own stay
    assert not SW.add(q, g) and "swath" not in q
    q["swath"] = {"z": [1]}                              # one of ours from before the dataset had it
    assert SW.add(q, g) and "swath" not in q
