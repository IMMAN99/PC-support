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
_REQ_ROWS = [{"id": f"r{i}", "code": f"PC-{i}AAAA", "type": "remote", "status": "new", "category": "software", "customerName": "مشتری با نام بسیار طولانی " * 2,
              "createdAt": "2026-11-19T08:00:00Z", "isSample": False, "unclaimedAlert": False, "assignee": None} for i in range(3)]
FX_SHELL = {
    "/api/admin/applications": [{"id": "ap1", "status": "submitted"}, {"id": "ap2", "status": "submitted"}],
    "/api/admin/requests": lambda route, req: route.fulfill(json=_REQ_ROWS if req.url.endswith("status=new") else {"items": _REQ_ROWS, "nextCursor": None, "total": 3, "mode": "all"}),
    "/api/admin/change-requests": [{"id": "c1", "status": "open"}, {"id": "c2", "status": "approved"}],
    "/api/admin/leave": [{"id": "l1", "status": "pending"}],
    "/api/queue": {"isSenior": True, "mine": None, "escalated": [], "appointments": [],
                   "waiting": [{"id": f"q{i}", "code": f"PC-{i}AAAA", "type": "remote", "category": "software", "os": None, "tool": None, "description": "مشکل نمونه",
                                "createdAt": "2026-11-19T08:00:00Z", "isSample": False, "escalationNote": None} for i in range(4)]},
    "/api/presence": {"online": 3},
}
SHELL_PENDING = {"/api/queue": lambda route, req: route.fulfill(status=403, json={"message": "FORBIDDEN"})}
ADMIN_GROUPS = {"کار": ["/admin", "/admin/requests", "/admin/work", "/admin/applications", "/admin/change-requests", "/admin/leave"],
                "افراد": ["/admin/admins", "/admin/account"], "سیستم": ["/admin/audit", "/admin/outbox"]}
ADMIN_BADGES = {"/admin/applications": 2, "/admin/requests": 3, "/admin/change-requests": 1, "/admin/leave": 1}
TECH_LINKS = ["/technician", "/technician/leave", "/technician/account", "/apply"]
PENDING_LINKS = ["/apply", "/technician/account"]
FOOT = "© ۱۴۰۵ پشتیبان پی‌سی"


def _rgba(s):
    import re
    n = [float(x) for x in re.findall(r"[\d.]+", s)]
    return (n + [1.0])[:4] if len(n) == 3 else n[:4]


def _lum(c):
    f = lambda v: (v / 255 / 12.92) if v / 255 <= 0.03928 else (((v / 255) + 0.055) / 1.055) ** 2.4
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])


def _ratio(a, b):
    la, lb = _lum(a), _lum(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


def _side(page):
    return page.evaluate("""() => { const s = document.querySelector('.pv-side'); if (!s) return null; const r = s.getBoundingClientRect(), cs = getComputedStyle(s);
      return {visible: cs.display !== 'none' && r.width > 0, right: r.right, width: r.width, vw: innerWidth,
        links: [...s.querySelectorAll('nav a')].map(a => ({href: new URL(a.href).pathname, cur: a.getAttribute('aria-current'), badge: (a.querySelector('.menu-count')||{}).textContent || ''})),
        groups: [...s.querySelectorAll('[role=group]')].map(g => g.getAttribute('aria-label')), text: s.textContent}; }""")


def _brands(page):
    return page.evaluate("() => [...document.querySelectorAll('.brand')].filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden').length")


def shell_admin_1440(portal):
    ctx, page = portal.page_for("admin", path="/admin/requests")
    sd = _side(page); fa = lambda n: str(n).translate(str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))
    c = {}
    c["side_visible_right"] = ("pass", "") if sd and sd["visible"] and sd["right"] > sd["vw"] - 2 else ("fail", str(sd and (sd["visible"], sd["right"])))
    hrefs = [l["href"] for l in sd["links"]] if sd else []
    want = [p for ps in ADMIN_GROUPS.values() for p in ps]
    c["all_links"] = ("pass", "") if sorted(hrefs) == sorted(want) else ("fail", str(hrefs))
    c["groups"] = ("pass", "") if sd and sd["groups"] == list(ADMIN_GROUPS) else ("fail", str(sd and sd["groups"]))
    cur = [l["href"] for l in sd["links"] if l["cur"] == "page"] if sd else []
    c["current"] = ("pass", "") if cur == ["/admin/requests"] else ("fail", str(cur))
    got = {l["href"]: l["badge"] for l in sd["links"] if l["badge"]} if sd else {}
    c["badges"] = ("pass", "") if got == {k: fa(v) for k, v in ADMIN_BADGES.items()} else ("fail", str(got))
    n = _brands(page)
    c["brand_once"] = ("pass", "") if n == 1 else ("fail", f"{n} visible brands")
    ctx.close(); return result("shell_admin_1440", c)


