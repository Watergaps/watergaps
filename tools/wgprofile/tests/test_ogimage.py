"""Link previews: the lake drawn and quoted must be held behind the plug."""
import numpy as np
import pytest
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
    Z, lk, row, col, res, big, level, leaked = _lake(prof, tmp_path, k=95, r=500, spill_level=60)
    assert leaked                                   # at 60 m the water goes over the 40 m notch
    assert level <= 41                              # so the lake is drawn at the notch height
    ku, kd = seed_stations(row, col, 95, 500, SpillParams(res_m=res))
    assert not lk[row[kd] - 1:row[kd] + 2, col[kd] - 1:col[kd] + 2].any()   # never past the plug
    assert 45 < lk.sum() * res * res / 1e6 < 55     # the basin floor (61 x 81 cells of 1 ha)


def test_a_lake_that_holds_is_unchanged(tmp_path):
    prof = setup(tmp_path, notch_m=90)
    Z, lk, row, col, res, big, level, leaked = _lake(prof, tmp_path, k=95, r=500, spill_level=60)
    assert not leaked and level == 59.5                     # held just below the spill level


# ---- share pages
import html as _html
import json as _json
import re as _re

from wgprofile.ogimage import CRAWLERS, page

M = {"km": 12.0, "lake_km2": 5.5, "depth": 40, "vol": 0.1}


def test_share_page_escapes_names_and_ids():
    river = {"id": 'a&b#c </script><script>alert(1)//', "name": '"Q" <x> River', "cont": "EU"}
    pg = page(river, "a_b", "https://example.org/map/", "https://example.org/data/og/a_b.jpg", M)
    script = pg[pg.index("<script>") + 8:pg.index("</script>")]
    assert "</script" not in script.lower() and "<script" not in script.lower()   # can't break out
    target = _json.loads(_re.search(r'var t = ("[^"]*")', script).group(1).replace("\\u003c", "<"))
    assert target == "https://example.org/map/?td=a%26b%23c%20%3C%2Fscript%3E%3Cscript%3Ealert%281%29%2F%2F"
    assert 'content="&quot;Q&quot; &lt;x&gt; River: elevation profile"' in pg


def crawler(ua):
    pat = CRAWLERS[1:CRAWLERS.rindex("/")]
    return bool(_re.search(pat, ua, _re.I))


def test_only_preview_crawlers_stay_on_the_share_page():
    stay = [
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) "
        "Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0",            # iMessage
        "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
        "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
        "LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)",
        "WhatsApp/2.23.20.0", "TelegramBot (like TwitterBot)", "Mozilla/5.0 (compatible; Discordbot/2.0)",
        "Twitterbot/1.0", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    ]
    go = [
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) "
        "Mobile/15E148 [LinkedInApp]/9.29.5",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Pinterest for iOS/11.1",
        "Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A; wv) AppleWebKit/537.36 Chrome/120.0 Mobile "
        "Safari/537.36 Telegram-Android/10.2.6",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) "
        "Slack/4.36.140 Chrome/120.0 Electron/28.1 Safari/537.36",
        "Mozilla/5.0 (Linux; Android 12; CUBOT KINGKONG 7) AppleWebKit/537.36 Chrome/119.0 Mobile Safari/537.36",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 Version/17.1 Mobile Safari/604.1",
    ]
    assert [ua for ua in stay if not crawler(ua)] == []
    assert [ua for ua in go if crawler(ua)] == []


def test_preview_step_survives_a_missing_profile(tmp_path):
    from wgprofile.ogimage import write_previews
    out = tmp_path / "out"
    (out / "r").mkdir(parents=True)
    (out / "manifest.json").write_text(_json.dumps({"profiles": {"TD 1": {"f": "td_1"}}}))
    (out / "rivers.json").write_text(_json.dumps({"rivers": [{"id": "TD 1"}]}))
    # td_1's profile file is gone: nothing to draw, but og.json is still written
    assert write_previews(out, tmp_path / "data", "https://e.org/", "https://e.org/d/", workers=1,
                          ids=["TD 1", "TD 9"], log=lambda *a: None) == 0
    assert _json.loads((out / "og.json").read_text())["pages"] == []


def _redirect(pg, host, search=""):
    """Run a share page's script in Node with a fake location: where it sends people."""
    import shutil
    import subprocess
    if not shutil.which("node"):
        pytest.skip("needs node")
    script = pg[pg.index("<script>") + 8:pg.index("</script>")]
    js = ("var out=null, location={hostname:%s, origin:%s, search:%s, hash:'', replace:function(u){out=u;}};"
          "var navigator={userAgent:'Mozilla/5.0 Safari'};" % (_json.dumps(host), _json.dumps("http://" + host + ":8770"),
                                                                _json.dumps(search)) + script + ";console.log(out)")
    return subprocess.run(["node", "-e", js], capture_output=True, text=True, check=True).stdout.strip()


def test_a_share_page_opens_the_site_it_was_made_for_but_stays_local_on_a_local_server():
    pg = page({"id": "1 - 1 - 1 - Poss TD", "name": "R", "cont": "EU"}, "s", "https://maps.example.org/", "https://x/og/s.jpg", M)
    assert _redirect(pg, "pub-1.r2.dev", "?km=29") == "https://maps.example.org/?td=1%20-%201%20-%201%20-%20Poss%20TD&km=29"
    assert _redirect(pg, "127.0.0.1", "?km=29") == "http://127.0.0.1:8770/?td=1%20-%201%20-%201%20-%20Poss%20TD&km=29"
