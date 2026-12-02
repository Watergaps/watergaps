"""The page (wgp-core.js floodLake) and the pipeline (ogimage._lake, what previews and
lakes.json measure) must draw the same lake: same terrain PNG, same plug, same level
-> same cells, same "gets around the plug" verdict. Needs Node; skipped without it."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from test_ogimage import setup
from wgprofile.lakes import _grid, _rowcol
from wgprofile.ogimage import _lake

CORE = Path(__file__).resolve().parents[3] / "wgp-core.js"
pytestmark = pytest.mark.skipif(not shutil.which("node"), reason="needs node")


def page(prof, out, k, r_m, level):
    """The page's lake: wgp-core.js floodLake on the terrain PNG the page would load."""
    g = prof["spill"]["grid"]
    Z = _grid(out, g)
    row, col = _rowcol(prof, g)
    data = {"w": int(Z.shape[1]), "h": int(Z.shape[0]), "z": Z.ravel().tolist(),
            "rc": [[int(a), int(b)] for a, b in zip(row, col)], "res": g["res_m"]}
    js = f"""
    const C = require({json.dumps(str(CORE))});
    const d = JSON.parse(require('fs').readFileSync(0, 'utf8'));
    const r = C.floodLake({{w: d.w, h: d.h, z: Int32Array.from(d.z), rc: d.rc, g: {{res_m: d.res}}}},
                          {k}, d.rc.length, {r_m}, {level});
    console.log(JSON.stringify([r.cells, r.reached]));
    """
    out = subprocess.run(["node", "-e", js], input=json.dumps(data), capture_output=True, text=True, check=True)
    return tuple(json.loads(out.stdout))


@pytest.mark.parametrize("notch,level", [(90, 50), (90, 60), (90, 85), (40, 35)])
def test_a_lake_that_holds_is_the_same_on_the_page(tmp_path, notch, level):
    prof = setup(tmp_path, notch)
    Z, lk, row, col, res, big, used, leaked = _lake(prof, tmp_path, 95, 500, level)
    assert not leaked and used == level
    assert page(prof, tmp_path, 95, 500, level) == (int(lk.sum()), False)


def test_both_see_the_water_get_around_the_plug(tmp_path):
    prof = setup(tmp_path, 40)
    leaked = _lake(prof, tmp_path, 95, 500, 60)[-1]
    cells, reached = page(prof, tmp_path, 95, 500, 60)
    assert leaked and reached