def shell_tech_1440(portal):
    ctx, page = portal.page_for("technician", path="/technician")
    sd = _side(page); c = {}
    hrefs = [l["href"] for l in sd["links"]] if sd else []
    c["links"] = ("pass", "") if sd and sd["visible"] and hrefs == TECH_LINKS else ("fail", str(hrefs))
    got = {l["href"]: l["badge"] for l in sd["links"] if l["badge"]} if sd else {}
    c["queue_badge"] = ("pass", "") if got == {"/technician": "۴"} else ("fail", str(got))
    n = _brands(page)
    c["brand_once"] = ("pass", "") if n == 1 else ("fail", f"{n} visible brands")
    ctx.close()
    ctx, page = portal.page_for("technician", path="/technician")
    page.api_calls.clear(); page.click(".pv-side a[href='/technician/leave']"); page.wait_for_timeout(500)
    k = page.api_calls.count("GET /api/queue")
    c["one_queue_call_per_route"] = ("pass", "") if k == 1 else ("fail", f"{k} /api/queue calls after one navigation")
    ctx.close(); return result("shell_tech_1440", c)


def tech_pending_shell(portal):
    ctx, page = portal.page_for("technician_pending", path="/apply", fixtures=SHELL_PENDING)
    sd = _side(page); c = {}
    hrefs = [l["href"] for l in sd["links"]] if sd else []
    c["links"] = ("pass", "") if sd and sd["visible"] and hrefs == PENDING_LINKS else ("fail", str(hrefs))
    c["no_badge"] = ("pass", "") if sd and not any(l["badge"] for l in sd["links"]) else ("fail", str(sd))
    err = page.evaluate("() => document.querySelectorAll('.note.bad, [role=alert]').length")
    c["no_error"] = ("pass", "") if err == 0 else ("fail", f"{err} error notes")
    ctx.close(); return result("tech_pending_shell", c)


def shell_customer_1440(portal):
    ctx, page = portal.page_for("customer", path="/customer")
    c = {}
    c["no_side"] = ("pass", "") if page.query_selector(".pv-side") is None else ("fail", "side menu present")
    hdr = page.evaluate("""() => { const h = document.querySelector('header.topbar'); return {links: [...h.querySelectorAll('nav.desk a')].map(a => a.textContent.trim()),
      cta: [...h.querySelectorAll('a')].some(a => a.textContent.trim() === 'درخواست جدید' && a.getClientRects().length)}; }""")
    c["links"] = ("pass", "") if hdr["links"] == ["درخواست‌ها", "اطلاعات من"] else ("fail", str(hdr["links"]))
    c["cta"] = ("pass", "") if hdr["cta"] else ("fail", "no CTA")
    ctx.close(); return result("shell_customer_1440", c)


def shell_phone_390(portal):
    c = {}
    for role, path, want in (("admin", "/admin", 10), ("technician", "/technician", 4), ("technician_pending", "/apply", 2), ("customer", "/customer", 2)):
        ctx, page = portal.page_for(role, width=390, height=800, path=path, fixtures=SHELL_PENDING if role == "technician_pending" else None)
        side = page.evaluate("() => { const s = document.querySelector('.pv-side'); return !!s && getComputedStyle(s).display !== 'none'; }")
        page.click("button.menu-btn"); page.wait_for_timeout(200)
        n = page.evaluate("() => [...document.querySelectorAll('#adminMenu a')].filter(a => a.getClientRects().length).length")
        ok = not side and n == want
        c[role] = ("pass", "") if ok else ("fail", f"side visible={side}, drawer links={n}, want {want}")
        ctx.close()
    return result("shell_phone_390", c)


