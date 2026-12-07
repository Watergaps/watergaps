"""Whole rivers (rivers.py, `wgprofile rivers`), offline, on a small synthetic world:
Copernicus-like tiles of a valley that falls east, and the stream and reach layers."""
import json

import geopandas as gpd
import numpy as np
import pytest
import rasterio
from rasterio.transform import from_origin
from shapely.geometry import LineString, Point

from wgprofile import cli
from wgprofile.dem import Mosaic, TileStore
from wgprofile.fetch import LAYERS, SEGMENTS
from wgprofile.rivers import compute, load_rivers, slug

N = 300                     # pixels per 1-degree tile (12 arcsec, ~370 m): small and quick


def elevation(lon, lat):
    """A valley along lat 45.5 that falls east from 500 m (lon 6.0) to 100 m (lon 7.0),
    with walls rising 50 m within ~5 km, and east of 7.0 a closed hollow whose floor is
    30 m below sea level (like Chott Melrhir). A ridge (up to 30 m, ~3 km thick) crosses
    the valley at lon 6.575, cut by a gorge ~1.3 km wide that the river runs through: plug
    the gorge and water ponds ~40 m deep in the valley above it (the lake pass's basin)."""
    lon, lat = np.asarray(lon, float), np.asarray(lat, float)
    z = 500 - 400 * np.clip(lon - 6.0, 0, 1) + 50 * np.minimum(1, np.abs(lat - 45.5) / 0.05)
    ridge = 30 * np.clip(1 - np.abs(lon - 6.575) / 0.02, 0, 1) * (np.abs(lat - 45.5) > 0.006)
    return np.where(lon > 7.0, -30.0 + 50 * np.minimum(1, np.abs(lat - 45.5) / 0.05), z + ridge)


def tile(dirpath, la, lo):
    name = TileStore.tile_name(la, lo)
    lon, lat = np.meshgrid(lo + (np.arange(N) + 0.5) / N, la + 1 - (np.arange(N) + 0.5) / N)
    with rasterio.open(dirpath / f"{name}.tif", "w", driver="GTiff", width=N, height=N, count=1, dtype="float32",
                       crs="EPSG:4326", transform=from_origin(lo, la + 1, 1 / N, 1 / N)) as ds:
        ds.write(elevation(lon, lat).astype(np.float32), 1)
    return name


