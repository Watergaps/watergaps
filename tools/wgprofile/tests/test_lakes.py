"""lakes.json: lake volume behind a plug (and when it leaks), and the quality flags."""
import numpy as np
from pyproj import Transformer

from wgprofile.lakes import _held, _volume_km3, summarize
from wgprofile.spill import SpillParams, terrain_png
from test_biglake import basin

RES = 100.0


def test_a_lake_that_holds_is_measured_just_below_the_spill_level():
    Z, row, col = basin()                       # floor at 10 m, plateau at 100 m, 61 x 81 ha
    level, lk, leaked = _held(Z, row, col, 100, 500, RES, 50.0)
    assert not leaked and level == 49.5                     # the first of 0.5, 1, 2 m below that holds
    assert abs(_volume_km3(Z, lk, level, RES) - 61 * 81 * 1e4 * 39.5 / 1e9) < 0.15


def test_when_water_gets_around_the_plug_the_highest_level_that_holds():
    Z, row, col = basin(saddle_m=40)            # a notch at 40 m leads to a sea north of the basin
    Z[0:6, :] = 0                               # ... and round to the river below the plug
    Z[0:51, 150] = 0
    level, lk, leaked = _held(Z, row, col, 100, 500, RES, 60.0)
    assert leaked and 39 <= level <= 40.01      # 58-59.5 m all go over the notch: held at it


def _profile(tmp_path, depths, areas, edge=0, big=None):
    """A minimal profile over basin() terrain, with given spill depths and lake areas."""
    Z, row, col = basin()
    (tmp_path / "terrain").mkdir(exist_ok=True)
    (tmp_path / "terrain" / "t.png").write_bytes(terrain_png(Z))
    epsg, x0, y1 = 32631, 500000.0, 5000000.0
    lon, lat = Transformer.from_crs(epsg, 4326, always_xy=True).transform(x0 + col * RES, y1 - row * RES)
    n = len(depths)
    s = {"i": list(range(90, 90 + n)), "radii_m": [500], "auto_plug_m": 500, "no_escape": 9999,
         "depth": {"500": depths}, "lake_km2": {"500": areas}, "edge": {"500": [edge] * n},
         "grid": {"file": "terrain/t.png", "x0": x0, "y1": y1, "res_m": RES, "epsg": epsg, "w": 200, "h": 200,
                  "z_offset": SpillParams().z_offset}}
    if big:
        s["big"] = {"outlets": big}
    return {"s_km": [c * 0.1 for c in range(200)], "bed": [10.0] * 200, "lon": list(lon), "lat": list(lat),
            "spill": s}


def test_flags(tmp_path):
    # one qualifying stretch (index 5 .. 7), best lake at index 6
    depths = [0, 0, 0, 0, 0, 40, 60, 50, 0, 0]
    areas = [0, 0, 0, 0, 0, 30, 49, 40, 0, 0]
    res = summarize(_profile(tmp_path, depths, areas), tmp_path)
    top = res["c"][0]
    # the held lake on the drawn grid: the basin floor (61 x 81 ha), not the search's 49 km2
    # (depth: to the deepest drawn point, the 5 m channel just upstream of the plug)
    assert top["d"] == 64 and top["a"] == 49.41 and top["v"] is not None and "e" not in top["f"]
    # shallow (< 15 m): only the published pour point's lake can be (candidates need >= 20 m)
    prof = _profile(tmp_path, [0, 0, 12, 0, 0, 40, 60, 50, 0, 0], [0, 0, 2, 0, 0, 30, 49, 40, 0, 0])
    prof["pp"] = {"s_km": prof["s_km"][92]}
    res = summarize(prof, tmp_path)
    assert res["p"]["d"] == 12 and "s" in res["p"]["f"] and "s" not in res["c"][0]["f"]
    # reaches the edge of the search window: 'e'
    res = summarize(_profile(tmp_path, depths, areas, edge=1), tmp_path)
    assert "e" in res["c"][0]["f"]
    # a pass-3 outlet on a coarse grid: 'c'; an unbounded one: no volume
    # its volume is measured like every other lake's: at the page's level (2 m below the
    # spill level) on the grid the page draws it on, not pass 3's own (at the spill level)
    big = [{"k": 6, "r": 500, "depth": 60, "lake_km2": 49, "vol_km3": 2.0, "res_m": 240, "status": "bounded"}]
    prof = _profile(tmp_path, depths, areas, big=big)
    prof["spill"]["big"]["grid"] = prof["spill"]["grid"]
    top = summarize(prof, tmp_path)["c"][0]
    Z, row, col = basin()
    level, lk, _ = _held(Z, row, col, 96, 500, RES, 10 + 60)
    assert "c" in top["f"] and top["v"] == round(_volume_km3(Z, lk, level, RES), 3) and top["v"] != 2.0
    assert top["a"] == round(lk.sum() * RES * RES / 1e6, 2) and top["d"] == round(level - Z[lk].min())   # one level
    big[0]["status"] = "unbounded"
    top = summarize(_profile(tmp_path, depths, areas, big=big), tmp_path)["c"][0]
    assert top["v"] is None and "e" in top["f"]


def test_terrain_gap_flag_near_withheld_terrain():
    from wgprofile.dem import touches_withheld
    from wgprofile.lakes import _withheld
    assert touches_withheld(44.5, 40.2, 44.6, 40.3)          # Yerevan
    assert not touches_withheld(41.0, 41.5, 41.5, 42.0)      # Batumi, Georgia
    # a 60 km grid centred in north-east Turkey reaches Armenia; one in central Turkey doesn't
    from pyproj import Transformer
    to_utm = Transformer.from_crs(4326, 32638, always_xy=True)
    for (lon, lat), expect in (((43.3, 40.5), True), ((35.0, 39.0), False)):
        x, y = to_utm.transform(lon, lat) if lon > 42 else Transformer.from_crs(4326, 32636, always_xy=True).transform(lon, lat)
        g = {"epsg": 32638 if lon > 42 else 32636, "x0": x - 30000, "y1": y + 30000, "w": 1000, "h": 1000, "res_m": 60}
        assert _withheld(g) is expect


def test_a_gap_in_the_bed_is_interpolated():
    from wgprofile.profile import bed_at
    prof = {"bed": [100, None, None, 94, None]}
    assert [bed_at(prof, i) for i in range(5)] == [100, 98, 96, 94, 94]
    assert bed_at({"bed": [None, None]}, 0) is None


def test_3dep_gaps_are_filled_from_copernicus_but_not_its_sea():
    import numpy as np
    from rasterio.transform import from_origin
    from wgprofile.dem import Mosaic

    def mosaic(arr, fill=None):
        m = object.__new__(Mosaic)
        m.parts, m.fill = [(np.asarray(arr, np.float32), from_origin(0, 1, 0.5, 0.5))], fill
        return m
    nan = np.nan
    cop = mosaic([[500, 0], [480, 470]])                  # Copernicus: sea (0 m) at the top right
    dep = mosaic([[nan, nan], [450, 440]], fill=cop)      # 3DEP: no data in the top row
    lon, lat = np.array([0.25, 0.75, 0.25, 0.75]), np.array([0.75, 0.75, 0.25, 0.25])
    z = dep.sample(lon, lat)
    assert z[0] == 500 and np.isnan(z[1]) and z[2] == 450 and z[3] == 440