def shell_drawer_name(portal):
    ctx, page = portal.page_for("admin", width=390, height=800, path="/admin")
    page.click("button.menu-btn"); page.wait_for_timeout(200)
    r = page.evaluate("""() => { const e = document.querySelector('.menu-who'); return e && {text: e.textContent.trim(), hidden: !!e.closest('[aria-hidden=true]'), before: getComputedStyle(e, '::before').content}; }""")
    ctx.close()
    ok = r and r["text"] == ME["admin"]["name"] and not r["hidden"] and r["before"] in ("none", "normal", '""')
    return result("shell_drawer_name", {"name_is_a_real_text_node": ("pass", "") if ok else ("fail", str(r))})


def shell_entry_glass(portal):
    from PIL import Image
    import io
    c = {}
    for theme in ("light", "dark"):
        for width, path in ((1440, "/signin"), (390, "/customer/signin")):
            ctx, page = portal.page_for(None, theme=theme, width=width, path=path)
            b = page.evaluate("() => { const cs = getComputedStyle(document.querySelector('.entry-side')); return [cs.backgroundColor, cs.backdropFilter || cs.webkitBackdropFilter]; }")
            els = page.evaluate("""() => [...document.querySelectorAll('.entry-side h1, .entry-side .lead, .entry-side li, .entry-side .entry-back')].filter(e => e.getClientRects().length)
              .map((e, i) => { e.dataset.pvc = i; const r = e.getBoundingClientRect(); return {i, color: getComputedStyle(e).color, x: r.x, y: r.y + scrollY, w: r.width, h: r.height}; })""")
            worst = 99.0
            for e in els:
                page.evaluate("i => { const e = document.querySelector(`[data-pvc='${i}']`); e.style.color = 'transparent'; e.querySelectorAll('.ic').forEach(x => x.style.visibility = 'hidden'); }", e["i"])
                png = page.screenshot(full_page=True, clip={"x": max(e["x"], 0), "y": e["y"], "width": max(1, min(e["w"], 1400)), "height": max(1, e["h"])})
                px = list(Image.open(io.BytesIO(png)).convert("RGB").get_flattened_data())[::5] or [(0, 0, 0)]
                worst = min(worst, min(_ratio(_rgba(e["color"])[:3], p) for p in px))
                page.evaluate("i => document.querySelector(`[data-pvc='${i}']`).style.color = ''", e["i"])
            a = _rgba(b[0])
            tag = f"{theme}_{width}"
            c[tag + "_glass"] = ("pass", "") if a[3] < 0.9 and b[1] not in ("", "none") else ("fail", str(b))
            c[tag + "_contrast"] = ("pass", f"{worst:.2f}") if els and worst >= 4.5 else ("fail", f"{len(els)} texts, worst {worst:.2f}")
            ctx.close()
    return result("shell_entry_glass", c)


def shell_glass(portal):
    c = {}
    for theme in ("light", "dark"):
        ctx, page = portal.page_for("admin", theme=theme, path="/admin")
        h = page.evaluate("() => { const cs = getComputedStyle(document.querySelector('header.topbar')); return [cs.backgroundColor, cs.backdropFilter || cs.webkitBackdropFilter, document.documentElement.dataset.theme]; }")
        a = _rgba(h[0]); dark_ok = (a[0] < 100) == (theme == "dark")
        c[theme] = ("pass", "") if a[3] < 0.9 and h[1] not in ("", "none") and h[2] == theme and dark_ok else ("fail", str(h))
        ctx.close()
    return result("shell_glass", c)


def shell_foot(portal):
    c = {}
    for name, role, path in (("signed_in", "admin", "/admin"), ("signed_out", None, "/customer/signin")):
        ctx, page = portal.page_for(role, path=path)
        t = page.evaluate("() => [...document.querySelectorAll('.pv-foot')].map(e => e.textContent.trim())")
        c[name] = ("pass", "") if t == [FOOT] else ("fail", str(t))
        ctx.close()
    return result("shell_foot", c)