def make_world(tmp_path):
    data = tmp_path / "data"
    (data / "layers").mkdir(parents=True)
    (data / "dem").mkdir()
    names = [tile(data / "dem", la, lo) for la in (44, 45, 46) for lo in (5, 6, 7)]
    (data / "dem" / "tileList.txt").write_text("\n".join(names) + "\n")
    (data / "dem3dep").mkdir()
    (data / "dem3dep" / "tiles.txt").write_text("")         # no USGS 3DEP here: the lake pass uses Copernicus
    meta = {"CONTINENT": "EU", "MAIN_BAS_NAME": "Test basin", "STREAM_RANK": "Trunk", "GLACIAL": None, "ORD_CLAS": 1}
    exo = [
        # each river is in the layer twice, as in the dataset (one copy without a name here)
        {"STREAM_INDEX_NO": "1 - 1", "RIVER_NAME": "Down River", "ENDORHEIC": 0, **meta,
         "geometry": LineString([(6.05, 45.5), (6.5, 45.5), (6.95, 45.5)])},
        {"STREAM_INDEX_NO": "1 - 1", "RIVER_NAME": None, "ENDORHEIC": 0, **meta,
         "geometry": LineString([(6.05, 45.5), (6.5, 45.5), (6.95, 45.5)])},
        # drawn from the mouth up: the pipeline turns it round
        {"STREAM_INDEX_NO": "2 - 1", "RIVER_NAME": "Backwards", "ENDORHEIC": 0, **meta,
         "geometry": LineString([(6.9, 45.5), (6.4, 45.5)])},
        # no TD on it: not published
        {"STREAM_INDEX_NO": "4 - 1", "RIVER_NAME": "No Gap Creek", "ENDORHEIC": 0, **meta,
         "geometry": LineString([(6.1, 45.2), (6.4, 45.2)])},
    ]
    endo = [{"STREAM_INDEX_NO": "3 - 1", "RIVER_NAME": None, "MAIN_RIV_NAME": "Down River", "ENDORHEIC": 1,
             **dict(meta, STREAM_RANK="Tributary"), "geometry": LineString([(6.8, 45.5), (7.4, 45.5)])}]
    # the TDs: each a reach line along its river and a pour point at its upstream end
    tds = [("1 - 1", 3, 6.30, 6.40), ("1 - 1", 6, 6.62, 6.70), ("2 - 1", 2, 6.50, 6.60), ("3 - 1", 3, 7.00, 7.10)]
    reach = [{"TD_INDEX_NO": f"{sid} - {k} - Poss TD", "STREAM_INDEX_NO": sid, "ID_METHOD": None if sid == "3 - 1" else "REM algorithm+visual verification",   # some have none
              "geometry": LineString([(a, 45.5), (b, 45.5)])} for sid, k, a, b in tds]
    pps = [{"TD_INDEX_NO": f"{sid} - {k} - Poss TD", "STREAM_INDEX_NO": sid, "SGMT_INDEX": k, "PT_SPACING": "10 km",
            "geometry": Point(a, 45.5)} for sid, k, a, b in tds]
    write = lambda rows, key: gpd.GeoDataFrame(rows, crs="EPSG:4326").to_file(data / "layers" / LAYERS[key], driver="FlatGeobuf")
    write(exo, "exo"); write(endo, "endo"); write(reach, "reach"); write(pps, "pp")
    # segments (10 km) of Down River only: [SGMT_INDEX, elevation, relative elevation, transverse, PP]
    segs = {"1 - 1": [[k, 500 - 50 * k, 30 + k, int(k in (2, 3, 5, 6)), int(k in (2, 5))] for k in range(1, 8)]}
    (data / "layers" / SEGMENTS).write_text(json.dumps(segs))
    return data


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("rivers")
    data = make_world(tmp)
    lay = {k: data / "layers" / LAYERS[k] for k in ("exo", "endo", "reach")}
    return data, {r["id"]: r for r in load_rivers(lay)}


def test_each_river_once_with_its_attributes_and_tds(world):
    _, R = world
    assert sorted(R) == ["1 - 1", "2 - 1", "3 - 1", "4 - 1"] and R["4 - 1"]["tds"] == 0
    assert R["1 - 1"]["meta"]["RIVER_NAME"] == "Down River" and R["1 - 1"]["tds"] == 2
    assert R["3 - 1"]["meta"]["ENDORHEIC"] == 1 and R["3 - 1"]["tds"] == 1
    assert R["1 - 1"]["slug"] == slug("1 - 1") == "r_1_1"


def test_a_river_from_source_to_mouth_with_its_summary(world):
    data, R = world
    p = compute(R["1 - 1"], TileStore(data, log=lambda *a: None))
    sm = p["summary"]
    assert 68 < sm["len_km"] < 72                                 # 0.9 degree of longitude at 45.5 N
    assert abs(sm["src"] - 480) < 10 and abs(sm["mouth"] - 120) < 10 and abs(sm["drop"] - 360) < 15
    assert abs(sm["grad"] - sm["drop"] / sm["len_km"]) < 0.05
    assert sm["top"] >= sm["src"] and sm["endo"] is False and sm["tds"] == 2       # the bed's highest point
    bed = [b for b in p["bed"] if b is not None]
    assert len(bed) == len(p["lon"]) == len(p["lat"]) and bed[0] > bed[-1] and "s_km" not in p   # format 2
    assert p["station_m"] == 200 and p["format"] == 2 and "xsec" not in p      # no cross-sections
    assert all(len(str(v).split(".")[-1]) <= 4 for v in p["lon"][:50] + p["lat"][:50])    # 4 decimals (~11 m)


