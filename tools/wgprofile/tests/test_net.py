"""net.download against a local server: resume after a dropped connection, a server
that ignores Range, a bad file that fails verification, 404, and give-up."""
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from wgprofile import net

BODY = bytes(range(256)) * 400          # 100 KB


class Server:
    def __init__(self):
        self.drop_first = False         # first GET: promise the whole file, send half, hang up
        self.ignore_range = False
        self.gets = 0
        srv = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                srv.gets += 1
                if self.path == "/missing":
                    self.send_response(404); self.end_headers(); return
                start = 0
                rng = self.headers.get("Range")
                if rng and not srv.ignore_range:
                    start = int(rng.split("=")[1].rstrip("-"))
                    if start >= len(BODY):
                        self.send_response(416); self.end_headers(); return
                    self.send_response(206)
                else:
                    self.send_response(200)
                body = BODY[start:]
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if srv.drop_first and srv.gets == 1:
                    self.wfile.write(body[:len(body) // 2]); self.wfile.flush()
                    self.connection.shutdown(2)       # connection lost mid-file
                    return
                self.wfile.write(body)

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()


@pytest.fixture
def server(monkeypatch):
    monkeypatch.setattr(net, "_sleep_backoff", lambda *a, **k: None)
    s = Server()
    yield s
    s.httpd.shutdown()


def test_resumes_after_a_dropped_connection(server, tmp_path):
    server.drop_first = True
    p = net.download(server.url + "/f", tmp_path / "f.bin", log=lambda *a: None)
    assert p.read_bytes() == BODY and server.gets == 2
    assert not (tmp_path / "f.bin.part").exists()


def test_a_server_ignoring_range_restarts_cleanly(server, tmp_path):
    (tmp_path / "f.bin.part").write_bytes(BODY[:1000])
    server.ignore_range = True
    assert net.download(server.url + "/f", tmp_path / "f.bin", log=lambda *a: None).read_bytes() == BODY


def test_a_complete_part_file_is_finished_without_downloading(server, tmp_path):
    (tmp_path / "f.bin.part").write_bytes(BODY)          # the server answers 416: nothing left
    assert net.download(server.url + "/f", tmp_path / "f.bin", log=lambda *a: None).read_bytes() == BODY


def test_a_file_that_fails_verification_is_fetched_again(server, tmp_path):
    seen = []

    def verify(p):
        seen.append(p.stat().st_size)
        if len(seen) == 1:
            raise ValueError("corrupt")
    assert net.download(server.url + "/f", tmp_path / "f.bin", verify=verify, log=lambda *a: None).read_bytes() == BODY
    assert seen == [len(BODY), len(BODY)]                # the bad copy was thrown away, not resumed


def test_missing_is_not_retried(server, tmp_path):
    with pytest.raises(net.NotFound):
        net.download(server.url + "/missing", tmp_path / "m.bin", log=lambda *a: None)
    assert server.gets == 1


def test_gives_up_after_max_attempts(server, tmp_path):
    with pytest.raises(RuntimeError):
        net.download("http://127.0.0.1:9/nothing", tmp_path / "x.bin", max_attempts=2, log=lambda *a: None)
    assert not (tmp_path / "x.bin").exists()


def test_an_existing_file_is_kept(server, tmp_path):
    (tmp_path / "f.bin").write_bytes(b"done")
    assert net.download(server.url + "/f", tmp_path / "f.bin").read_bytes() == b"done" and server.gets == 0


# ---- surviving an outage
def test_tiles_are_retried_with_growing_waits_until_the_network_is_back(monkeypatch):
    from wgprofile import cli
    waits = []
    monkeypatch.setattr(cli.time, "sleep", waits.append)

    class Store:
        rounds = 0

        def fetch_many(self, names, workers):
            self.rounds += 1
            if self.rounds < 4:                                   # down for three rounds
                return {n: "ConnectionError: no route" for n in names}
            return {"gone": "NotFound: gone"} if "gone" in names else {}
    s = Store()
    assert cli.fetch_with_patience(s, ["a", "b", "gone"], 3) == []    # all in, and "gone" doesn't exist
    assert waits == list(cli.TILE_WAITS_S[:3])


def test_tiles_still_missing_after_all_the_waits_are_returned(monkeypatch):
    from wgprofile import cli
    monkeypatch.setattr(cli.time, "sleep", lambda s: None)

    class Down:
        def fetch_many(self, names, workers):
            return {n: "ConnectionError: down" for n in names}
    assert cli.fetch_with_patience(Down(), ["a"], 3) == ["a"]


def test_retry_backs_off_then_gives_up_but_not_on_not_found(monkeypatch):
    monkeypatch.setattr(net, "_sleep_backoff", lambda *a, **k: None)
    calls = []

    def flaky():
        calls.append(1)
        if len(calls) < 3:
            raise net.requests.ConnectionError("blip")
        return "ok"
    assert net.retry(flaky, "x", log=lambda *a: None) == "ok" and len(calls) == 3
    with pytest.raises(net.requests.ConnectionError):
        net.retry(lambda: (_ for _ in ()).throw(net.requests.ConnectionError("down")), "x", attempts=2, log=lambda *a: None)
    with pytest.raises(net.NotFound):
        net.retry(lambda: (_ for _ in ()).throw(net.NotFound("x")), "x", log=lambda *a: None)


def test_tile_head_must_be_200_before_downloading(monkeypatch, tmp_path):
    from wgprofile import dem
    monkeypatch.setattr(net, "_sleep_backoff", lambda *a, **k: None)
    answers = iter([503, 503, 404])

    class R:
        def __init__(self, code):
            self.status_code, self.headers = code, {}
    monkeypatch.setattr(dem.requests, "head", lambda *a, **k: R(next(answers)))
    with pytest.raises(net.NotFound):                     # 503 twice is retried, then the 404 is final
        dem.TileStore(tmp_path, log=lambda *a: None).fetch("Copernicus_DSM_COG_10_N45_00_E006_00_DEM")


def test_write_atomic_cleans_up_a_failed_write(tmp_path, monkeypatch):
    p = tmp_path / "x.json"
    net.write_atomic(p, "one")
    real = net.os.replace
    monkeypatch.setattr(net.os, "replace", lambda a, b: (_ for _ in ()).throw(OSError(28, "No space left")))
    with pytest.raises(OSError):
        net.write_atomic(p, "two")
    monkeypatch.setattr(net.os, "replace", real)
    assert p.read_text() == "one" and [f.name for f in tmp_path.iterdir()] == ["x.json"]   # no .tmp left
