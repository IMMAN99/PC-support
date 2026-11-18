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


def _iso(day, hour=9):
    return f"2026-11-{day:02d}T{hour:02d}:00:00.000Z"


_APPS = [{"id": f"ap{i}", "status": "submitted", "submittedAt": _iso(10 + i), "createdAt": _iso(1), "user": {"name": f"متقاضی {i}", "email": f"a{i}@example.test", "isSenior": False}} for i in range(3)]
_REQS = [{"id": f"rq{i}", "code": f"PC-{100 + i}", "type": "remote", "status": "new", "category": "ویندوز", "customerName": f"مشتری {i}", "createdAt": _iso(12 + i), "isSample": False,
          "unclaimedAlert": False, "assignee": None} for i in range(4)]
_CRS = [{"id": f"cr{i}", "subject": "name", "note": "x", "newName": "نام", "hasFile": False, "status": "open", "reason": None, "createdAt": _iso(5 + i), "decidedAt": None,
         "user": {"id": "u", "name": f"کارشناس {i}", "email": "t@example.test"}} for i in range(2)]
_LV = [{"id": f"lv{i}", "startsAt": _iso(25 + i), "hours": 3, "reason": "سفر", "status": "pending", "decisionReason": None, "createdAt": _iso(8 + 6 * i), "endRequestedAt": None,
        "endRequestReason": None, "endDecision": None, "endDecisionReason": None, "endedAt": None, "technician": {"id": "t", "name": f"تکنسین {i}"}, "overlaps": []} for i in range(2)]
_AUDIT = [{"id": f"au{i}", "action": "request.created", "actorId": None, "target": f"t{i}", "details": {}, "ip": "1.1.1.1", "createdAt": _iso(18, 20 - i)} for i in range(10)]
_SEARCH = lambda items: {"items": items, "nextCursor": None, "total": len(items), "mode": "exact"}
FX_ADMIN = {
    "/api/admin/applications/search": _SEARCH(_APPS),
    "/api/admin/applications": _APPS,
    "/api/admin/requests/search": _SEARCH(_REQS),
    "/api/admin/requests": _REQS,
    "/api/admin/change-requests": _CRS,
    "/api/admin/leave": _LV,
    "/api/admin/audit/search": _SEARCH([{**a, "actorName": None, "actorRole": None} for a in _AUDIT[:3]]),
    "/api/admin/audit": _AUDIT,
    "/api/admin/admins": [{"id": "a1", "name": "مدیر نمونه", "email": "admin@example.test", "twoFactorEnabled": True, "banned": False, "createdAt": _iso(1)},
                          {"id": "a2", "name": "مدیر دوم", "email": "b@example.test", "twoFactorEnabled": False, "banned": False, "createdAt": _iso(2)}],
    "/api/dev/outbox": [{"id": "m1", "channel": "sms", "recipient": "0912", "subject": "کد", "body": "123456", "createdAt": _iso(3)}],
}
# Expected «منتظر تو»: the 8 newest creation times across the four queues, newest first.
_ALL = [("درخواست همکاری", a["user"]["name"], a["submittedAt"] or a["createdAt"], f"/admin/applications/{a['id']}") for a in _APPS] + \
       [("درخواست مشتری", r["customerName"], r["createdAt"], f"/admin/requests/{r['id']}") for r in _REQS] + \
       [("درخواست اصلاح", c["user"]["name"], c["createdAt"], f"/admin/change-requests/{c['id']}") for c in _CRS] + \
       [("مرخصی", v["technician"]["name"], v["createdAt"], "/admin/leave") for v in _LV]
_TOP8 = sorted(_ALL, key=lambda x: x[2], reverse=True)[:8]
_TILES = [("درخواست همکاری برای بررسی", "/admin/applications", "۳"), ("درخواست مشتری بدون کارشناس", "/admin/requests?status=new", "۴"),
          ("درخواست اصلاح باز", "/admin/change-requests", "۲"), ("مرخصی در انتظار تصمیم", "/admin/leave", "۲")]


def _no_hscroll(page):
    return page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")