def test_a_line_drawn_from_the_mouth_is_turned_round_and_read_once(world, monkeypatch):
    import wgprofile.rivers as RV
    data, R = world
    reads = []
    real = RV.Mosaic
    monkeypatch.setattr(RV, "Mosaic", lambda *a, **k: reads.append(a[1:5]) or real(*a, **k))
    monkeypatch.setattr(RV, "TRACE", False)                             # the trace reads its own (tested below)
    p = compute(R["2 - 1"], TileStore(data, log=lambda *a: None))
    assert p["lon"][0] < p["lon"][-1] and p["summary"]["src"] > p["summary"]["mouth"]
    # two small probes (one per end), then the river once: 39 km in two 25 km pieces
    assert len(reads) == 2 + 2


def test_a_river_ending_inland(world):
    data, R = world
    sm = compute(R["3 - 1"], TileStore(data, log=lambda *a: None))["summary"]
    assert sm["endo"] is True and sm["rank"] == "Tributary" and -31 <= sm["mouth"] <= -25   # below sea level


def test_a_tile_not_on_disk_is_read_remotely(tmp_path):
    # the mosaic opens store.url(name) for a tile that exists but isn't downloaded (here a
    # file elsewhere standing in for the cloud copy)
    store = TileStore(tmp_path / "data", log=lambda *a: None)
    remote = tmp_path / "cloud"; remote.mkdir()
    name = tile(remote, 45, 6)
    store._existing = {name}
    store.url = lambda n: str(remote / f"{n}.tif")
    with pytest.raises(FileNotFoundError):
        Mosaic(store, 6.4, 45.4, 6.6, 45.6)
    m = Mosaic(store, 6.4, 45.4, 6.6, 45.6, remote=True)
    assert abs(float(m.sample(np.array([6.5]), np.array([45.5]))[0]) - 300) < 3
    assert m.parts[0][0].shape[1] == 60                            # 0.2 degree at the tile's 300/degree
    # remotely, at a coarser cell size (the file's overviews online): fewer cells, same ground
    m2 = Mosaic(store, 6.4, 45.4, 6.6, 45.6, remote=True, remote_res_deg=0.01)
    assert m2.parts[0][0].shape[1] == 20 and abs(float(m2.sample(np.array([6.5]), np.array([45.5]))[0]) - 300) < 6


def test_the_command_writes_the_list_and_a_rerun_redoes_nothing(tmp_path):
    data, out = make_world(tmp_path), tmp_path / "out"
    cli.keep_awake = lambda: None
    run = lambda *extra: cli.main(["--data", str(data), "--out", str(out), "rivers", "--workers", "2", *extra])
    run()
    rows = {r["id"]: r for r in json.loads((out / "rivers.json").read_text())["rivers"]}
    man = json.loads((out / "manifest.json").read_text())
    assert sorted(rows) == ["1 - 1", "2 - 1", "3 - 1"] and man["count"] == 3 and len(man["version"]) == 12
    assert rows["1 - 1"]["name"] == "Down River" and rows["3 - 1"]["main"] == "Down River" and rows["1 - 1"]["tds"] == 2
    assert sorted(f.name for f in (out / "rivers").iterdir()) == ["r_1_1.json", "r_2_1.json", "r_3_1.json"]
    td = json.loads((out / "td_rivers.json").read_text())["td"]       # the river each TD is on, for the lab
    assert sum(1 for v in td.values() if v == "1 - 1") == 2 and set(td.values()) <= set(rows)
    mtimes = {p.name: p.stat().st_mtime_ns for p in (out / "rivers").iterdir()}
    run()                                                             # nothing to redo, same version
    assert {p.name: p.stat().st_mtime_ns for p in (out / "rivers").iterdir()} == mtimes
    assert json.loads((out / "manifest.json").read_text())["version"] == man["version"]


