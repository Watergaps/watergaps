"""Test data for the browser tests: the pipeline run on the synthetic world of
tools/wgprofile/tests/test_run.py (two rivers: one with a lake behind a gorge, one on
a plain), offline, into tests/e2e/.fixture/out. About 6 s; reused if already there."""
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
FIX = HERE / ".fixture"
PORT = 8771   # playwright.config.js serves the repo here

sys.path[:0] = [str(REPO / "tools" / "wgprofile"), str(REPO / "tools" / "wgprofile" / "tests")]
from test_run import make_world  # noqa: E402
from wgprofile import cli  # noqa: E402


def main():
    if (FIX / "out" / "og.json").exists() and "--force" not in sys.argv:
        print(f"fixture: {FIX / 'out'} (reused; --force to rebuild)")
        return
    shutil.rmtree(FIX, ignore_errors=True)
    FIX.mkdir()
    data = make_world(FIX)
    cli.keep_awake = lambda: None
    try:
        cli.main(["--data", str(data), "--out", str(FIX / "out"), "run", "--dem", "cop30", "--no-names",
                  "--workers", "2", "--site", f"http://127.0.0.1:{PORT}/",
                  "--public-url", f"http://127.0.0.1:{PORT}/tests/e2e/.fixture/out/"])
    except SystemExit as e:
        if e.code not in (None, 0):
            raise


if __name__ == "__main__":
    main()
