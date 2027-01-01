import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import preview_server  # noqa: E402

# Never go through an environment proxy when talking to the loopback servers.
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class _Stub(BaseHTTPRequestHandler):
    calls = []

    def _reply(self):
        n = int(self.headers.get("Content-Length") or 0)
        self.rfile.read(n)
        _Stub.calls.append((self.command, self.path))
        body = json.dumps({"cookie": self.headers.get("Cookie"),
                           "origin": self.headers.get("Origin"),
                           "hc": self.headers.get("x-human-check")}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Set-Cookie", "a=1; Path=/; HttpOnly")
        self.send_header("Set-Cookie", "b=2; Path=/; HttpOnly")
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = _reply

    def log_message(self, *a):
        pass


class PreviewServerAuthTest(unittest.TestCase):
    def setUp(self):
        _Stub.calls = []
        self.stub = ThreadingHTTPServer(("127.0.0.1", 0), _Stub)
        self.preview = ThreadingHTTPServer(("127.0.0.1", 0), preview_server.PreviewHandler)
        # The module reads API_UPSTREAM at import, so patch the attribute.
        patcher = mock.patch.object(preview_server, "API_UPSTREAM",
                                    f"http://127.0.0.1:{self.stub.server_port}")
        patcher.start()
        self.addCleanup(patcher.stop)
        for s in (self.stub, self.preview):
            threading.Thread(target=s.serve_forever, daemon=True).start()
            self.addCleanup(s.server_close)
            self.addCleanup(s.shutdown)

    def _call(self, method, path, headers=None, data=None):
        req = urllib.request.Request(f"http://127.0.0.1:{self.preview.server_port}{path}",
                                     data=data, method=method, headers=headers or {})
        return _opener.open(req, timeout=5)

    def test_forwards_cookie_origin_and_set_cookie(self):
        for method, path in [("POST", "/api/auth/phone-number/send-otp"),
                             ("POST", "/api/auth/phone-number/verify"),
                             ("GET", "/api/auth/get-session"),
                             ("POST", "/api/auth/sign-out")]:
            with self.subTest(path=path):
                with self._call(method, path, {"Cookie": "sid=xyz", "Origin": "http://127.0.0.1:8899"},
                                b"{}" if method == "POST" else None) as res:
                    seen = json.loads(res.read())
                    self.assertEqual(seen, {"cookie": "sid=xyz", "origin": "http://127.0.0.1:8899", "hc": None})
                    self.assertEqual(res.headers.get_all("Set-Cookie"),
                                     ["a=1; Path=/; HttpOnly", "b=2; Path=/; HttpOnly"])

    def test_human_check_route_and_header_forwarded(self):
        with self._call("GET", "/api/human-check") as res:
            self.assertEqual(res.status, 200)
        with self._call("POST", "/api/auth/phone-number/send-otp", {"x-human-check": "tok.123"}, b"{}") as res:
            self.assertEqual(json.loads(res.read())["hc"], "tok.123")

    def test_map_frame_and_lookups(self):
        with self._call("GET", "/map.html") as r:
            page = r.read().decode()
        self.assertNotIn("{{", page)
        for url in ("/assets/js/map/frame.js", "/assets/vendor/neshan-leaflet-1.0.8/leaflet.js"):
            self.assertIn(url, page)
            self.assertEqual(self._call("GET", url).status, 200)
        self._call("GET", "/api/map/search?q=%D8%A2%D8%B2%D8%A7%D8%AF%DB%8C&lat=35.7&lng=51.4")
        self.assertEqual(_Stub.calls[-1], ("GET", "/api/map/search?q=%D8%A2%D8%B2%D8%A7%D8%AF%DB%8C&lat=35.7&lng=51.4"))
        for path in ("/assets/vendor/neshan-leaflet-1.0.8/README.md", "/assets/vendor/neshan-leaflet-1.0.8/../../../DESIGN.md", "/assets/js/site/app.js"):
            with self.assertRaises(urllib.error.HTTPError):
                self._call("GET", path)

    def test_two_addresses(self):
        text = '<html lang="fa" dir="rtl"><head><title>خانه</title></head><body><h1 data-i18n="hero.lead">سلام</h1></body></html>'
        built = Path(self.enterContext(tempfile.TemporaryDirectory())) / "offline.html"
        built.write_text(text, encoding="utf-8")
        with mock.patch.object(preview_server, "OFFLINE", built):
            pages = {p: self._call("GET", p).read().decode() for p in ("/", "/en/")}
        self.assertIn("سلام", pages["/"])
        self.assertIn('<html lang="en" dir="ltr">', pages["/en/"])
        self.assertNotRegex(pages["/en/"], "[آ-ی]")
        for page in pages.values():
            self.assertIn('{"i18n": {"page": "/en/"}}', page)

    def test_unknown_route_404(self):
        with self.assertRaises(urllib.error.HTTPError) as cm:
            self._call("POST", "/api/auth/sign-in/email", data=b"{}")
        self.assertEqual(cm.exception.code, 404)
        self.assertEqual(_Stub.calls, [])


if __name__ == "__main__":
    unittest.main()
