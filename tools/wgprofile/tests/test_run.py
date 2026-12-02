"""End to end, offline: `wgprofile run` on a small synthetic world (layers + DEM tiles
written here), then a second run. Covers stage_lines, the three compute passes, state
files, the manifest, rivers.json, lakes.json and the link previews together."""
import json

import geopandas as gpd
import numpy as np
import pytest
import rasterio
from rasterio.transform import from_origin
from shapely.geometry import LineString, Point

from wgprofile import cli
from wgprofile.fetch import LAYERS
from wgprofile.lines import slug

N = 600                          # pixels per 1-degree tile (6 arcsec): small and quick
LAT = 45.5                       # the gorge river runs east along this latitude


def elevation(lon, lat):
    """A plain at 240 m with one ring of hills (500 m) around a small basin (floor 300 m)
    centred at (6.30, LAT). The river rises in the basin and runs east in a narrow trench
    falling from 300 to 240 m, cutting the ring in a gorge: plugging the gorge holds a
    lake that fills the basin up to the ring, well inside the flood test's window. A
    second river, on the plain at lat 45.2, has no gap at all."""
    lon, lat = np.asarray(lon, float), np.asarray(lat, float)
    d = np.hypot((lon - 6.30) / 1.42, lat - LAT)          # ~km-ish distance in degrees of latitude
    z = np.full(lon.shape, 240.0) + 5 * np.abs(lat - 45.2)
    z[d < 0.09] = 500.0                                   # the ring of hills
    z[d < 0.05] = 300.0                                   # the basin floor
    trench = (np.abs(lat - LAT) < 0.004) & (lon > 6.26) & (lon < 6.50)
    z[trench] = 300.0 - 60.0 * np.clip((lon[trench] - 6.26) / 0.24, 0, 1) - 3
    return z


def make_world(tmp_path):
    data = tmp_path / "data"
    (data / "layers").mkdir(parents=True)
    (data / "dem").mkdir()
    names = []
    for la in (44, 45, 46):
        for lo in (5, 6, 7):
            name = f"Copernicus_DSM_COG_10_N{la:02d}_00_E{lo:03d}_00_DEM"
            names.append(name)
            lon, lat = np.meshgrid(lo + (np.arange(N) + 0.5) / N, la + 1 - (np.arange(N) + 0.5) / N)
            with rasterio.open(data / "dem" / f"{name}.tif", "w", driver="GTiff", width=N, height=N, count=1,
                               dtype="float32", crs="EPSG:4326", transform=from_origin(lo, la + 1, 1 / N, 1 / N)) as ds:
                ds.write(elevation(lon, lat).astype(np.float32), 1)
    (data / "dem" / "tileList.txt").write_text("\n".join(names) + "\n")

    meta = {"CONTINENT": "EU", "MAIN_BAS_NAME": "Test basin", "STREAM_RANK": "Trunk", "ID_METHOD": None,
            "PT_SPACING": "10 km", "ENDORHEIC": 0, "GLACIAL": None, "DAM_NAME": None}
    rivers = {  # id: (reach line or None, checkpoint lons or None)
        "1 - 1 - 1 - Poss TD": (LineString([(6.27, LAT), (6.48, LAT)]), [6.30, 6.40, 6.46]),
        "2 - 1 - 1 - Poss TD": (LineString([(6.60, 45.2), (6.75, 45.2)]), [6.62, 6.67, 6.73]),
        "3 - 1 - 1 - Poss TD": (None, [6.4, 6.5, 6.6]),                                    # no reach line
        "4 - 1 - 1 - Poss TD": (LineString([(6.60, 45.8), (6.75, 45.8)]), None),           # cannot orient
    }
    reach, pps, ups, downs = [], [], [], []
    for td, (line, cps) in rivers.items():
        y = line.coords[0][1] if line else 45.0
        if line:
            reach.append({"TD_INDEX_NO": td, "RIVER_NAME": f"River {td[0]}", "MAIN_RIV_NAME": f"River {td[0]}",
                          **meta, "geometry": line})
        lons = cps or [6.3, 6.45, 6.6]
        pt = lambda lo, k, rel: {"TD_INDEX_NO": td, "PP_RELAT": rel, "SGMT_INDEX": k if cps else None,
                                 "ELEVATION": 300.0, "DEM": "SRTM", "DATABASE_INDEX_NO": f"{td}/{k}",
                                 "CONTINENT": "EU", "geometry": Point(lo, y)}
        ups.append(pt(lons[0], 1, "Upstream"))
        pps.append(pt(lons[1], 2, "PP"))
        downs.append(pt(lons[2], 3, "Downstream"))
    write = lambda rows, key: gpd.GeoDataFrame(rows, crs="EPSG:4326").to_file(
        data / "layers" / LAYERS[key], driver="FlatGeobuf")
    write(reach, "reach"); write(pps, "pp"); write(ups, "up"); write(downs, "down")
    for key in ("exo", "endo"):                      # not read by the pipeline, but fetched
        write([{"TD_INDEX_NO": "x", "geometry": LineString([(0, 0), (1, 1)])}], key)
    return data