def portal_bg_contrast(portal):
    from PIL import Image
    import io
    c = {}
    for theme in ("light", "dark"):
        for role, path in ((None, "/customer/signin"), ("admin", "/admin"), ("customer", "/customer")):
            ctx, page = portal.page_for(role, theme=theme, path=path)
            n = page.evaluate("() => getComputedStyle(document.body, '::before').backgroundImage.split('radial-gradient').length - 1")
            els = page.evaluate("""() => [...document.querySelectorAll('main h1, main .lead')].filter(e => !e.closest('.card, .tile, .pp-card') && e.getClientRects().length)
              .map((e, i) => { e.dataset.pvc = i; const r = e.getBoundingClientRect(); return {i, color: getComputedStyle(e).color, x: r.x, y: r.y + scrollY, w: r.width, h: r.height}; })""")
            worst = 99.0
            for e in els:
                page.evaluate("i => { const e = document.querySelector(`[data-pvc='${i}']`); e.style.color = 'transparent'; }", e["i"])
                png = page.screenshot(full_page=True, clip={"x": max(e["x"], 0), "y": e["y"], "width": max(1, min(e["w"], 1400)), "height": max(1, e["h"])})
                img = Image.open(io.BytesIO(png)).convert("RGB"); fg = _rgba(e["color"])[:3]
                px = list(img.get_flattened_data())[::7] or [(0, 0, 0)]
                worst = min(worst, min(_ratio(fg, p) for p in px))
                page.evaluate("i => { document.querySelector(`[data-pvc='${i}']`).style.color = ''; }", e["i"])
            tag = f"{theme}_{role or 'out'}"
            c[tag + "_gradients"] = ("pass", "") if n >= 4 else ("fail", f"{n} radial gradients")
            # the glows must be painted, not only declared: the top-right glow area differs from the flat page colour
            vp = page.viewport_size
            shot = Image.open(io.BytesIO(page.screenshot(clip={"x": vp["width"] - 120, "y": 70, "width": 100, "height": 40}))).convert("RGB")
            flat = _rgba(page.evaluate("() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() && getComputedStyle(document.documentElement).backgroundColor"))[:3]
            diff = max(max(abs(p[k] - flat[k]) for k in range(3)) for p in list(shot.get_flattened_data())[::5])
            c[tag + "_glow_painted"] = ("pass", f"max channel diff {diff}") if diff >= 6 else ("fail", f"flat page colour, max channel diff {diff}")
            c[tag + "_contrast"] = ("pass", f"{worst:.2f}") if els and worst >= 4.5 else ("fail", f"{len(els)} texts, worst {worst:.2f}")
            ctx.close()
    return result("portal_bg_contrast", c)


def shell_keyboard(portal):
    c = {}
    for theme in ("light", "dark"):
        ctx, page = portal.page_for("admin", theme=theme, path="/admin")
        seen, rings = set(), []
        for _ in range(45):
            page.keyboard.press("Tab")
            f = page.evaluate("""() => { const e = document.activeElement, cs = getComputedStyle(e), inside = !!e.closest('.pv-side');
              return {side: inside, href: e.getAttribute('href'), ring: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2, hdr: !!e.closest('header'), tag: e.tagName + ':' + (e.getAttribute('href') || e.className)}; }""")
            if f["side"] and f["href"]: seen.add(f["href"])
            if not f["tag"].startswith("BODY"): rings.append(f["ring"] or f["tag"])   # Tab wrapped past the last stop
        want = {p for ps in ADMIN_GROUPS.values() for p in ps}
        c[theme + "_reaches_all"] = ("pass", "") if want <= seen else ("fail", f"missing {sorted(want - seen)}")
        c[theme + "_ring"] = ("pass", "") if all(r is True for r in rings) else ("fail", f"no ring on {[r for r in rings if r is not True]}")
        ctx.close()
    return result("shell_keyboard", c)


