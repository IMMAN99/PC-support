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


def _ago(minutes):
    import datetime as dt
    return (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def _queue(mine=True, senior=True):
    def rq(i, mins, **kw):
        return {"id": f"q{i}", "code": f"PC-QQQ00{i}", "type": "remote", "category": "شبکه، اینترنت و وای‌فای", "os": "ویندوز ۱۰ / ۱۱", "tool": "anydesk",
                "description": "وای‌فای وصل نمی‌شود", "createdAt": _ago(mins), "isSample": False, "escalationNote": None, **kw}
    return {"isSenior": senior, "waiting": [rq(1, 5), rq(2, 30), rq(3, 120)], "escalated": [rq(4, 10, escalationNote="مشکل سخت")],
            "mine": {"id": "m1", "code": "PC-MINE01", "status": "in_progress"} if mine else None,
            "appointments": [{"id": "a1", "code": "PC-APT001", "appointmentKind": "office", "appointmentAt": "2026-12-01T07:30:00Z"}]}


def _cust(*pairs):
    return [{"code": c, "type": "remote", "status": st, "category": "ویروس، بدافزار و امنیت", "createdAt": _ago(60 * 24)} for c, st in pairs]


FX_TC.update({"/api/presence/": {"available": True, "onLeaveUntil": None}})
NOHS = "var d=document.documentElement;return d.scrollWidth<=d.clientWidth"


def tc_tech_queue_1440(portal):
    ctx, page = portal.page_for("technician", fixtures={"/api/queue": _queue(True)}, path="/technician")
    c = {}
    h1, sw = page.locator("h1").first.bounding_box(), page.locator(".switch-card").bounding_box()
    c["title_switch_one_row"] = ("pass" if h1["y"] < sw["y"] + sw["height"] and sw["y"] < h1["y"] + h1["height"] else "fail", f"{h1} {sw}")
    act = page.locator(".pv-active")
    txt = act.inner_text() if act.count() else ""
    link = act.get_by_role("link", name="ادامهٔ کار ←")
    c["active_band"] = ("pass" if "PC-MINE01" in txt and act.locator(".badge").count() == 1 and link.count() == 1
                        and (link.get_attribute("href") or "").endswith("/technician/requests/m1") else "fail", txt[:80])
    rows = page.locator("table.pv-table tbody tr")
    c["table_rows"] = ("pass" if rows.count() == 3 and page.locator("table.pv-table thead th").count() >= 5 else "fail", f"rows={rows.count()}")
    tiers = [page.locator("[data-testid=age]").nth(i).get_attribute("class") for i in range(3)]
    c["age_tiers"] = ("pass" if ["warn" in t for t in tiers] == [False, True, False] and "bad" in tiers[2] else "fail", str(tiers))
    btns = page.get_by_role("button", name="برداشتن")
    c["claim_disabled"] = ("pass" if btns.count() == 3 and all(btns.nth(i).is_disabled() for i in range(3))
                           and page.get_by_text("اول درخواست فعالت را تمام کن.").is_visible() else "fail", "")
    seg = page.locator(".seg").bounding_box()
    c["seg_tabs"] = ("pass" if page.get_by_role("tab").count() == 2 and seg["height"] < 80 else "fail", str(seg))
    c["appointments_card"] = ("pass" if page.get_by_role("heading", name="نوبت‌های حضوری من").is_visible() else "fail", "")
    c["no_hscroll"] = ("pass" if page.evaluate(f"(()=>{{{NOHS}}})()") else "fail", "")
    ctx.close()
    return result("tech_queue_1440", c)


def tc_tech_queue_390(portal):
    ctx, page = portal.page_for("technician", width=390, height=844, fixtures={"/api/queue": _queue(False)}, path="/technician")
    c = {}
    disp = page.locator("table.pv-table tbody tr").first.evaluate("e=>getComputedStyle(e).display")
    c["rows_are_cards"] = ("pass" if disp not in ("table-row", "") and page.locator("table.pv-table thead").evaluate("e=>getComputedStyle(e).display") != "table-header-group" else "fail", disp)
    c["no_hscroll"] = ("pass" if page.evaluate(f"(()=>{{{NOHS}}})()") else "fail", "")
    b = page.get_by_role("button", name="برداشتن").first.bounding_box()
    c["tap_44"] = ("pass" if b["height"] >= 44 else "fail", str(b))
    page.get_by_role("button", name="برداشتن").first.click()
    page.wait_for_timeout(400)
    c["claim_posts"] = ("pass" if "POST /api/queue/q1/claim" in page.api_calls else "fail", str([x for x in page.api_calls if "claim" in x]))
    ctx.close()
    return result("tech_queue_390", c)


def _cust_page(portal, rows, width=1440, role="customer", name=None):
    fx = {"/api/customer/requests": rows}
    ctx, page = portal.page_for(role, width=width, height=900 if width > 600 else 844, fixtures=fx, path="/customer")
    return ctx, page


def _cust_home(portal, w):
    c = {}
    ctx, page = _cust_page(portal, _cust(("PC-W00001", "waiting_customer"), ("PC-N00002", "new"), ("PC-I00003", "in_progress"), ("PC-R00004", "resolved")), w)
    c["greeting"] = ("pass" if page.get_by_role("heading", name="سلام سارا", exact=True).count() == 1 else "fail", page.locator("h1").first.inner_text())
    c["summary_1"] = ("pass" if page.get_by_text("یک درخواست منتظر جواب توست.").count() == 1 else "fail", "")
    chips = page.locator(".pv-chips button")
    got = [chips.nth(i).inner_text().replace("\n", " ") for i in range(chips.count())]
    c["chips"] = ("pass" if got == ["همه ۴", "منتظر جواب تو ۱", "در حال انجام ۲", "تمام‌شده ۱"] else "fail", str(got))
    cards = page.locator("li.req-card")
    c["waiting_first"] = ("pass" if "PC-W00001" in cards.first.inner_text() and "needs-reply" in cards.first.get_attribute("class")
                          and cards.first.evaluate("e=>getComputedStyle(e).borderTopWidth") == "2px" else "fail", "")
    link = cards.first.get_by_role("link", name="باز کردن ←")
    c["open_link"] = ("pass" if link.count() == 1 and link.get_attribute("href") == "/customer/requests/PC-W00001" else "fail", "")
    chips.nth(1).click()
    c["chip_filters"] = ("pass" if page.locator("li.req-card").count() == 1 and chips.nth(1).get_attribute("aria-pressed") == "true" else "fail", "")
    c["no_hscroll"] = ("pass" if page.evaluate(f"(()=>{{{NOHS}}})()") else "fail", "")
    ctx.close()
    return c


def tc_cust_home_1440(portal):
    return result("cust_home_1440", _cust_home(portal, 1440))


def tc_cust_home_390(portal):
    return result("cust_home_390", _cust_home(portal, 390))


def tc_cust_summary_3(portal):
    ctx, page = _cust_page(portal, _cust(("PC-A00001", "waiting_customer"), ("PC-A00002", "waiting_customer"), ("PC-A00003", "waiting_customer")))
    ok = page.get_by_text("۳ درخواست منتظر جواب توست.").count() == 1
    ctx.close()
    return result("cust_summary_3", {"summary_3": ("pass" if ok else "fail", "")})


def tc_cust_empty(portal):
    ctx, page = _cust_page(portal, [])
    c = {"welcome": ("pass" if page.locator(".welcome").count() == 1 else "fail", ""),
         "no_chips": ("pass" if page.locator(".pv-chips").count() == 0 else "fail", ""),
         "no_summary": ("pass" if page.get_by_text("منتظر جواب توست.").count() == 0 else "fail", "")}
    ctx.close()
    return result("cust_empty", c)


def tc_cust_only_cancelled(portal):
    ctx, page = _cust_page(portal, _cust(("PC-X00001", "cancelled"), ("PC-X00002", "resolved")))
    chips = page.locator(".pv-chips button")
    got = [chips.nth(i).inner_text().replace("\n", " ") for i in range(chips.count())]
    c = {"chips": ("pass" if got[:1] == ["همه ۲"] and "تمام‌شده ۲" in got else "fail", str(got)),
         "no_summary": ("pass" if page.get_by_text("منتظر جواب توست.").count() == 0 else "fail", "")}
    ctx.close()
    return result("cust_only_cancelled", c)


def tc_cust_no_name(portal):
    old = ME["customer"]["name"]
    ME["customer"]["name"] = ""
    try:
        ctx, page = _cust_page(portal, _cust(("PC-X00001", "new")))
        t = page.locator("h1").first.inner_text().strip()
        ctx.close()
    finally:
        ME["customer"]["name"] = old
    return result("cust_no_name", {"plain_greeting": ("pass" if t == "سلام" else "fail", t)})


P3_TC.extend([tc_tech_queue_1440, tc_tech_queue_390, tc_cust_home_1440, tc_cust_home_390, tc_cust_summary_3, tc_cust_empty, tc_cust_only_cancelled, tc_cust_no_name])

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
