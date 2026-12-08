"""Test data for the browser tests: `wgprofile rivers --lakes` on the synthetic world of
tools/wgprofile/tests/test_rivers.py (three rivers: Down River, Backwards and a
tributary ending inland; a gorge on Down River holds a lake), offline, into
tests/e2e/.fixture/out (and out_lakes, for the lab view, with a small, coarse flood
test). A few seconds; reused if already there."""
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
FIX = HERE / ".fixture"

sys.path[:0] = [str(REPO / "tools" / "wgprofile"), str(REPO / "tools" / "wgprofile" / "tests")]
from test_rivers import make_world  # noqa: E402
from wgprofile import cli, lakewin  # noqa: E402
from test_lakewin import SMALL  # noqa: E402


def main():
    if (FIX / "out" / "td_rivers.json").exists() and (FIX / "out_lakes" / "manifest.json").exists() and "--force" not in sys.argv:
        print(f"fixture: {FIX / 'out'} (reused; --force to rebuild)")
        return
    shutil.rmtree(FIX, ignore_errors=True)
    FIX.mkdir()
    data = make_world(FIX)
    cli.keep_awake = lambda: None
    lakewin.SP = SMALL
    cli.main(["--data", str(data), "--out", str(FIX / "out"), "rivers", "--workers", "2",
              "--lakes", "--lakes-out", str(FIX / "out_lakes")])


if __name__ == "__main__":
    main()