def _ring_ratio(page, sel):
    """Focus `sel` with the keyboard, then compare the ring colour with the pixels on both sides of it (worst ratio)."""
    from PIL import Image
    import io
    page.keyboard.press("Tab")
    page.evaluate("s => document.querySelector(s).focus()", sel)
    page.wait_for_timeout(150)
    f = page.evaluate("""s => { const e = document.querySelector(s); e.scrollIntoView({block: 'center'}); const cs = getComputedStyle(e), r = e.getBoundingClientRect();
      return {style: cs.outlineStyle, w: parseFloat(cs.outlineWidth), off: parseFloat(cs.outlineOffset), color: cs.outlineColor, l: r.left, y: r.top + r.height / 2}; }""", sel)
    if f["style"] == "none" or f["w"] < 2:
        return 0.0
    f = page.evaluate("""s => { const e = document.querySelector(s), r = e.getBoundingClientRect(), cs = getComputedStyle(e); return {l: r.left, y: r.top + r.height / 2, off: parseFloat(cs.outlineOffset), w: parseFloat(cs.outlineWidth), color: cs.outlineColor}; }""", sel)
    img = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
    ring = _rgba(f["color"])[:3]
    outer = f["l"] - f["off"] - f["w"] - 2     # just outside the ring (the element is on the left edge of nothing: use its left edge)
    inner = f["l"] - f["off"] + 2              # just inside it (offset > 0 means the gap, still next to the ring)
    px = [img.getpixel((int(max(0, min(img.width - 1, x))), int(f["y"]))) for x in (outer, inner)]
    return min(_ratio(ring, p) for p in px)


def shell_ring_contrast(portal):
    c = {}
    for theme in ("light", "dark"):
        ctx, page = portal.page_for("admin", theme=theme, path="/admin")
        for name, sel in (("header_button", "header.topbar button.btn-ghost"), ("side_link", ".pv-side nav a:not([aria-current])"),
                          ("side_current", ".pv-side nav a[aria-current=page]"), ("page_card", "a.tile")):
            r = _ring_ratio(page, sel)
            c[f"{theme}_{name}"] = ("pass", f"{r:.2f}") if r >= 3 else ("fail", f"ring {r:.2f}:1 against its neighbours")
        ctx.close()
    return result("shell_ring_contrast", c)


def shell_fit_900_1100(portal):
    c = {}
    old = ME["admin"]
    ME["admin"] = {**old, "name": "محمدحسین عبدالرحمانی " * 3}
    try:
        for w in (900, 1000, 1100, 1440):
            for path in ("/admin", "/admin/requests", "/admin/audit"):
                ctx, page = portal.page_for("admin", width=w, path=path)
                o = page.evaluate("() => document.documentElement.scrollWidth - innerWidth")
                c[f"{w}{path}"] = ("pass", "") if o <= 0 else ("fail", f"overflow {o}px")
                ctx.close()
    finally:
        ME["admin"] = old
    return result("shell_fit_900_1100", c)


def shell_phone_fit(portal):
    c = {}
    saved = dict(ME)
    long_name = "محمدحسین عبدالرحمانی " * 3
    for k in ("admin", "technician", "technician_pending", "customer"):
        ME[k] = {**saved[k], "name": long_name[:60]}
    try:
        for role, path in (("admin", "/admin"), ("technician", "/technician"), ("technician_pending", "/apply"), ("customer", "/customer"), (None, "/customer/signin")):
            for w in (320, 360, 390):
                ctx, page = portal.page_for(role, width=w, height=700, path=path, fixtures=SHELL_PENDING if role == "technician_pending" else None)
                r = page.evaluate("""() => ({over: document.documentElement.scrollWidth - innerWidth,
                  out: [...document.querySelectorAll('header.topbar a, header.topbar button, header.topbar .who')].filter(e => e.getClientRects().length && !e.closest('#adminMenu'))
                    .map(e => [e.className || e.tagName, e.getBoundingClientRect()]).filter(([, b]) => b.left < -0.5 || b.right > innerWidth + 0.5).map(([n]) => n)})""")
                c[f"{role}_{w}"] = ("pass", "") if r["over"] <= 1 and not r["out"] else ("fail", f"overflow {r['over']}px, outside: {r['out']}")
                ctx.close()
    finally:
        ME.update(saved)
    return result("shell_phone_fit", c)