@pytest.fixture(scope="module")
def world(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("run")
    data, out = make_world(tmp), tmp / "out"
    cli.keep_awake = lambda: None
    args = ["--data", str(data), "--out", str(out), "run", "--dem", "cop30", "--no-names", "--workers", "2",
            "--site", "https://example.org/map/", "--public-url", "https://example.org/data/"]
    code = None
    try:
        cli.main(args)
    except SystemExit as e:
        code = e.code
    return data, out, args, code


def state(out, td):
    return json.loads((out / ".state" / f"{slug(td)}.json").read_text())


def test_profiles_and_skips(world):
    data, out, args, code = world
    assert code in (None, 0)                                  # nothing failed
    for td in ("1 - 1 - 1 - Poss TD", "2 - 1 - 1 - Poss TD"):
        assert state(out, td)["status"] == "ok"
        assert (out / "profiles" / f"{slug(td)}.json").exists() and (out / "terrain" / f"{slug(td)}.png").exists()
    assert state(out, "3 - 1 - 1 - Poss TD") == {**state(out, "3 - 1 - 1 - Poss TD"), "status": "skip",
                                                 "reason": "no TD reach line"}
    assert state(out, "4 - 1 - 1 - Poss TD")["status"] == "skip"
    assert "cannot orient" in state(out, "4 - 1 - 1 - Poss TD")["reason"]


def test_the_gorge_holds_a_lake(world):
    data, out, args, code = world
    prof = json.loads((out / "profiles" / f"{slug('1 - 1 - 1 - Poss TD')}.json").read_text())
    s = prof["spill"]
    r = str(int(s.get("auto_plug_m", s["radii_m"][0])))
    deep = [d for d in s["depth"][r] if d is not None and d != s["no_escape"]]
    assert max(deep) > 100                    # plugging the gorge backs water up into the basin
    lakes = json.loads((out / "lakes.json").read_text())["lakes"]
    assert lakes["1 - 1 - 1 - Poss TD"]["c"][0]["d"] > 100


def test_index_files(world):
    data, out, args, code = world
    man = json.loads((out / "manifest.json").read_text())["profiles"]
    assert set(man) == {"1 - 1 - 1 - Poss TD", "2 - 1 - 1 - Poss TD"}
    rivers = {r["id"]: r for r in json.loads((out / "rivers.json").read_text())["rivers"]}
    assert set(rivers) == set(man) and rivers["1 - 1 - 1 - Poss TD"]["cont"] == "EU"


def test_link_previews(world):
    data, out, args, code = world
    og = json.loads((out / "og.json").read_text())
    assert og["site"] == "https://example.org/map/" and og["images"] == "https://example.org/data/"
    for td in ("1 - 1 - 1 - Poss TD", "2 - 1 - 1 - Poss TD"):
        f = slug(td)
        assert f in og["pages"]
        assert (out / "og" / f"{f}.jpg").stat().st_size > 10_000
        page = (out / "r" / f"{f}.html").read_text()
        assert f'content="https://example.org/data/og/{f}.jpg"' in page
        assert "https://example.org/map/?td=" in page


def test_a_second_run_redoes_nothing(world):
    data, out, args, code = world
    before = {p.name: p.stat().st_mtime_ns for p in (out / "profiles").iterdir()}
    imgs = {p.name: p.stat().st_mtime_ns for p in (out / "og").iterdir()}
    try:
        cli.main(args[:-4])                        # the preview addresses are remembered
    except SystemExit as e:
        assert e.code in (None, 0)
    assert {p.name: p.stat().st_mtime_ns for p in (out / "profiles").iterdir()} == before
    assert {p.name: p.stat().st_mtime_ns for p in (out / "og").iterdir()} == imgs