def test_a_partial_run_keeps_the_other_rivers_listed_and_a_changed_profile_changes_the_version(tmp_path):
    data, out = make_world(tmp_path), tmp_path / "out"
    cli.keep_awake = lambda: None
    run = lambda *extra: cli.main(["--data", str(data), "--out", str(out), "rivers", "--workers", "1", *extra])
    run()
    v0 = json.loads((out / "manifest.json").read_text())["version"]
    run("--ids", "2 - 1", "--force")                                  # one river, recomputed
    rows = json.loads((out / "rivers.json").read_text())["rivers"]
    assert sorted(r["id"] for r in rows) == ["1 - 1", "2 - 1", "3 - 1"]
    assert json.loads((out / "manifest.json").read_text())["version"] == v0    # same bytes, same version
    # a change only in a profile (not in the list row: here the inputs hash it records, after a
    # code revision) still changes the version
    import wgprofile.rivers as RV
    old = RV.CODE_REV
    try:
        RV.CODE_REV = old + 100
        run("--ids", "2 - 1")
    finally:
        RV.CODE_REV = old
    assert json.loads((out / "manifest.json").read_text())["version"] != v0


def test_the_index_is_rebuilt_from_the_profiles_and_drops_rivers_gone_from_the_dataset(tmp_path):
    data, out = make_world(tmp_path), tmp_path / "out"
    cli.keep_awake = lambda: None
    run = lambda: cli.main(["--data", str(data), "--out", str(out), "rivers", "--workers", "1"])
    run()
    (out / ".index.json").unlink()                                    # e.g. after an older run
    write = lambda rows, key: gpd.GeoDataFrame(rows, crs="EPSG:4326").to_file(data / "layers" / LAYERS[key], driver="FlatGeobuf")
    write([{"STREAM_INDEX_NO": "3 - 1", "RIVER_NAME": None, "MAIN_RIV_NAME": "Down River", "ENDORHEIC": 1,
            "geometry": LineString([(6.8, 45.5), (7.4, 45.5)])}], "endo")     # unchanged
    write([{"STREAM_INDEX_NO": "1 - 1", "RIVER_NAME": "Down River", "ENDORHEIC": 0, "CONTINENT": "EU",
            "MAIN_BAS_NAME": "Test basin", "STREAM_RANK": "Trunk", "GLACIAL": None, "ORD_CLAS": 1,
            "geometry": LineString([(6.05, 45.5), (6.5, 45.5), (6.95, 45.5)])}], "exo")   # 2 - 1 is gone
    run()
    assert sorted(r["id"] for r in json.loads((out / "rivers.json").read_text())["rivers"]) == ["1 - 1", "3 - 1"]
    assert not (out / "rivers" / "r_2_1.json").exists()


def test_a_box_ending_in_the_half_pixel_past_a_degree_line_reads(tmp_path):
    # Copernicus tiles are offset half a pixel (N45 spans 45.0001-46.0001): a box whose top
    # edge is just past 46.0 names the N46 tile but doesn't reach its data. It raised
    # WindowError, every time (15 rivers failed).
    store = TileStore(tmp_path / "data", log=lambda *a: None)
    half = 0.5 / N
    names = []
    for la in (45, 46):
        name = TileStore.tile_name(la, 6)
        with rasterio.open(store.path(name), "w", driver="GTiff", width=N, height=N, count=1, dtype="float32",
                           crs="EPSG:4326", transform=from_origin(6 - half, la + 1 + half, 1 / N, 1 / N)) as ds:
            ds.write(np.full((N, N), 100, np.float32), 1)
        names.append(name)
    store._existing = set(names)
    m = Mosaic(store, 6.4, 45.5, 6.6, 46.0 + half / 2)
    assert m.sample(np.array([6.5]), np.array([45.6]))[0] == 100