P3_SHELL += [shell_phone_fit, shell_admin_1440, shell_tech_1440, tech_pending_shell, shell_customer_1440, shell_phone_390, shell_drawer_name, shell_entry_glass, shell_glass, shell_foot,
             portal_bg_contrast, shell_keyboard, shell_ring_contrast, shell_fit_900_1100]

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
# The real POST rows: actorName set (null for a deleted actor); the first two are the self-written audit.viewed rows, which the feed must hide.
_FEED = [{**a, "action": "audit.viewed", "actorName": "مدیر نمونه", "actorRole": "admin"} for a in _AUDIT[:2]] + \
        [{**a, "actorName": "رضا کریمی" if i % 3 == 0 else None, "actorRole": "technician" if i % 3 == 0 else None} for i, a in enumerate(_AUDIT)]
_SEARCH = lambda items: {"items": items, "nextCursor": None, "total": len(items), "mode": "exact"}
FX_ADMIN = {
    "/api/admin/applications/search": _SEARCH(_APPS),
    "/api/admin/applications": _APPS,
    "/api/admin/requests/search": _SEARCH(_REQS),
    "/api/admin/requests": _REQS,
    "/api/admin/change-requests": _CRS,
    "/api/admin/leave": _LV,
    "/api/admin/audit/search": _SEARCH(_FEED),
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
        c["«آخرین فعالیت‌ها» 8 entries with audit wording, actor name shown, no «دیده شد» rows"] = ("pass" if n_act == 8 and "درخواست مشتری ثبت شد" in act.inner_text()
            and "رضا کریمی" in act.inner_text() and "گزارش فعالیت دیده شد" not in act.inner_text() else "fail", (n_act, act.inner_text()[:80]))
        c["«همه ←» links in both blocks"] = ("pass" if blk.get_by_role("link", name="همه ←").count() == 1 and act.get_by_role("link", name="همه ←").get_attribute("href") == "/admin/audit" else "fail", "")
        calls = [x for x in page.api_calls if x.startswith("GET /api/admin") or x.startswith("POST /api/admin")]
        audit = [x for x in calls if x.startswith("POST /api/admin/audit/search")]
        old_get = [x for x in calls if x.startswith("GET /api/admin/audit")]
        queues = {q: sum(x.startswith("GET " + q) for x in calls) for q in ("/api/admin/applications?status=needs_action", "/api/admin/requests?status=new", "/api/admin/change-requests", "/api/admin/leave")}
        extra = [x for x in calls if not x.startswith("POST /api/admin/audit/search") and not any(x.startswith("GET " + q) for q in queues)]
        c["API calls: same four queues (App bar + page) plus one POST /api/admin/audit/search, no GET /api/admin/audit"] = ("pass" if len(audit) == 1 and not old_get and all(1 <= v <= 4 for v in queues.values()) and not extra else "fail", (audit, old_get, queues, extra))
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


def admin_overview_empty(portal):
    empty = {"/api/admin/applications": [], "/api/admin/requests": [], "/api/admin/change-requests": [], "/api/admin/leave": [], "/api/admin/audit/search": _SEARCH([])}
    c = {}
    for w in (1440, 390):
        ctx, page = portal.page_for("admin", width=w, path="/admin", fixtures=empty)
        try:
            page.wait_for_timeout(400)
            h = [page.get_by_role("heading", name=n).count() for n in ("منتظر تو", "آخرین فعالیت‌ها")]
            c[f"@{w} both blocks hidden when empty"] = ("pass" if h == [0, 0] else "fail", h)
            c[f"@{w} tiles still shown"] = ("pass" if page.locator("a.tile").count() == 4 and _no_hscroll(page) else "fail", "")
        finally:
            ctx.close()
    return result("admin_overview_empty", c)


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


P3_ADMIN += [admin_overview_1440, admin_overview_390, admin_overview_empty, admin_lists]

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
    row, btn = page.locator("table.pv-table tbody tr").first, page.get_by_role("button", name="برداشتن").first
    g = row.evaluate("""r => { const b = r.getBoundingClientRect(), t = r.querySelector('button').getBoundingClientRect();
      const labs = [...r.querySelectorAll('td[data-label]:not([data-label=""])')].map(td => [getComputedStyle(td, '::before').content, td.getBoundingClientRect().left]);
      return {rowW: b.width, btnW: t.width, labs}; }""")
    c["claim_spans_card"] = ("pass" if g["btnW"] >= g["rowW"] - 40 else "fail", f"button {g['btnW']:.0f} of card {g['rowW']:.0f}")
    c["labels_no_colon"] = ("pass" if all(":" not in l[0] for l in g["labs"]) else "fail", str([l[0] for l in g["labs"]]))
    btn.click()
    page.wait_for_timeout(400)
    c["claim_posts"] = ("pass" if "POST /api/queue/q1/claim" in page.api_calls else "fail", str([x for x in page.api_calls if "claim" in x]))
    ctx.close()
    return result("tech_queue_390", c)


def _cust_page(portal, rows, width=1440, role="customer", name=None):
    fx = {"/api/customer/requests": rows}
    ctx, page = portal.page_for(role, width=width, height=900 if width > 600 else 844, fixtures=fx, path="/customer")
    return ctx, page


def _zero_chip_ok(page):
    """«همه» stays enabled; any chip with count 0 is disabled/aria-disabled; chips with rows stay enabled."""
    return page.evaluate("""() => [...document.querySelectorAll('.pv-chips button')].every((b, i) => {
      const n = +b.querySelector('.pv-chip-n').textContent.replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)), off = b.disabled || b.getAttribute('aria-disabled') === 'true';
      return i === 0 ? !off : (n === 0) === off; })""")


def tc_cust_zero_chips(portal):
    ctx, page = _cust_page(portal, _cust(("PC-N00001", "new"), ("PC-I00002", "in_progress")))
    ok = _zero_chip_ok(page) and page.locator(".pv-chips button[disabled], .pv-chips button[aria-disabled=true]").count() == 2   # «منتظر جواب تو» and «تمام‌شده»
    page.locator(".pv-chips button", has_text="منتظر جواب تو").click(force=True); page.wait_for_timeout(150)
    still = page.locator("li.req-card").count() == 2
    ctx.close()
    return result("cust_zero_chips", {"zero_chips_disabled": ("pass" if ok else "fail", ""), "click_does_nothing": ("pass" if still else "fail", "")})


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
    c["chip_zero_not_clickable"] = ("pass" if _zero_chip_ok(page) else "fail", "")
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


P3_TC.extend([tc_tech_queue_1440, tc_tech_queue_390, tc_cust_home_1440, tc_cust_home_390, tc_cust_summary_3, tc_cust_empty, tc_cust_only_cancelled, tc_cust_no_name, tc_cust_zero_chips])

# ---------- end V3 phase 3: tech-customer ----------


def result(tid, checks):
    """checks: name -> ("pass"|"fail", detail). Same shape as tools/site_smoke.py results."""
    failed = [k for k, (st, _) in checks.items() if st != "pass"]
    return {"id": tid, "status": "fail" if failed else "pass", "failed_checks": failed,
            "checks": {k: {"status": st, "detail": d} for k, (st, d) in checks.items()}}


class Portal:
    def __init__(self, pw, base):
        self.base, self.browser, self.part = base, pw.chromium.launch(), None

    def page_for(self, role, theme="light", width=1440, height=900, path="/", fixtures=None):
        """A new page signed in as role (None = signed out). Returns (context, page); close the context when done.
        Unknown /api paths answer 200 []; uses FX_BASE + the running part's FX_* + fixtures, longest matching prefix first."""
        fx = {**FX_BASE, **{"shell": FX_SHELL, "admin": FX_ADMIN, "tc": FX_TC}.get(self.part, {}), **(fixtures or {})}   # each part sees only its own fixtures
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
                portal.part = name.strip()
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
