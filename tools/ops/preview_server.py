#!/usr/bin/env python3
"""Serve only the generated, self-contained offline preview.

The server defaults to loopback and deliberately does not expose the workspace
filesystem or enable cross-origin requests. Set PREVIEW_HOST=0.0.0.0 only when
a sandbox/reverse proxy explicitly needs to reach this preview.

S5: the public API routes the site uses are forwarded to the backend
(API_UPSTREAM, default http://127.0.0.1:3000), so page and API share one origin.
No other API path is reachable through this server. Customer sign-in (Better Auth)
needs the session cookie both ways, so Cookie and Origin go upstream and every
upstream Set-Cookie comes back to the browser.
"""
from http.server import BaseHTTPRequestHandler
import functools
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path
import socketserver
from urllib.parse import unquote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from english_page import english_page, english_table  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
OFFLINE = ROOT / "پیش‌نمایش_آفلاین.html"
HOST = os.environ.get("PREVIEW_HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8899"))
ALLOWED_PATHS = {"", "/", "/index.html", "/پیش‌نمایش_آفلاین.html"}
ENGLISH_PATHS = {"/en/", "/en/index.html"}
API_UPSTREAM = os.environ.get("API_UPSTREAM", "http://127.0.0.1:3000").rstrip("/")
MAP_FOLDER = "/assets/vendor/neshan-leaflet-1.0.8/"
MAP_TYPES = {".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png"}
API_ROUTES = {
    ("GET", "/api/services"), ("GET", "/api/map"), ("GET", "/api/map/address"), ("GET", "/api/map/search"),
    ("GET", "/api/presence"), ("GET", "/api/human-check"), ("POST", "/api/requests"), ("POST", "/api/requests/track"),
    ("POST", "/api/auth/phone-number/send-otp"), ("POST", "/api/auth/phone-number/verify"),
    ("GET", "/api/auth/get-session"), ("POST", "/api/auth/sign-out"), ("GET", "/api/customer/credit-check"),
}
MAX_API_BODY = 16 * 1024
# Talk to the local backend directly, never through an outbound proxy from the environment.
_api_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


@functools.lru_cache(maxsize=2)
def _page(english: bool, _built: int) -> bytes:
    """The preview at two addresses, like the real site: the config names /en/, and /en/ has its English text in the HTML. _built: the file's mtime."""
    page = OFFLINE.read_text(encoding="utf-8")
    page, n = re.subn(r'(<script type="application/json" id="poshtiban-config">\{)', r'\1"i18n": {"page": "/en/"}, ', page, count=1)
    if not n:
        page = page.replace("<head>", '<head>\n<script type="application/json" id="poshtiban-config">{"i18n": {"page": "/en/"}}</script>', 1)
    return (english_page(page, english_table((ROOT / "assets/i18n/en.js").read_text(encoding="utf-8"))) if english else page).encode("utf-8")


class PreviewHandler(BaseHTTPRequestHandler):
    """Expose the single generated page, never arbitrary workspace files."""

    def _respond(self, status: int, body: bytes, content_type: str, head_only: bool,
                 extra_headers: list[tuple[str, str]] = ()) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Referrer-Policy", "no-referrer")
        for name, value in extra_headers:
            self.send_header(name, value)
        self.end_headers()
        if not head_only:
            self.wfile.write(body)

    def _forward_api(self, method: str, path: str) -> None:
        if (method, path) not in API_ROUTES:
            self._respond(404, b'{"message":"NOT_FOUND"}', "application/json", False)
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if length < 0:
            self._respond(400, b'{"message":"BAD_REQUEST"}', "application/json", False)
            return
        if length > MAX_API_BODY:
            self._respond(413, b'{"message":"TOO_LARGE"}', "application/json", False)
            return
        body = self.rfile.read(length) if length else None
        query = urlsplit(self.path).query
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        for name in ("Cookie", "Origin", "X-Human-Check"):
            if self.headers.get(name):
                headers[name] = self.headers[name]
        req = urllib.request.Request(API_UPSTREAM + path + ("?" + query if query else ""), data=body, method=method, headers=headers)
        cookies: list[tuple[str, str]] = []
        try:
            with _api_opener.open(req, timeout=10) as res:
                status, payload = res.status, res.read()
                cookies = [("Set-Cookie", c) for c in res.headers.get_all("Set-Cookie", [])]
        except urllib.error.HTTPError as e:
            status, payload = e.code, e.read()
            cookies = [("Set-Cookie", c) for c in e.headers.get_all("Set-Cookie", [])]
        except (urllib.error.URLError, OSError):
            status, payload = 502, b'{"message":"API_UNREACHABLE"}'
        self._respond(status, payload, "application/json; charset=utf-8", False, cookies)

    @staticmethod
    def _map_file(path: str) -> "tuple[bytes, str] | None":
        """The booking form's sealed map frame: its page, its script and the files in Neshan's folder, by exact name."""
        if path == "/map.html":
            text = (ROOT / "assets/pages/map.html").read_text(encoding="utf-8")
            return text.replace("{{VENDOR}}", MAP_FOLDER.rstrip("/")).replace("{{FRAME}}", "/assets/js/map/frame.js").encode("utf-8"), "text/html; charset=utf-8"
        if path == "/assets/js/map/frame.js":
            return (ROOT / "assets/js/map/frame.js").read_bytes(), MAP_TYPES[".js"]
        names = {MAP_FOLDER + f.name: f for f in (ROOT / MAP_FOLDER.strip("/")).iterdir() if f.suffix in MAP_TYPES}
        return (names[path].read_bytes(), MAP_TYPES[names[path].suffix]) if path in names else None

    def _serve(self, head_only: bool) -> None:
        path = unquote(urlsplit(self.path).path)
        if path.startswith("/api/"):
            self._forward_api("HEAD" if head_only else "GET", path)
            return
        map_file = self._map_file(path)
        if map_file:
            self._respond(200, *map_file, head_only)
            return
        if path not in ALLOWED_PATHS | ENGLISH_PATHS:
            self._respond(404, b"Not found\n", "text/plain; charset=utf-8", head_only)
            return

        try:
            body = _page(path in ENGLISH_PATHS, OFFLINE.stat().st_mtime_ns)
        except FileNotFoundError:
            self._respond(
                503,
                b"Offline preview is not built. Run tools/ops/assemble_offline.py first.\n",
                "text/plain; charset=utf-8",
                head_only,
            )
            return

        self._respond(200, body, "text/html; charset=utf-8", head_only)

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        self._serve(head_only=False)

    def do_HEAD(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        self._serve(head_only=True)

    def do_POST(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        self._forward_api("POST", unquote(urlsplit(self.path).path))

    def log_message(self, fmt: str, *args: object) -> None:
        # Keep local preview output readable; the handler serves no user data.
        return


class ThreadingServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == "__main__":
    if not 1 <= PORT <= 65535:
        raise SystemExit("PORT must be between 1 and 65535")
    with ThreadingServer((HOST, PORT), PreviewHandler) as server:
        print(f"Offline preview listening on {HOST}:{PORT}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