def _overview(portal, width, theme="light"):
    ctx, page = portal.page_for("admin", theme=theme, width=width, path="/admin")
    c = {}
    try:
        page.wait_for_timeout(500)
        for label, href, n in _TILES:
            a = page.locator("a.tile", has_text=label)
            ok = a.count() == 1 and a.first.get_attribute("href") == href and n in a.first.inner_text()
            c[f"stat «{label}» {n} → {href}"] = ("pass" if ok else "fail", a.count())
        blk = page.locator("section", has=page.get_by_role("heading", name="منتظر تو"))
        rows = blk.locator("tbody tr")
        got = [(rows.nth(i).inner_text(), rows.nth(i).locator("a").last.get_attribute("href")) for i in range(rows.count())]
        order_ok = len(got) == 8 and all(name in t and href == h for (_, name, _, href), (t, h) in zip(_TOP8, got))
        c["«منتظر تو»: 8 rows newest first, links to existing pages"] = ("pass" if order_ok else "fail", [g[0].replace("\n", " ")[:30] for g in got])
        c["«منتظر تو» is a table.pv-table"] = ("pass" if blk.locator("table.pv-table").count() == 1 else "fail", "")
        act = page.locator("section", has=page.get_by_role("heading", name="آخرین فعالیت‌ها"))
        n_act = act.locator("li").count()
        c["«آخرین فعالیت‌ها» ≤ 8 entries with audit wording"] = ("pass" if 1 <= n_act <= 8 and "درخواست مشتری ثبت شد" in act.inner_text() else "fail", n_act)
        c["«همه ←» links in both blocks"] = ("pass" if blk.get_by_role("link", name="همه ←").count() == 1 and act.get_by_role("link", name="همه ←").get_attribute("href") == "/admin/audit" else "fail", "")
        calls = [x for x in page.api_calls if x.startswith("GET /api/admin") or x.startswith("POST /api/admin")]
        audit = [x for x in calls if x.startswith("GET /api/admin/audit")]
        queues = {q: sum(x.startswith("GET " + q) for x in calls) for q in ("/api/admin/applications?status=needs_action", "/api/admin/requests?status=new", "/api/admin/change-requests", "/api/admin/leave")}
        extra = [x for x in calls if not x.startswith("GET /api/admin/audit") and not any(x.startswith("GET " + q) for q in queues)]
        c["API calls: same four queues (App bar + page) plus /api/admin/audit once"] = ("pass" if len(audit) == 1 and all(1 <= v <= 4 for v in queues.values()) and not extra else "fail", (audit, queues, extra))
        c["no page-level horizontal scroll"] = ("pass" if _no_hscroll(page) else "fail", "")
        if width < 900:
            d = rows.first.evaluate("e => getComputedStyle(e).display")
            c["rows are cards on phone"] = ("pass" if d != "table-row" else "fail", d)
    finally:
        ctx.close()
    return c


def admin_overview_1440(portal):
    return result("admin_overview_1440", {**_overview(portal, 1440), **{k + " (dark)": v for k, v in _overview(portal, 1440, "dark").items() if k.startswith("no page")}})


def admin_overview_390(portal):
    return result("admin_overview_390", _overview(portal, 390))


_LISTS = ["/admin/requests", "/admin/applications", "/admin/change-requests", "/admin/leave", "/admin/audit", "/admin/admins", "/admin/outbox"]


def admin_lists(portal):
    c = {}
    for width in (1440, 390):
        for path in _LISTS:
            ctx, page = portal.page_for("admin", width=width, path=path)
            try:
                page.wait_for_timeout(300)
                t = page.locator("table.pv-table")
                tr = t.locator("tbody tr").first
                disp = tr.evaluate("e => getComputedStyle(e).display") if t.count() else ""
                ok = t.count() >= 1 and tr.count() == 1 and (disp == "table-row" if width == 1440 else disp != "table-row") and _no_hscroll(page)
                c[f"{path} @{width}: table.pv-table {'rows' if width == 1440 else 'cards'}"] = ("pass" if ok else "fail", (t.count(), disp))
            finally:
                ctx.close()
    return result("admin_lists", c)


P3_ADMIN += [admin_overview_1440, admin_overview_390, admin_lists]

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
