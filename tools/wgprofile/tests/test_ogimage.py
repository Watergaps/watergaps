"""Link previews: the lake drawn and quoted must be held behind the plug."""
import numpy as np
from pyproj import Transformer

from wgprofile.ogimage import _lake
from wgprofile.spill import SpillParams, seed_stations, terrain_png

RES, EPSG, X0, Y1 = 100.0, 32631, 500000.0, 5000000.0


def setup(tmp_path, notch_m):
    """A basin floor at 10 m in a plateau at 100 m, drained east along row 50 by a
    channel at 5 m. A notch at ``notch_m`` in the basin's north rim leads down to the
    channel further east, past the plug: above that height the water gets around it."""
    Z = np.full((200, 200), 100.0)
    Z[20:81, 10:91] = 10
    Z[50, 90:] = 5
    Z[19, 60] = notch_m                     # the notch
    Z[6:19, 60] = notch_m - 1               # down the far side of the rim...
    Z[6, 60:150] = notch_m - 1              # ...east, outside the basin...
    Z[6:50, 150] = notch_m - 1              # ...and south to the channel below the plug
    (tmp_path / "terrain").mkdir()
    (tmp_path / "terrain" / "t.png").write_bytes(terrain_png(Z))
    col = np.arange(200)
    x, y = X0 + col * RES, Y1 - 50 * RES + 0 * col
    lon, lat = Transformer.from_crs(EPSG, 4326, always_xy=True).transform(x, y)
    prof = {"lon": list(lon), "lat": list(lat), "bed": [10.0] * 200,
            "spill": {"i": list(range(200)), "grid": {"file": "terrain/t.png", "x0": X0, "y1": Y1, "res_m": RES,
                                                      "epsg": EPSG, "z_offset": SpillParams().z_offset}}}
    return prof


def test_the_preview_lake_never_gets_around_the_plug(tmp_path):
    prof = setup(tmp_path, notch_m=40)
    Z, lk, row, col, res, big, level, leaked = _lake(prof, tmp_path, k=95, r=500, level=60)
    assert leaked                                   # at 60 m the water goes over the 40 m notch
    assert level <= 41                              # so the lake is drawn at the notch height
    ku, kd = seed_stations(row, col, 95, 500, SpillParams(res_m=res))
    assert not lk[row[kd] - 1:row[kd] + 2, col[kd] - 1:col[kd] + 2].any()   # never past the plug
    assert 45 < lk.sum() * res * res / 1e6 < 55     # the basin floor (61 x 81 cells of 1 ha)


def test_a_lake_that_holds_is_unchanged(tmp_path):
    prof = setup(tmp_path, notch_m=90)
    Z, lk, row, col, res, big, level, leaked = _lake(prof, tmp_path, k=95, r=500, level=60)
    assert not leaked and level == 60
