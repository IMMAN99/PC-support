#!/usr/bin/env python3
"""Serve only the generated, self-contained offline preview.

The server defaults to loopback and deliberately does not expose the workspace
filesystem or enable cross-origin requests. Set PREVIEW_HOST=0.0.0.0 only when
a sandbox/reverse proxy explicitly needs to reach this preview.

S5: the three public API routes the site uses are forwarded to the backend
(API_UPSTREAM, default http://127.0.0.1:3000), so page and API share one origin.
No other API path is reachable through this server. Customer sign-in (Better Auth)
needs the session cookie both ways, so Cookie and Origin go upstream and every
upstream Set-Cookie comes back to the browser.
"""
from http.server import BaseHTTPRequestHandler
import os
import urllib.error
import urllib.request
from pathlib import Path
import socketserver
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[2]
OFFLINE = ROOT / "پیش‌نمایش_آفلاین.html"
HOST = os.environ.get("PREVIEW_HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8899"))
ALLOWED_PATHS = {"", "/", "/index.html", "/پیش‌نمایش_آفلاین.html"}
API_UPSTREAM = os.environ.get("API_UPSTREAM", "http://127.0.0.1:3000").rstrip("/")
API_ROUTES = {
    ("GET", "/api/presence"), ("GET", "/api/human-check"), ("POST", "/api/requests"), ("POST", "/api/requests/track"),
    ("POST", "/api/auth/phone-number/send-otp"), ("POST", "/api/auth/phone-number/verify"),
    ("GET", "/api/auth/get-session"), ("POST", "/api/auth/sign-out"),
}
MAX_API_BODY = 16 * 1024
# Talk to the local backend directly, never through an outbound proxy from the environment.
_api_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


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
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        for name in ("Cookie", "Origin", "X-Human-Check"):
            if self.headers.get(name):
                headers[name] = self.headers[name]
        req = urllib.request.Request(API_UPSTREAM + path, data=body, method=method, headers=headers)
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

    def _serve(self, head_only: bool) -> None:
        path = unquote(urlsplit(self.path).path)
        if path.startswith("/api/"):
            self._forward_api("HEAD" if head_only else "GET", path)
            return
        if path not in ALLOWED_PATHS:
            self._respond(404, b"Not found\n", "text/plain; charset=utf-8", head_only)
            return

        try:
            body = OFFLINE.read_bytes()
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