def test_a_river_ending_where_there_is_no_terrain(world):
    # the last stretch runs over a tile that doesn't exist (open water): the mouth is the
    # last km with data, not a crash (7 rivers failed, among them the Kura)
    data, R = world
    rec = dict(R["1 - 1"], coords=[[6.05, 45.5], [6.95, 45.5], [8.3, 45.5]])
    sm = compute(rec, TileStore(data, log=lambda *a: None))["summary"]
    assert sm["mouth"] is not None and sm["drop"] is not None and sm["mouth"] < 0   # the hollow, before the gap


def test_a_network_error_is_tried_again_and_other_errors_are_not(tmp_path, monkeypatch):
    import rasterio.errors
    import wgprofile.rivers as RV
    monkeypatch.setattr(cli, "NET_WAITS_S", (0, 0))
    rec = tmp_path / "r.json"
    rec.write_text(json.dumps({"id": "1 - 1", "slug": "r_1_1", "hash": "h", "coords": [[6, 45], [6.1, 45]], "meta": {}}))
    calls = []

    def flaky(r, store, s3=None):
        calls.append(1)
        if len(calls) < 3:
            raise rasterio.errors.RasterioIOError("CURL error: Could not resolve host: copernicus-dem-30m.s3.amazonaws.com")
        return {"id": r["id"], "meta": {}, "lon": [6, 6.1], "lat": [45, 45],
                "summary": {"len_km": 8, "src": 1, "mouth": 0, "drop": 1, "grad": 0.1, "endo": False, "rank": None, "tds": 0, "top": 1}}
    monkeypatch.setattr(RV, "compute", flaky)
    res = cli._river_one(str(rec), str(tmp_path), str(tmp_path / "out"))
    assert res["status"] == "ok" and len(calls) == 3                  # two failures, then it worked
    calls.clear()
    monkeypatch.setattr(RV, "compute", lambda r, s, s3=None: calls.append(1) or (_ for _ in ()).throw(ValueError("a bug")))
    res = cli._river_one(str(rec), str(tmp_path), str(tmp_path / "out"))
    assert res["status"] == "error" and len(calls) == 1               # not a network error: no retry


def test_refresh_layers_downloads_them_again(tmp_path, monkeypatch):
    import wgprofile.fetch as F
    data = make_world(tmp_path)
    seen = []
    monkeypatch.setattr(F, "fetch_layers", lambda d, refresh=False, log=print: seen.append(refresh) or
                        dict({k: d / "layers" / LAYERS[k] for k in LAYERS}, segments=d / "layers" / SEGMENTS))
    cli.keep_awake = lambda: None
    for extra in ([], ["--refresh-layers"]):
        cli.main(["--data", str(data), "--out", str(tmp_path / "out"), "rivers", "--workers", "1", *extra])
    assert seen == [False, True]


def test_only_rivers_with_a_td_are_published_and_an_older_profile_without_one_is_removed(tmp_path):
    data, out = make_world(tmp_path), tmp_path / "out"
    cli.keep_awake = lambda: None
    (out / "rivers").mkdir(parents=True)
    (out / "rivers" / "r_4_1.json").write_text("{}")                  # from a run that published every river
    (out / ".index.json").write_text(json.dumps({"4 - 1": {"slug": "r_4_1", "h": "x", "sha": "y", "row": {"id": "4 - 1"}}}))
    cli.main(["--data", str(data), "--out", str(out), "rivers", "--workers", "1"])
    rows = json.loads((out / "rivers.json").read_text())["rivers"]
    assert sorted(r["id"] for r in rows) == ["1 - 1", "2 - 1", "3 - 1"] and all(r["tds"] >= 1 for r in rows)
    down = next(r for r in rows if r["id"] == "1 - 1")                     # its extent, for "in the map view"
    assert down["bb"][0] <= 6.06 and down["bb"][2] >= 6.94 and down["bb"][1] <= 45.5 <= down["bb"][3]
    assert not (out / "rivers" / "r_4_1.json").exists()


