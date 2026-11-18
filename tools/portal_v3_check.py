#!/usr/bin/env python3
"""V3 phase 3 portal checks: serve the portal with Vite and answer /api/** from fixtures (no backend, no database).

Run from the repository root:  python3 tools/portal_v3_check.py [--only shell,admin,tc]
Writes reports/portal_v3.json and prints  PORTAL-V3: N passed, M failed.
Each part adds checks only inside its own region and registers them with P3_<LIST>.append(fn);
fixtures go in FX_<PART> (url-path prefix -> JSON value, or callable(route, request) that fulfils the route).
"""
import argparse, json, os, socket, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORTAL_DIR = ROOT / "portal"

ME = {
    "admin": {"id": "a1", "email": "admin@example.test", "name": "مدیر نمونه", "role": "admin", "isSenior": False, "twoFactorEnabled": True,
              "username": "admin", "displayUsername": "admin", "phoneNumber": None, "applicationStatus": None},
    "technician": {"id": "t1", "email": "tech@example.test", "name": "رضا کریمی", "role": "technician", "isSenior": True, "twoFactorEnabled": False,
                   "username": "reza", "displayUsername": "reza", "phoneNumber": "09120000001", "applicationStatus": "approved"},
    "technician_pending": {"id": "t2", "email": "new@example.test", "name": "علی رضایی", "role": "technician", "isSenior": False, "twoFactorEnabled": False,
                           "username": "ali", "displayUsername": "ali", "phoneNumber": "09120000002", "applicationStatus": "submitted"},
    "customer": {"id": "c1", "email": "c-09120000003@customer.example.test", "name": "سارا محمدی", "role": "customer", "isSenior": False, "twoFactorEnabled": False,
                 "username": None, "displayUsername": None, "phoneNumber": "09120000003", "applicationStatus": None},
}

# ---------- shared fixtures (any part may read; only Task 0 edits) ----------
FX_BASE = {}

# ---------- V3 phase 3: shell ----------
P3_SHELL = []
FX_SHELL = {}

# (checks for this part go here)

# ---------- end V3 phase 3: shell ----------

# ---------- V3 phase 3: admin ----------
P3_ADMIN = []
FX_ADMIN = {}

# (checks for this part go here)

# ---------- end V3 phase 3: admin ----------

# ---------- V3 phase 3: tech-customer ----------
P3_TC = []
FX_TC = {}

# (checks for this part go here)

# ---------- end V3 phase 3: tech-customer ----------


def result(tid, checks):
    """checks: name -> ("pass"|"fail", detail). Same shape as tools/site_smoke.py results."""
    failed = [k for k, (st, _) in checks.items() if st != "pass"]
    return {"id": tid, "status": "fail" if failed else "pass", "failed_checks": failed,
            "checks": {k: {"status": st, "detail": d} for k, (st, d) in checks.items()}}


class Portal:
    def __init__(self, pw, base):
        self.base, self.browser = base, pw.chromium.launch()

    def page_for(self, role, theme="light", width=1440, height=900, path="/", fixtures=None):
        """A new page signed in as role (None = signed out). Returns (context, page); close the context when done.
        Unknown /api paths answer 200 []; fixtures override FX_BASE/FX_SHELL/FX_ADMIN/FX_TC by longest matching prefix."""
        fx = {**FX_BASE, **FX_SHELL, **FX_ADMIN, **FX_TC, **(fixtures or {})}
        ctx = self.browser.new_context(viewport={"width": width, "height": height}, color_scheme=theme)
        ctx.add_init_script(f"try{{localStorage.setItem('portal-theme',{json.dumps(theme)})}}catch(e){{}}")
        calls = []

        def handle(route, request):
            u = request.url.split("://", 1)[-1]
            p = "/" + u.split("/", 1)[1] if "/" in u else "/"
            calls.append(request.method + " " + p)
            if p.startswith("/api/me"):
                return route.fulfill(status=401, json={"message": "unauthorized"}) if role is None else route.fulfill(json=ME[role])
            for k in sorted(fx, key=len, reverse=True):
                if p.startswith(k):
                    v = fx[k]
                    return v(route, request) if callable(v) else route.fulfill(json=v)
            return route.fulfill(json=[])
        ctx.route("**/api/**", handle)
        page = ctx.new_page()
        page.api_calls = calls
        page.goto(self.base + path)
        page.wait_for_timeout(700)
        return ctx, page

    def close(self):
        self.browser.close()


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def start_vite():
    port = free_port()
    proc = subprocess.Popen(["npx", "vite", "--host", "127.0.0.1", "--port", str(port), "--strictPort"], cwd=PORTAL_DIR,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}"
    for _ in range(120):
        try:
            urllib.request.urlopen(base, timeout=1); return proc, base
        except Exception:
            time.sleep(0.5)
    proc.kill(); raise SystemExit("vite did not start")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="shell,admin,tc")
    a = ap.parse_args()
    lists = {"shell": P3_SHELL, "admin": P3_ADMIN, "tc": P3_TC}
    proc, base = start_vite()
    out = []
    try:
        with sync_playwright() as pw:
            portal = Portal(pw, base)
            for name in a.only.split(","):
                for f in lists[name.strip()]:
                    try:
                        out.append(f(portal))
                    except Exception as e:
                        out.append({"id": f.__name__, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:300]})
                    r = out[-1]; print(("  PASS " if r["status"] == "pass" else "  FAIL ") + r["id"] + ("" if r["status"] == "pass" else f" {r.get('failed_checks')} {r.get('error', '')}"))
            portal.close()
    finally:
        proc.kill()
    (ROOT / "reports").mkdir(exist_ok=True)
    (ROOT / "reports" / "portal_v3.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
    n_ok = sum(r["status"] == "pass" for r in out)
    print(f"PORTAL-V3: {n_ok} passed, {len(out) - n_ok} failed")
    sys.exit(1 if n_ok != len(out) else 0)


if __name__ == "__main__":
    main()
