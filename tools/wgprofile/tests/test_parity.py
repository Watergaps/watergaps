"""The page (wgp-core.js) and the pipeline (lakes._held, what previews and lakes.json
measure) must show the same lake: same terrain PNG, same plug, same spill level ->
same held level, same cells, same "gets around the plug". Needs Node; skipped without it."""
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
BED = 10                                   # setup(): the river bed at the plug


def page(prof, out, k, r_m, spill):
    """The page's lake as it opens: wgp-core.js heldLevel, then floodLake at that level."""
    g = prof["spill"]["grid"]
    Z = _grid(out, g)
    row, col = _rowcol(prof, g)
    data = {"w": int(Z.shape[1]), "h": int(Z.shape[0]), "z": Z.ravel().tolist(),
            "rc": [[int(a), int(b)] for a, b in zip(row, col)], "res": g["res_m"]}
    js = f"""
    const C = require({json.dumps(str(CORE))});
    const d = JSON.parse(require('fs').readFileSync(0, 'utf8'));
    const G = {{w: d.w, h: d.h, z: Int32Array.from(d.z), rc: d.rc, g: {{res_m: d.res}}}};
    const held = C.heldLevel(G, {k}, d.rc.length, {r_m}, {BED}, {spill - BED});
    const r = C.floodLake(G, {k}, d.rc.length, {r_m}, {BED} + held.above);
    console.log(JSON.stringify([held.above, held.leaked, r.cells, r.reached]));
    """
    out = subprocess.run(["node", "-e", js], input=json.dumps(data), capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


@pytest.mark.parametrize("notch,spill", [(90, 50), (90, 60), (90, 85), (40, 35)])
def test_a_lake_that_holds_opens_the_same_on_the_page(tmp_path, notch, spill):
    prof = setup(tmp_path, notch)
    Z, lk, row, col, res, big, level, leaked = _lake(prof, tmp_path, 95, 500, spill)
    above, p_leaked, cells, reached = page(prof, tmp_path, 95, 500, spill)
    assert not leaked and not p_leaked and above == level - BED == spill - BED - 0.5
    assert (cells, reached) == (int(lk.sum()), False)


def test_both_hold_the_lake_below_where_it_gets_around(tmp_path):
    prof = setup(tmp_path, 40)                 # a notch at 40 m: at 58-59.5 m the water gets around
    Z, lk, row, col, res, big, level, leaked = _lake(prof, tmp_path, 95, 500, 60)
    above, p_leaked, cells, reached = page(prof, tmp_path, 95, 500, 60)
    assert leaked and p_leaked and not reached
    assert abs((BED + above) - level) < 0.2    # both bisect to just below the notch
    assert abs(cells - int(lk.sum())) <= 0.02 * cells