def test_each_profile_shows_its_tds_pour_points_and_relative_elevation(tmp_path):
    data, out = make_world(tmp_path), tmp_path / "out"
    cli.keep_awake = lambda: None
    cli.main(["--data", str(data), "--out", str(out), "rivers", "--workers", "1"])
    p = json.loads((out / "rivers" / "r_1_1.json").read_text())
    # the river runs 6.05 -> 6.95, traced along the valley floor: a TD at a longitude is where
    # the traced line passes it
    km_at = lambda x: float(np.interp(x, p["lon"], np.arange(len(p["lon"])) * p["station_m"] / 1000))
    r1, r2 = p["td"]["reaches"]
    assert r1["id"] == "1 - 1 - 3 - Poss TD" and r1["method"].startswith("REM")
    # the reach's ends and its pour point, placed on the river (stations every 200 m)
    assert abs(r1["from"] - km_at(6.30)) < 1.2 and abs(r1["to"] - km_at(6.40)) < 1.2
    assert r1["pp"] == r1["from"] and abs(r2["from"] - km_at(6.62)) < 1.2
    # the segments, in order from the source: relative elevation and which are transverse
    assert p["td"]["seg_km"] == 10 and p["td"]["rel"] == [31, 32, 33, 34, 35, 36, 37] and p["td"]["tr"] == [0, 1, 1, 0, 1, 1, 0]
    # Backwards: turned round, so its reach is measured from its real source; no segments
    q = json.loads((out / "rivers" / "r_2_1.json").read_text())
    assert "rel" not in q["td"] and len(q["td"]["reaches"]) == 1
    km_q = lambda x: float(np.interp(x, q["lon"], np.arange(len(q["lon"])) * q["station_m"] / 1000))
    assert abs(q["td"]["reaches"][0]["from"] - km_q(6.5)) < 1.2
    # a TD without a method: null (the layer gives NaN, which is not JSON: browsers reject the file)
    t = (out / "rivers" / "r_3_1.json").read_text()
    assert "NaN" not in t and json.loads(t)["td"]["reaches"][0]["method"] is None


def test_a_change_to_the_tds_rewrites_profiles_without_recomputing_them(tmp_path, capsys):
    data, out = make_world(tmp_path), tmp_path / "out"
    cli.keep_awake = lambda: None
    run = lambda: cli.main(["--data", str(data), "--out", str(out), "rivers", "--workers", "1"])
    run()
    v0 = json.loads((out / "manifest.json").read_text())["version"]
    capsys.readouterr()
    run()                                                              # nothing changed
    assert "0 computed" in capsys.readouterr().out and json.loads((out / "manifest.json").read_text())["version"] == v0
    segs = json.loads((data / "layers" / SEGMENTS).read_text())
    segs["1 - 1"][0][2] = 99                                           # the dataset updated
    (data / "layers" / SEGMENTS).write_text(json.dumps(segs))
    run()
    log = capsys.readouterr().out
    assert "0 computed" in log and "1 profiles updated" in log
    assert json.loads((out / "rivers" / "r_1_1.json").read_text())["td"]["rel"][0] == 99
    assert json.loads((out / "manifest.json").read_text())["version"] != v0     # the page fetches it again


