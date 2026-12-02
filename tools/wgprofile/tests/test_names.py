"""OSM names: voting along the river, caching, and Overpass failures (never cached)."""
import json

import pytest

from wgprofile import names

# a river along the equator, stations every 200 m; pour point in the middle
PROF = {"s_km": [k * 0.2 for k in range(61)], "pp": {"i": 30},
        "lon": [k * 0.0018 for k in range(61)], "lat": [0.0] * 61}


class Resp:
    def __init__(self, status=200, body=None, headers=None):
        self.status_code, self._body, self.headers = status, body or {}, headers or {}

    def json(self):
        return self._body


def way(name, lat):
    return {"tags": {"name": name}, "geometry": [{"lon": k * 0.0009, "lat": lat} for k in range(130)]}


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    monkeypatch.setattr(names.time, "sleep", lambda s: None)


def test_the_river_alongside_wins_over_a_crossing_road_stream(monkeypatch):
    crossing = {"tags": {"name": "Side Brook"}, "geometry": [{"lon": 0.054, "lat": -0.01 + k * 0.001} for k in range(21)]}
    monkeypatch.setattr(names.requests, "post", lambda *a, **k: Resp(body={"elements": [way("Ranobe", 0.0003), crossing]}))
    res = names.lookup(PROF, log=lambda *a: None)
    assert res["name"] == "Ranobe" and res["votes"]["Ranobe"] > res["votes"].get("Side Brook", 0)


def test_no_named_river_nearby_is_a_real_answer(monkeypatch):
    monkeypatch.setattr(names.requests, "post", lambda *a, **k: Resp(body={"elements": []}))
    assert names.lookup(PROF, log=lambda *a: None)["name"] is None


def test_a_query_that_failed_on_the_server_is_not_an_answer(monkeypatch):
    calls = []

    def post(url, *a, **k):
        calls.append(url)
        return Resp(body={"elements": [], "remark": "runtime error: Query timed out in \"query\" at line 1"})
    monkeypatch.setattr(names.requests, "post", post)
    assert names.lookup(PROF, log=lambda *a: None) is None           # every server tried, none answered
    assert calls == names.ENDPOINTS


def test_busy_servers_are_skipped_and_failures_not_cached(monkeypatch, tmp_path):
    answers = iter([Resp(429, headers={"Retry-After": "2"}), Resp(504), Resp(200, {"elements": [way("Ranobe", 0.0)]})])
    monkeypatch.setattr(names.requests, "post", lambda *a, **k: next(answers))
    assert names.name_for(tmp_path, "td_1", PROF, log=lambda *a: None) == "Ranobe"
    assert json.loads((tmp_path / "names" / "td_1.json").read_text())["name"] == "Ranobe"
    # cached: no more requests
    monkeypatch.setattr(names.requests, "post", lambda *a, **k: pytest.fail("asked again"))
    assert names.name_for(tmp_path, "td_1", PROF) == "Ranobe"
    # all servers down: nothing cached, so the next run asks again
    monkeypatch.setattr(names.requests, "post", lambda *a, **k: Resp(503))
    assert names.name_for(tmp_path, "td_2", PROF, log=lambda *a: None) is None
    assert not (tmp_path / "names" / "td_2.json").exists()
