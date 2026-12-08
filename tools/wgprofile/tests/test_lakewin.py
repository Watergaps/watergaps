"""The lake pass (lakewin.py, `wgprofile rivers --lakes`) on the synthetic world of
test_rivers.py: a valley with a ridge cut by a gorge at lon 6.575."""
import json

import pytest

from wgprofile import cli, lakewin
from wgprofile.spill import SpillParams
from test_rivers import make_world

# a small, coarse flood test: the world's tiles are ~370 m anyway, and the suite stays fast
SMALL = SpillParams(radii_m=(500, 1000), res_m=150, win_m=12000, wide_win_m=20000)


@pytest.fixture(scope="module")
def run(tmp_path_factory):
    """`wgprofile rivers --lakes` once on the world; (data, rivers out, lakes out)."""
    tmp = tmp_path_factory.mktemp("lakes")
    data = make_world(tmp)
    mp = pytest.MonkeyPatch()
    mp.setattr(lakewin, "SP", SMALL)
    mp.setattr(cli, "keep_awake", lambda: None)
    out, lout = tmp / "out", tmp / "out_lakes"
    cli.main(["--data", str(data), "--out", str(out), "rivers", "--workers", "2", "--lakes", "--lakes-out", str(lout)])
    yield data, out, lout, mp
    mp.undo()


def test_a_window_per_td_from_its_river_line():
    s = [0.0, 1.0, 2.0, 3.0]
    river = {"id": "9 - 1", "station_m": 1000, "lon": [6.0, 6.0128, 6.0256, 6.0384], "lat": [45.5] * 4,
             "summary": {"len_km": 3.0},
             "td": {"reaches": [{"id": "9 - 1 - 2 - Poss TD", "from": 1.0, "to": 2.0, "pp": 1.0, "method": None}]}}
    assert lakewin.windows(river) == []                               # under MIN_KM: skipped
    n = 200
    river.update(lon=[6.0 + 0.0128 * k for k in range(n)], lat=[45.5] * n, summary={"len_km": n - 1.0},
                 td={"reaches": [{"id": "9 - 1 - 2 - Poss TD", "from": 100.0, "to": 110.0, "pp": 100.0, "method": "x"},
                                 {"id": "9 - 1 - 3 - Poss TD", "from": 190.0, "to": 199.0, "pp": 195.0, "method": None}]})
    w1, w2 = lakewin.windows(river)
    # the reach (km 100-110, pour point at its top) and 10 km beyond each end
    assert w1["slug"] == "9_1_2_poss_td" and w1["clipped"] == {"up": 10.0, "down": 20.0, "reach_km": 30.0}
    assert w1["s_km"][0] == 0 and abs(w1["s_km"][1] - 0.2) < 1e-9 and w1["pp_km"] == 10.0
    assert w1["river_i"][0] == 90 and w1["river_i"][-1] == 120      # stations 1 km apart on the river
    assert w2["clipped"]["down"] == 4.0                                # cut at the mouth
    assert w1["hash"] != w2["hash"] and lakewin.windows(river)[0]["hash"] == w1["hash"]


def test_the_pass_writes_profiles_terrain_manifest_and_lakes(run):
    data, out, lout, _ = run
    man = json.loads((lout / "manifest.json").read_text())
    assert man["kind"] == "lakes" and sorted(man["profiles"]) == [
        "1 - 1 - 3 - Poss TD", "1 - 1 - 6 - Poss TD", "2 - 1 - 2 - Poss TD", "3 - 1 - 3 - Poss TD"]
    for e in man["profiles"].values():
        assert (lout / "profiles" / f"{e['f']}.json").exists() and (lout / "terrain" / f"{e['f']}.png").exists()
    lakes = json.loads((lout / "lakes.json").read_text())["lakes"]
    assert "1 - 1 - 6 - Poss TD" in lakes


def test_the_gorge_holds_a_lake_and_is_found_near_the_pour_point(run):
    _, out, lout, _ = run
    river = json.loads((out / "rivers" / "r_1_1.json").read_text())
    p = json.loads((lout / "profiles" / "1_1_6_poss_td.json").read_text())
    assert p["kind"] == "lake" and p["river"] == "1 - 1" and len(p["river_i"]) == len(p["lon"]) == len(p["bed"])
    assert p["dem_key"] == "cop30" and p["s_km"][0] == 0 and p["pp"]["s_km"] == p["clipped"]["up"]
    # traced along the valley floor: on the river (the world's valley follows its line), no sill
    assert p["line"] == lakewin.LINE and p["trace"]["res_m"] == 30 and p["trace"]["sill_m"] < 10
    assert p["pp"]["snap_m"] < 300 and p["river_i"] == sorted(p["river_i"])
    rs = lakewin.river_km(river)
    assert abs(rs[p["river_i"][p["pp"]["i"]]] - rs[p["river_i"][0]] - p["pp"]["s_km"]) < 1.5
    sp = p["spill"]
    r = str(sp["auto_plug_m"])
    # the best basin outlet (spill x area), where the river leaves the gorge's lake
    from wgprofile.biglake import BigParams, _stretches
    runs = _stretches(sp, int(r), BigParams())
    assert runs, "no basin outlet found"
    k = runs[0][2]
    lon = p["lon"][sp["i"][k]]
    assert 6.54 < lon < 6.60                                          # at the gorge (6.575)
    assert 25 <= sp["depth"][r][k] <= 50 and sp["lake_km2"][r][k] >= 3
    # placed on the river: the lake profile's points are the river's own line
    i = p["river_i"][sp["i"][k]]
    assert abs(river["lon"][i] - lon) < 0.003