def test_the_line_is_traced_along_the_valley_floor_and_the_dataset_line_mapped_onto_it(world, monkeypatch):
    # the dataset's line ~550 m up the valley's north wall (as a HydroSHEDS staircase can sit):
    # the trace brings it down to the floor (lat 45.5), so the bed reads lower
    import wgprofile.rivers as RV
    data, R = world
    store = TileStore(data, log=lambda *a: None)
    river = dict(R["1 - 1"], coords=[(6.05, 45.505), (6.5, 45.505), (6.95, 45.505)])
    p = compute(river, store)
    assert p["line"] == "traced" and p["trace"]["pieces"] >= 2 and p["dem_key"] == "cop30"
    assert np.median(np.abs(np.asarray(p["lat"]) - 45.5)) < 0.003                # on the floor, not 0.005 up the wall
    monkeypatch.setattr(RV, "TRACE", False)
    q = compute(river, store)
    assert q["line"] == "dataset" and "line_src" not in q
    bed = lambda pr: np.nanmedian(np.array([np.nan if b is None else b for b in pr["bed"]], float))
    assert bed(p) < bed(q) - 2                                                    # lower ground
    src = p["line_src"]
    assert src["step_km"] == 1 and len(src["lon"]) == len(src["s"]) >= 60
    assert all(b >= a for a, b in zip(src["s"], src["s"][1:])) and src["s"][-1] <= p["summary"]["len_km"]


def test_tds_and_segments_are_placed_by_location_on_a_traced_river():
    # a traced river 20% longer than the dataset's line: a TD and the segments given along the
    # dataset's line land where that point is on the traced one, not at the same km
    from wgprofile import tds
    lon = list(np.linspace(6.0, 6.1, 61))                     # the profile: 0 to 12 km, every 0.2 km
    prof = {"lon": lon, "lat": [45.0] * 61, "station_m": 200, "summary": {"len_km": 12.0},
            "line_src": {"step_km": 1, "lon": list(np.linspace(6.0, 6.1, 11)), "lat": [45.0] * 11,
                         "s": [round(1.2 * k, 2) for k in range(11)]}}       # dataset km k -> traced km 1.2 k
    info = {"reaches": [{"id": "T", "coords": [(6.05, 45.0), (6.07, 45.0)], "method": None}], "pp": {"T": (6.05, 45.0)},
            "seg": {"km": 5, "rel": [10, 20], "tr": [0, 1]}}
    b = tds.block(prof, info)
    assert (b["reaches"][0]["from"], b["reaches"][0]["to"], b["reaches"][0]["pp"]) == (6.0, 8.4, 6.0)
    assert b["seg_edges"] == [0.0, 6.0, 12.0]                                     # 0, 5, 10 dataset km


def test_segments_numbered_from_0_or_without_a_spacing_are_read_and_ones_that_dont_fit_left_out():
    # December 2026 data: some rivers number their segments from 0, some pour points have no
    # spacing (inferred from the length), and some segment sets cover a third of the river
    from wgprofile import tds
    from0 = tds._segments([[0, 1, 5.4, 1, 0], [1, 1, 6, 0, 1], [2, 1, None, 0, 0]])
    from1 = tds._segments([[1, 1, 5.4, 1, 0], [2, 1, 6, 0, 1], [3, 1, None, 0, 0]])
    assert from0 == from1 == {"rel": [5, 6, None], "tr": [1, 0, 0]}
    two = {"km": None, "rel": [1, 2], "tr": [0, 1]}
    assert tds._fit(two, 10.4)["km"] == 5.0                     # no spacing: 2 x 5 km fits 10.4 km
    assert tds._fit(two, 19.0)["km"] == 10.0                    # 2 x 10 km fits 19 km
    assert tds._fit(dict(two, km=5.0), 30.0) is None            # covers a third of the river: left out
    assert tds._fit(dict(two, km=10.0), 21.0)["km"] == 10.0
    assert tds._fit(dict(two, km=10.0), 10.4)["km"] == 5.0      # a spacing that doesn't fit: the one that does
    prof = {"lon": [6.0, 6.1], "lat": [45.0, 45.0], "station_m": 200, "summary": {"len_km": 30.0}}
    b = tds.block(prof, {"reaches": [], "pp": {}, "seg": dict(two, km=5.0)})
    assert b is None                                            # nothing left to show
