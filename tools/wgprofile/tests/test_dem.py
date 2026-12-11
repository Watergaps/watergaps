"""Mosaic: sampling across DEM tiles."""
import numpy as np
import rasterio
from rasterio.transform import from_origin

from wgprofile.dem import Mosaic, TileStore

PX = 6 / 3600  # degrees per pixel (Copernicus: 1/3600); not a round binary number,
               # so window sizes round like real tiles do


def _store(tmp_path, tiles):
    """A TileStore over synthetic 1x1 degree tiles laid out like Copernicus:
    pixel centres on whole multiples of PX, so each tile's bounds sit half a
    pixel west/north of the whole degree. tiles: {(lat, lon): z(lon, lat)}."""
    st = TileStore(tmp_path)
    st._existing = set()
    n = int(round(1 / PX))
    for (la, lo), zf in tiles.items():
        name = st.tile_name(la, lo)
        st._existing.add(name)
        lon = lo + np.arange(n) * PX
        lat = la + 1 - np.arange(n) * PX
        Z = zf(*np.meshgrid(lon, lat)).astype("float32")
        tr = from_origin(lo - PX / 2, la + 1 + PX / 2, PX, PX)
        with rasterio.open(st.path(name), "w", driver="GTiff", width=n, height=n, count=1,
                           dtype="float32", crs="EPSG:4326", transform=tr) as ds:
            ds.write(Z, 1)
    return st


def plane(lon, lat):
    return 100 + 50 * lon + 20 * lat


def test_no_gap_along_tile_seams(tmp_path):
    st = _store(tmp_path, {(la, lo): plane for la in (0, 1) for lo in (0, 1)})
    m = Mosaic(st, 0.63, 0.57, 1.41, 1.33)   # bounds that don't land on whole pixels
    lon = np.linspace(0.95, 1.05, 2001)
    z = m.sample(lon, np.full_like(lon, 0.8))
    assert not np.isnan(z).any(), "no-data strip along the east-west seam"
    np.testing.assert_allclose(z, plane(lon, 0.8), atol=1.5 * 50 * PX)  # strip filled from the edge pixel
    lat = np.linspace(0.95, 1.05, 2001)
    z = m.sample(np.full_like(lat, 0.7), lat)
    assert not np.isnan(z).any(), "no-data strip along the north-south seam"
    np.testing.assert_allclose(z, plane(0.7, lat), atol=1.5 * 50 * PX)  # strip filled from the edge pixel


def test_averaged_mosaic_has_no_gap_either(tmp_path):
    st = _store(tmp_path, {(0, lo): plane for lo in (0, 1)})
    m = Mosaic(st, 0.63, 0.2, 1.41, 0.8, res_deg=3 * PX)
    lon = np.linspace(0.95, 1.05, 2001)
    assert not np.isnan(m.sample(lon, np.full_like(lon, 0.5))).any()


def test_missing_tile_reads_as_no_data(tmp_path):
    st = _store(tmp_path, {(0, 0): plane})   # (0, 1) doesn't exist: ocean
    m = Mosaic(st, 0.5, 0.2, 1.5, 0.8)
    z = m.sample(np.array([0.5, 1.5]), np.array([0.5, 0.5]))
    assert np.isfinite(z[0]) and np.isnan(z[1])


def test_averaged_mosaic_clips_sliver_at_tile_edge(tmp_path):
    """A box grazing the last fraction of a pixel on a tile's east or south edge must not
    round col_off/row_off to ds.width/ds.height and fail RasterIO()."""
    st = _store(tmp_path, {(0, 0): plane, (0, 1): plane, (1, 0): plane})
    # Tile (0, 0) east edge is at 1 - PX/2; grazing 0.2 px inside it used to round col_off to width
    m_east = Mosaic(st, 1 - 0.7 * PX, 0.2, 1.4, 0.8, res_deg=3 * PX)
    assert np.isfinite(m_east.sample(np.array([1.1]), np.array([0.5]))[0])
    # Tile (1, 0) south edge is at 1 + PX/2; grazing 0.2 px inside it used to round row_off to height
    m_south = Mosaic(st, 0.2, 0.6, 0.8, 1 + 0.7 * PX, res_deg=3 * PX)
    assert np.isfinite(m_south.sample(np.array([0.5]), np.array([0.8]))[0])