def test_a_rerun_skips_up_to_date_tds_and_drops_gone_ones(run, capsys):
    data, out, lout, _ = run
    f = lout / "profiles" / "1_1_6_poss_td.json"
    before = f.stat().st_mtime_ns
    (lout / "profiles" / "gone_td.json").write_text("{}")
    idx = json.loads((lout / ".index.json").read_text())
    idx["gone TD"] = {"f": "gone_td", "h": "x", "sha": "y"}
    (lout / ".index.json").write_text(json.dumps(idx))
    cli.main(["--data", str(data), "--out", str(out), "rivers", "--workers", "1", "--lakes", "--lakes-out", str(lout)])
    assert "0 to compute (4 up to date)" in capsys.readouterr().out
    assert f.stat().st_mtime_ns == before and not (lout / "profiles" / "gone_td.json").exists()
    assert "gone TD" not in json.loads((lout / "manifest.json").read_text())["profiles"]


def test_without_the_flag_no_lake_pass(tmp_path, monkeypatch):
    data = make_world(tmp_path)
    monkeypatch.setattr(cli, "keep_awake", lambda: None)
    monkeypatch.setattr(cli, "_lakes_stage", lambda *a: pytest.fail("the lake pass ran"))
    cli.main(["--data", str(data), "--out", str(tmp_path / "out"), "rivers", "--workers", "1", "--ids", "2 - 1"])
    assert not (tmp_path / "out_lakes").exists()


def _window(run, td="1 - 1 - 6 - Poss TD"):
    _, out, _, _ = run
    return next(w for w in lakewin.windows(json.loads((out / "rivers" / "r_1_1.json").read_text())) if w["id"] == td)


def test_one_td_in_process_with_3dep_where_it_covers(run, monkeypatch):
    """The same pass in this process (the run's workers are separate processes): Copernicus
    here; with a 3DEP store that covers the area, 3DEP, its gaps filled from Copernicus."""
    from wgprofile.dem import TileStore, USGS3DEPStore
    data, _, _, _ = run
    win = _window(run)
    cop = TileStore(data, log=lambda *a: None)
    prof, png, big = lakewin.run(win, {"cop30": cop, "3dep": USGS3DEPStore(data, log=lambda *a: None)}, data)
    assert prof["dem_key"] == "cop30" and png[:4] == b"\x89PNG" and big is None
    assert prof["spill"]["auto_plug_m"] in SMALL.radii_m and len(prof["xsec"]["rows"]) >= len(prof["lon"]) // 5

    class Dep(USGS3DEPStore):           # "3DEP" that is the world's Copernicus tiles under 3DEP's names
        def tile_name(self, la, lo):
            return TileStore.tile_name(la, lo)

        def path(self, name):
            return cop.path(name)

        def covers(self, bounds):
            return True
    dep = Dep(data, log=lambda *a: None)
    (dep.dir / "tiles.txt").write_text("\n".join(cop.existing()))
    dep._existing = cop.existing()
    try:
        p3, _ = lakewin.compute(win, {"cop30": cop, "3dep": dep})
    finally:
        (dep.dir / "tiles.txt").write_text("")         # the world has no 3DEP again
    assert p3["dem_key"] == "3dep" and p3["dem_fill"] == "cop30" and p3["bed"] == prof["bed"]


def test_the_large_lake_pass_grows_the_window_until_the_lake_closes(run, monkeypatch):
    """biglake.big_lakes on the gorge's lake, on a coarse version of the world's terrain."""
    import numpy as np
    from wgprofile import biglake
    from wgprofile.dem import TileStore
    from test_rivers import elevation
    data, _, lout, _ = run
    prof = json.loads((lout / "profiles" / "1_1_6_poss_td.json").read_text())
    s = prof["spill"]
    r = str(s["auto_plug_m"])
    k = biglake._stretches(s, int(r))[0][2]
    s["win_m"] = 60000                                   # as if after the wider pass ...
    s["edge"][r][k] = 1                                  # ... and the lake still reached its edge

    class Low:
        def __init__(self, *a, **kw):
            pass

        def sample(self, lon, lat, n):
            return elevation(lon, lat).astype(np.float32)
    monkeypatch.setattr(biglake, "LowRes", Low)
    bp = biglake.BigParams(halves_m=(15e3, 30e3), max_cells=300, min_res_m=150)
    png = biglake.big_lakes(prof, "t", data, TileStore(data, log=lambda *a: None), log=lambda *a: None, bp=bp)
    assert png is not None and png[:4] == b"\x89PNG"
    o = next(o for o in s["big"]["outlets"] if o["k"] == k)
    assert o["status"] == "bounded" and o["lake_km2"] > 3 and 20 <= o["depth"] <= 60
    assert s["big"]["grid"]["file"] == "terrain/t_big.png" and s["big"]["fine"]["r"] == int(r)
