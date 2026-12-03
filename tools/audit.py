#!/usr/bin/env python3
"""
Regression audit for the offline bundle of پشتیبان پی‌سی.

Renders the generated offline HTML in headless Chromium and prints a PASS/FAIL report.
Run from the repository root: python3 tools/audit.py
Input/output paths are resolved relative to this script. Install development requirements and Chromium first; see README.md.
"""
import asyncio, datetime, os, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE_HTML = ROOT / "پشتیبان_رایانه.html"
SITE_JS = [ROOT / "assets/js/site" / n for n in ("actions.js", "consent.js", "app.js", "motion.js")]


def source_text():
    """The editable source: the HTML plus the page scripts that QA-1 moved to assets/js/site/."""
    return "\n".join(f.read_text(encoding="utf-8") for f in [SOURCE_HTML, *SITE_JS])
OFFLINE_HTML = ROOT / "پیش‌نمایش_آفلاین.html"
FILE = OFFLINE_HTML.as_uri()
ok, bad, info = [], [], []

def check(cond, label, detail=""):
    (ok if cond else bad).append(f"{label}{(' — ' + detail) if detail else ''}")

def note(label, detail):
    info.append(f"{label} — {detail}")

# ---------- S5: mocked public API (the real one is tested in backend/test and tools/site_e2e.py) ----------
API_BASE = "http://api.test"
PORTAL = "http://portal.test"   # L: the login menu links to the portal; a trailing slash in the setting must be stripped
LANG_Q = "?lang=fa"             # W2 task 16 (spec 5.6): portal links carry the shown language; these checks run in Persian
PRIVACY_LINE = "اطلاعاتت فقط برای پیگیری همین درخواست استفاده می‌شود و ۱۲ ماه بعد از پایان کار پاک می‌شود."
# B: the mock models the customer session itself (api.test is cross-origin, so no cookie flows there).
# "customer" is the signed-in customer or None; the main page starts signed in so the older form checks keep
# posting directly; group B uses its own context and signs in through the popup.
# W1A: a "customer" may carry "role" (staff browser → /api/requests 403 CUSTOMERS_ONLY), and verify answers 403 while a
# session exists, as the real server's hook does (a sign-in code is refused for a signed-in browser).
API = {"presence": None, "mode": "ok", "bodies": [], "requests": {}, "calls": [],
       "customer": {"phone": "09000000000", "name": ""}, "otp": "123456", "otp_mode": "ok", "verify_mode": "ok",
       "otp_bodies": [], "verify_bodies": [], "signin_name": ""}
CORS = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Accept",
        "Access-Control-Allow-Methods": "GET, POST"}

async def api_route(route):
    import json
    req = route.request
    path = req.url[len(API_BASE):]
    if req.method == "OPTIONS":
        return await route.fulfill(status=204, headers=CORS)
    API["calls"].append(f"{req.method} {path}")
    if API["mode"] == "down":
        return await route.abort("connectionrefused")

    def reply(status, body):
        return route.fulfill(status=status, headers=CORS, content_type="application/json", body=json.dumps(body))
    if path == "/api/presence" and req.method == "GET":
        return await (reply(503, {"message": "API_UNREACHABLE"}) if API["presence"] is None
                      else reply(200, {"online": API["presence"]}))
    if path == "/api/human-check" and req.method == "GET":   # a real SHA-256 puzzle (answer 7, maxNumber 50); the mocked POST routes never verify it
        import hashlib
        salt = "expires=9999999999&audit"
        return await reply(200, {"algorithm": "SHA-256", "challenge": hashlib.sha256((salt + "7").encode()).hexdigest(),
                                 "salt": salt, "maxNumber": 50, "signature": "audit"})
    body = json.loads(req.post_data or "{}")
    if path == "/api/auth/get-session" and req.method == "GET":
        c = API["customer"]
        return await reply(200, {"session": {"id": "s1"}, "user": {"role": c.get("role", "customer"), "phoneNumber": c["phone"],
                                                                   "name": c["name"]}} if c else None)
    if path == "/api/auth/phone-number/send-otp" and req.method == "POST":
        API["otp_bodies"].append(body)
        if API["otp_mode"] == "too_many":
            return await reply(429, {"code": "TOO_MANY_REQUESTS", "message": "TOO_MANY_CODES"})
        return await reply(200, {"message": "code sent"})
    if path == "/api/auth/phone-number/verify" and req.method == "POST":
        API["verify_bodies"].append(body)
        if API["customer"]:
            return await reply(403, {"code": "FORBIDDEN", "message": "updatePhoneNumber required"})
        if API["verify_mode"] == "locked":
            return await reply(403, {"code": "TOO_MANY_ATTEMPTS", "message": "Too many attempts"})
        if body.get("code") != API["otp"]:
            return await reply(400, {"code": "INVALID_OTP", "message": "Invalid OTP"})
        API["customer"] = {"phone": body.get("phoneNumber", ""), "name": API["signin_name"]}
        return await reply(200, {"status": True, "token": "t", "user": {"role": "customer",
                                                                       "phoneNumber": body.get("phoneNumber"), "name": API["signin_name"]}})
    if path == "/api/auth/sign-out" and req.method == "POST":
        API["customer"] = None
        return await reply(200, {"success": True})
    if path == "/api/requests" and req.method == "POST":
        if not API["customer"]:
            return await reply(401, {"message": "PHONE_CODE_REQUIRED"})
        if API["customer"].get("role", "customer") != "customer":
            return await reply(403, {"message": "CUSTOMERS_ONLY", "statusCode": 403})
        API["bodies"].append(body)
        if API["mode"] == "lost":   # LA: the server made the request but the answer never arrived (slow line, timeout)
            return await route.abort("timedout")
        if API["mode"] == "busy":
            return await reply(429, {"message": "ThrottlerException: Too Many Requests"})
        code = f"PC-TS{len(API['bodies']):04d}"
        API["requests"][code] = {"phone": API["customer"]["phone"], "type": body.get("type"), "status": "new",
                                 "publicNote": None, "appointment": None}
        return await reply(201, {"code": code})
    if path == "/api/requests/track" and req.method == "POST":
        r = API["requests"].get(body.get("code"))
        if not r or not r["phone"].endswith(body.get("last4", "-")):
            return await reply(404, {"message": "NOT_FOUND", "statusCode": 404})
        return await reply(200, {"code": body["code"], "type": r["type"], "status": r["status"],
                                 "publicNote": r["publicNote"], "appointment": r["appointment"]})
    return await reply(404, {"message": "NOT_FOUND"})


# ======================================================================================================
# W2 static checks: `python3 tools/audit.py --w2`. A separate branch of the CLI; the legacy run below is unchanged.
# A precondition that is missing (en.js, the copy-status file, a token) is a FAIL, never a skip.
# ======================================================================================================
W2_EARLY_SCRIPTS = ("assets/js/ai/guide-knowledge.js", "assets/js/ai/local-guide.js", "assets/js/site/actions.js")
W2_NON_KEY_JS = {"actions.js", "i18n.js"}          # the t() engine itself and the early dispatcher define no keys of their own
W2_FA_BASELINE = ROOT / "tools/fixtures/w2_fa_baseline.json"
W2_STATUS = ROOT / "tools/i18n_copy_status.json"
W2_RESERVED = ROOT / "tools/i18n_reserved.txt"
W2_EN, W2_FA = ROOT / "assets/i18n/en.js", ROOT / "assets/i18n/fa.js"
W2_ARABIC = re.compile(r"[؀-ۿ]")


def w2_read(p):
    return Path(p).read_text(encoding="utf-8") if Path(p).exists() else None


def w2_table(path):
    """Evaluate a dictionary file (register('en'|'fa', {...})) in node with a fake window; returns {lang: {key: str}} or None."""
    import json, subprocess
    if not Path(path).exists():
        return None
    js = ("const vm=require('vm'),fs=require('fs');const out={};const w={PoshtibanI18n:{register:(l,t)=>{out[l]=Object.assign(out[l]||{},t)}}};"
          "w.window=w;vm.runInNewContext(fs.readFileSync(process.argv[1],'utf8'),w,{timeout:5000});console.log(JSON.stringify(out));")
    r = subprocess.run(["node", "-e", js, str(path)], capture_output=True, text=True)
    return json.loads(r.stdout) if r.returncode == 0 and r.stdout.strip() else {"__error__": (r.stderr or "")[-300:]}


def w2_used_keys():
    """(static keys from data-i18n / data-i18n-attr, script keys from t('…')). data-i18n-attr is read as `attr:key` pairs split on ; or ,"""
    html = w2_read(SOURCE_HTML) or ""
    static = set(re.findall(r'data-i18n="([^"]+)"', html))
    static.update({"meta.title", "meta.description"})   # <title> and the meta description: i18n.js applies these two keys itself (task 15)
    for v in re.findall(r'data-i18n-attr="([^"]+)"', html):
        static.update(p.split(":", 1)[1].strip() for p in re.split(r"[;,]", v) if ":" in p)
    script = set(re.findall(r'data-ask-key="([^"]+)"', html))   # drawer chips: the key of the question a chip sends (read with T() in sendQuickAiChip)
    for f in sorted((ROOT / "assets/js/site").glob("*.js")):
        if f.name not in W2_NON_KEY_JS:
            # t('…'), the guarded accessor T('…') and key references K('…') (resolved later with T, task 18)
            script.update(re.findall(r"""(?<![\w$.])[tTK]\(\s*['"]([^'"]+)['"]""", f.read_text(encoding="utf-8")))
    return static, script


def w2_reserved():
    t = w2_read(W2_RESERVED) or ""
    return {ln.split()[0] for ln in t.splitlines() if ln.strip() and not ln.lstrip().startswith("#")}


def w2_load_dicts():
    en, fa = w2_table(W2_EN), w2_table(W2_FA)
    if en is None:
        return None, None, "assets/i18n/en.js does not exist yet"
    for name, d in (("en.js", en), ("fa.js", fa)):
        if d and "__error__" in d:
            return None, None, f"{name} does not evaluate: {d['__error__']}"
    return (en or {}).get("en", {}), (fa or {}).get("fa", {}), ""


def w2_keys_both_directions():
    en, fa, why = w2_load_dicts()
    if why:
        return False, why
    static, script = w2_used_keys()
    used = static | script
    res = w2_reserved()
    problems = []
    for k in sorted(used - set(en)): problems.append(f"used but missing in en.js: {k}")
    for k in sorted(script - set(fa)): problems.append(f"script key missing in fa.js: {k}")
    for k in sorted(set(en) - used - set(fa) - res): problems.append(f"en.js key with no Persian source: {k}")
    for k in sorted((set(en) | set(fa)) - used - res): problems.append(f"unused key not in i18n_reserved.txt: {k}")
    for k in sorted(set(fa) - set(en) - res): problems.append(f"fa.js key missing in en.js: {k}")
    return not problems, f"{len(used)} used keys, {len(en)} en, {len(fa)} fa; " + ("; ".join(problems[:8]) or "ok")


def w2_placeholder_parity():
    en, fa, why = w2_load_dicts()
    if why:
        return False, why
    ph = lambda s: sorted(re.findall(r"\{(\w+)\}", s if isinstance(s, str) else ""))
    bad = [k for k in en if k in fa and ph(en[k]) != ph(fa[k])]
    return not bad, f"{len(en)} en keys; differing placeholder sets: {bad[:8] or 'none'}"


def w2_status_load():
    import json
    t = w2_read(W2_STATUS)
    return None if t is None else json.loads(t)


def w2_status_en(st):
    """i18n_copy_status.json layout (plan task 17): {"en": {key: "draft"|"approved"}, "fa_changes": {key: {"from": str|None, "to": str, "status": ...}}}"""
    return (st or {}).get("en", {})


def w2_status_fa_changes(st):
    return (st or {}).get("fa_changes", {})


def w2_status_selfcheck():
    sample = {"en": {"hero.title": "draft", "nav.home": "approved"},
              "fa_changes": {"hero.title": {"from": "قدیم", "to": "جدید", "status": "draft"}, "nav.new": {"from": None, "to": "تازه", "status": "approved"}}}
    assert w2_status_en(sample) == sample["en"] and set(w2_status_fa_changes(sample)) == {"hero.title", "nav.new"}
    ch = w2_status_fa_changes(sample).values()
    assert {c["from"] for c in ch if c.get("from")} == {"قدیم"} and {c["to"] for c in ch if c.get("to")} == {"جدید", "تازه"}
    assert w2_status_en({}) == {} and w2_status_fa_changes(None) == {}


def w2_copy_status():
    en, _fa, why = w2_load_dicts()
    if why:
        return False, why
    st = w2_status_load()
    if st is None:
        return False, "tools/i18n_copy_status.json does not exist yet"
    stat = w2_status_en(st)
    missing = [k for k in en if k not in stat]
    bad = [k for k in en if k in stat and stat[k] not in ("draft", "approved")]
    return not missing and not bad, f"{len(en)} en keys; no status: {missing[:8] or 'none'}; invalid status: {bad[:8] or 'none'}"


def w2_lum(h):
    h = h.lstrip("#"); c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    c = [x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]


def w2_ratio(a, b):
    hi, lo = sorted((w2_lum(a), w2_lum(b)), reverse=True)
    return (hi + 0.05) / (lo + 0.05)


# (foreground token, background token or literal #hex, theme, ratio the spec prints, minimum or None = recorded only)
W2_TOKEN_ROWS = [
    # text, 4.5:1
    *[("ink", b, "light", r, 4.5) for b, r in (("bg", 15.04), ("surface", 16.02), ("raised", 13.75))],
    *[("muted", b, "light", r, 4.5) for b, r in (("bg", 8.34), ("surface", 8.89), ("raised", 7.63))],
    ("placeholder", "surface", "light", 5.66, 4.5), ("placeholder", "bg", "light", 5.31, 4.5),
    ("accent", "bg", "light", 4.86, 4.5), ("accent", "surface", "light", 5.18, 4.5),
    ("orange-ink", "orange", "light", 5.64, 4.5),
    ("ink", "peach", "light", 13.50, 4.5), ("ink", "blue", "light", 12.83, 4.5), ("ink", "green", "light", 14.04, 4.5),
    *[("ink", b, "dark", r, 4.5) for b, r in (("bg", 17.30), ("surface", 15.04), ("raised", 12.67))],
    ("muted", "surface", "dark", 11.82, 4.5), ("muted", "raised", "dark", 9.95, 4.5), ("muted", "online-tile", "dark", 10.01, 4.5),
    ("placeholder", "surface", "dark", 8.28, 4.5), ("placeholder", "raised", "dark", 6.97, 4.5),
    ("accent", "surface", "dark", 9.29, 4.5), ("accent", "bg", "dark", 10.68, 4.5),
    # component boundary, 3:1 (orange vs light surfaces is recorded only: the label identifies the control)
    *[("outline", b, "light", r, 3.0) for b, r in (("bg", 3.97), ("surface", 4.23), ("raised", 3.63))],
    *[("outline", b, "dark", r, 3.0) for b, r in (("bg", 5.01), ("surface", 4.36), ("raised", 3.67))],
    ("online", "surface", "light", 3.21, 3.0), ("online", "green", "light", 2.81, None), ("online-tile-dot", "green", "light", 4.35, 3.0),
    ("online", "online-tile", "dark", 7.68, 3.0), ("online", "surface", "dark", 9.07, 3.0),
    *[("orange", b, "light", r, None) for b, r in (("bg", 2.67), ("surface", 2.84), ("raised", 2.44), ("peach", 2.39), ("blue", 2.28), ("green", 2.49))],
    ("orange", "bg", "dark", 6.49, 3.0), ("orange", "surface", "dark", 5.64, 3.0), ("orange", "raised", "dark", 4.75, 3.0),
    # focus ring: the outer band is next to the surface (3:1); the inner band next to the component (per control, recorded here)
    *[("ring-out", b, "light", r, 3.0) for b, r in (("bg", 15.04), ("surface", 16.02), ("raised", 13.75), ("orange", 5.64),
                                                    ("green", 14.04), ("peach", 13.50), ("blue", 12.83))],
    ("ring-in", "ink", "light", 16.02, 3.0), ("ring-in", "orange", "light", 2.84, None),
    *[("ring-out", b, "dark", r, 3.0) for b, r in (("bg", 10.68), ("surface", 9.29), ("raised", 7.83), ("online-tile", 7.87), ("#05080F", 11.62))],
    ("ring-out", "orange", "dark", 1.65, None), ("ring-in", "orange", "dark", 6.49, 3.0),
    # band to band, 9:1
    ("ring-in", "ring-out", "light", 16.02, 9.0), ("ring-in", "ring-out", "dark", 10.68, 9.0),
]
# token values the spec's §3 table fixes (light, dark); None = not fixed by the spec
W2_TOKEN_VALUES = {
    "bg": ("F5F8FC", "0B1424"), "surface": ("FFFFFF", "13213C"), "raised": ("E9EEF6", "1C2E50"), "ink": ("13213C", "F5F8FC"),
    "muted": ("3C4A66", "D5DEEC"), "placeholder": ("5A6785", "A9BCD6"), "outline": ("6B7C99", "7186AD"), "edge": ("C9D6EA", "2A3B5C"),
    "ring-in": ("FFFFFF", "0B1424"), "ring-out": ("13213C", "FFB48F"), "orange": ("FF6B2C", "FF6B2C"), "orange-ink": ("13213C", "13213C"),
    "accent": ("C2410C", "FFB48F"), "online": ("1FA463", "3DDC97"), "online-tile": (None, "10342A"), "online-tile-dot": ("15804C", None),
    "peach": ("FFE7DA", None), "blue": ("DCE7F7", None), "green": ("E3F4EA", None),
}


def w2_css_tokens():
    css = (ROOT / "assets/site.css").read_text(encoding="utf-8")
    def block(sel):
        m = re.search(re.escape(sel) + r"\s*\{([^}]*)\}", css)
        return dict(re.findall(r"--([\w-]+)\s*:\s*(#[0-9A-Fa-f]{6})\b", m.group(1))) if m else {}
    light = block(":root")
    return light, {**light, **block("html.dark")}


def w2_contrast_tokens():
    light, dark = w2_css_tokens()
    th = {"light": light, "dark": dark}
    bad = []
    for name, (lv, dv) in W2_TOKEN_VALUES.items():
        for theme, want in (("light", lv), ("dark", dv)):
            if want and th[theme].get(name, "").lstrip("#").upper() != want:
                bad.append(f"{theme} --{name} = {th[theme].get(name, 'MISSING')} (spec #{want})")
    value_bad = len(bad)
    for fg, bg, theme, expect, minimum in W2_TOKEN_ROWS:
        t = th[theme]
        a, b = t.get(fg), (bg if bg.startswith("#") else t.get(bg))
        if not a or not b:
            bad.append(f"{theme} {fg} on {bg}: token missing"); continue
        r = w2_ratio(a, b)
        if abs(r - expect) > 0.011 or (minimum is not None and r < minimum):
            bad.append(f"{theme} {fg} on {bg}: {r:.2f} (spec {expect}, min {minimum})")
    return not bad, f"{value_bad} token values off, {len(bad) - value_bad} of {len(W2_TOKEN_ROWS)} ratio rows off; " + "; ".join(bad[:6])


def w2_js_strings(path):
    """Persian string literals (strings/templates/regex skipped like the task 1 inventory); returns [text]."""
    src = Path(path).read_text(encoding="utf-8")
    out, i, n = [], 0, len(src)
    def tpl(i):
        j, st = i, []
        while j < n:
            c = src[j]
            if c == "\\": st.append(src[j:j + 2]); j += 2; continue
            if c == "`": return j + 1, "".join(st)
            if c == "$" and src[j + 1:j + 2] == "{":
                j = code(j + 2, True); st.append("${…}"); continue
            st.append(c); j += 1
        return j, "".join(st)
    prev = ["("]
    def code(i, close=False):
        depth = 0
        while i < n:
            c, nx = src[i], src[i + 1:i + 2]
            if c == "/" and nx == "/":
                k = src.find("\n", i); i = n if k < 0 else k; continue
            if c == "/" and nx == "*":
                k = src.find("*/", i + 2); i = n if k < 0 else k + 2; continue
            if c in "'\"":
                j = i + 1
                while j < n and src[j] != c and src[j] != "\n": j += 2 if src[j] == "\\" else 1
                if W2_ARABIC.search(src[i + 1:j]): out.append(src[i + 1:j])
                i = j + 1; prev[0] = "a"; continue
            if c == "`":
                j, st = tpl(i + 1)
                if W2_ARABIC.search(st): out.append(st)
                i = j; prev[0] = "a"; continue
            if c == "/":
                if prev[0] in "(,=:[!&|?{};+-*%<>~^R":
                    j, incls = i + 1, False
                    while j < n and src[j] != "\n":
                        if src[j] == "\\": j += 2; continue
                        if src[j] == "[": incls = True
                        elif src[j] == "]": incls = False
                        elif src[j] == "/" and not incls: break
                        j += 1
                    j += 1
                    while j < n and src[j].isalpha(): j += 1
                    i = j; prev[0] = "a"; continue
                prev[0] = "/"; i += 1; continue
            if close and c == "{": depth += 1
            if close and c == "}":
                if depth == 0: return i + 1
                depth -= 1
            if not c.isspace():
                if c.isalpha() or c in "_$":
                    k = i
                    while k < n and (src[k].isalnum() or src[k] in "_$"): k += 1
                    prev[0] = "R" if src[i:k] in ("return", "typeof", "case", "in", "of", "void", "throw", "delete", "new") else "a"; i = k; continue
                prev[0] = c
            i += 1
        return i
    code(0)
    return out


def w2_rendered_persian_html():
    """Leaf text and text attributes of the Persian page at 1280 px, light, 2 s after load (the task 1 method; selectors dropped)."""
    import functools, http.server, threading, urllib.parse
    from playwright.sync_api import sync_playwright
    class H(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
        def do_GET(self):
            return self.send_error(404) if self.path.startswith("/api/") else super().do_GET()
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(H, directory=str(ROOT)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    stub = "var l=document.createElement('link');l.rel='stylesheet';l.href='/assets/tailwind-frozen.css';document.head.appendChild(l);"
    js = r"""() => { const AR=/[؀-ۿ]/, out=[];
      for (const el of document.body.querySelectorAll('*')) {
        if (['SCRIPT','STYLE','NOSCRIPT','TEMPLATE'].includes(el.tagName)) continue;
        const own=[...el.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent.replace(/\s+/g,' ').trim()).join(' ').trim();
        if (own&&AR.test(own)) out.push(own);
        for (const a of ['placeholder','aria-label','title','alt','value']) { const v=el.getAttribute(a);
          if (v&&AR.test(v)&&(a!=='value'||el.tagName==='OPTION'||el.tagName==='BUTTON')) out.push(v.trim()); } }
      return out; }"""
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(); ctx = b.new_context(viewport={"width": 1280, "height": 900}, locale="fa-IR", timezone_id="Asia/Tehran")
            ctx.route("https://cdn.tailwindcss.com/**", lambda r: r.fulfill(status=200, content_type="application/javascript", body=stub))
            ctx.route(lambda u: not u.startswith("http://127.0.0.1") and not u.startswith("data:"), lambda r: r.abort())
            pg = ctx.new_page(); pg.clock.set_fixed_time(datetime.datetime(2026, 11, 7, 7, 30, tzinfo=datetime.timezone.utc))   # Saturday 11:00 Tehran (spec 19): the status texts depend on the clock
            pg.goto(f"http://127.0.0.1:{srv.server_address[1]}/" + urllib.parse.quote(SOURCE_HTML.name), wait_until="load")
            pg.wait_for_timeout(2000); texts = pg.evaluate(js); b.close()
    finally:
        srv.shutdown()
    return texts


def w2_fa_unchanged():
    import json
    from collections import Counter
    base = json.loads(W2_FA_BASELINE.read_text(encoding="utf-8"))
    st = w2_status_load() or {}
    changes = list(w2_status_fa_changes(st).values())
    allow_from = {c["from"] for c in changes if c.get("from")}; allow_to = {c["to"] for c in changes if c.get("to")}
    cur_html = Counter(w2_rendered_persian_html()); base_html = Counter(e["text"] for e in base["html"])
    gone = [t for t in base_html if cur_html[t] < base_html[t] and t not in allow_from]
    new = [t for t in cur_html if cur_html[t] > base_html[t] and t not in allow_to]
    # script strings moved to fa.js (task 18) must still exist somewhere in the Persian sources. A moved string changes form: a
    # template's ${…} becomes a {name} placeholder, pieces joined with + become one value and markup stays in the script. So every
    # Persian run of a baseline string (split at ${…}, {name} and tags; quotes, backslashes and backticks ignored) must still appear.
    cur_js = []
    for f in [ROOT / "assets/js/site/app.js", ROOT / "assets/js/site/consent.js", W2_FA]:
        if f.exists(): cur_js.extend(w2_js_strings(f))
    norm = lambda t: re.sub(r"[\\`'\"]", "", t)
    corpus = norm("\n".join(cur_js))
    runs = lambda t: [r.strip() for r in re.split(r"\$\{…\}|\{\w+\}|<[^>]*>", norm(t)) if W2_ARABIC.search(r)]
    base_js = {e["text"] for e in base["scripts"]}
    gone_js = [t for t in base_js if t not in allow_from and any(r not in corpus for r in runs(t))]
    return not (gone or new or gone_js), (f"html {sum(base_html.values())} baseline texts; changed/removed {len(gone)}, new {len(new)}; "
        f"script strings {len(base_js)}, missing {len(gone_js)}. e.g. {(gone + new + gone_js)[:3]}")


def w2_fixtures_not_referenced():
    refs = [f.name for f in [SOURCE_HTML, *SITE_JS, *(ROOT / "assets/js/ai").glob("*.js")] if "tools/fixtures" in f.read_text(encoding="utf-8")]
    return not refs, f"files referencing tools/fixtures/: {refs or 'none'}"


def w2_no_t_in_early_scripts():
    bad = []
    for rel in W2_EARLY_SCRIPTS:
        src = re.sub(r"/\*.*?\*/|//[^\n]*", "", (ROOT / rel).read_text(encoding="utf-8"), flags=re.S)
        if re.search(r"(?<![\w$])t\(|PoshtibanI18n|__t\b", src):
            bad.append(rel)
    return not bad, f"early scripts calling t() or the guarded accessor: {bad or 'none'}"


def w2_main():
    w2_status_selfcheck(); print("  selfcheck ok: i18n_copy_status.json layout")
    checks = [w2_keys_both_directions, w2_placeholder_parity, w2_copy_status, w2_contrast_tokens, w2_fa_unchanged,
              w2_fixtures_not_referenced, w2_no_t_in_early_scripts]
    passed = failed = 0
    for fn in checks:
        try:
            ok_, detail = fn()
        except Exception as e:                 # a crashing check is a failing check
            ok_, detail = False, f"check crashed: {type(e).__name__}: {e}"
        passed += ok_; failed += not ok_
        print(f"  {'PASS' if ok_ else 'FAIL'}  {fn.__name__} - {detail}")
    print(f"W2 CHECK: {passed} passed, {failed} failed")
    return 1 if failed else 0


if "--w2" in sys.argv[1:]:
    sys.exit(w2_main())


def design_font_check():
    # DESIGN-01 (DESIGN.md › Typography, owner 2026-12-01): text uses Vazirmatn; no Latin-only font.
    # Allowed without Vazirmatn: `inherit`, monospace stacks (Latin-only key/code fields) and the fake
    # Windows error screen `.pp-scr-bsod`, which imitates an English system screen.
    import re
    files = [ROOT / "assets/site.css", ROOT / "portal/src/styles.css", ROOT / "پشتیبان_رایانه.html"]
    wrong, base = [], {}
    for f in files:
        for i, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
            for m in re.finditer(r"font-family\s*:\s*([^;}<]+)", line):
                v = m.group(1).strip()
                if "Vazirmatn" in v:
                    base[f.name] = True
                elif not (v.startswith("inherit") or "monospace" in v or ".pp-scr-bsod" in line):
                    wrong.append(f"{f.name}:{i} {v[:40]}")
    check(not wrong and {"styles.css", "پشتیبان_رایانه.html"} <= set(base),   # base fonts: site page and portal
          "DESIGN-01  فونت همه‌جا وزیرمتن است؛ فونت فقط‌لاتین ممنوع",
          f"wrong={wrong} vazirmatn_in={sorted(base)}")


async def main():
    design_font_check()
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={"width": 1440, "height": 900}, reduced_motion="reduce")
        # S5: the page talks to a mocked API (API_BASE below); presence starts "down" so the badge is grey.
        await ctx.add_init_script(f"window.POSHTIBAN_CONFIG = {{ apiBase: '{API_BASE}' }};")
        await ctx.route(API_BASE + "/**", api_route)
        pg = await ctx.new_page()
        await pg.goto(FILE, wait_until="load")
        await pg.wait_for_timeout(800)
        # Hidden credits simulator (A-36/A-38): since S5 the remote form no longer feeds it, so its checks
        # stand in for a successful request directly.
        await pg.evaluate("""() => { window.__simRemoteSuccess = (phone) => {
            openRemoteModal();
            document.getElementById('remotePhoneInput').value = phone;
            const code = 'PC-' + Math.random().toString(36).slice(2, 8).toUpperCase().padEnd(6, 'X');
            document.getElementById('remoteSuccessCode').textContent = code;
            creditGrantFreeHour(phone);
            try { localStorage.setItem('poshtiban_last_phone', phone); } catch (e) {}
            return code;
        }; }""")

        # ---------- F-01: diagnostic engine routing ----------
        # AI2: the built-in guide (one fresh conversation per question)
        r = await pg.evaluate("""() => ['صفحه آبی می‌ده','لپ‌تاپم آب ریخت روش'].map(t => {
            const a = PoshtibanGuide.respond(PoshtibanGuide.createCase(), t);
            return {q: t, bsod: a.cardId === 'err.bsod' && a.markdown.includes('صفحهٔ آبی'), water: a.cardId === 'safety.liquid'};
        })""")
        check(r[0]["bsod"] and not r[0]["water"],
              "F-01  «صفحه آبی» به‌عنوان BSOD تشخیص داده می‌شود، نه نفوذ مایعات",
              f"got: bsod={r[0]['bsod']} water={r[0]['water']}")
        check(r[1]["water"],
              "F-01  «آب ریخت» هنوز مایعات تشخیص داده می‌شود", f"water={r[1]['water']}")

        # ---------- F-02: calendar header order (RTL) ----------
        await pg.evaluate("openBookingModal(); goToBookingStep(2)")
        await pg.wait_for_timeout(500)
        cal = await pg.evaluate("""() => {
            const m = document.getElementById('calCurrentMonthYear');
            const chip = m.parentElement.querySelector('span:not(#calCurrentMonthYear)');
            const mr = m.getBoundingClientRect(), cr = chip.getBoundingClientRect();
            return {monthX: Math.round(mr.x), chipX: Math.round(cr.x),
                    monthText: m.textContent.trim()};
        }""")
        check(cal["monthX"] > cal["chipX"], "F-02  برچسب ماه در جای درست RTL (راست‌تر از چیپ)",
              f"month.x={cal['monthX']} chip.x={cal['chipX']} «{cal['monthText']}»")
        await pg.evaluate("closeBookingModal()")

        # ---------- F-03 / REMOTE-01: legacy local schedule logic + neutral availability copy ----------
        info_hours = await pg.evaluate("""() => {
            openBookingModal(); goToBookingStep(2);
            const modalCopy = document.getElementById('bookingStep2').innerText || '';
            closeBookingModal();
            return {
              shop: (typeof SHOP_HOURS !== 'undefined') ? SHOP_HOURS : null,
              remote: (typeof REMOTE_SUPPORT !== 'undefined') ? REMOTE_SUPPORT : null,
              contact: (typeof SITE_CONTACT !== 'undefined') ? SITE_CONTACT : null,
              cal: typeof renderCalendarDays === 'function' ? renderCalendarDays.toString() : '',
              modalCopy
            };
        }""")
        shop, remote = info_hours["shop"] or {}, info_hours["remote"] or {}
        # These legacy local values still drive UI behavior; the user-facing choices are suggestions only.
        check(shop.get("intake", {}).get("to") == 17 and shop.get("intake", {}).get("from") == 10
              and len(shop.get("weekdays", [])) == 5
              and "weekdayIdx === 5 || weekdayIdx === 6" in info_hours["cal"]
              and "زمانی که انتخاب می‌کنی پیشنهاد توست" in info_hours["modalCopy"]
              and "زمان قطعی را هماهنگ می‌کند" in info_hours["modalCopy"]
              and all(x in info_hours["modalCopy"] for x in ("صبح، ۱۰ تا ۱۳", "بعدازظهر، ۱۴ تا ۱۷")),
              "F-03  قواعد داخلی تقویم حفظ‌اند؛ بازه‌ها پیشنهاد محلی‌اند، نه ساعت پذیرش یا دسترس‌پذیری قطعی",
              f"intake={shop.get('intake')} weekdays={len(shop.get('weekdays', []))} · C-1111 present={('زمانی که انتخاب می‌کنی پیشنهاد توست' in info_hours['modalCopy'])}")
        # S1 (T-17, A-22): the fake shift roster is gone; with the presence API down the status is "unknown" at any hour.
        check(info_hours["remote"] is None,
              "REMOTE-01  فهرست شیفت ساختگی حذف شده است (REMOTE_SUPPORT وجود ندارد)",
              f"REMOTE_SUPPORT={'present' if info_hours['remote'] is not None else 'absent'}")
        hours_check = await pg.evaluate("""() => {
            const Real = Date, out = [];
            const probes = ['2026-10-07T00:30:00Z','2026-10-07T05:00:00Z','2026-10-07T09:30:00Z',
                            '2026-10-07T14:00:00Z','2026-10-07T19:00:00Z','2026-10-07T22:30:00Z'];
            for (const iso of probes) {
                class FakeDate extends Real { constructor(...a){ if(a.length) super(...a); else super(iso); }
                                              static now(){ return new Real(iso).getTime(); } }
                window.Date = FakeDate;
                const p = renderPresence();
                window.Date = Real;
                out.push({ iso, count: p.count, state: p.state,
                           badge: (document.getElementById('shopHoursStatusText')||{}).textContent.trim() });
            }
            return { out, roster: typeof getOnlineTechs !== 'undefined', initial: PRESENCE_ONLINE };
        }""")
        check(hours_check["initial"] is None and not hours_check["roster"]
              and all(r["state"] == "unknown" and r["count"] is None and r["badge"] == "وضعیت در دسترس نیست"
                      for r in hours_check["out"]),
              "REMOTE-01  وقتی سرور جواب نمی‌دهد، در هر شش زمان آزمون وضعیت خاکستری «وضعیت در دسترس نیست» است",
              "; ".join(f"{r['iso'][11:16]}Z→{r['state']} / {r['badge']}" for r in hours_check["out"]))

        # The three badge states (S5 feeds the number; here it is set directly), then back to unknown.
        states = await pg.evaluate("""() => {
            const read = () => {
                const b = document.getElementById('liveWorkStatusBadge');
                return { text: document.getElementById('shopHoursStatusText').textContent.trim(),
                         cls: b.dataset.state, title: b.getAttribute('title') || '', aria: b.getAttribute('aria-label') || '',
                         sec: document.getElementById('stripPresenceTitle').textContent.trim(),
                         hero: document.getElementById('footerPresenceLine').textContent || '',
                         heroState: document.getElementById('stripPresenceIc').dataset.state };
            };
            const out = {};
            setPresenceOnline(3); out.online = read();
            setPresenceOnline(0); out.offline = read();
            setPresenceOnline(-1); out.invalid = read();
            setPresenceOnline(null); out.unknown = read();
            return out;
        }""")
        st_on, st_off, st_bad, st_unk = states["online"], states["offline"], states["invalid"], states["unknown"]
        check(st_on["text"] == "۳ آنلاین" and st_on["cls"] == "online" and st_on["heroState"] == "online"
              and st_on["sec"] == "۳ کارشناس آنلاین" and "۳ آنلاین" in st_on["aria"]
              and st_on["hero"] == "۳ کارشناس الان آنلاین است"
              and st_off["text"] == "۰ آنلاین" and st_off["cls"] == "offline" and st_off["heroState"] == "offline"
              and "در صف" in st_off["title"] and "در صف" in st_off["hero"]
              and st_bad["text"] == "وضعیت در دسترس نیست" and st_bad["cls"] == "unknown"
              and st_unk["text"] == "وضعیت در دسترس نیست" and st_unk["cls"] == "unknown"
              and st_unk["heroState"] == "unknown" and "شبانه‌روزی" not in st_unk["hero"],
              "REMOTE-01  سه حالت نشان (هدر، نوار وضعیت، فوتر): سبز «N آنلاین»، قرمز «۰ آنلاین»، خاکستری «وضعیت در دسترس نیست»",
              f"on=«{st_on['text']}» off=«{st_off['text']}» invalid=«{st_bad['text']}» unknown=«{st_unk['text']}»")

        # remote request form: fields exist, idempotent accept-path saves a ticket
        form_ok = await pg.evaluate("""() => {
            openRemoteModal();
            const need = ['remoteNameInput','remotePhoneInput','remoteOsSelect','remoteCategorySelect',
                          'remoteToolSelect','remoteProblemInput','remoteChannelSelect','remoteConsentCheck'];
            const missing = need.filter(id => !document.getElementById(id));
            return { missing, hasForm: !!document.getElementById('remoteFormView'),
                     hasSuccess: !!document.getElementById('remoteSuccessView') };
        }""")
        check(not form_ok["missing"] and form_ok["hasForm"] and form_ok["hasSuccess"],
              "REMOTE-04  فرم درخواست ریموت کامل است (۸ فیلد + نمای موفقیت)",
              f"missing={form_ok['missing']}")

        n_before = len(API["bodies"])
        submit_ok = await pg.evaluate("""async () => {
            document.getElementById('remoteNameInput').value = 'کاربر آزمایشی';
            document.getElementById('remotePhoneInput').value = '09000000000';
            document.getElementById('remoteConsentCheck').checked = true;
            await handleRemoteSubmit({ preventDefault(){} });
            const code = document.getElementById('remoteSuccessCode').textContent.trim();
            const visible = !document.getElementById('remoteSuccessView').classList.contains('hidden');
            closeRemoteModal();
            return { code, visible, stored: localStorage.getItem('poshtiban_tickets') };
        }""")
        sent = API["bodies"][n_before:]
        check(len(sent) == 1 and sent[0].get("type") == "remote" and sent[0].get("consent") is True
              and submit_ok["visible"] and submit_ok["code"] == "PC-TS%04d" % len(API["bodies"])
              and submit_ok["stored"] is None,
              "REMOTE-04  ثبت درخواست: به سرور فرستاده می‌شود، کد سرور نمایش داده می‌شود، چیزی در مرورگر نمی‌ماند",
              f"code={submit_ok['code']} sent={len(sent)} stored={submit_ok['stored']}")

        # invalid phone must be rejected (Persian digits normalised) — and nothing is sent
        n_before = len(API["bodies"])
        reject = await pg.evaluate("""async () => {
            openRemoteModal();
            document.getElementById('remoteNameInput').value = 'x';
            document.getElementById('remotePhoneInput').value = '۰۹۱۲';
            document.getElementById('remoteConsentCheck').checked = true;
            await handleRemoteSubmit({ preventDefault(){} });
            const stillForm = !document.getElementById('remoteFormView').classList.contains('hidden');
            closeRemoteModal();
            return stillForm;
        }""")
        check(reject and len(API["bodies"]) == n_before, "REMOTE-04  شمارهٔ نامعتبر رد می‌شود (فرم بسته نمی‌شود و چیزی فرستاده نمی‌شود)")

        # tracking: the success view's button opens tracking with the code and the last 4 digits
        track_ok = await pg.evaluate("""async code => {
            openTrackingModalWithCode(code, '0000');
            await new Promise(r => setTimeout(r, 300));
            const title = (document.getElementById('trackDeviceTitle')||{}).textContent || '';
            const badge = (document.getElementById('trackStatusBadge')||{}).textContent || '';
            const visible = !document.getElementById('trackingModal').classList.contains('hidden');
            closeTrackingModal();
            return { title, badge, visible };
        }""", submit_ok["code"])
        check(track_ok["visible"] and track_ok["title"] == f"درخواست {submit_ok['code']}"
              and track_ok["badge"] == "ثبت شد؛ منتظر کارشناس",
              "REMOTE-04  کد درخواست ریموت در پیگیری با وضعیت سرور باز می‌شود",
              f"«{track_ok['title']}» / «{track_ok['badge']}»")

        # ==================== Round 2 — the shop's list (image-1 / image-2) ====================
        r2 = await pg.evaluate("""() => {
            const nav = [...document.querySelectorAll('nav a')].map(a => a.textContent.trim());
            const heroCtas = [...document.querySelectorAll('#overview .pp-actions a, #overview .pp-actions button')]
                                 .map(b => b.textContent.replace(/\\s+/g, ' ').trim());
            const sections = [...document.querySelectorAll('section[id]')].map(s => s.id);
            const headerBtn = [...document.querySelectorAll('header button')].map(b => b.textContent.trim());
            const footerFirst = ((document.querySelector('footer .pp-foot-links a') || {}).textContent || '').trim();
            const faqFirst = ((document.querySelector('#faq button[aria-expanded]') || {}).textContent || '').trim();
            const h1 = document.querySelector('h1').textContent.replace(/\\s+/g, ' ').trim();
            const heroText = document.getElementById('overview').textContent.replace(/\\s+/g, ' ');
            const badge = document.getElementById('shopHoursStatusText');
            const badgeControl = document.getElementById('liveWorkStatusBadge');
            const badgeLong = document.getElementById('shopHoursStatusTextLong');
            const navRemote = [...document.querySelectorAll('nav a')].find(a => a.textContent.includes('پشتیبانی ریموت'));
            const strip = document.querySelector('.pp-strip');
            const boxes = strip ? [...strip.children].map(el => ({
                id: el.id || el.getAttribute('href') || '',
                bg: getComputedStyle(el).backgroundColor,
                text: el.textContent.replace(/\\s+/g, ' ').trim() })) : [];
            const launcher = document.getElementById('aiFloatingLauncherBtn');
            return { nav, heroCtas, sections, headerBtn, footerFirst, faqFirst, h1, heroText,
                     badge: badge ? badge.textContent.trim() : '(missing)',
                     badgeTitle: badgeControl ? (badgeControl.getAttribute('title') || '') : '',
                     badgeAria: badgeControl ? (badgeControl.getAttribute('aria-label') || '') : '',
                     navRemoteText: navRemote ? navRemote.textContent.trim() : '(missing)',
                     navRemoteDot: !!(navRemote && navRemote.querySelector('span.bg-emerald-500')),
                     boxes,
                     launcherOnclick: launcher ? (launcher.getAttribute('data-onclick') || '') : '',
                     staleIds: ['heroPresenceDot', 'heroPresenceText', 'heroPresenceChip']
                                 .filter(id => document.getElementById(id)) };
        }""")

        # item 1 — the H1 carries no comma / full stop any more
        check(not re.search(r"[،.]", r2["h1"]),
              "R2-01  تیتر اصلی بدون «،» و «.» انتهایی", f"«{r2['h1']}»")
        # item 2 — the indicator may retain its local color logic, but its text no longer
        # asserts a live count or response-time promise.
        check(r2["badge"] == "وضعیت در دسترس نیست" and r2["badgeTitle"] == "وضعیت کارشناس‌ها فعلاً معلوم نیست"
              and "وضعیت در دسترس نیست" in r2["badgeAria"]
              and "۱۵ دقیقه" not in r2["heroText"] and not r2["staleIds"],
              "R2-02  بدون سرور، نشان وضعیت خاکستری «وضعیت در دسترس نیست» است؛ شناسه‌های قدیمی هیرو برنگشته‌اند",
              f"badge=«{r2['badge']}» title=«{r2['badgeTitle'][:40]}…» stale={r2['staleIds']}")
        # item 3 — neutral navigation/CTA labels distinguish the guidance section and its action.
        check(r2["navRemoteText"] == "پشتیبانی ریموت" and not r2["navRemoteDot"]
              and any("درخواست ریموت" in t for t in r2["headerBtn"]),
              "R2-03  لینک «پشتیبانی ریموت» بدون نقطهٔ سبز و CTA هدر «درخواست ریموت»",
              f"nav=«{r2['navRemoteText']}» greenDot={r2['navRemoteDot']}")
        # item 4 — AI first: nav, hero CTA, header action, launcher, footer, FAQ, section order
        ai_first = (bool(r2["nav"]) and "عیب‌یاب هوشمند" in r2["nav"][0]
                    and bool(r2["heroCtas"]) and "عیب‌یابی" in r2["heroCtas"][0]
                    and "toggleAiDrawer" in r2["launcherOnclick"]
                    and "عیب‌یاب هوشمند" in r2["footerFirst"]
                    and "عیب‌یاب هوشمند" in r2["faqFirst"]
                    and r2["sections"].index("ai-diagnostic") < r2["sections"].index("remote-support"))
        check(ai_first,
              "R2-04  عیب‌یاب هوشمند در ناوبری، CTA، دکمهٔ شناور، فوتر و FAQ در اولویت است",
              f"nav[0]=«{r2['nav'][0] if r2['nav'] else ''}» · heroCta[0]=«{r2['heroCtas'][0] if r2['heroCtas'] else ''}» · "
              f"header[0]=«{r2['headerBtn'][0][:20] if r2['headerBtn'] else ''}» · launcher=«{r2['launcherOnclick'][:22]}» · "
              f"sections={r2['sections'][:2]}")
        # item 6 — no unverified business hours are printed in the visible page copy.
        body_text = await pg.evaluate("() => document.body.innerText")
        # S1 (A-29): the confirmed office hours are shown; no other hours and no 24-hour expert claim.
        stale_claims = ("۹:۳۰", "09:30", "پشتیبانی ریموت شبانه‌روزی", "کارشناس آنلاین داری", "ظرف ۱۵ دقیقه")
        check(not any(token in body_text for token in stale_claims)
              and "شنبه تا چهارشنبه" in body_text and "۱۰:۰۰" in body_text and "۱۷:۰۰" in body_text,
              "R2-06  ساعت کاری تأییدشدهٔ دفتر (شنبه تا چهارشنبه ۱۰ تا ۱۷) دیده می‌شود؛ ادعای کارشناس شبانه‌روزی نیست",
              f"stale={[token for token in stale_claims if token in body_text]}")
        # item 7 (R1) — the live strip under the hero: technicians online, office open now, office location.
        boxed = ([b["id"] for b in r2["boxes"]] == ["stripPresence", "stripOffice", "#office"]
                 and "دفتر ما: تهران، میدان فاطمی" in r2["boxes"][2]["text"]
                 and ("دفتر الان" in r2["boxes"][1]["text"] or "ساعت کاری دفتر" in r2["boxes"][1]["text"])
                 and r2["boxes"][2]["bg"] != r2["boxes"][0]["bg"])
        check(boxed, "R2-07  نوار وضعیت زیر هیرو سه کاشی دارد: کارشناس‌های آنلاین، باز/بسته بودن دفتر، نشانی دفتر",
              " · ".join(f"«{b['text'][:24]}»" for b in r2["boxes"]))
        # item 8 — the remote form uses the bottleneck dropdown component (no native selects)
        dd = await pg.evaluate("""async () => {
            openRemoteModal();
            const label0 = document.getElementById('remoteOsSelect-label').textContent.trim();
            const trigger = document.getElementById('remoteOsSelect-trigger');
            trigger.click();
            const opened = !document.getElementById('remoteOsSelect-menu').classList.contains('hidden')
                           && trigger.getAttribute('aria-expanded') === 'true';
            const optCount = document.querySelectorAll('.remoteOsSelect-opt').length;
            selectModalDropdownOption('remoteOsSelect', 'لینوکس', 'لینوکس');
            const after = { label: document.getElementById('remoteOsSelect-label').textContent.trim(),
                            value: document.getElementById('remoteOsSelect').value,
                            closed: document.getElementById('remoteOsSelect-menu').classList.contains('hidden'),
                            expanded: trigger.getAttribute('aria-expanded') };
            const sameLook = trigger.className.includes('rounded-xl');   // phase 5: the bottleneck dropdown it matched is now option chips
            document.getElementById('remoteNameInput').value = 'آزمون راند ۲';
            document.getElementById('remotePhoneInput').value = '09000000000';
            document.getElementById('remoteConsentCheck').checked = true;
            await handleRemoteSubmit({ preventDefault(){} });
            closeRemoteModal();
            return { label0, opened, optCount, after, sameLook, nativeSelects: document.querySelectorAll('select').length };
        }""")
        check(dd["opened"] and dd["after"]["label"] == "لینوکس" and dd["after"]["value"] == "لینوکس"
              and dd["after"]["closed"] and dd["after"]["expanded"] == "false"
              and dd["optCount"] == 5 and dd["sameLook"] and API["bodies"][-1].get("os") == "لینوکس"
              and dd["nativeSelects"] == 0,
              "R2-08  منوهای مودال ریموت باز/انتخاب می‌شوند و مقدار به سرور فرستاده می‌شود",
              f"«{dd['label0']}» → «{dd['after']['label']}» · options={dd['optCount']} · sent os=«{API['bodies'][-1].get('os')}» · native selects={dd['nativeSelects']}")

        # messenger hand-off is wired but intentionally dormant until SITE_CONTACT is filled
        note("REMOTE-04  تحویل درخواست به پیام‌رسان",
             "کد آماده است؛ با پر کردن SITE_CONTACT.whatsapp/telegram دکمه در پیام موفقیت ظاهر می‌شود (اختیاری؛ درخواست از S5 به سرور می‌رسد)")

        # ---------- F-04: Persian digits + consistent separators ----------
        d = await pg.evaluate("""() => {
            openBookingModal(); goToBookingStep(3);
            const modal = document.getElementById('bookingModal');
            const out = {
                count: document.getElementById('bookSelectedCountText').textContent.trim(),
                summary: document.getElementById('bookSummaryServiceCount').textContent.trim(),
                latinSep: /[\u06F0-\u06F9],[\u06F0-\u06F9]/.test(modal.innerHTML),
                faSep: /[\u06F0-\u06F9]\u066C[\u06F0-\u06F9]/.test(modal.innerHTML)
            };
            closeBookingModal();
            return out;
        }""")
        latin = [v for k, v in d.items() if isinstance(v, str) and re.search(r"[0-9]", v)]
        # The booking flow has no disclosed amounts, so check Persian digits and absence of currency values.
        no_price = await pg.evaluate(r"""() => {
            openBookingModal();
            const modal = document.getElementById('bookingModal');
            const txt = modal.textContent.replace(/\s+/g, ' ');
            const priceWords = ['تومان', 'ريال', 'ریال', 'برآورد اجرت', 'جمع برآورد'];
            const hit = priceWords.filter(w => txt.includes(w) && w !== 'برآورد اجرت');
            const step3 = (() => { goToBookingStep(3);
                return document.getElementById('bookingModal').textContent.replace(/\s+/g, ' '); })();
            closeBookingModal();
            return { hit, step3HasPrice: /تومان|ريال|ریال/.test(step3),
                     step3Note: (document.getElementById('bookSummaryPriceText') || {}).textContent || '' };
        }""")
        check(not latin and not d["latinSep"] and not no_price["hit"] and not no_price["step3HasPrice"],
              "F-04  اعداد فارسی در جریان رزرو و بدون مبلغ یا واحد پولی",
              f"latin={latin} latinSep={d['latinSep']} priceWords={no_price['hit']} step3=«{no_price['step3Note']}»")

        # ---------- F-05: landmarks ----------
        lm = await pg.evaluate("""() => {
            const a = document.querySelector('a[href^="#main"], a[href^="#content"]');
            let visible = null;
            if (a) { a.focus(); const r = a.getBoundingClientRect();
                     visible = r.width > 20 && r.height > 10; }
            return {main: document.querySelectorAll('main').length, skip: !!a, visible,
                    nav: document.querySelectorAll('nav').length};
        }""")
        check(lm["main"] >= 1 and lm["skip"] and lm["visible"],
              "F-05  <main> + لینک پرش که با فوکوس دیده می‌شود",
              f"main={lm['main']} skip={lm['skip']} visibleOnFocus={lm['visible']}")

        # ---------- F-06 / F-07: keyboard-reachable interactive elements ----------
        k = await pg.evaluate("""() => ({
            divOnclick: document.querySelectorAll('div[data-onclick]:not(#aiDrawerScrim), span[data-onclick]').length,
            serviceCardsBtn: [...document.querySelectorAll('[id^=serviceCard_]')].filter(e => e.tagName === 'BUTTON').length,
            uploadLabel: !!document.querySelector('label[for="aiImageFileInput"]') ||
                         (() => { const z = document.getElementById('dropZoneArea');
                                  return !!z && z.getAttribute('role') === 'button' && z.tabIndex >= 0; })(),
            unlabeled: [...document.querySelectorAll('input:not([type=hidden]), select, textarea')]
                        .filter(e => !e.labels?.length && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby')).length
        })""")
        # drawer B: #aiDrawerScrim (a div[data-onclick]) is an aria-hidden backdrop; its click only duplicates ✕ and Esc, so the count skips it
        check(k["divOnclick"] == 0, "F-06  هیچ div[data-onclick] باقی نمانده", f"remaining={k['divOnclick']}")
        check(k["serviceCardsBtn"] >= 4, "F-06  کارت‌های خدمات دکمهٔ واقعی هستند", f"buttons={k['serviceCardsBtn']}")
        check(k["uploadLabel"], "F-07  ناحیهٔ بارگذاری تصویر با label/button قابل‌دسترس")
        check(k["unlabeled"] == 0, "F-07  هیچ فیلد بدون برچسب نمانده", f"unlabeled={k['unlabeled']}")

        # ---------- F-08: chat drawer focus + live region ----------
        dr = await pg.evaluate("""() => { toggleAiDrawer(true); return new Promise(res => setTimeout(() => {
            res({focused: document.activeElement?.id || document.activeElement?.tagName,
                 live: !!document.querySelector('#aiChatHistoryContainer[aria-live]')}); }, 500)); }""")
        check(dr["focused"] == "aiChatDrawerInput", "F-08  فوکوس خودکار در فیلد چت", f"activeElement={dr['focused']}")
        check(dr["live"], "F-08  تاریخچهٔ چت aria-live دارد")
        await pg.evaluate("toggleAiDrawer(false)")

        # ---------- F-09: focus visibility ----------
        fo = await pg.evaluate("""() => {
            const all = [...document.querySelectorAll('button, a[href], [role=button]')];
            const cls = all.filter(e => /(^|\\s)(focus|focus-visible):/.test(e.className)).length;
            const global = [...document.styleSheets].some(s => { try {
                return [...s.cssRules].some(r => /:focus-visible/.test(r.selectorText || '')); } catch(e){ return false; } });
            return {total: all.length, withClass: cls, global};
        }""")
        check(fo["global"] or fo["withClass"] / max(fo["total"], 1) > 0.9,
              "F-09  حالت فوکوس برای همهٔ عناصر تعاملی",
              f"{fo['withClass']}/{fo['total']} کلاس focus، قاعدهٔ سراسری={fo['global']}")

        # ---------- F-10: calendar contrast ----------
        # Measured against the real (composited) background, in both themes. The old check composited
        # the dark-theme colour onto white, so it failed whenever the audit ran after sunset.
        ct = await pg.evaluate("""() => {
            openBookingModal(); goToBookingStep(2);
            // On the first days of a month the shown month has no past (disabled) day; later months always have
            // days beyond the booking window, so step forward until both kinds of cell are on screen.
            for (let i = 0; i < 4 && !(document.querySelector('.cal-day-cell-disabled') && document.querySelector('.cal-day-cell-off')); i++) changeCalMonth(1);
            const parse = c => (c.match(/[\\d.]+/g) || []).map(Number);
            const over = (fg, bg) => { const [r,g,b,a=1] = fg;
                return [r*a + bg[0]*(1-a), g*a + bg[1]*(1-a), b*a + bg[2]*(1-a)]; };
            const backdrop = el => {            // composite ancestor backgrounds up to the first opaque one
                const layers = [];
                for (let n = el; n; n = n.parentElement) {
                    const c = parse(getComputedStyle(n).backgroundColor);
                    if (c.length >= 3 && (c[3] === undefined || c[3] > 0)) { layers.push(c); if (c[3] === undefined || c[3] >= 1) break; }
                }
                let base = document.documentElement.classList.contains('dark') ? [0,0,0] : [255,255,255];
                for (const c of layers.reverse()) base = over(c, base);
                return base;
            };
            const lum = ([r,g,b]) => { const f = v => { v /= 255;
                return v <= .03928 ? v/12.92 : Math.pow((v+.055)/1.055, 2.4); };
                return .2126*f(r) + .7152*f(g) + .0722*f(b); };
            const ratio = (a, b) => { const L1 = lum(a), L2 = lum(b);
                return (Math.max(L1,L2)+.05) / (Math.min(L1,L2)+.05); };
            const measure = () => { const out = {};
                for (const [k, sel] of [['disabled', '.cal-day-cell-disabled'], ['off', '.cal-day-cell-off']]) {
                    const el = document.querySelector(sel); if (!el) continue;
                    const bg = backdrop(el);
                    out[k] = Math.round(ratio(over(parse(getComputedStyle(el).color), bg), bg) * 100) / 100;
                } return out; };
            const root = document.documentElement, wasDark = root.classList.contains('dark');
            root.classList.remove('dark'); const light = measure();
            root.classList.add('dark');    const dark = measure();
            root.classList.toggle('dark', wasDark);
            closeBookingModal();
            return { light, dark };
        }""")
        vals = [v for theme in ct.values() for v in theme.values()]
        worst = min(vals) if len(vals) == 4 else 0
        check(worst >= 4.5, "F-10  کنتراست تاریخ‌های غیرفعال/تعطیل ≥ ۴.۵:۱ روی پس‌زمینهٔ واقعی، در هر دو تم",
              f"light disabled={ct['light'].get('disabled')} off={ct['light'].get('off')} · dark disabled={ct['dark'].get('disabled')} off={ct['dark'].get('off')}")

        # ---------- F-06: keyboard operation of cards + drop zone ----------
        kbd = await pg.evaluate("""() => {
            const card = document.getElementById('serviceCard_ram');
            openBookingModal(); goToBookingStep(1);
            card.focus();
            const focused = document.activeElement === card;
            const before = card.getAttribute('aria-pressed');
            card.click();
            const after = card.getAttribute('aria-pressed');
            card.click();
            closeBookingModal();
            const z = document.getElementById('dropZoneArea');
            return {isButton: card.tagName === 'BUTTON', focused, before, after,
                    zone: {tag: z.tagName, role: z.getAttribute('role'), tab: z.tabIndex,
                           label: !!z.getAttribute('aria-label'), forAttr: z.getAttribute('for')}};
        }""")
        check(kbd["isButton"] and kbd["focused"] and kbd["before"] == "false" and kbd["after"] == "true",
              "F-06  کارت خدمات با کیبورد فوکوس و فعال می‌شود (aria-pressed هم‌زمان عوض می‌شود)",
              f"<{kbd.get('isButton') and 'button'}> focused={kbd['focused']} aria-pressed {kbd['before']}→{kbd['after']}")
        check(kbd["zone"]["role"] == "button" and kbd["zone"]["tab"] == 0
              and kbd["zone"]["label"] and kbd["zone"]["forAttr"] == "aiImageFileInput",
              "F-06  ناحیهٔ بارگذاری تصویر: role=button، در ترتیب Tab، با برچسب و for",
              f"{kbd['zone']}")

        # ---------- F-13: FAQ accordion semantics + open/close behaviour ----------
        faq = await pg.evaluate("""() => {
            const btns = [...document.querySelectorAll('#faq button[aria-expanded]')];
            const b = btns[0];
            const answer = document.getElementById(b.getAttribute('aria-controls'));
            const before = b.getAttribute('aria-expanded');
            const wasHidden = answer.classList.contains('hidden');
            b.click();
            const after = b.getAttribute('aria-expanded');
            const nowHidden = answer.classList.contains('hidden');
            const rotated = b.querySelector('.faq-icon').classList.contains('rotate-180');
            b.click();
            const closedAgain = b.getAttribute('aria-expanded') === 'false' && !answer.classList.contains('rotate-180');
            return {count: btns.length, before, after, wasHidden, nowHidden, rotated, closedAgain};
        }""")
        check(faq["count"] == 7 and faq["before"] == "false" and faq["after"] == "true"
              and faq["wasHidden"] and not faq["nowHidden"] and faq["rotated"] and faq["closedAgain"],
              "F-13  آکاردئون FAQ: aria-expanded/aria-controls باز و بسته می‌شود (۷ مورد)",
              f"count={faq['count']} aria {faq['before']}→{faq['after']} rotated={faq['rotated']}")

        # An element only counts as "covering text" if it is actually perceptible:
        # display/visibility/opacity are checked, and the launcher's own box must be on screen.
        VIS_JS = """const __vis = el => { const cs = getComputedStyle(el);
            return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.05; };
          const __launcher = () => { const el = document.getElementById('aiFloatingLauncherBtn');
            if (!el || !__vis(el)) return null;
            const a = el.getBoundingClientRect();
            return (a.bottom <= 0 || a.top >= innerHeight) ? null : a; };"""
        OVERLAP_JS = "() => { " + VIS_JS + """
          const a = __launcher(); if (!a) return [];
          return [...document.querySelectorAll('h2, h3, p, li, span, b, code')].filter(e => {
            if (!__vis(e)) return false;
            const r = e.getBoundingClientRect();
            if (!r.width || !r.height || r.height > 200) return false;
            if (document.getElementById('aiFloatingLauncherBtn').contains(e)) return false;
            if (!(r.top < innerHeight && r.bottom > 0)) return false;
            return a.left < r.right && a.right > r.left && a.top < r.bottom && a.bottom > r.top;
          }).map(e => e.textContent.trim().slice(0, 24)).slice(0, 3); }"""
        AWAY_JS = "() => { " + VIS_JS + """ return __launcher() === null; }"""

        # ---------- F-11 (desktop): same overlap probe at 1440px ----------
        desktop_overlap, desktop_idle = [], []
        for sel in ("#bottleneck", "#plans", "#speed-booster", "footer"):
            await pg.evaluate(f"document.querySelector('{sel}').scrollIntoView({{block:'start'}})")
            await pg.wait_for_timeout(1300)            # page uses scroll-smooth + a 450ms reveal
            hits = await pg.evaluate(OVERLAP_JS)
            if hits:
                desktop_idle.append(f"{sel}: {hits}")
            if hits:
                desktop_overlap.append(f"{sel}: {hits}")

        # ---------- F-11 / F-12: mobile ----------
        # عمداً بدون «کاهش حرکت»: منطق کنار‌رفتن دکمهٔ شناور در حالت کاهش حرکت خودش خاموش می‌شود (رفتار موردانتظار)
        m = await b.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        await m.goto(FILE, wait_until="load"); await m.wait_for_timeout(700)
        # mobile: while the page is moving the launcher must be out of the way,
        # and once it settles it must not sit on top of any text either
        overlap_hits, idle_hits, away_fail = [], [], []
        for sel in ("#speed-booster", "#bottleneck", "#plans", "footer"):
            for block in ("start", "center"):
                await m.evaluate(f"document.querySelector('{sel}').scrollIntoView({{block:'{block}'}})")
                await m.wait_for_timeout(250)          # still mid-scroll (the page animates scrolls)
                # two samples inside the same scroll animation (the page animates scrolls for ~700ms)
                mid_hits = await m.evaluate(OVERLAP_JS)
                await m.wait_for_timeout(250)
                mid = {"hits": mid_hits + await m.evaluate(OVERLAP_JS), "away": await m.evaluate(AWAY_JS)}
                if mid["hits"]:
                    overlap_hits.append(f"{sel}[{block}]: {mid['hits']}")
                if not mid["away"]:
                    away_fail.append(f"{sel}[{block}]")
                await m.wait_for_timeout(1000)         # settled
                hits = await m.evaluate(OVERLAP_JS)
                if hits:
                    idle_hits.append(f"{sel}[{block}]: {hits}")
        mo = await m.evaluate("""() => {
            const badge = document.getElementById('liveWorkStatusBadge');
            const aiBtn = [...document.querySelectorAll('button')].find(b => /toggleAiDrawer/.test(b.getAttribute('data-onclick')||'') && /2xl:flex/.test(b.className));
            return {badgeVisible: badge ? getComputedStyle(badge).display !== 'none' : false,
                    aiHeaderVisible: aiBtn ? getComputedStyle(aiBtn).display !== 'none' : false,
                    overflow: document.documentElement.scrollWidth > window.innerWidth + 1};
        }""")
        check(not desktop_overlap and not desktop_idle,
              "F-11  دسکتاپ: دکمهٔ شناور در گاتر می‌نشیند و روی متن نمی‌افتد (ثابت و متحرک)",
              f"overlaps: moving={len(desktop_overlap)} idle={len(desktop_idle)}"
              + (f" · {desktop_idle[0]}" if desktop_idle else ""))
        check(not overlap_hits and not away_fail,
              "F-11  موبایل: هنگام اسکرول کنار می‌رود (جای خالی روی متن نمی‌گذارد)",
              f"mid-scroll overlaps={len(overlap_hits)} · still-visible-during-scroll={len(away_fail)}"
              + (f" · {overlap_hits[0]}" if overlap_hits else "")
              + (f" · visible@ {away_fail[0]}" if away_fail else ""))
        check(not idle_hits,
              "F-11  موبایل: حتی بعد از توقف اسکرول هم روی متن نمی‌افتد",
              f"idle overlaps={len(idle_hits)}" + (f" · {idle_hits[0]}" if idle_hits else ""))
        check(mo["badgeVisible"] or mo["aiHeaderVisible"],
              "F-12  نشانگر اطلاعاتیِ خنثی یا دسترسی به راهنمای عیب‌یابی در موبایل دیده می‌شود",
              f"badge={mo['badgeVisible']} aiHeader={mo['aiHeaderVisible']}")
        check(not mo["overflow"], "F-12  بدون سرریز افقی در ۳۹۰px")
        await m.close()  # Release the extra renderer before the longer viewport/theme sweep.

        # F-11 (round 2): at the very top of the page the launcher may sit over decorative
        # chrome on a phone, but it must never cover *reading* text (checked at 390 and 360)
        top_hits = {}
        for w in (430, 414, 390, 375, 360, 320):
            if w != 390:
                await pg.set_viewport_size({"width": w, "height": 844})
                await pg.wait_for_timeout(300)
            # instant: the page uses scroll-behavior:smooth, so a plain scrollTo could still be mid-animation
            await pg.evaluate("window.scrollTo({ top: 0, behavior: 'instant' })")
            await pg.wait_for_timeout(500)
            top_hits[w] = await pg.evaluate(r"""() => {
                if (window.scrollY > 2) return ['scrollY=' + Math.round(window.scrollY)];
                const wrap = document.getElementById('aiFloatingLauncher');
                if (getComputedStyle(wrap).opacity === '0') return [];
                const a = document.getElementById('aiFloatingLauncherBtn').getBoundingClientRect();
                return [...document.querySelectorAll('h1,h2,h3,h4,p,li,b,strong,code')].filter(e => {
                    if (e.closest('#aiFloatingLauncher')) return false;
                    const r = e.getBoundingClientRect();
                    return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0
                        && r.left < innerWidth && r.right > 0
                        && !(r.right <= a.left || r.left >= a.right || r.bottom <= a.top || r.top >= a.bottom);
                }).map(e => e.tagName + ':' + e.textContent.replace(/\s+/g, ' ').trim().slice(0, 26));
            }""")
        await pg.set_viewport_size({"width": 390, "height": 844})
        check(all(not hits for hits in top_hits.values()),
              "F-11  در بالای صفحه (۳۲۰ تا ۴۳۰px) راه‌انداز شناور روی متن خواندنی نمی‌افتد",
              " · ".join(f"{w}={hits[:2]}" for w, hits in top_hits.items()))

        # ==================== Round 3 — header, no prices, smart AI, generic services ============
        r3 = await pg.evaluate(r"""() => {
            const txt = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
            const bar = document.querySelector('header > div');
            const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
            const nav = [...document.querySelectorAll('nav a')].map(a => txt(a));
            const headerAll = [...bar.querySelectorAll('a,button')].filter(vis).map(txt);
            const pageText = document.body.textContent.replace(/\s+/g, ' ');
            // No numeric/currency prices are disclosed; keep a guard against currency nodes.
            const priceNodes = [...document.querySelectorAll('body *')]
                .filter(e => !e.children.length && e.tagName !== 'SCRIPT' && e.textContent.includes('تومان') && !e.closest('#legalModal, #plans, #remoteCostLine'))   // QA-3/QA-4: legal text and the price section
                .map(e => ({ txt: txt(e).slice(0, 20), inPlans: !!e.closest('#plans') }));
            return {
                nav, headerAll, pageText,
                priceNodes: priceNodes,
                catalog: typeof SERVICES_CATALOG === 'object' ? Object.keys(SERVICES_CATALOG) : [],
                priceProps: Object.values(SERVICES_CATALOG || {}).filter(v => 'price' in v).length,
                otherCard: !!document.getElementById('serviceCard_other'),
                otherWrap: !!document.getElementById('bookOtherServiceWrap'),
                intakeDot: !!document.getElementById('intakeHoursDot'),
                dotMention: document.getElementById('overview').innerText.includes('دفتر: شنبه تا چهارشنبه، ۱۰ تا ۱۷'),
                engineName: typeof runLocalKnowledgeEngine === 'function',
                greeting: txt(document.querySelector('#aiChatHistoryContainer div:last-child')),
                greetingHasPrice: /قیمت/.test(txt(document.querySelector('#aiChatHistoryContainer')))
            };
        }""")
        check(r3["nav"][:5] == ["عیب‌یاب هوشمند", "پشتیبانی ریموت", "کندی سیستم", "قیمت‌ها", "دفتر ما"]   # V3 (owner 2026-11-14): «قیمت‌ها» after «تعمیر حضوری»
              and any("درخواست ریموت" in t for t in r3["headerAll"]),
              "R3-01  ناوبری، CTA راهنمایی از راه دور و کنترل تم در ترتیب مورد انتظارند",
              f"nav={r3['nav'][:5]}")
        check(not r3["priceNodes"] and r3["priceProps"] == 0,
              "R3-02  مبلغ تومانی فقط در بخش قیمت‌ها و خط هزینهٔ فرم ریموت است (QA-4)؛ کاتالوگ خدمات قیمت ندارد",
              f"price-nodes={len(r3['priceNodes'])} priceProps={r3['priceProps']}")
        check(not r3["greetingHasPrice"],
              "R3-03  دستیار هوشمند از ابتدا موضوع قیمت را مطرح نمی‌کند",
              f"greeting=«{r3['greeting'][:44]}…»")

        ai = await pg.evaluate(r"""() => {
            const out = {};
            // AI2: the built-in guide; «asks» = it does not guess (a numbered question, or «نمی‌دانم» with topic chips)
            const run = q => runLocalIntelligentEngine('text', q);
            const asks = a => aiLastReply.route === 'clarify' || aiLastReply.route === 'unknown';
            const diag = a => a.includes('###') && aiLastReply.route === 'answer';
            const mainChips = () => document.querySelectorAll('#aiTriageChips button').length;
            let a = run('سیستمم یه مشکلی داره');                       // مبهم → باید بپرسد
            out.vague = { asks: asks(a), chips: mainChips() };
            a = run('گرافیک');                                          // امتیاز کم ولی جهت‌دار → پرسش با نزدیک‌ترین حدس
            out.hinted = { asks: asks(a), mentions: /گرافیک|آرتیفکت|بازی/.test(a), chips: mainChips() };
            const yes = run('بله');                                     // تأیید حدس همان گفت‌وگو
            out.yes = { diag: diag(yes), head: yes.split('\n')[0].slice(0, 46) };
            run('سیستمم یه مشکلی داره');                                 // گفت‌وگوی تازه → پرسش
            const pick = run('۲');                                      // پاسخ کوتاه عددی
            out.shortAnswer = { diag: diag(pick), head: pick.split('\n')[0].slice(0, 46) };
            const clear = run('لپ‌تاپ من بعد از نیم ساعت بازی داغ می‌کنه و صدای فنش بلند شده');
            out.specific = { diag: diag(clear), head: clear.split('\n')[0].slice(0, 52) };
            const haz = run('آب ریخت روی لپ‌تاپم');
            out.hazard = { warn: aiLastReply.cardId === 'safety.liquid' && haz.includes('دستگاه را فوراً خاموش کن')
                              && haz.includes('شارژر را جدا کن') && haz.includes('دوباره روشن یا شارژش نکن')
                              && !/تومان|ریال/.test(haz) };
            const price = run('هزینه تعمیر چقدره؟ قیمت خدمات چنده؟');
            out.price = { hasMoney: /تومان|ریال/.test(price), hasAmount: /[۰-۹]{3,}/.test(price),
                          head: price.split('\n')[0].slice(0, 40) };
            out.chipsReset = document.querySelectorAll('#aiQuickChips button').length;
            return out;
        }""")
        check(ai["vague"]["asks"] and ai["vague"]["chips"] >= 3,
              "R3-04 الف  ورودی مبهم → دستیار به‌جای حدس زدن پرسش روشنگر با گزینه‌های آماده می‌پرسد",
              f"asks={ai['vague']['asks']} chips={ai['vague']['chips']}")
        check(ai["hinted"]["asks"] and ai["hinted"]["mentions"],
              "R3-04 ب  ورودی جهت‌دار ولی کم‌جزئیات → نزدیک‌ترین احتمال را نشان می‌دهد و می‌پرسد",
              f"asks={ai['hinted']['asks']} names-guess={ai['hinted']['mentions']} chips={ai['hinted']['chips']}")
        check(ai["yes"]["diag"] and ai["shortAnswer"]["diag"] and ai["specific"]["diag"],
              "R3-04 پ  «بله» و پاسخ کوتاه «۲» به همان گفت‌وگو وصل می‌شوند و نشانهٔ دقیق مستقیم تشخیص می‌گیرد",
              f"بله→«{ai['yes']['head']}» · ۲→«{ai['shortAnswer']['head']}» · دقیق→«{ai['specific']['head']}»")
        check(ai["hazard"]["warn"], "R3-04 ت  نشانهٔ خطرناک هشدار ایمنی فوری می‌گیرد")
        check(not ai["price"]["hasMoney"] and not ai["price"]["hasAmount"],
              "R3-04 ث  پاسخ هوش مصنوعی دربارهٔ هزینه، هیچ مبلغی نمی‌سازد",
              f"«{ai['price']['head']}»")
        check(ai["chipsReset"] >= 3, "R3-04 ج  چیپ‌های پیشنهادی بعد از تشخیص به حالت پیش‌فرض برمی‌گردند",
              f"chips={ai['chipsReset']}")

        n_before = len(API["bodies"])
        bk = await pg.evaluate(r"""async () => {
            openBookingModal('ssd');                          // W1-11: a general booking starts with nothing chosen
            const cards = [...document.querySelectorAll('[id^=serviceCard_]')].filter(e => e.tagName === 'BUTTON').map(e => e.id);
            const bookingHeading = document.querySelector('#bookingStep1 h3')?.textContent.trim() || '';
            const bookingIntro = document.querySelector('#bookingStep1 > p')?.textContent.trim() || '';
            const bookingCount = document.getElementById('bookSelectedCountText')?.textContent.trim() || '';
            toggleBookingService('other');                    // انتخاب «موضوع دیگر»
            const wrap = document.getElementById('bookOtherServiceWrap');
            const opened = !!wrap && !wrap.classList.contains('hidden');
            [['checkIntakeCharger'], ['checkIntakeBackup'], ['checkIntakePassword']].forEach(([id]) => {
                const c = document.getElementById(id); if (c) c.checked = true;
            });
            document.getElementById('bookNameInput').value = 'آزمون راند ۳';
            document.getElementById('bookPhoneInput').value = '09000000000';
            const before = document.getElementById('bookingStep4').classList.contains('hidden');
            await confirmBooking({ preventDefault(){} });     // بدون شرح → باید رد شود
            const blocked = document.getElementById('bookingStep4').classList.contains('hidden');
            document.getElementById('bookOtherServiceInput').value = 'تعویض کیبورد لپ‌تاپ و نصب ویندوز کاری';
            goToBookingStep(3);
            const otherRow = document.getElementById('bookSummaryOtherRow');
            const rowVisible = otherRow && !otherRow.classList.contains('hidden');
            const rowText = (document.getElementById('bookSummaryOtherText') || {}).textContent || '';
            await confirmBooking({ preventDefault(){} });     // با شرح → ثبت
            const code = document.getElementById('bookSuccessCode').textContent.trim();
            closeBookingModal();
            return { cards, opened, blocked, wasOnStep3: before, rowVisible, rowText, code,
                     bookingHeading, bookingIntro, bookingCount };
        }""")
        sent_bk = API["bodies"][n_before:]
        bk["ticketOther"] = sent_bk[0].get("description", "") if len(sent_bk) == 1 else ""
        bk["category"] = sent_bk[0].get("category", "") if len(sent_bk) == 1 else ""
        check(bk["bookingHeading"] == "چه کاری لازم داری؟"
              and bk["bookingIntro"] == "یک یا چند مورد را انتخاب کن:"
              and "مورد" in bk["bookingCount"],
              "R3-05 پ  متن مرحلهٔ ۱ رزرو همان متن تأییدشده است (C-1102)",
              f"heading=«{bk['bookingHeading']}» · intro=«{bk['bookingIntro']}» · count=«{bk['bookingCount']}»")
        check(len(bk["cards"]) == 5 and "serviceCard_other" in bk["cards"] and bk["opened"],
              "R3-05 الف  گزینهٔ «موضوع دیگر» با فیلد توضیح باز می‌شود",
              f"cards={bk['cards']} opened={bk['opened']}")
        check(bk["blocked"] and not bk["wasOnStep3"] is None and bk["rowVisible"]
              and bk["rowText"].startswith("تعویض کیبورد")
              and "توضیح: تعویض کیبورد" in bk["ticketOther"]
              and "کار دیگر" in bk["category"] and len(sent_bk) == 1,
              "R3-05 ب  بدون شرح رد می‌شود؛ با شرح، در خلاصه می‌آید و همراه درخواست به سرور فرستاده می‌شود",
              f"blocked={bk['blocked']} summary=«{bk['rowText'][:32]}» sent=«{bk['ticketOther'][:32]}» code={bk['code']}")
        check(not r3["intakeDot"] and r3["dotMention"],
              "R3-06  نقطهٔ زمان‌بندیِ محلی حذف است و برچسب خنثیِ پذیرش حضوری باقی می‌ماند",
              f"dot={r3['intakeDot']} text={r3['dotMention']}")

        # ---------- R3-07…R3-10: credits — rules frozen for v1 (grace, pause, cap, phone) ----------
        guard_inactivity = await pg.evaluate(r"""() => {
            const body = document.body.innerText;
            // کامنت‌های توضیحی (که خودشان این قاعده را شرح می‌دهند) کنار گذاشته می‌شوند؛
            // فقط کد اجراشدنی و متن دیده‌شدنی باید پاک باشند.
            const js = document.documentElement.innerHTML
                .replace(/\/\/[^\n]*/g, '')          // کامنت تک‌خطی JS
                .replace(/\/\*[\s\S]*?\*\//g, '');  // کامنت چندخطی JS
            const words = ['بی‌فعالیتی', 'بی‌فعال', 'عدم فعالیت', 'بی‌حرکتی'];
            return { text: words.filter(w => body.includes(w)),
                     script: words.filter(w => js.includes(w)),
                     ruleKeys: Object.keys(CREDITS).filter(k => /inactiv|idle/i.test(k)) };
        }""")
        check(not guard_inactivity["text"] and not guard_inactivity["script"] and not guard_inactivity["ruleKeys"],
              "R3-09 ث  نگهبان نسخهٔ ۱: هیچ توقف خودکار بر پایهٔ بی‌فعالیتی نه در کد و نه در متن سایت نیست",
              f"متن={guard_inactivity['text']} · کد={guard_inactivity['script']} · کلیدهای تنظیمات={guard_inactivity['ruleKeys']}")

        cr = await pg.evaluate(r"""() => {
            const out = {};
            localStorage.removeItem('poshtiban_credits');
            localStorage.removeItem('poshtiban_last_phone');
            localStorage.removeItem('poshtiban_tickets');
            resetCreditDemo();
            topUpCredits('p2');                       // ۳۰۰ اعتبار
            out.rules = { grace: CREDITS.setupGraceSeconds, capDefault: CREDITS.sessionCapDefault,
                          inactivity: typeof CREDITS.inactivityStopMinutes };
            const A = '09000000000', B = '09000000001';

            // Simulated request with synthetic phone A → local allowance record.
            openRemoteModal();
            document.getElementById('remoteNameInput').value = 'آزمون A';
            document.getElementById('remotePhoneInput').value = A;
            document.getElementById('remoteConsentCheck').checked = true;
            __simRemoteSuccess(document.getElementById('remotePhoneInput').value);
            const codeA = document.getElementById('remoteSuccessCode').textContent.trim();
            closeRemoteModal();
            out.grantA = { known: creditFreeRemaining(A).known, left: creditFreeRemaining(A).left,
                           regrant: creditGrantFreeHour(A), lastPhone: localStorage.getItem('poshtiban_last_phone') };

            const jump = (mins) => { window.__creditNowOverride = creditSession.startedAt + mins * 60000; };

            // Session 1: 45 simulated minutes; 43 minutes recorded against the local allowance.
            startChargeSession(codeA, A);
            jump(45);
            out.free = stopChargeSession('user');

            // Session 2: 90 simulated minutes → 17 allowance minutes + 71 local units.
            startChargeSession(codeA, A);
            jump(90); tickChargeSession();
            out.second = stopChargeSession('user');

            // Session 3: this test number has no local allowance remaining.
            startChargeSession(codeA, A);
            jump(5);
            out.third = stopChargeSession('user');

            // Synthetic number B receives its separate local allowance record.
            openRemoteModal();
            document.getElementById('remoteNameInput').value = 'آزمون B';
            document.getElementById('remotePhoneInput').value = B;
            document.getElementById('remoteConsentCheck').checked = true;
            __simRemoteSuccess(document.getElementById('remotePhoneInput').value);
            const codeB = document.getElementById('remoteSuccessCode').textContent.trim();
            closeRemoteModal();
            startChargeSession(codeB, B);
            jump(20);
            out.otherPhone = stopChargeSession('user');
            out.balanceAfter = creditState().balance;
            out.grants = Object.keys(creditState().grants).length;

            // مهلت راه‌اندازی: در دقیقهٔ اول هیچ محاسبه‌ای انجام نمی‌شود
            startChargeSession(codeB, B);
            jump(1); tickChargeSession();
            out.grace = { phase: creditPhase(creditSession), burned: computeCharge(creditBillableMs(creditSession) / 60000, creditSession.freeLeft, creditSession.phone).cost };
            jump(3); tickChargeSession();
            out.afterGrace = { phase: creditPhase(creditSession), minutes: computeCharge(creditBillableMs(creditSession) / 60000, creditSession.freeLeft, creditSession.phone).minutes };
            stopChargeSession('user');

            // توقف موقت کارشناس: زمان توقف محاسبه نمی‌شود
            startChargeSession(codeA, A);
            jump(10); pauseChargeSession();                 // توقف
            out.pausedPhase = creditPhase(creditSession);
            jump(40); pauseChargeSession();                 // ادامه پس از ۳۰ دقیقه
            jump(45);
            out.paused = stopChargeSession('user');

            // سقف مصرف جلسه: با سقف ۶۰ اعتبار، جلسه در همان سقف بسته می‌شود
            const stCap = creditState(); stCap.balance = 300; creditSave(stCap);
            startChargeSession(codeA, A, 60);
            jump(120); tickChargeSession();
            const stoppedAtCap = !creditSession;
            const afterCap = creditState();
            const capSession = afterCap.sessions[0];
            out.cap = { stopped: stoppedAtCap, reason: capSession.reason, cost: capSession.cost,
                        cap: capSession.cap, balance: afterCap.balance };

            // اعتبار صفر → جلسه خودکار بسته می‌شود، بدون بدهی
            const stZero = creditState(); stZero.balance = 0; stZero.freeByPhone[A] = 0; creditSave(stZero);
            startChargeSession(codeA, A, 120);
            jump(5); tickChargeSession();
            out.autoStop = { stopped: !creditSession, balance: creditState().balance };

            delete window.__creditNowOverride;
            return out;
        }""")
        check(cr["rules"]["grace"] == 120 and cr["rules"]["capDefault"] == 120 and cr["rules"]["inactivity"] == "undefined",
              "R3-09 الف  قواعد داخلی شبیه‌ساز: مهلت محلی ۲ دقیقه، سقف پیش‌فرض ۱۲۰ واحد، بدون توقف خودکار بر پایهٔ بی‌فعالیتی",
              f"grace={cr['rules']['grace']}s · cap={cr['rules']['capDefault']} · inactivity-rule={cr['rules']['inactivity']}")
        check(cr["grace"]["phase"] == "grace" and cr["grace"]["burned"] == 0 and cr["afterGrace"]["phase"] == "billing"
              and cr["afterGrace"]["minutes"] == 1,
              "R3-09 ب  شمارندهٔ محلی: دقیقهٔ اول در سهمیه/واحدها محاسبه نمی‌شود و از دقیقهٔ سوم شروع می‌شود",
              f"دقیقهٔ ۱: {cr['grace']['phase']} (هزینه {cr['grace']['burned']}) · دقیقهٔ ۳: {cr['afterGrace']['phase']} ({cr['afterGrace']['minutes']} دقیقه)")
        check(cr["pausedPhase"] == "paused" and cr["paused"]["minutes"] == 13 and cr["paused"]["pausedMinutes"] == 30
              and cr["paused"]["cost"] == 13,
              "R3-09 پ  توقف موقتِ شبیه‌ساز: ۳۰ دقیقه از شمارندهٔ محلی کسر نمی‌شود (۴۵ دقیقهٔ آزمون → ۱۳ دقیقه محاسبه)",
              f"فاز={cr['pausedPhase']} محاسبه={cr['paused']['minutes']}د توقف={cr['paused']['pausedMinutes']}د هزینه={cr['paused']['cost']}")
        check(cr["cap"]["stopped"] and cr["cap"]["reason"] == "cap" and cr["cap"]["cost"] == 60
              and cr["cap"]["cap"] == 60 and cr["cap"]["balance"] == 240,
              "R3-09 ت  سقف محلی جلسه رعایت می‌شود: با سقف ۶۰ واحد، شبیه‌سازی در همان‌جا متوقف می‌شود",
              f"reason={cr['cap']['reason']} مصرف={cr['cap']['cost']} از سقف {cr['cap']['cap']} · مانده={cr['cap']['balance']}")
        check(cr["grantA"]["known"] and cr["grantA"]["left"] == 60 and cr["grantA"]["regrant"] is False
              and cr["grantA"]["lastPhone"] == "09" + "0" * 9,
              "R3-07 الف  سهمیهٔ آغازین محلی به شمارهٔ آزمایشی نخست متصل می‌شود و دوباره ثبت نمی‌شود",
              f"known={cr['grantA']['known']} left={cr['grantA']['left']} regrant={cr['grantA']['regrant']}")
        check(cr["free"]["totalMinutes"] == 45 and cr["free"]["minutes"] == 43 and cr["free"]["freeMinutes"] == 43
              and cr["free"]["cost"] == 0 and cr["free"]["freeMinutesLeft"] == 17,
              "R3-07 ب  آزمون ۴۵ دقیقه‌ای پس از راه‌اندازی، زمان را از سهمیهٔ محلی کم می‌کند و پرداختی بیرونی ندارد",
              f"کل={cr['free']['totalMinutes']}د محاسبه={cr['free']['minutes']}د سهمیهٔ محلی={cr['free']['freeMinutes']}د مانده={cr['free']['freeMinutesLeft']}د")
        check(cr["second"]["freeMinutes"] == 17 and cr["second"]["chargedMinutes"] == 71
              and cr["second"]["cost"] == 71 and cr["second"]["balanceAfter"] == 229,
              "R3-07 پ  آزمون بعدی همان شماره: ۱۷ دقیقه سهمیهٔ محلی باقی می‌ماند و سپس واحدهای محلی کم می‌شوند",
              f"۹۰د: سهمیهٔ محلی={cr['second']['freeMinutes']}د واحدهای محلی={cr['second']['chargedMinutes']} مانده={cr['second']['balanceAfter']}")
        check(cr["third"]["freeMinutes"] == 0 and cr["third"]["chargedMinutes"] == 3 and cr["third"]["cost"] == 3,
              "R3-08 الف  سهمیهٔ آغازین فقط یک بار برای هر شمارهٔ آزمایشی ثبت می‌شود؛ آزمون سوم از واحدهای محلی استفاده می‌کند",
              f"۵د: سهمیهٔ محلی={cr['third']['freeMinutes']}د واحدهای محلی={cr['third']['chargedMinutes']}")
        check(cr["otherPhone"]["freeMinutes"] == 18 and cr["otherPhone"]["cost"] == 0
              and cr["otherPhone"]["freeMinutesLeft"] == 42 and cr["grants"] == 2 and cr["balanceAfter"] == 226,
              "R3-08 ب  شمارهٔ آزمایشیِ دیگر سهمیهٔ محلیِ مستقلی دارد",
              f"شمارهٔ B ۲۰د: سهمیهٔ محلی={cr['otherPhone']['freeMinutes']}د مانده={cr['otherPhone']['freeMinutesLeft']}د · شماره‌ها={cr['grants']} · کیف={cr['balanceAfter']}")
        check(cr["autoStop"]["stopped"] and cr["autoStop"]["balance"] == 0,
              "R3-07 ت  با صفرشدن واحدهای محلی، شبیه‌ساز خودکار متوقف می‌شود و مانده منفی نمی‌شود",
              f"auto-stopped={cr['autoStop']['stopped']} balance={cr['autoStop']['balance']}")

        cr_ui = await pg.evaluate(r"""() => {
            localStorage.removeItem('poshtiban_credits');
            localStorage.removeItem('poshtiban_last_phone');
            resetCreditDemo();
            topUpCredits('p2');
            creditGrantFreeHour('09000000000');
            creditGrantFreeHour('09000000000');
            const seed = creditState(); seed.freeByPhone['09000000000'] = 12; creditSave(seed);
            openWalletModal();
            const open = !document.getElementById('walletModal').classList.contains('hidden');
            const packs = document.querySelectorAll('#walletPacks button').length;
            const packButtons = [...document.querySelectorAll('#walletPacks button')];
            const packsText = document.getElementById('walletPacks').textContent;
            const packLabels = packButtons.map(b => b.innerText.replace(/\s+/g, ' ').trim());
            const demoNote = document.getElementById('walletDemoNote').textContent;
            const intro = document.getElementById('walletModal').textContent;
            const freeRows = document.querySelectorAll('#walletFreeList > div').length;
            const mask = document.getElementById('walletFreeList').textContent;
            const panelText = document.getElementById('walletModal').textContent;
            closeWalletModal();
            // چیپ اعتبار با شمارهٔ تایپ‌شده
            openRemoteModal();
            document.getElementById('remotePhoneInput').value = '09000000000'; updateRemoteCreditChip();
            const chipUsed = document.getElementById('remoteCreditNote').textContent.trim();
            document.getElementById('remotePhoneInput').value = '09000000001'; updateRemoteCreditChip();
            const chipFresh = document.getElementById('remoteCreditNote').textContent.trim();
            document.getElementById('remotePhoneInput').value = ''; updateRemoteCreditChip();
            const chipEmpty = document.getElementById('remoteCreditNote').textContent.trim();
            // انتخاب سقف مصرف و شروع جلسه از نمای موفقیت
            const caps = document.querySelectorAll('#sessionCapChoices button').length;
            chooseSessionCap(300);
            const capChosen = document.querySelector('#sessionCapChoices button[aria-pressed="true"]').textContent.trim();
            document.getElementById('remoteNameInput').value = 'آزمون UI';
            document.getElementById('remotePhoneInput').value = '09000000000';
            document.getElementById('remoteConsentCheck').checked = true;
            __simRemoteSuccess(document.getElementById('remotePhoneInput').value);
            startSessionFromSuccess();
            const barVisible = !document.getElementById('creditSessionBar').classList.contains('hidden');
            const barPhase = document.getElementById('creditSessionPhase').textContent.trim();
            const barBurn = document.getElementById('creditSessionBurn').textContent.trim();
            window.__creditNowOverride = creditSession.startedAt + 5 * 60000;
            tickChargeSession();
            const summary = stopChargeSession('user');
            delete window.__creditNowOverride;
            const st = creditState();
            closeRemoteModal();
            openTrackingModalWithCode(summary.code);
            renderTrackDispute(summary.code);
            const row = document.getElementById('trackCreditsRow');
            const rowShown = row && !row.classList.contains('hidden');
            const rowText = (document.getElementById('trackCreditsText') || {}).textContent || '';
            closeTrackingModal();
            return { open, packs, packsText, packLabels, demoNote, intro, freeRows, mask: mask.slice(0, 60), barVisible, barPhase, barBurn,
                     caps, capChosen, chipUsed, chipFresh, chipEmpty, rowShown, rowText,
                     money: /تومان|ریال/.test(panelText), capOnSession: summary.cap,
                     maskedStored: (st.sessions[0] || {}).phoneMasked || '', afterFreeLeft: st.freeByPhone['09000000000'] };
        }""")
        check(cr_ui["open"] and cr_ui["packs"] == 3 and len(cr_ui["packLabels"]) == 3
              and all("واحد محلی" in t and "اعلام نشده" in t
                      and "قیمت یا پرداختی از این صفحه انجام نمی‌شود" in t for t in cr_ui["packLabels"])
              and "فقط در همین مرورگر" in cr_ui["demoNote"]
              and "درگاه پرداخت یا خدمت پشتیبانی متصل نیست" in cr_ui["demoNote"]
              and not any(term in cr_ui["packsText"] for term in ("تا ۱ ساعت", "تا ۵ ساعت", "تا ۱۵ ساعت"))
              and not cr_ui["money"],
              "R3-10 الف  هر بسته فقط واحد محلی/قیمت نامشخص نشان می‌دهد؛ نبود پرداخت یا خدمت بیرونی روشن است",
              f"packs={cr_ui['packs']} · money={cr_ui['money']} · note=«{cr_ui['demoNote']}»")
        check("هزینه و شرایط استفاده اعلام نشده است" in cr_ui["intro"]
              and "منطق محلی همین صفحه" in cr_ui["intro"]
              and "این صفحه پرداخت یا خدمت بیرونی انجام نمی‌دهد" in cr_ui["intro"],
              "R3-10 ب  متن کیف پول، سهمیه را منطق محلی معرفی می‌کند و خدمت/پرداخت بیرونی را وعده نمی‌دهد",
              f"«{cr_ui['intro'][:90]}…»")
        check(cr_ui["caps"] == 3 and "۳۰۰" in cr_ui["capChosen"] and cr_ui["capOnSession"] == 300,
              "R3-10 پ  سقفِ واحدهای محلی انتخاب‌شده روی همان شبیه‌سازی اعمال می‌شود",
              f"گزینه‌ها={cr_ui['caps']} انتخاب=«{cr_ui['capChosen']}» سقف محلی={cr_ui['capOnSession']}")
        check(cr_ui["barVisible"] and "محلی" in cr_ui["barPhase"] and "سقف" in cr_ui["barBurn"]
              and "***" in cr_ui["maskedStored"],
              "R3-10 ت  نوار شمارنده و سقف محلی را نشان می‌دهد و خلاصهٔ شبیه‌سازی با شمارهٔ پوشیده ثبت می‌شود",
              f"bar=«{cr_ui['barPhase']}» · «{cr_ui['barBurn'][:26]}» · masked=«{cr_ui['maskedStored']}»")
        check("۱۲ دقیقه" in cr_ui["chipUsed"] and "اعتبار محلی" in cr_ui["chipUsed"]
              and "اعلام نشده" in cr_ui["chipUsed"]
              and "اعتبار محلی برای این شماره ثبت نشده است" in cr_ui["chipFresh"]
              and "هزینه و شرایط استفاده اعلام نشده" in cr_ui["chipEmpty"],
              "R3-10 ث  چیپ اعتبار، سهمیهٔ محلی ثبت‌شده/ثبت‌نشده و متن خنثیِ شرایط را نشان می‌دهد",
              f"شمارهٔ ثبت‌شده: «{cr_ui['chipUsed'][:44]}» · شمارهٔ تازه: «{cr_ui['chipFresh'][:44]}» · خالی: «{cr_ui['chipEmpty'][:34]}»")

        # ---------- R3-11…R3-15: local credit-simulator behavior; public terms remain undisclosed ----------
        cx = await pg.evaluate(r"""() => {
            const out = {};
            out.cfg = { expiry: CREDITS.expiryMonths, dispute: CREDITS.disputeWindowHours,
                        low: CREDITS.lowBalanceMinutes, drop: CREDITS.workshopDropGraceSeconds,
                        care: CREDITS.careMonthlyCredits };
            // ۱) انقضای ۱۲ ماهه + برچسب شمسی
            out.expiryLabel = creditJalaliLabel(creditExpiryAt(new Date('2026-10-06T10:00:00Z').getTime()));
            out.expiryExpected = `${creditFa(14)} مهر ${creditFa(1406)}`;
            out.nowLabel = creditJalaliLabel(new Date('2026-10-06T10:00:00Z').getTime());

            localStorage.removeItem('poshtiban_credits');
            localStorage.removeItem('poshtiban_last_phone');
            localStorage.removeItem('poshtiban_tickets');
            resetCreditDemo();
            topUpCredits('p1');
            out.walletExpiry = {
              note: (document.getElementById('walletExpiryNote') || {}).textContent || '',
              label: creditExpiryInfo().label, lots: creditState().lots.length,
              // انتظارِ «امروز-مستقل»: همان برچسبی که از زمان واقعیِ آخرین شارژ درمی‌آید
              expected: creditJalaliLabel(creditExpiryAt(new Date(creditState().lots[0].at).getTime()))
            };
            const stExp = creditState();
            stExp.lots = [{ at: new Date(Date.now() - 400 * 24 * 3600 * 1000).toISOString(), credits: 60, left: 60, pack: 'qadimi' }];
            stExp.balance = 60; creditSave(stExp);
            out.swept = creditSweepExpired();
            out.afterSweep = { balance: creditState().balance, note: (creditState().history[0] || {}).note || '' };

            // Test number whose local allowance has been partly used.
            const spend = (phone) => {
              const st = creditState();
              st.grants[phone] = st.grants[phone] || new Date().toISOString();
              st.freeByPhone[phone] = 0; creditSave(st);
            };
            const jump = (mins) => { window.__creditNowOverride = creditSession.startedAt + mins * 60000; };
            const remoteCode = (phone) => {
              openRemoteModal();
              document.getElementById('remoteNameInput').value = 'آزمون';
              document.getElementById('remotePhoneInput').value = phone;
              document.getElementById('remoteConsentCheck').checked = true;
              __simRemoteSuccess(document.getElementById('remotePhoneInput').value);
              const code = document.getElementById('remoteSuccessCode').textContent.trim();
              return code;
            };

            // ۵) local pause simulation in the browser-only session counter
            const A = '09000000000';
            spend(A); chooseSessionCap(120);
            const balSeed = creditState(); balSeed.balance = 300; creditSave(balSeed);
            const codeA = remoteCode(A);
            startSessionFromSuccess();
            jump(10); tickChargeSession();
            const beforeDrop = computeCharge(creditBillableMs(creditSession) / 60000, creditSession.freeLeft, creditSession.phone).minutes;
            toggleWorkshopDrop();
            jump(12); tickChargeSession();
            const duringDrop = computeCharge(creditBillableMs(creditSession) / 60000, creditSession.freeLeft, creditSession.phone).minutes;
            out.drop = { before: beforeDrop, during: duringDrop,
                         phaseShort: document.getElementById('creditSessionPhase').textContent.trim(),
                         btn: document.getElementById('creditSessionDropBtn').textContent.trim() };
            jump(16); tickChargeSession();
            out.drop.phaseLong = document.getElementById('creditSessionPhase').textContent.trim();
            toggleWorkshopDrop();
            out.drop.phaseBack = document.getElementById('creditSessionPhase').textContent.trim();
            jump(21); tickChargeSession();
            const sumDrop = stopChargeSession('user');

            // ۴) اعلان کم‌موجودی
            const stLow = creditState(); stLow.balance = 20; creditSave(stLow);
            const codeB = remoteCode(A);
            startSessionFromSuccess();
            jump(4); tickChargeSession();
            const alertEl = document.getElementById('creditSessionAlert');
            out.low = { early: !alertEl.classList.contains('hidden'), earlyRemaining: document.getElementById('creditSessionAlertText').textContent.trim() };
            jump(22); tickChargeSession();
            out.low.late = !alertEl.classList.contains('hidden');
            out.low.text = document.getElementById('creditSessionAlertText').textContent.trim();
            const walletAction = alertEl.querySelector('button');
            out.low.actionLabel = walletAction ? walletAction.textContent.trim() : '';
            if (walletAction) walletAction.click();
            out.low.walletOpened = !document.getElementById('walletModal').classList.contains('hidden');
            if (out.low.walletOpened) closeWalletModal();
            const sumLow = stopChargeSession('user');

            // ۲) local simulator note-window behavior; not a published review term
            openTrackingModalWithCode(sumDrop.code);
            renderTrackDispute(sumDrop.code);
            const dRow = document.getElementById('trackDisputeRow');
            out.dispute = {
              rowVisible: !dRow.classList.contains('hidden'),
              status: document.getElementById('trackDisputeStatus').textContent.trim(),
              btnVisible: !document.getElementById('trackDisputeBtn').classList.contains('hidden')
            };
            toggleDisputeForm();
            document.getElementById('trackDisputeReason').value = 'مشکل حل نشد و دستگاه هنوز همان خطا را می‌دهد.';
            const rec = submitCreditDispute();
            out.dispute.record = rec && { code: rec.code, status: rec.status, reason: rec.reason };
            out.dispute.statusAfter = document.getElementById('trackDisputeStatus').textContent.trim();
            out.dispute.btnHiddenAfter = document.getElementById('trackDisputeBtn').classList.contains('hidden');
            out.dispute.shortReasonRejected = (() => {
              const st = creditState(); const before = st.disputes.length;
              document.getElementById('trackDisputeReason').value = 'ا';
              const r = submitCreditDispute();
              return r === null && creditState().disputes.length === before;
            })();
            closeTrackingModal();
            // پنجرهٔ گذشته
            const stStale = creditState();
            const idx = stStale.sessions.findIndex(x => x.code === sumDrop.code);
            stStale.sessions[idx].endedAt = new Date(Date.now() - 50 * 3600 * 1000).toISOString();
            stStale.disputes = []; creditSave(stStale);
            out.dispute.staleWithinWindow = creditDisputeState(sumDrop.code).withinWindow;
            renderTrackDispute(sumDrop.code);
            out.dispute.staleStatus = document.getElementById('trackDisputeStatus').textContent.trim();
            out.dispute.staleBtnHidden = document.getElementById('trackDisputeBtn').classList.contains('hidden');

            // ۳) اعتبار ماهانهٔ طرح‌های Care
            const plans = document.getElementById('plans').innerText;
            out.care = { undisclosed: [...document.querySelectorAll('#pricePlans .pp-plan .pp-price')].filter((el, i) =>
                             el.textContent.includes(faNum(Math.round(PRICING.plans[i].credits * PRICING.creditToman * (100 - PRICING.planDiscount) / 100 / 1000) * 1000))).length,
                         unlimited: /نامحدود/.test(plans),
                         wallet: (document.getElementById('walletCareNote') || {}).textContent || '' };

            delete window.__creditNowOverride;
            return out;
        }""")
        check(cx["cfg"]["expiry"] == 12 and cx["cfg"]["dispute"] == 48 and cx["cfg"]["low"] == 5
              and cx["cfg"]["drop"] == 180 and cx["cfg"]["care"] == [300, 900, 3000],
              "R3-11 الف  قواعد شبیه‌ساز محلی حفظ‌اند؛ این آستانه‌ها به‌عنوان شرایط خدمتِ واقعی ارائه نمی‌شوند",
              f"local expiry={cx['cfg']['expiry']} · note window={cx['cfg']['dispute']} · alert={cx['cfg']['low']} · pause={cx['cfg']['drop']} · units={cx['cfg']['care']}")
        check(cx["expiryLabel"] == cx["expiryExpected"] and cx["nowLabel"] != cx["expiryLabel"]
              and "اعلام نشده" in cx["walletExpiry"]["note"] and "۱۲ ماه" not in cx["walletExpiry"]["note"]
              and cx["walletExpiry"]["label"] == cx["walletExpiry"]["expected"]
              and cx["walletExpiry"]["lots"] == 1,
              "R3-11 ب  محاسبهٔ تاریخ در دادهٔ محلی درست است و متن کیف پول شرایط مدت را اعلام‌نشده می‌گذارد",
              f"تابع → «{cx['expiryLabel']}» · متن کیف=«{cx['walletExpiry']['note']}» · مقدار=«{cx['walletExpiry']['label']}»")
        check(cx["swept"] == 60 and cx["afterSweep"]["balance"] == 0 and "انقضای اعتبار" in cx["afterSweep"]["note"],
              "R3-11 پ  ماندهٔ منقضیِ شبیه‌ساز محلی پاک و در گردش مرورگر ثبت می‌شود",
              f"سوخته={cx['swept']} اعتبار · مانده={cx['afterSweep']['balance']} · «{cx['afterSweep']['note'][:44]}…»")
        check(cx["drop"]["before"] == 8 and cx["drop"]["during"] == 8
              and "وقفهٔ محلی ثبت شده است" in cx["drop"]["phaseShort"]
              and cx["drop"]["btn"] == "اتصال برگشت"
              and "وقفهٔ محلی ثبت شده است" in cx["drop"]["phaseLong"]
              and cx["drop"]["phaseBack"] == "محاسبهٔ محلی در حال اجراست",
              "R3-15  وقفهٔ شبیه‌ساز محلی از شمارنده کنار گذاشته می‌شود؛ رابط ادعای اتصال/پاسخ کارشناس نمی‌کند",
              f"قبل/داخل={cx['drop']['before']}/{cx['drop']['during']} · «{cx['drop']['phaseShort']}» · «{cx['drop']['phaseBack']}»")
        check(cx["low"]["early"] is False and cx["low"]["late"] is True
              and "اعتبار محلی رو به پایان است" in cx["low"]["text"]
              and cx["low"]["actionLabel"] == "تغییر اعتبار" and cx["low"]["walletOpened"],
              "R3-14  هشدار محلی فقط در آستانه ظاهر می‌شود و دکمهٔ آن کیف محلی را باز می‌کند",
              f"زودتر: {cx['low']['early']} · در آستانه: {cx['low']['late']} · دکمه=«{cx['low']['actionLabel']}» · کیف={cx['low']['walletOpened']}")
        check(cx["dispute"]["rowVisible"] and cx["dispute"]["btnVisible"]
              and "اعلام نشده" in cx["dispute"]["status"]
              and cx["dispute"]["record"] and cx["dispute"]["record"]["status"] == "open"
              and "یادداشت محلی ذخیره شده است" in cx["dispute"]["statusAfter"]
              and "بررسی بیرونی متصل نیست" in cx["dispute"]["statusAfter"]
              and cx["dispute"]["btnHiddenAfter"] and cx["dispute"]["shortReasonRejected"],
              "R3-12 الف  فرم یادداشت محلی، شرایط بررسی نامشخص، اعتبارسنجی شرح و ذخیرهٔ مرورگری را پوشش می‌دهد",
              f"وضعیت=«{cx['dispute']['statusAfter'][:52]}» · شرح کوتاه رد شد={cx['dispute']['shortReasonRejected']}")
        # QA-4 (U-01): one constant drives every Toman figure; the calculator takes Persian digits and applies volume tiers.
        qa4 = await pg.evaluate("""() => {
            const out = {}, inp = document.getElementById('creditCalcInput'), res = document.getElementById('creditCalcOut');
            const put = v => { inp.value = v; inp.dispatchEvent(new Event('input', { bubbles: true })); return [res.textContent, res.dataset.state]; };
            out.c300 = put('۳۰۰'); out.c120 = put('120'); out.c29 = put('۲۹'); out.c3001 = put('3001'); out.c900 = put('۹۰۰');
            out.rate = document.querySelector('#plans [data-price="creditToman"]').textContent;
            out.costLine = document.getElementById('remoteCostLine').textContent.replace(/\\s+/g, ' ');
            const old = PRICING.creditToman; PRICING.creditToman = 10000; renderPricing();
            out.changed = [document.querySelector('#plans [data-price="creditToman"]').textContent,
                           document.querySelector('#pricePacks .pp-price').textContent.trim(),
                           document.querySelector('#priceJobs td:last-child').textContent];
            PRICING.creditToman = old; renderPricing(); put('۱۲۰');
            return out; }""")
        check(qa4["c300"] == ["۱٬۹۹۵٬۰۰۰ تومان (۵٪ تخفیف)", "ok"] and qa4["c120"] == ["۸۴۰٬۰۰۰ تومان", "ok"]
              and qa4["c29"][1] == "error" and qa4["c3001"][1] == "error" and qa4["c900"] == ["۵٬۶۷۰٬۰۰۰ تومان (۱۰٪ تخفیف)", "ok"]
              and qa4["rate"] == "۷٬۰۰۰" and "بررسی اولیه تا ۱۵ دقیقه رایگان است" in qa4["costLine"] and "هر اعتبار ۷٬۰۰۰ تومان" in qa4["costLine"]
              and qa4["changed"] == ["۱۰٬۰۰۰", "۶۰۰٬۰۰۰ تومان", "۳۰۰٬۰۰۰"],
              "QA4-01  قیمت‌ها: هر اعتبار ۷٬۰۰۰ تومان در یک ثابت؛ ماشین‌حساب رقم فارسی را می‌خواند، تخفیف ۵٪/۱۰٪ و بازهٔ ۳۰ تا ۳۰۰۰ را اجرا می‌کند؛ عوض کردن ثابت همهٔ مبلغ‌ها را عوض می‌کند؛ خط هزینه در فرم ریموت",
              f"{qa4}")
        check(cx["dispute"]["staleWithinWindow"] is False and "اعلام نشده" in cx["dispute"]["staleStatus"]
              and cx["dispute"]["staleBtnHidden"],
              "R3-12 ب  پنجرهٔ داخلیِ شبیه‌ساز پس از مهلت بسته می‌شود؛ رابط شرایط زمانی را اعلام‌نشده می‌گذارد",
              f"پنجرهٔ داخلی باز={cx['dispute']['staleWithinWindow']} · «{cx['dispute']['staleStatus']}»")
        check(cx["care"]["undisclosed"] == 3 and cx["care"]["unlimited"] is False
              and "اعلام نشده" in cx["care"]["wallet"],
              "R3-13  هر سه کارت طرح قیمت ماهانهٔ حساب‌شده از PRICING را دارند و ادعای «نامحدود» ندارند؛ کیف شبیه‌ساز اعلام‌نشده می‌ماند",
              f"کارت‌های خنثی={cx['care']['undisclosed']} · «نامحدود»={cx['care']['unlimited']} · کیف=«{cx['care']['wallet'][:64]}»")

        # ---------- R2-09 (R1): the header bar fits at every width ----------
        # > 900px: links, tracking, badge, theme switch, «درخواست ریموت». ≤ 900px: one row — logo, count, «ریموت», ☰.
        widths = [1920, 1600, 1440, 1366, 1280, 1180, 1100, 1024, 960, 901, 900, 834, 768, 640, 480, 430, 414, 390, 375, 360, 320]
        sweep_bad = []
        for w in widths:
            await pg.set_viewport_size({"width": w, "height": 880})
            await pg.wait_for_timeout(120)
            row = await pg.evaluate(r"""() => {
                const bar = document.querySelector('header .pp-hdr-bar');
                const shown = el => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
                const kids = [...bar.children].filter(shown);
                const clipped = kids.filter(e => { const r = e.getBoundingClientRect(); return r.x < -1 || r.right > innerWidth + 1; })
                                    .map(e => (e.textContent || e.tagName).replace(/\s+/g, ' ').trim().slice(0, 18));
                const cta = document.getElementById('remoteRequestHeaderCta');
                const last = kids[kids.length - 1];
                return { overflow: bar.scrollWidth - bar.clientWidth, clipped,
                         docOverflow: document.documentElement.scrollWidth - innerWidth,
                         height: Math.round(bar.getBoundingClientRect().height),
                         ctaVisible: shown(cta), ctaLabel: cta.getAttribute('aria-label') || '',
                         ctaText: cta.innerText.replace(/\s+/g, ' ').trim(),
                         themeVisible: shown(document.getElementById('themeToggleBtn')),
                         themeLabel: document.getElementById('themeToggleBtn').getAttribute('aria-label') || '',
                         menuVisible: shown(document.getElementById('mobileMenuBtn')),
                         navVisible: shown(document.querySelector('header .pp-nav')),
                         lastControl: last ? (last.id || last.tagName) : '(none)' };
            }""")
            wide = w > 900
            ok_row = (row["overflow"] <= 1 and not row["clipped"] and row["docOverflow"] <= 1 and row["ctaVisible"]
                      and row["ctaLabel"] == "درخواست پشتیبانی ریموت"
                      and row["ctaText"] == ("درخواست ریموت" if wide else "ریموت")
                      and row["navVisible"] == wide and row["menuVisible"] == (not wide)
                      and row["themeVisible"] == wide and row["themeLabel"].startswith("حالت نمایش:")
                      and row["lastControl"] == ("remoteRequestHeaderCta" if wide else "mobileMenuBtn")
                      and row["height"] <= 66)
            if not ok_row:
                sweep_bad.append(f"{w}px {row}")
        await pg.set_viewport_size({"width": 1440, "height": 900})
        await pg.wait_for_timeout(250)
        check(not sweep_bad,
              "R2-09  نوار هدر در ۲۱ عرض (۳۲۰ تا ۱۹۲۰px) بدون برش است؛ بالای ۹۰۰px پیوندها و کلید تم، پایین‌تر یک ردیف با منو",
              "; ".join(sweep_bad)[:600] if sweep_bad else "بررسی‌شده: " + ", ".join(str(w) for w in widths))

        # ---------- F-16: آیکون‌های خطی SVG به‌جای ایموجی + همگامی کنترل تم ----------
        f16 = await pg.evaluate(r"""() => {
            const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{2699}\u{26A0}\u{26D4}\u{23F3}\u{200D}]/u;
            const ALLOW = new Set(['✓', '✕', '✦', '→', '←', '⇒']);
            const iconEmoji = [...document.querySelectorAll('body *')]
                .filter(e => !e.children.length)
                .map(e => (e.textContent || '').trim())
                .filter(t => t && t.length <= 3 && EMOJI.test(t) && !ALLOW.has(t));
            const uses = [...document.querySelectorAll('svg use')].map(u => (u.getAttribute('href') || '').slice(1));
            const broken = uses.filter(id => !document.getElementById(id));
            const btn = document.getElementById('themeToggleBtn'), mob = document.getElementById('mobileThemeBtn');
            const read = () => ({ use: btn.querySelector('use').getAttribute('href'), svg: !!btn.querySelector('svg'),
                                  persisted: localStorage.getItem('poshtiban_theme'), label: btn.getAttribute('aria-label'),
                                  mobile: mob.textContent.trim(), dark: document.documentElement.classList.contains('dark') });
            localStorage.setItem('poshtiban_consent', JSON.stringify({ v: CONSENT_VERSION, region: 'other', prefs: true }));   // QA-3
            setThemeMode('dark'); const dark = read();
            setThemeMode('light'); const light = read();
            setThemeMode('auto'); const auto = read();
            localStorage.removeItem('poshtiban_consent'); localStorage.removeItem('poshtiban_theme');
            return { iconEmoji: [...new Set(iconEmoji)], uses: uses.length, broken: [...new Set(broken)], dark, light, auto,
                     svgCount: document.querySelectorAll('svg[viewBox="0 0 24 24"]').length,
                     symbols: document.querySelectorAll('symbol[id^="ic-"]').length };
        }""")
        check(not f16["iconEmoji"] and not f16["broken"] and f16["uses"] >= 18 and f16["symbols"] >= 14
              and f16["svgCount"] >= 18,
              "F-16 الف  هیچ ایموجی‌ای به‌عنوان آیکون رابط نمانده — همه با آیکون‌های خطی SVG جایگزین شدند",
              f"ایموجی‌های باقی‌مانده={f16['iconEmoji']} · ارجاع‌های آیکون={f16['uses']} · شکسته={f16['broken']} · نمادها={f16['symbols']}")
        T = {"dark": ("#ic-moon", "تیره"), "light": ("#ic-sun", "روشن"), "auto": ("#ic-auto", "خودکار")}
        check(all(f16[m]["svg"] and f16[m]["use"] == T[m][0] and f16[m]["persisted"] == m
                  and f16[m]["label"] == "حالت نمایش: " + T[m][1] and f16[m]["mobile"] == "حالت نمایش: " + T[m][1]
                  for m in T) and f16["dark"]["dark"] and not f16["light"]["dark"],
              "F-16 ب  کلید تم (هدر و منوی موبایل) آیکون و برچسب «حالت نمایش: …» هر سه حالت را نشان می‌دهد و انتخاب ذخیره می‌شود",
              " · ".join(f"{m}: {f16[m]['use']} «{f16[m]['label']}» ذخیره={f16[m]['persisted']}" for m in T))
        # R2-10: price qualifiers used to have `white-space: nowrap`, which pushed Persian
        # text outside the plan cards at narrow widths and even on the three-column desktop grid.
        plan_bad = []
        for theme in ("light", "dark"):
            await pg.evaluate(f"setThemeMode('{theme}')")
            for w in widths:
                await pg.set_viewport_size({"width": w, "height": 900})
                await pg.wait_for_timeout(35)
                plan = await pg.evaluate(r"""() => {
                    const section = document.getElementById('plans');
                    const blocks = [...document.querySelectorAll('#plans .pp-price')];
                    return { pageOverflow: document.documentElement.scrollWidth - innerWidth,
                             sectionOverflow: section.scrollWidth - section.clientWidth,
                             blocks: blocks.map(blk => {
                               const b = blk.getBoundingClientRect();
                               const card = blk.closest('.pp-plan, .pp-pack');
                               const c = card.getBoundingClientRect();
                               const spans = [...blk.querySelectorAll('span')].map(span => {
                                 const r = span.getBoundingClientRect();
                                 return r.left >= c.left - 1 && r.right <= c.right + 1;
                               });
                               return { ws: getComputedStyle(blk).whiteSpace,
                                        overflow: blk.scrollWidth - blk.clientWidth,
                                        insideCard: b.left >= c.left - 1 && b.right <= c.right + 1 && spans.every(Boolean) };
                             }) };
                }""")
                if (plan["pageOverflow"] > 1 or plan["sectionOverflow"] > 1 or len(plan["blocks"]) != 6   # QA-4: 3 packs + 3 plans
                    or any(b["ws"] != "normal" or b["overflow"] > 1 or not b["insideCard"] for b in plan["blocks"])):
                    plan_bad.append(f"{theme}/{w}px page={plan['pageOverflow']} section={plan['sectionOverflow']} blocks={plan['blocks']}")
        await pg.set_viewport_size({"width": 1440, "height": 900})
        await pg.evaluate("setThemeMode('auto')")
        await pg.wait_for_timeout(200)
        check(not plan_bad,
              "R2-10  قیمت هر بستهٔ اعتبار و هر طرح داخل کارتش می‌ماند و در ۱۹ عرض و هر دو تم نمی‌بُرد",
              "; ".join(plan_bad[:4]) if plan_bad else "سه کارت در ۳۸ حالت (۱۹ عرض × روشن/تیره)، بدون سرریز")

        # F-17: Persian text must not be rendered with a mono stack (it has no Persian glyphs
        # and the per-glyph fallback breaks letter joining)
        mono_fa = await pg.evaluate(r"""() => {
            const fa = /[\u0600-\u06FF]/;
            return [...document.querySelectorAll('*')]
              .filter(e => !e.children.length && fa.test(e.textContent)
                           && /mono/i.test(getComputedStyle(e).fontFamily))
              .map(e => ({txt: e.textContent.replace(/\s+/g, ' ').trim().slice(0, 22),
                          ff: getComputedStyle(e).fontFamily.slice(0, 30)}));
        }""")
        check(not mono_fa, "F-17  متن فارسی با فونت مونو رندر نمی‌شود (اتصال حروف حفظ شود)",
              f"offenders={len(mono_fa)}" + (f" · {mono_fa[:2]}" if mono_fa else ""))
        # F-15: negative letter-spacing must not touch pure-Persian text (it breaks letter joins)
        ls_bad = await pg.evaluate("""() => {
            const fa = /[\u0600-\u06FF]/;
            return [...document.querySelectorAll('h1, h2, h3, h4, span, b, strong, p, a, button, div')]
              .filter(e => !e.children.length && fa.test(e.textContent) && !/[A-Za-z]/.test(e.textContent))
              .map(e => ({txt: e.textContent.trim().slice(0, 20), ls: getComputedStyle(e).letterSpacing}))
              .filter(o => o.ls !== 'normal' && parseFloat(o.ls) !== 0);
        }""")
        check(not ls_bad, "F-15  فاصلهٔ حرفی متن فارسی عادی است (tracking فقط برای لاتین)",
              f"offenders={len(ls_bad)}" + (f" · {ls_bad[:3]}" if ls_bad else ""))
        # ==================== R1 — redesign (header, hero, strip, sections, theme, motion) ====================
        # Measurements run in «reduce» unless a check switches the media itself (and switches it back).
        await pg.set_viewport_size({"width": 1440, "height": 900})
        await pg.evaluate("setThemeMode('light')")

        # R1-01 — no gradient washes anywhere on the page (the old blue/violet light field and halos are gone).
        washes = await pg.evaluate("""() => {
            const els = [document.body, ...document.querySelectorAll('body *')];
            const hits = [];
            for (const e of els) for (const p of [null, '::before', '::after']) {
                if (e === document.body && p === '::before') continue;   // V3 phase 3: the fixed background layer
                const bg = getComputedStyle(e, p).backgroundImage;
                if (bg && bg.includes('radial-gradient') && e !== document.body) hits.push((e.id || e.className || e.tagName).toString().slice(0, 30) + (p || ''));   // V3 phase 3: the page's one continuous background (body) carries the glows; nothing else may
            }
            return hits;
        }""")
        check(not washes, "R1-01  بدون هالهٔ رنگی یا نور محیطی (radial-gradient فقط در لایهٔ پس‌زمینهٔ یکپارچهٔ صفحه، body::before)", f"found={washes[:4]}")

        # R1-02 — page order and section landmarks as approved.
        order = await pg.evaluate("""() => [...document.querySelectorAll('#main > section')].filter(s => !s.closest('[data-feature]'))
            .map(s => s.id || s.className.split(' ').find(c => c === 'pp-strip') || '?')""")
        check(order == ["overview", "pp-strip", "get-help", "ai-diagnostic", "remote-support", "slow-pc", "plans", "office", "faq"],
              "R1-02  ترتیب صفحه: هیرو · نوار وضعیت · از کجا شروع کنم · عیب‌یاب · ریموت · سیستمت کند است · قیمت‌ها · دفتر · پرسش‌ها", f"{order}")

        # R1-03 — hero: each problem button changes the laptop screen and ends in the right next step.
        hero = await pg.evaluate("""() => {
            const out = {}, opened = [];
            const spy = { openRemoteModal, openBookingModal };
            window.openRemoteModal = () => opened.push('remote');
            window.openBookingModal = k => opened.push('booking:' + (k || ''));
            for (const id of ['bsod', 'slow', 'wifi', 'fan']) {
                document.querySelector('.pp-chip[data-problem="' + id + '"]').click();
                const scr = [...document.querySelectorAll('#heroScreen [data-scr]')].filter(s => !s.hidden).map(s => s.dataset.scr);
                document.getElementById('heroNext').click();
                out[id] = { scr, head: document.getElementById('heroScanHead').textContent,
                            pressed: [...document.querySelectorAll('.pp-chip[aria-pressed="true"]')].map(b => b.dataset.problem),
                            next: document.getElementById('heroNext').innerText.replace(/\\s+/g, ' ').trim(),
                            lines: ['heroCauses', 'heroSelf', 'heroNext'].every(x => !document.getElementById(x).hidden),
                            live: document.querySelector('#heroScan .pp-scan-body').getAttribute('aria-live') };
            }
            Object.assign(window, spy);
            return { out, opened };
        }""")
        H = hero["out"]
        check(all(H[k]["scr"] == [k] and H[k]["pressed"] == [k] and H[k]["lines"] and H[k]["live"] == "polite"
                  and H[k]["head"].startswith("نتیجه: ") for k in H)
              and hero["opened"] == ["remote", "booking:ssd", "booking:", "booking:thermal"]
              and H["bsod"]["next"].startswith("باز تکرار شد؟ درخواست پشتیبانی ریموت"),
              "R1-03  هیرو: هر مشکل صفحهٔ لپ‌تاپ را عوض می‌کند، نتیجه را نشان می‌دهد و قدم بعدی درست را باز می‌کند",
              f"opened={hero['opened']} · heads={[H[k]['head'] for k in H]}")

        # R1-04 — office "open now": weekly hours in Tehran time, plus the optional holiday list.
        office_now = await pg.evaluate("""() => {
            const at = iso => { const s = officeStatus(new Date(iso)); return [s.open, s.title, s.sub]; };
            const r = {
                sat0930: at('2026-10-17T06:00:00Z'), sat1000: at('2026-10-17T06:30:00Z'), sat1659: at('2026-10-17T13:29:00Z'),
                sat1700: at('2026-10-17T13:30:00Z'), wed1800: at('2026-10-21T14:30:00Z'), thu1200: at('2026-10-22T08:30:00Z'),
                fri2300: at('2026-10-23T19:30:00Z'), sun0800: at('2026-10-18T04:30:00Z')
            };
            OFFICE_HOLIDAYS.push('1405-07-25');                       // Sat 2026-10-17
            r.holiday = at('2026-10-17T08:30:00Z');
            r.beforeHoliday = at('2026-10-16T08:30:00Z');             // Friday → next open day skips the holiday
            OFFICE_HOLIDAYS.pop();
            const tile = renderOfficeNow();
            r.tile = [document.getElementById('stripOfficeTitle').textContent, document.getElementById('stripOfficeIc').dataset.open, tile.title];
            return r;
        }""")
        O = office_now
        expect = {
            "sat0930": [False, "دفتر الان بسته است", "امروز ساعت ۱۰:۰۰ باز می‌شود"],
            "sat1000": [True, "دفتر الان باز است", "تا ساعت ۱۷:۰۰ · شنبه تا چهارشنبه"],
            "sat1659": [True, "دفتر الان باز است", "تا ساعت ۱۷:۰۰ · شنبه تا چهارشنبه"],
            "sat1700": [False, "دفتر الان بسته است", "یکشنبه ساعت ۱۰:۰۰ باز می‌شود"],
            "wed1800": [False, "دفتر الان بسته است", "شنبه ساعت ۱۰:۰۰ باز می‌شود"],
            "thu1200": [False, "دفتر الان بسته است", "شنبه ساعت ۱۰:۰۰ باز می‌شود"],
            "fri2300": [False, "دفتر الان بسته است", "شنبه ساعت ۱۰:۰۰ باز می‌شود"],
            "sun0800": [False, "دفتر الان بسته است", "امروز ساعت ۱۰:۰۰ باز می‌شود"],
            "holiday": [False, "دفتر الان بسته است", "یکشنبه ساعت ۱۰:۰۰ باز می‌شود"],
            "beforeHoliday": [False, "دفتر الان بسته است", "یکشنبه ساعت ۱۰:۰۰ باز می‌شود"],
        }
        wrong = {k: O[k] for k in expect if O[k] != expect[k]}
        check(not wrong and O["tile"][0] == O["tile"][2] and O["tile"][1] in ("true", "false"),
              "R1-04  «دفتر الان باز/بسته است» از ساعت کاری تهران (شنبه تا چهارشنبه ۱۰ تا ۱۷) و فهرست تعطیلی اختیاری",
              f"wrong={wrong}" if wrong else f"۱۰ زمان آزمون درست · کاشی=«{O['tile'][0]}»")

        # R1-05 — «از کجا شروع کنم؟»: tabs by click and arrow keys; each panel has its action.
        await pg.focus("#helpTab-ai")
        await pg.keyboard.press("ArrowLeft"); await pg.keyboard.press("ArrowLeft")
        tabs = await pg.evaluate("""() => {
            const vis = () => [...document.querySelectorAll('#get-help [role="tabpanel"]')].filter(p => !p.hidden).map(p => p.id);
            const r = { afterKeys: [document.activeElement.id, vis()] };
            document.getElementById('helpTab-track').click(); r.click = vis();
            r.selected = [...document.querySelectorAll('#helpTabs [aria-selected="true"]')].map(t => t.id);
            r.tabindex = [...document.querySelectorAll('#helpTabs [role="tab"]')].map(t => t.tabIndex);
            r.actions = [...document.querySelectorAll('#get-help [role="tabpanel"] .pp-btn')].map(b => b.getAttribute('data-onclick') || b.getAttribute('href'));
            r.lists = [...document.querySelectorAll('#get-help [role="tabpanel"] .pp-ticks')].map(u => u.children.length);
            helpSelect('ai');
            return r;
        }""")
        check(tabs["afterKeys"] == ["helpTab-hard", ["helpPanel-hard"]] and tabs["click"] == ["helpPanel-track"]
              and tabs["selected"] == ["helpTab-track"] and tabs["tabindex"] == [-1, -1, -1, 0]
              and tabs["actions"] == ["#ai-diagnostic", "openRemoteModal()", "openBookingModal()", "openTrackingModal()"]
              and tabs["lists"] == [5, 6, 5, 4],
              "R1-05  «از کجا شروع کنم؟»: چهار کارت با کلیک و کلیدهای جهت، هر پنل با دکمهٔ کار خودش و فهرست کامل",
              f"{tabs}")

        # R1-06 — remote steps walk by themselves (motion allowed), stop when the visitor picks one; none with reduced motion.
        # Phase 4 «Stepper» (owner's yes 2026-11-29 23:36): the rail fill grows in height; earlier steps carry data-done.
        await pg.emulate_media(reduced_motion="no-preference")
        await pg.reload(wait_until="load"); await pg.wait_for_timeout(300)
        s0 = await pg.evaluate("[...document.querySelectorAll('#remoteSteps [aria-current=\"step\"]')].map(b => b.dataset.step)")
        await pg.wait_for_timeout(5400)   # phase 4: one step every 5 s
        s1_ = await pg.evaluate("""() => ({ cur: [...document.querySelectorAll('#remoteSteps [aria-current="step"]')].map(b => b.dataset.step),
                                            fill: parseFloat(document.getElementById('stepsFill').style.height) || 0,
                                            hint: document.getElementById('stepsHint').textContent })""")
        await pg.evaluate("document.querySelector('#remoteSteps [data-step=\"2\"]').click()")
        await pg.wait_for_timeout(2800)
        s2 = await pg.evaluate("""() => ({ cur: [...document.querySelectorAll('#remoteSteps [aria-current="step"]')].map(b => b.dataset.step),
                                           hint: document.getElementById('stepsHint').textContent,
                                           done: [...document.querySelectorAll('#remoteSteps .pp-step[data-done]')].length })""")
        await pg.emulate_media(reduced_motion="reduce")
        await pg.reload(wait_until="load"); await pg.wait_for_timeout(2900)
        s3 = await pg.evaluate("[document.querySelector('#remoteSteps [aria-current=\"step\"]').dataset.step, document.getElementById('stepsHint').textContent]")
        check(s0 == ["0"] and s1_["cur"] == ["1"] and s1_["fill"] > 0 and s1_["hint"].startswith("قدم‌ها خودشان جلو می‌روند")
              and s2["cur"] == ["2"] and s2["hint"] == "قدم ۳ از ۳" and s2["done"] == 2 and s3 == ["0", "قدم ۱ از ۳"],
              "R1-06  قدم‌های ریموت خودشان جلو می‌روند، با انتخاب کاربر می‌ایستند؛ با «کاهش حرکت» حرکت نمی‌کنند",
              f"start={s0} · after 5.4s={s1_} · picked={s2} · reduced={s3}")

        # R1-07 — «سیستمت کند است؟»: two tabs; both tools still work.
        slow = await pg.evaluate("""() => {
            const vis = () => ['speed-booster', 'bottleneck'].filter(id => !document.getElementById(id).hidden);
            const r = { start: vis() };
            const before = document.getElementById('simScoreVal').textContent;
            r.simWorks = typeof runBottleneckSimulation === 'function' && before.trim() !== '';
            document.getElementById('slowTab-speed').click(); r.speed = vis();
            setStorageBenchmark('hdd'); r.hdd = document.getElementById('benchReadSpeed').textContent.trim();
            setStorageBenchmark('nvme');
            document.getElementById('slowTab-bottleneck').click(); r.back = vis();
            r.photos = document.querySelectorAll('#slow-pc img').length;
            return r;
        }""")
        check(slow["start"] == ["bottleneck"] and slow["speed"] == ["speed-booster"] and slow["back"] == ["bottleneck"]
              and slow["simWorks"] and slow["hdd"] != "" and slow["photos"] == 0,
              "R1-07  «سیستمت کند است؟» با دو زبانه: اول تحلیل گلوگاه، بعد مقایسهٔ سرعت هارد؛ هر دو ابزار کار می‌کنند",
              f"{slow}")

        # R1-08 — office: the switch changes the text and the map; booking opens with the same choice.
        office = await pg.evaluate("""() => {
            const r = {};
            document.getElementById('officeTab-visit').click();
            r.visit = [document.getElementById('officeMap').dataset.mode, !document.getElementById('officePanel-visit').hidden,
                       document.getElementById('officePanel-office').hidden];
            bookFromOffice();
            r.bookVisit = document.querySelector('input[name="bookVisitChoice"]:checked').value;
            closeBookingModal();
            document.getElementById('officeTab-office').click();
            bookFromOffice();
            r.bookOffice = document.querySelector('input[name="bookVisitChoice"]:checked').value;
            closeBookingModal();
            r.mode = document.getElementById('officeMap').dataset.mode;
            r.tel = [...document.querySelectorAll('#office a[href^="tel:"]')].map(a => a.getAttribute('href'));
            return r;
        }""")
        check(office["visit"] == ["visit", True, True] and office["bookVisit"] == "visit" and office["bookOffice"] == "office"
              and office["mode"] == "office" and office["tel"] == ["tel:+982188972211"],
              "R1-08  بخش دفتر: کلید «به دفتر می‌آورم / کارشناس پیش من بیاید» متن و نقشه را عوض می‌کند و رزرو با همان انتخاب باز می‌شود",
              f"{office}")

        # R1-09 — FAQ: all six approved questions, filters with counts, renumbering, open/close.
        faq = await pg.evaluate("""() => {
            const vis = () => [...document.querySelectorAll('#faqList .pp-faq-item')].filter(i => !i.hidden)
                                .map(i => [i.dataset.cat, i.querySelector('.pp-faq-num').textContent]);
            const r = { all: vis(), filters: [...document.querySelectorAll('#faqFilters .pp-filter')].map(b => b.innerText.replace(/\\s+/g, ' ').trim()) };
            faqFilter('remote'); r.remote = vis();
            faqFilter('repair'); r.repair = vis();
            faqFilter('all');
            const q = document.querySelector('#faqList .pp-faq-q');
            toggleFaq(q); r.open = [q.getAttribute('aria-expanded'), !document.getElementById(q.getAttribute('aria-controls')).classList.contains('hidden')];
            r.first = q.innerText.replace(/\\s+/g, ' ').trim();
            return r;
        }""")
        check(len(faq["all"]) == 7 and faq["filters"] == ["همه ۷", "ریموت ۳", "عیب‌یاب هوشمند ۱", "تعمیر و قطعه ۳"]
              and faq["remote"] == [["remote", "۱"], ["remote", "۲"], ["remote", "۳"]] and [n for _, n in faq["repair"]] == ["۱", "۲", "۳"]
              and faq["open"] == ["true", True] and "عیب‌یاب هوشمند چقدر دقیق است؟" in faq["first"],
              "R1-09  پرسش‌ها: ۷ پرسش (QA-4: «پشتیبانی ریموت چقدر هزینه دارد؟»)، فیلتر دسته با شمارش، شماره‌گذاری دوباره و باز/بسته شدن",
              f"filters={faq['filters']} · remote={faq['remote']} · open={faq['open']}")

        # R1-10 — footer: help links, tap-to-call, live badge; QA-3 (owner, 2026-10-29): privacy, terms, cookie policy and
        # cookie settings are linked (draft texts, marked as drafts until legal review).
        foot = await pg.evaluate("""() => {
            const f = document.querySelector('footer');
            return { links: [...f.querySelectorAll('.pp-foot-links a, .pp-foot-links button')].filter(e => e.offsetParent !== null).map(e => e.textContent.trim()),
                     tel: [...f.querySelectorAll('a[href^="tel:"]')].map(a => a.getAttribute('href')),
                     top: !!f.querySelector('a[href="#overview"][aria-label="بازگشت به بالای صفحه"]'),
                     policy: [...f.querySelectorAll('.pp-foot-legal a, .pp-foot-legal button')].map(e => e.getAttribute('href') || e.textContent.trim()),
                     copy: f.innerText.includes('© ۱۴۰۵ پشتیبان پی‌سی'), badge: !!document.getElementById('footerPresenceLine') };
        }""")
        check(foot["links"] == ["عیب‌یاب هوشمند", "پشتیبانی ریموت", "تعمیر حضوری", "پیگیری درخواست", "پرسش‌های متداول", "قیمت‌ها و طرح‌ها"]
              and foot["tel"] == ["tel:+982188972211"] and foot["top"] and foot["policy"] == ["#privacy", "#terms", "#cookies", "تنظیمات کوکی"] and foot["copy"] and foot["badge"],
              "R1-10  فوتر: راه‌های کمک، تماس با یک لمس، نشان زنده، بازگشت به بالا؛ پیوند حریم خصوصی، شرایط، کوکی‌ها و تنظیمات کوکی",
              f"{foot}")

        # R1-11 — theme: auto follows the device; a manual choice wins and survives a reload; location is never asked.
        theme_rows = {}
        for scheme in ("light", "dark"):
            tctx = await b.new_context(color_scheme=scheme, reduced_motion="reduce", viewport={"width": 1280, "height": 800})
            await tctx.add_init_script("""window.__geoAsked = 0;
              Object.defineProperty(Navigator.prototype, 'geolocation', { configurable: true,
                get() { window.__geoAsked++; return { getCurrentPosition() {}, watchPosition() {} }; } });""")
            tp = await tctx.new_page()
            await tp.goto(FILE, wait_until="load")
            # QA-3: a saved theme needs the visitor's consent to preferences. Seeded from the page, then reloaded: a
            # storage write in an init script on file:// pages makes Chromium drop the previous page's writes now and then.
            await tp.evaluate("localStorage.setItem('poshtiban_consent', JSON.stringify({ v: CONSENT_VERSION, region: 'other', prefs: true }))")
            await tp.reload(wait_until="load"); await tp.wait_for_timeout(300)
            auto = await tp.evaluate("[getThemeMode(), document.documentElement.classList.contains('dark'), window.__geoAsked]")
            await tp.evaluate("setThemeMode(document.documentElement.classList.contains('dark') ? 'light' : 'dark')")
            await tp.reload(wait_until="load"); await tp.wait_for_timeout(300)
            manual = await tp.evaluate("[getThemeMode(), document.documentElement.classList.contains('dark'), document.getElementById('themeToggleBtn').getAttribute('aria-label'), window.__geoAsked]")
            theme_rows[scheme] = (auto, manual)
            await tctx.close()
        TL, TD = theme_rows["light"], theme_rows["dark"]
        check(TL[0] == ["auto", False, 0] and TD[0] == ["auto", True, 0]
              and TL[1] == ["dark", True, "حالت نمایش: تیره", 0] and TD[1] == ["light", False, "حالت نمایش: روشن", 0],
              "R1-11  تم خودکار از تنظیم دستگاه پیروی می‌کند؛ انتخاب دستی پس از بارگذاری دوباره می‌ماند؛ مکان پرسیده نمی‌شود",
              f"light device={TL} · dark device={TD}")

        # QA-3 (G-01) — region-aware consent: EU/other opt-in, US opt-out with Global Privacy Control; rejected = not stored.
        async def consent_run(tz, gpc=False, choice=None):
            cctx = await b.new_context(timezone_id=tz, reduced_motion="reduce", viewport={"width": 390, "height": 844})
            if gpc:
                await cctx.add_init_script("Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { configurable: true, get: () => true });")
            cp = await cctx.new_page()
            await cp.goto(FILE, wait_until="load"); await cp.wait_for_timeout(300)
            first = await cp.evaluate("""() => { const b = document.getElementById('consentBanner');
                return { shown: !b.hidden, region: b.dataset.region, accept: document.getElementById('consentAccept').textContent,
                         reject: document.getElementById('consentReject').textContent, gdpr: document.getElementById('consentText').textContent.includes('GDPR'),
                         sell: document.getElementById('consentText').textContent.includes('نمی‌فروشیم') }; }""")
            if choice is not None:
                await cp.click("#consentAccept" if choice else "#consentReject")
            await cp.evaluate("setThemeMode('dark')")
            await cp.reload(wait_until="load"); await cp.wait_for_timeout(300)
            after = await cp.evaluate("""() => ({ dark: document.documentElement.classList.contains('dark'), mode: getThemeMode(),
                stored: localStorage.getItem('poshtiban_theme'), banner: !document.getElementById('consentBanner').hidden,
                prefs: (JSON.parse(localStorage.getItem('poshtiban_consent') || 'null') || {}).prefs })""")
            await cctx.close()
            return first, after
        eu_rej = await consent_run("Europe/Berlin", choice=False)
        eu_none = await consent_run("Europe/Berlin")
        ir_acc = await consent_run("Asia/Tehran", choice=True)
        us_def = await consent_run("America/Los_Angeles")
        us_gpc = await consent_run("America/Los_Angeles", gpc=True)
        check(eu_rej[0]["shown"] and eu_rej[0]["region"] == "eu" and eu_rej[0]["gdpr"] and eu_rej[0]["accept"] == "پذیرش همه"
              and eu_rej[0]["reject"] == "فقط ضروری" and eu_rej[1] == {"dark": False, "mode": "auto", "stored": None, "banner": False, "prefs": False}
              and eu_none[1]["stored"] is None and eu_none[1]["banner"] and not eu_none[1]["dark"]
              and ir_acc[0]["region"] == "other" and ir_acc[1]["stored"] == "dark" and ir_acc[1]["dark"] and not ir_acc[1]["banner"]
              and us_def[0]["region"] == "us" and us_def[0]["sell"] and us_def[0]["accept"] == "باشه" and us_def[1]["stored"] == "dark" and us_def[1]["dark"]
              and us_gpc[1]["stored"] is None and not us_gpc[1]["dark"],
              "QA3-01  کوکی‌ها بر اساس منطقه: اروپا و ایران تا اجازه نباشد چیزی جز ضروری ذخیره نمی‌شود («فقط ضروری» = حالت نمایش ذخیره نمی‌شود)، آمریکا پیش‌فرض روشن و با Global Privacy Control خاموش",
              f"eu-reject={eu_rej} · eu-none={eu_none[1]} · ir-accept={ir_acc[1]} · us={us_def[0]['region']}/{us_def[1]} · us-gpc={us_gpc[1]}")

        # QA-3 (G-01) — legal dialog: #privacy/#terms/#cookies open it on the right tab with the draft note; Esc closes it and
        # clears the hash; from the remote form a legal link opens over the form and Esc closes only the legal dialog.
        lctx = await b.new_context(reduced_motion="reduce", viewport={"width": 390, "height": 844})
        lp = await lctx.new_page()
        await lp.goto(FILE + "#terms", wait_until="load"); await lp.wait_for_timeout(400)
        legal = await lp.evaluate("""() => { const m = document.getElementById('legalModal'), sel = m.querySelector('[aria-selected="true"]');
            const panel = document.getElementById(sel.getAttribute('aria-controls'));
            return { open: !m.classList.contains('hidden'), tab: sel.id, draft: !!panel.querySelector('.pp-legal-draft'),
                     company: document.getElementById('legalPanel-privacy').innerText.includes('شرکت فنی مهندسی پویندگان فرانگر'),
                     words: panel.innerText.length, focus: m.contains(document.activeElement),
                     all: ['privacy', 'terms', 'cookies'].map(k => document.getElementById('legalPanel-' + k).innerText.length > 800) }; }""")
        await lp.keyboard.press("Escape"); await lp.wait_for_timeout(150)
        closed = await lp.evaluate("[document.getElementById('legalModal').classList.contains('hidden'), location.hash]")
        await lp.evaluate("openRemoteModal()"); await lp.wait_for_timeout(150)
        await lp.click("#remoteModal .pp-legal-line a[href='#privacy']"); await lp.wait_for_timeout(200)
        over = await lp.evaluate("[!document.getElementById('legalModal').classList.contains('hidden'), document.querySelector('#legalModal [aria-selected=\"true\"]').id]")
        await lp.keyboard.press("Escape"); await lp.wait_for_timeout(150)
        after_esc = await lp.evaluate("[document.getElementById('legalModal').classList.contains('hidden'), !document.getElementById('remoteModal').classList.contains('hidden')]")
        await lctx.close()
        check(legal["open"] and legal["tab"] == "legalTab-terms" and not legal["draft"] and legal["company"] and all(legal["all"]) and legal["focus"]
              and closed == [True, ""] and over == [True, "legalTab-privacy"] and after_esc == [True, True],
              "QA3-02  متن‌های حقوقی: #terms پنجره را روی «شرایط استفاده» باز می‌کند (نسخهٔ نهایی بدون برچسب پیش‌نویس، نام شرکت مسئول، هر سه متن کامل)، Esc می‌بندد و # پاک می‌شود؛ از فرم ریموت روی فرم باز می‌شود و Esc فقط خودش را می‌بندد",
              f"legal={legal} closed={closed} over={over} afterEsc={after_esc}")

        # R1-12 — theme change is a soft one-shot transition; none with reduced motion.
        await pg.emulate_media(reduced_motion="no-preference")
        await pg.evaluate("setThemeMode('dark')")
        tr_on = await pg.evaluate("document.documentElement.classList.contains('theme-transitioning')")
        # wait for the 650 ms one-shot to clear (a fixed 720 ms sleep flaked on busy CI runners)
        try:
            await pg.wait_for_function("!document.documentElement.classList.contains('theme-transitioning')", timeout=3000)
            tr_cleared = True
        except Exception:
            tr_cleared = False
        await pg.emulate_media(reduced_motion="reduce")
        await pg.evaluate("setThemeMode('light')")
        tr_reduced = await pg.evaluate("document.documentElement.classList.contains('theme-transitioning')")
        check(tr_on and tr_cleared and not tr_reduced, "R1-12  تغییر تم با گذار نرم؛ با «کاهش حرکت» بدون گذار",
              f"on={tr_on} cleared={tr_cleared} reduced={tr_reduced}")

        # R1-13 — motion: scroll reveal, progress line and section motions run only when motion is allowed.
        await pg.emulate_media(reduced_motion="no-preference")
        await pg.reload(wait_until="load"); await pg.wait_for_timeout(300)
        SEL = "['.pp-rv', '.pp-progress', '.pp-bob', '.pp-scan-bar', '.pp-dot[data-state]']"   # phase 3 (owner yes 2026-11-29): the get-help dashed line is gone
        moving = await pg.evaluate("""() => { setPresenceOnline(2);
            const names = s => [...document.querySelectorAll(s)].map(e => getComputedStyle(e).animationName);
            return Object.fromEntries(%s.map(s => [s, names(s)])); }""" % SEL)
        await pg.emulate_media(reduced_motion="reduce")
        await pg.reload(wait_until="load"); await pg.wait_for_timeout(300)
        still = await pg.evaluate("""() => { setPresenceOnline(2);
            const all = [...document.querySelectorAll('[class*="pp-"]')];
            return { running: all.filter(e => getComputedStyle(e).animationName !== 'none').map(e => e.className.toString().slice(0, 30)),
                     hidden: [...document.querySelectorAll('.pp-rv')].filter(e => parseFloat(getComputedStyle(e).opacity) < 1).length }; }""")
        check(all(n not in ("none", "") for n in moving[".pp-rv"]) and moving[".pp-progress"] == ["pp-grow"]
              and "pp-pulse" in moving[".pp-dot[data-state]"]
              and not still["running"] and still["hidden"] == 0,
              "R1-13  حرکت‌ها (ورود با اسکرول، خط پیشرفت، ضربان آنلاین، …) فقط وقتی حرکت مجاز است؛ با «کاهش حرکت» همه خاموش و همه‌چیز دیده می‌شود",
              f"reveal={set(moving['.pp-rv'])} progress={moving['.pp-progress']} · reduced running={still['running'][:4]} hidden={still['hidden']}")

        # R1-14 — phone: menu opens/closes (button, link, Escape), body scroll is restored, no sideways scroll at 320/390.
        await pg.set_viewport_size({"width": 320, "height": 700})
        await pg.wait_for_timeout(200)
        menu = await pg.evaluate("""() => {
            const btn = document.getElementById('mobileMenuBtn'), d = document.getElementById('mobileDrawer');
            const r = { sideways320: document.documentElement.scrollWidth - innerWidth };
            btn.click(); r.open = [btn.getAttribute('aria-expanded'), !d.classList.contains('hidden'), document.documentElement.style.overflow];
            d.querySelector('a').click(); r.link = [btn.getAttribute('aria-expanded'), d.classList.contains('hidden'), document.documentElement.style.overflow];
            btn.click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            r.esc = [btn.getAttribute('aria-expanded'), d.classList.contains('hidden')];
            r.items = [...d.querySelectorAll('.pp-menu-link')].filter(e => e.offsetParent !== null || !d.classList.contains('hidden')).map(e => e.textContent.replace('←', '').trim());
            return r;
        }""")
        await pg.set_viewport_size({"width": 390, "height": 844}); await pg.wait_for_timeout(150)
        sideways390 = await pg.evaluate("document.documentElement.scrollWidth - innerWidth")
        await pg.set_viewport_size({"width": 1440, "height": 900}); await pg.wait_for_timeout(150)
        check(menu["sideways320"] <= 0 and sideways390 <= 0 and menu["open"] == ["true", True, "hidden"]
              and menu["link"] == ["false", True, ""] and menu["esc"] == ["false", True],
              "R1-14  گوشی: منو با دکمه باز و با پیوند یا Esc بسته می‌شود و اسکرول صفحه برمی‌گردد؛ در ۳۲۰ و ۳۹۰px اسکرول افقی نیست",
              f"{menu} · 390px={sideways390}")

        # M2-01 — the phone menu opened halfway down the page stays on screen with the header, the page behind it does
        # not scroll (mouse wheel), and the status pill shows the count and «آنلاین» on one line.
        await pg.set_viewport_size({"width": 390, "height": 844}); await pg.wait_for_timeout(150)
        await pg.evaluate("window.scrollTo({ top: 1600, behavior: 'instant' })"); await pg.wait_for_timeout(150)   # the page scrolls smoothly otherwise
        await pg.evaluate("document.getElementById('mobileMenuBtn').click()"); await pg.wait_for_timeout(150)
        y0 = await pg.evaluate("scrollY")
        await pg.mouse.move(195, 700); await pg.mouse.wheel(0, 400); await pg.wait_for_timeout(300)
        mid = await pg.evaluate("""() => {
            const d = document.getElementById('mobileDrawer');
            const r = { hdr: Math.round(document.getElementById('mainHeader').getBoundingClientRect().top),
                        drawer: Math.round(d.getBoundingClientRect().top), y: scrollY };
            closeMobileMenu(); window.scrollTo({ top: 0, behavior: 'instant' });
            const c = document.getElementById('shopHoursStatusCount').getBoundingClientRect(), l = document.querySelector('.pp-badge-short small').getBoundingClientRect();
            r.oneLine = Math.abs((c.top + c.height / 2) - (l.top + l.height / 2)) < 6;
            return r; }""")
        mid["moved"] = mid.pop("y") - y0
        await pg.set_viewport_size({"width": 320, "height": 700}); await pg.wait_for_timeout(150)
        mid["sideways320"] = await pg.evaluate("document.documentElement.scrollWidth - innerWidth")
        await pg.set_viewport_size({"width": 1440, "height": 900}); await pg.wait_for_timeout(150)
        check(mid["hdr"] == 0 and 0 <= mid["drawer"] < 120 and mid["moved"] == 0 and mid["oneLine"] and mid["sideways320"] <= 0,
              "M2-01  منوی گوشی وسط صفحه هم با هدر روی صفحه می‌ماند و صفحهٔ پشتش اسکرول نمی‌شود؛ نشان آنلاین عدد و «آنلاین» را در یک خط نشان می‌دهد",
              f"{mid}")

        # R1-15 — touch targets: every visible control in the rebuilt parts is at least 44×44 px (desktop and phone).
        small = {}
        for w, h in ((1440, 900), (390, 844)):
            await pg.set_viewport_size({"width": w, "height": h}); await pg.wait_for_timeout(150)
            small[w] = await pg.evaluate("""() => [...document.querySelectorAll(
                    'header a, header button, #overview button, #overview a, .pp-strip a, #get-help button, #get-help a, #remote-support button, #slow-pc [role="tab"], #office button, #office a, #faq button, #faq a, footer a, footer button')]
                .filter(e => e.offsetParent !== null && !e.closest('[data-feature]'))
                .map(e => { const r = e.getBoundingClientRect(); return [(e.getAttribute('aria-label') || e.textContent).trim().slice(0, 24), Math.round(r.width), Math.round(r.height)]; })
                .filter(([, w, h]) => w < 44 || h < 44)""")
        await pg.set_viewport_size({"width": 1440, "height": 900}); await pg.wait_for_timeout(150)
        check(not small[1440] and not small[390], "R1-15  همهٔ دکمه‌ها و پیوندهای بخش‌های تازه دست‌کم ۴۴×۴۴ پیکسل‌اند (دسکتاپ و گوشی)",
              f"{small}")

        # R1-16 — text contrast in the rebuilt parts, both themes (≥ 4.5:1 normal text, ≥ 3:1 large/bold ≥ 24px).
        contrast = {}
        for theme in ("light", "dark"):
            await pg.evaluate(f"setThemeMode('{theme}')"); await pg.wait_for_timeout(700)   # colours ease during the theme change
            contrast[theme] = await pg.evaluate("""() => {
                const parse = c => { const m = c.match(/[\\d.]+/g); return m ? m.map(Number) : [0, 0, 0, 0]; };
                const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
                const bgOf = el => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.length < 4 || c[3] > .95) { if (c.length === 4 && c[3] === 0) continue; return c; } } return parse(getComputedStyle(document.body).backgroundColor); };
                const bad = [];
                const roots = document.querySelectorAll('header, #overview, .pp-strip, #get-help, #ai-diagnostic .pp-ai-head, #remote-support, #slow-pc > .pp-sec-head, #slow-pc [role="tab"], #office, #faq, footer');
                for (const root of roots) for (const el of root.querySelectorAll('*')) {
                    if (el.closest('[aria-hidden="true"], [hidden], .hidden, [data-feature]') || el.offsetParent === null) continue;
                    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
                    if (!own) continue;
                    const cs = getComputedStyle(el), fg = parse(cs.color), bg = bgOf(el);
                    const L1 = lum(fg), L2 = lum(bg), ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05);
                    const large = parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.66 && Number(cs.fontWeight) >= 700);
                    if (ratio < (large ? 3 : 4.5)) bad.push([el.textContent.trim().slice(0, 22), ratio.toFixed(2)]);
                }
                return bad;
            }""")
        await pg.evaluate("setThemeMode('auto')")
        check(not contrast["light"] and not contrast["dark"], "R1-16  تضاد رنگ متن بخش‌های تازه در تم روشن و تیره کافی است (۴٫۵:۱ / ۳:۱ برای متن درشت)",
              f"light={contrast['light'][:4]} · dark={contrast['dark'][:4]}")

        # R1-17 — no photos and no outside images (the redesign uses drawings only).
        src_r1 = source_text()
        imgs = await pg.evaluate("""() => [...document.querySelectorAll('img')].filter(i => (i.getAttribute('src') || '').trim()).map(i => i.getAttribute('src').slice(0, 30))""")
        placeholders = re.findall(r"(?<![A-Za-z_])(__[A-Z]+__)", src_r1)
        check(not imgs and "data:image/webp;base64," not in src_r1 and not re.findall(r'<img[^>]+src="https?://', src_r1) and not placeholders,
              "R1-17  بدون عکس جاسازی‌شده یا تصویر بیرونی؛ بدون جای‌گذار در منبع", f"imgs={imgs} placeholders={placeholders}")

        # ==================== R2 quality fixes (Poshtiban_PC_R2_Fixes_Preview.md) ====================
        # R1-18 — every window is a dialog: role, name; keyboard focus moves in, stays in (Tab / Shift+Tab), returns on Esc.
        await pg.goto(FILE, wait_until="load"); await pg.wait_for_timeout(600)
        WINDOWS = [("remoteModal", "#remoteRequestHeaderCta"), ("trackingModal", "header button[data-onclick=\"openTrackingModal()\"]"),
                   ("bookingModal", "#office .pp-btn"), ("aiChatDrawer", "#aiFloatingLauncherBtn")]
        dlg_bad = []
        for wid, opener in WINDOWS:
            await pg.evaluate("scrollTo(0, 0)")
            await pg.focus(opener); await pg.keyboard.press("Enter"); await pg.wait_for_timeout(500)
            dinfo = await pg.evaluate(f"""() => {{ const d = document.getElementById('{wid}');
                const name = d.getAttribute('aria-label') || (document.getElementById(d.getAttribute('aria-labelledby') || '') || {{}}).textContent || '';
                return {{ role: d.getAttribute('role'), modal: d.getAttribute('aria-modal'), name: name.trim(), inside: d.contains(document.activeElement) }}; }}""")
            left = 0
            for key in ["Tab"] * 25 + ["Shift+Tab"] * 25:
                await pg.keyboard.press(key)
                if not await pg.evaluate(f"document.getElementById('{wid}').contains(document.activeElement)"):
                    left += 1
            await pg.keyboard.press("Escape"); await pg.wait_for_timeout(450)
            back = await pg.evaluate(f"document.activeElement === document.querySelector({opener!r})")
            if not (dinfo["role"] == "dialog" and dinfo["modal"] == "true" and dinfo["name"] and dinfo["inside"] and left == 0 and back):
                dlg_bad.append(f"{wid}: {dinfo} left={left} back={back}")
        # the AI-key window opens on top of the AI advisor and hands focus back to it
        await pg.focus("#aiFloatingLauncherBtn"); await pg.keyboard.press("Enter"); await pg.wait_for_timeout(500)
        await pg.focus('#aiDrawerOptionsBtn'); await pg.keyboard.press("Enter"); await pg.wait_for_timeout(200)   # drawer B: the settings entry lives in the «⋯» menu
        await pg.focus('#aiDrawerMenu [data-onclick="aiDrawerMenuSettings()"]'); await pg.keyboard.press("Enter"); await pg.wait_for_timeout(400)
        nested = await pg.evaluate("""() => ({ inside: document.getElementById('aiSettingsModal').contains(document.activeElement),
            role: document.getElementById('aiSettingsModal').getAttribute('role') })""")
        await pg.evaluate("closeAiSettingsModal()"); await pg.wait_for_timeout(300)
        nested["back"] = await pg.evaluate("""document.activeElement && document.activeElement.id === 'aiDrawerOptionsBtn'""")
        await pg.keyboard.press("Escape"); await pg.wait_for_timeout(400)
        if not (nested["inside"] and nested["role"] == "dialog" and nested["back"]):
            dlg_bad.append(f"aiSettingsModal: {nested}")
        check(not dlg_bad, "R1-18  پنجره‌ها دیالوگ واقعی‌اند: نقش و نام دارند، فوکوس داخلشان می‌رود و می‌ماند و با Esc به دکمهٔ بازکننده برمی‌گردد",
              "; ".join(dlg_bad)[:500] or "remote · tracking · booking · AI advisor · AI key")

        # R1-19 — close buttons and the AI-key button in every window are at least 44×44 px.
        small_close = await pg.evaluate("""() => { const out = [];
            const open = { remoteModal: openRemoteModal, bookingModal: () => openBookingModal(), trackingModal: openTrackingModal, aiSettingsModal: () => openAiSettingsModal(true) };
            for (const [id, fn] of Object.entries(open)) { fn(); const b = document.querySelector('#' + id + ' button[aria-label="بستن"]'); const r = b.getBoundingClientRect();
                if (r.width < 44 || r.height < 44) out.push([id, Math.round(r.width), Math.round(r.height)]); }
            closeRemoteModal(); closeBookingModal(); closeTrackingModal(); closeAiSettingsModal();
            for (const b of document.querySelectorAll('#aiChatDrawer button[aria-label="بستن"], #aiDrawerOptionsBtn')) {
                const cs = getComputedStyle(b); if (parseFloat(cs.width) < 44 || parseFloat(cs.height) < 44) out.push(['aiChatDrawer', cs.width, cs.height]); }
            return out; }""")
        check(not small_close, "R1-19  دکمه‌های بستن پنجره‌ها دست‌کم ۴۴×۴۴ پیکسل‌اند", f"{small_close}")

        # R1-20 — text contrast over the WHOLE page and every window, both themes, in the states with coloured results.
        CONTRAST_ALL = """(scope) => {
            const parse = c => { const m = c.match(/[\\d.]+/g); return m ? m.map(Number) : [0, 0, 0, 0]; };
            const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
            const bgOf = el => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.length < 4 || c[3] > .95) { if (c.length === 4 && c[3] === 0) continue; return c; } } return parse(getComputedStyle(document.body).backgroundColor); };
            const bad = [];
            for (const el of document.querySelector(scope).querySelectorAll('*')) {
                if (el.closest('[aria-hidden="true"], [hidden], .hidden, [data-feature], .sr-only') || el.offsetParent === null) continue;
                if (!getComputedStyle(el).opacity || parseFloat(getComputedStyle(el).opacity) < 1) continue;
                if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
                const cs = getComputedStyle(el), fg = parse(cs.color), bg = bgOf(el);
                const L1 = lum(fg), L2 = lum(bg), ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05);
                const large = parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.66 && Number(cs.fontWeight) >= 700);
                if (ratio < (large ? 3 : 4.5)) bad.push([el.id || el.textContent.trim().slice(0, 22), ratio.toFixed(2)]);
            }
            return bad; }"""
        STATES = [("page", "main", "1"), ("page-bench-sata", "main", "setStorageBenchmark('sata')"),
                  ("page-bench-hdd", "main", "setStorageBenchmark('hdd')"),
                  ("bottleneck-low", "main", "document.querySelector('#slow-pc [role=tab]:not([aria-selected=true])').click(); selectCustomDropdownOption('cpu','old','x'); selectCustomDropdownOption('ram','4','x'); selectCustomDropdownOption('storage','hdd','x'); runBottleneckSimulation()"),
                  ("footer", "footer", "1"), ("header", "header", "1"),
                  ("remote", "#remoteModal", "openRemoteModal()"), ("booking-1", "#bookingModal", "openBookingModal('ssd')"),
                  ("booking-2", "#bookingModal", "openBookingModal('ssd'); goToBookingStep(2)"),
                  ("booking-3", "#bookingModal", "openBookingModal('ssd'); goToBookingStep(2); goToBookingStep(3)"),
                  ("tracking", "#trackingModal", "openTrackingModal()"), ("ai-drawer", "#aiChatDrawer", "toggleAiDrawer(true)")]
        await pg.emulate_media(reduced_motion="reduce")
        low = []
        for theme in ("light", "dark"):
            for name, scope, js in STATES:
                await pg.goto(FILE, wait_until="load"); await pg.wait_for_timeout(300)
                await pg.add_style_tag(content="*,*::before,*::after{transition:none!important}")   # the body's transition-colors was still running 400 ms after the theme switch (walker read a mid-transition colour)
                await pg.evaluate(f"setThemeMode('{theme}')"); await pg.evaluate(js); await pg.wait_for_timeout(400)
                hits = await pg.evaluate(CONTRAST_ALL, scope)
                if hits:
                    low.append(f"{theme}/{name}: {hits[:3]}")
        await pg.evaluate("setThemeMode('auto')")
        await pg.emulate_media(reduced_motion="no-preference")
        check(not low, "R1-20  تضاد رنگ همهٔ متن‌های صفحه و پنجره‌ها (با نتیجه‌های رنگی ابزارها) در هر دو تم کافی است",
              "; ".join(low)[:600] or f"{len(STATES)} حالت × ۲ تم")

        # R1-21 — decorative loops run forever; paused when idle (15 s rule, shortened here), offscreen, or a dialog is open; running when active and in view.
        await pg.add_init_script("window.__ppIdleMs = 1500")   # test-only shortcut for the 15 s idle wait
        await pg.goto(FILE, wait_until="load"); await pg.wait_for_timeout(400)
        st = "() => [...document.querySelectorAll('.pp-bob-slow, .pp-bob, .pp-map-pin, .pp-dot[data-state=\"online\"]')].map(e => getComputedStyle(e).animationPlayState)"
        loops = await pg.evaluate("""() => { setPresenceOnline(2); window.scrollTo(0, 0);
            const it = s => [...document.querySelectorAll(s)].map(e => getComputedStyle(e).animationIterationCount);
            return { bob: it('.pp-bob, .pp-bob-slow'), pin: it('.pp-map-pin'), dot: it('.pp-dot[data-state="online"]') }; }""")
        infinite = all(v and all(x == "infinite" for x in v) for v in loops.values())
        lap = "() => getComputedStyle(document.querySelector('.pp-bob-slow')).animationPlayState"
        await pg.mouse.move(100, 100); await pg.wait_for_timeout(300)
        active = await pg.evaluate(lap)
        await pg.wait_for_timeout(2400)   # > 1.5 s idle
        idle_p = await pg.evaluate(lap)
        await pg.mouse.move(120, 120); await pg.wait_for_timeout(300)
        woke = await pg.evaluate(lap)
        await pg.evaluate("document.querySelector('.pp-foot').scrollIntoView()"); await pg.mouse.move(130, 130); await pg.wait_for_timeout(400)
        off = await pg.evaluate(lap)
        await pg.evaluate("window.scrollTo(0, 0)"); await pg.mouse.move(140, 140); await pg.wait_for_timeout(400)
        back = await pg.evaluate(lap)
        await pg.evaluate("document.getElementById('bookingModal').classList.remove('hidden')"); await pg.mouse.move(150, 150); await pg.wait_for_timeout(300)
        dlg = await pg.evaluate(lap)
        await pg.evaluate("document.getElementById('bookingModal').classList.add('hidden')")
        check(infinite and active == "running" and idle_p == "paused" and woke == "running" and off == "paused" and back == "running" and dlg == "paused",
              "R1-21  حرکت‌های تکراری بی‌پایان‌اند؛ هنگام بیکاری، خارج از دید و باز بودن پنجره متوقف و در حالت فعال و در دید در حال اجرا هستند",
              f"{loops} active={active} idle={idle_p} woke={woke} offscreen={off} back={back} dialog={dlg}")

        # R1-22 — help tab 01 no longer repeats the AI section's title and text; its button still leads to the AI tool.
        tab1 = await pg.evaluate("""() => { const p = document.getElementById('helpPanel-ai');
            return { repeat: p.textContent.includes('عیب‌یاب هوشمند رایانه') || p.textContent.includes('مشکل سیستمت را بنویس'),
                     aiHead: document.getElementById('ai-diagnostic').textContent.includes('عیب‌یاب هوشمند رایانه'),
                     items: p.querySelectorAll('.pp-ticks li').length, cta: (p.querySelector('a.pp-btn') || {}).getAttribute?.('href') }; }""")
        check(not tab1["repeat"] and tab1["aiHead"] and tab1["items"] == 5 and tab1["cta"] == "#ai-diagnostic",
              "R1-22  کارت ۰۱ «از کجا شروع کنم؟» عنوان و متن بخش عیب‌یاب را تکرار نمی‌کند؛ فهرست و دکمه می‌مانند", f"{tab1}")

        # D-02 — the old soft reveal (.rise) still hides and then shows the tool cards when motion is allowed.
        await pg.emulate_media(reduced_motion="no-preference")
        await pg.goto(FILE, wait_until="load")   # fresh load: a reload keeps the scroll position
        await pg.wait_for_timeout(350)
        pre = await pg.evaluate("""() => { const el = document.querySelector('#bottleneck .rise');
            return { js: document.documentElement.classList.contains('js'), has: !!el, op: el ? parseFloat(getComputedStyle(el).opacity) : -1 }; }""")
        await pg.evaluate("document.querySelector('#bottleneck .rise').scrollIntoView({ block: 'center' })")
        try:
            await pg.wait_for_function("() => { const el = document.querySelector('#bottleneck .rise'); "
                                       "return el && el.classList.contains('in') && parseFloat(getComputedStyle(el).opacity) > 0.9; }", timeout=6000)
            revealed = True
        except Exception:   # noqa: BLE001
            revealed = False
        check(pre["js"] and pre["has"] and pre["op"] < 0.5 and revealed,
              "D-02  ورود نرم کارت‌های ابزار: پنهانِ اولیه → نمایانِ یک‌باره با اسکرول", f"{pre} revealed={revealed}")
        await pg.emulate_media(reduced_motion="reduce")
        await pg.reload(wait_until="load"); await pg.wait_for_timeout(250)
        rm = await pg.evaluate("""() => { const el = document.querySelector('#bottleneck .rise');
            return { js: document.documentElement.classList.contains('js'), op: el ? parseFloat(getComputedStyle(el).opacity) : -1 }; }""")
        check((not rm["js"]) and rm["op"] > 0.9, "D-02ب  کاهش حرکت: هیچ محتوایی پنهان نمی‌شود", f"{rm}")

        # D-09 — every presence dot follows the same state (green / red / grey).
        DOT_IDS = ['shopHoursStatusDot', 'stripPresenceDot', 'drawerPresenceDot', 'footerPresenceDot']
        dots = await pg.evaluate("""() => {
            const ids = ['shopHoursStatusDot', 'stripPresenceDot', 'drawerPresenceDot', 'footerPresenceDot'];
            const snap = () => ids.map(id => { const e = document.getElementById(id); return [e.dataset.state, getComputedStyle(e).backgroundColor]; });
            setPresenceOnline(0); const off = snap(); setPresenceOnline(2); const on = snap(); setPresenceOnline(null); const unk = snap();
            const probe = document.createElement('i'); probe.style.background = 'var(--online-tile-dot)'; document.body.append(probe);
            const tileDot = getComputedStyle(probe).backgroundColor; probe.remove();
            return { off, on, unk, tileDot };
        }""")
        # C9 (owner, 2026-11-05): the dot on the green status tile uses --online-tile-dot (#15804C in light) for 3:1 contrast.
        on_ok = lambda i, c: c == (dots["tileDot"] if DOT_IDS[i] == "stripPresenceDot" else "rgb(61, 220, 151)")
        check(all(s == "offline" and c == "rgb(229, 72, 77)" for s, c in dots["off"])
              and all(s == "online" and on_ok(i, c) for i, (s, c) in enumerate(dots["on"]))
              and all(s == "unknown" and c == "rgb(154, 166, 188)" for s, c in dots["unk"]),
              "D-09  همهٔ نقطه‌های وضعیت (هدر، نوار وضعیت، منو، فوتر) هماهنگ‌اند: سبز، قرمز، خاکستری", f"{dots}")
        src_dots = source_text()
        bad_dots = [c for c in re.findall(r'class="([^"]*animate-(?:pulse|ping)[^"]*)"', src_dots)
                    if any(t in c for t in ("amber", "neutral", "gray", "slate", "zinc"))]
        check(not bad_dots, "D-09  نشانگرهای ثابت کهربایی/خاکستری پالس ندارند (قاعدهٔ سراسری)", f"offenders={len(bad_dots)}")

        # D-03 — cards lift on hover (desktop with a precise pointer).
        await pg.emulate_media(reduced_motion="no-preference")
        await pg.reload(wait_until="load"); await pg.wait_for_timeout(250)
        card = pg.locator("#plans .pp-plan").first
        await card.scroll_into_view_if_needed(); await pg.wait_for_timeout(900)   # smooth scroll settles first
        await card.hover(); await pg.wait_for_timeout(450)
        ty = await card.evaluate("""el => { const t = getComputedStyle(el).translate;
            if (!t || t === 'none') return 0; const parts = t.split(' ');
            return parseFloat(parts.length > 1 ? parts[1] : parts[0]) || 0; }""")
        check(ty <= -2.0, "D-03  بلندشدن کارت در هاور (۴px — فقط دسکتاپ با اشاره‌گر دقیق)", f"translateY={ty:.2f}px")

        # D-10 — main buttons share one hover language (≈1.02).
        btn = pg.locator("#aiAnalyzeBtn")
        await btn.scroll_into_view_if_needed(); await pg.wait_for_timeout(900)
        before = await btn.evaluate("el => new DOMMatrixReadOnly(getComputedStyle(el).transform).a")
        await btn.hover(); await pg.wait_for_timeout(450)
        after = await btn.evaluate("el => new DOMMatrixReadOnly(getComputedStyle(el).transform).a")
        check(after >= 1.018 and before <= 1.001, "D-10  دکمه‌های اصلی ابزارها زبان واحد هاور دارند (≈۱٫۰۲)", f"scale {before:.3f}→{after:.3f}")

        # D-08 + S3-04 — benchmark bars fill and numbers count up the first time the section is seen; HDD still works.
        await pg.reload(wait_until="load"); await pg.wait_for_timeout(500)
        await pg.click("#slowTab-speed"); await pg.evaluate("document.getElementById('speed-booster').scrollIntoView({block:'center'})")
        share = "() => { const b = document.getElementById('benchReadBar'); return b.getBoundingClientRect().width / b.parentElement.getBoundingClientRect().width; }"
        await pg.click("#benchBtnGen5"); await pg.wait_for_timeout(500); gen5 = await pg.evaluate(share)
        await pg.click("#benchBtnHdd"); await pg.wait_for_timeout(500); hdd = await pg.evaluate(share)
        await pg.click("#benchBtnNvme"); await pg.wait_for_timeout(500); nvme = await pg.evaluate(share)
        check(0.98 <= gen5 <= 1.0 and 0.48 <= nvme <= 0.52 and hdd <= 0.03,
              "D-08  نوارهای سنجش روی یک مقیاس خطی (۱۵٬۰۰۰ MB/s): نسل ۵ تقریباً پر، نسل ۴ نیمه، HDD کمترین", f"gen5 {gen5:.3f} · nvme {nvme:.3f} · hdd {hdd:.3f}")
        await pg.click("#slowTab-bottleneck")
        await pg.evaluate("selectCustomDropdownOption('storage', 'nvme')")
        mids = await pg.evaluate("""() => new Promise(done => {
            const el = document.getElementById('simScoreVal'), seen = [], t0 = performance.now();
            const tick = () => { const v = el.textContent.trim(); if (seen[seen.length - 1] !== v) seen.push(v);
                if (performance.now() - t0 < 900) requestAnimationFrame(tick); else done(seen); };
            requestAnimationFrame(tick); })""")
        end = await pg.evaluate("() => document.getElementById('simScoreVal').textContent.trim()")
        await pg.evaluate("selectCustomDropdownOption('storage', 'hdd')")
        check(len(mids) > 2 and end == "۷۵٪" and not any(m.startswith("۰") for m in mids),
              "S3-04  امتیاز گلوگاه از عدد قبلی تا عدد تازه می‌شمارد (نه از صفر) و به عدد درست می‌نشیند", f"میانی={mids} · نهایی=«{end}»")

        # S4-07 — boundaries that carry meaning stay: calendar divider, input borders, keyboard focus, dashed upload box.
        await pg.emulate_media(reduced_motion="reduce")
        bounds = {}
        for theme in ("light", "dark"):
            await pg.evaluate(f"setThemeMode('{theme}'); openBookingModal(); goToBookingStep(2)")
            cal_div = await pg.evaluate("""() => { const s = getComputedStyle(document.getElementById('calDaysGrid').previousElementSibling);
                return [s.borderBottomWidth, s.borderBottomStyle]; }""")
            await pg.evaluate("closeBookingModal()")
            inp = pg.locator("#aiProblemInput")
            await inp.focus(); await pg.keyboard.press("Tab"); await pg.keyboard.press("Shift+Tab")
            bounds[theme] = await pg.evaluate("""cal => { const css = e => getComputedStyle(e), i = document.getElementById('aiProblemInput'), d = document.getElementById('dropZoneArea');
                return { cal, input: [css(i).borderTopWidth, css(i).borderTopStyle], outline: [css(i).outlineWidth, css(i).outlineStyle, css(i).outlineColor], off: css(i).outlineOffset, shadow: css(i).boxShadow,
                         fv: i.matches(':focus-visible'), drop: [css(d).borderTopWidth, css(d).borderTopStyle],
                         sections: [...document.querySelectorAll('#main > section')].map(s => css(s).borderTopWidth) }; }""", cal_div)
            await pg.evaluate("document.getElementById('aiProblemInput').blur()")
        await pg.evaluate("setThemeMode('auto')")
        check(all(v["cal"] == ["1px", "solid"] and v["input"] == ["1px", "solid"] and v["fv"] and v["outline"][:2] == ["2px", "solid"]
                  and v["drop"] == ["2px", "dashed"] and set(v["sections"]) == {"0px"} for v in bounds.values())
              and all(v["off"] == "2px" for v in bounds.values())
              and "19, 33, 60" in bounds["light"]["outline"][2] and "255, 180, 143" in bounds["dark"]["outline"][2]
              and "255, 255, 255" in bounds["light"]["shadow"] and "11, 20, 36" in bounds["dark"]["shadow"]
              and all("2px" in v["shadow"] for v in bounds.values()),
              "S4-07  خط تقویم، کادر ورودی، حلقهٔ فوکوس دو‌رنگ (بیرونی ۲px ring-out، درونی ۲px ring-in، فاصلهٔ ۲px) و کادر dashed بارگذاری در هر دو تم حفظ‌اند؛ سکشن‌ها بدون خط",
              f"{bounds}")


        # ==================== S1 — honest public site (copy register, hidden features, U-1, D-06) ====================
        await pg.set_viewport_size({"width": 1440, "height": 900})
        await pg.reload(wait_until="load"); await pg.wait_for_timeout(250)
        s1 = await pg.evaluate(r"""() => {
            const shown = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
            const any = sel => [...document.querySelectorAll(sel)];
            const office = document.getElementById('officeCard');
            const tel = office ? office.querySelector('a[href^="tel:"]') : null;
            return {
                plansShown: shown(document.getElementById('plans')),
                plansLinksShown: any('a[href="#plans"]').filter(shown).length,
                walletShown: any('[data-onclick*="openWalletModal"]').filter(shown).length,
                creditChip: shown(document.getElementById('remoteCreditChip')),
                messengersShown: any('[data-feature="messengers"]').filter(shown).length,
                eitaa: !!document.querySelector('a[href*="eitaa"]'),
                tools: any('#remoteToolSelect-menu [role="option"] > span:first-child').map(b => b.textContent.trim()),
                remoteChips: (document.querySelector('#remote-support').innerText.match(/RustDesk|TeamViewer/g) || []).length,
                officeShown: shown(office), officeText: office ? office.innerText.replace(/\s+/g, ' ') : '',
                tel: tel ? tel.getAttribute('href') : '',
                warranty: (document.getElementById('warrantyCard') || {}).innerText || '',
                licenceCards: /کد صنفی|وضعیت مجوز|اطلاعات حریم خصوصی/.test(document.body.innerText),
                notPossible: shown(document.getElementById('remoteNotPossible'))
                    && document.getElementById('remoteNotPossible').querySelectorAll('li').length === 7,
            };
        }""")
        check(s1["plansShown"] and s1["plansLinksShown"] >= 1 and s1["walletShown"] == 0 and not s1["creditChip"]
              and s1["messengersShown"] == 0 and not s1["eitaa"],
              "S1-01  قیمت‌ها و طرح‌ها دیده می‌شوند (QA-4)؛ کیف پول شبیه‌ساز و ردیف پیام‌رسان تا داشتن حساب‌های واقعی پنهان‌اند",
              f"plans={s1['plansShown']} links={s1['plansLinksShown']} wallet={s1['walletShown']} chip={s1['creditChip']} msg={s1['messengersShown']} eitaa={s1['eitaa']}")
        check(s1["tools"] == ["AnyDesk", "درسان‌دسک (DorsanDesk)", "نمی‌دانم؛ کارشناس راهنمایی‌ام کند"] and s1["remoteChips"] == 0,
              "S1-01  ابزار ریموت فقط AnyDesk و درسان‌دسک است (A-03)", f"tools={s1['tools']} chips={s1['remoteChips']}")
        check(s1["officeShown"] and "میدان فاطمی، خیابان پیروزه، کوچه رادافزون (۴.۱)، پلاک ۷۵، واحد اول" in s1["officeText"]
              and s1["tel"] == "tel:+982188972211" and "۰۲۱-۸۸۹۸۵۹۵۰" in s1["officeText"]
              and "شنبه تا چهارشنبه، ساعت ۱۰ تا ۱۷" in s1["officeText"]
              and "گارانتی معتبر شرکت‌های گارانتی" in s1["warranty"] and not s1["licenceCards"],
              "S1-04  کارت دفتر (نشانی کامل، تلفن قابل لمس، فکس، ساعت) و کارت گارانتی؛ کارت‌های صنفی/مجوز حذف‌اند (A-29, A-30, A-34)",
              f"tel={s1['tel']} office=«{s1['officeText'][:60]}…»")
        check(s1["notPossible"], "S1-04  کادر «کی اتصال از راه دور ممکن نیست؟» با ۷ حالت (C-418n)")
        # The offline preview keeps its own build title, so the published source is checked here.
        src_head = source_text()
        src_title = (re.search(r"<title>(.*?)</title>", src_head) or [None, ""])[1]
        src_desc = (re.search(r'<meta name="description" content="([^"]*)"', src_head) or [None, ""])[1]
        check(src_title == "پشتیبان پی‌سی | پشتیبانی رایانه از راه دور و حضوری در تهران"
              and src_desc.startswith("مشکل رایانه‌ات را با عیب‌یاب هوشمند"),
              "S1-03  عنوان صفحه و meta description تأییدشده در فایل منبع (C-1801, C-1804)", f"title=«{src_title}»")
        for label_path, path in (("source", SOURCE_HTML), ("offline", OFFLINE_HTML)):
            txt = path.read_text(encoding="utf-8")
            bad_refs = [t for t in ("placehold.co", "poshtibanpc.ir", "og:url") if t in txt]
            check(not bad_refs, f"S1-03  {label_path}: بدون دامنهٔ بی‌صاحب، og:url و تصویر placehold.co (A-37)", f"found={bad_refs}")

        # U-1 — upload validation: JPG/PNG/WebP ≤ 10 MB; SVG, other types, oversize and corrupt files are refused.
        up = await pg.evaluate(r"""async () => {
            const toasts = [];
            const box = document.getElementById('toastBox');
            const realToast = window.showToast;
            window.showToast = m => { toasts.push(m); };
            const wait = ms => new Promise(r => setTimeout(r, ms));
            const run = async file => { toasts.length = 0; selectedVisionBase64 = null; processVisionFile(file); await wait(400);
                                        return { toast: toasts[0] || '', loaded: !!selectedVisionBase64 }; };
            const png1 = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
            const out = {
                svg: await run(new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'x.svg', { type: 'image/svg+xml' })),
                gif: await run(new File(['GIF89a'], 'x.gif', { type: 'image/gif' })),
                big: await run(new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' })),
                corrupt: await run(new File(['not an image'], 'bad.jpg', { type: 'image/jpeg' })),
                png: await run(new File([png1], 'ok.png', { type: 'image/png' })),
                accept: document.getElementById('aiImageFileInput').getAttribute('accept')
            };
            window.showToast = realToast;
            return out;
        }""")
        msg = "فقط تصویر JPG، PNG یا WebP تا ۱۰ مگابایت قابل بارگذاری است."
        check(up["svg"]["toast"] == msg and not up["svg"]["loaded"]
              and up["gif"]["toast"] == msg and up["big"]["toast"] == msg and not up["big"]["loaded"]
              and "باز نشد" in up["corrupt"]["toast"] and not up["corrupt"]["loaded"]
              and up["png"]["loaded"] and up["accept"] == "image/jpeg,image/png,image/webp",
              "S1-02  بارگذاری عکس: SVG/GIF/بیش از ۱۰ مگابایت/فایل خراب رد می‌شود؛ PNG معتبر پذیرفته می‌شود (U-1)",
              f"svg=«{up['svg']['toast'][:20]}» big={up['big']['loaded']} corrupt=«{up['corrupt']['toast'][:20]}» png={up['png']['loaded']}")

        # D-06 — the "after upgrade" score uses the same formula with only the bottleneck part upgraded.
        d06 = await pg.evaluate(r"""() => {
            const out = [];
            const combos = [['mid','8','hdd'], ['old','4','hdd'], ['new','4','nvme'], ['old','16','nvme'], ['new','16','nvme'], ['mid','8','sata']];
            for (const [cpu, ram, storage] of combos) {
                document.getElementById('simCpu').value = cpu; document.getElementById('simRam').value = ram;
                document.getElementById('simStorage').value = storage; runBottleneckSimulation();
                out.push({ combo: cpu + '/' + ram + '/' + storage,
                           score: document.getElementById('simScoreVal').textContent.trim(),
                           label: document.getElementById('simUpgradeLabel').textContent.trim(),
                           proj: document.getElementById('simUpgradeProjectedScore').textContent.trim(),
                           projHidden: document.getElementById('simUpgradeProjectedScore').hidden,
                           pill: document.getElementById('simStatusPill').textContent.trim() });
            }
            document.getElementById('simCpu').value = 'mid'; document.getElementById('simRam').value = '8';
            document.getElementById('simStorage').value = 'hdd'; runBottleneckSimulation();
            return out;
        }""")
        expect = {"mid/8/hdd": ("۳۰٪", "۷۵٪"), "old/4/hdd": ("۲۵٪", "۴۰٪"), "new/4/nvme": ("۶۰٪", "۹۰٪"),
                  "old/16/nvme": ("۷۰٪", "۹۰٪"), "new/16/nvme": ("۹۰٪", None), "mid/8/sata": ("۶۰٪", None)}
        d06_ok = all(r["score"] == expect[r["combo"]][0]
                     and ((r["proj"] == expect[r["combo"]][1] and not r["projHidden"]) if expect[r["combo"]][1]
                          else (r["projHidden"] and r["label"] == "ارتقای ضروری لازم نیست"))
                     and r["pill"] == "امتیاز تقریبی سیستم" for r in d06)
        check(d06_ok, "S1-05  D-06: امتیاز «بعد از ارتقا» با همان فرمول و فقط با ارتقای قطعهٔ گلوگاه محاسبه می‌شود",
              " · ".join(f"{r['combo']}={r['score']}→{r['proj'] or '—'}" for r in d06))

        # ==================== S5 — site connected to the server (mocked API) ====================
        # S5-01: the offline file with no API setting makes no network request and never fakes success.
        ctx0 = await b.new_context(viewport={"width": 1440, "height": 900}, reduced_motion="reduce")
        p0 = await ctx0.new_page()
        net = []
        p0.on("request", lambda r: net.append(r.url) if not r.url.startswith(("file:", "data:", "blob:")) else None)
        await p0.goto(FILE, wait_until="load")
        await p0.wait_for_timeout(800)
        off = await p0.evaluate("""async () => {
            openTrackingModal();
            const cardHidden = document.getElementById('trackingResultCard').classList.contains('hidden')
                               && document.getElementById('trackingSearchInput').value === '';
            closeTrackingModal();
            openRemoteModal();
            document.getElementById('remoteNameInput').value = 'مشتری آزمایشی';
            document.getElementById('remotePhoneInput').value = '09000000000';
            document.getElementById('remoteProblemInput').value = 'چاپگر وصل نمی‌شود';
            document.getElementById('remoteConsentCheck').checked = true;
            await handleRemoteSubmit({ preventDefault(){} });
            const err = document.getElementById('remoteSubmitError');
            const out = { cardHidden, apiBase: API_BASE, badge: document.getElementById('shopHoursStatusText').textContent.trim(),
                error: err.classList.contains('hidden') ? '' : err.textContent.trim(),
                formShown: !document.getElementById('remoteFormView').classList.contains('hidden'),
                successShown: !document.getElementById('remoteSuccessView').classList.contains('hidden'),
                kept: document.getElementById('remoteNameInput').value + '|' + document.getElementById('remotePhoneInput').value
                      + '|' + document.getElementById('remoteProblemInput').value,
                storage: Object.keys(localStorage).filter(k => /ticket|phone/.test(k)) };
            closeRemoteModal();
            return out;
        }""")
        await ctx0.close()
        check(off["apiBase"] is None and not net and off["badge"] == "وضعیت در دسترس نیست"
              and off["error"].startswith("الان نمی‌توانیم درخواستت را ثبت کنیم") and off["formShown"]
              and not off["successShown"] and off["kept"] == "مشتری آزمایشی|09000000000|چاپگر وصل نمی‌شود"
              and not off["storage"],
              "S5-01  فایل آفلاین بدون تنظیم سرور: هیچ درخواست شبکه‌ای، نشان خاکستری، خطای روشن، فرم پر می‌ماند، موفقیت جعلی نیست",
              f"requests={len(net)} badge=«{off['badge']}» error=«{off['error'][:40]}» kept={off['kept'] == 'مشتری آزمایشی|09000000000|چاپگر وصل نمی‌شود'} storage={off['storage']}")

        # S5-02: badge, section, hero and remote modal follow the presence API in all three states.
        async def presence_view(value, mode="ok"):
            API["presence"], API["mode"] = value, mode
            v = await pg.evaluate("""async () => {
                await refreshPresence(); openRemoteModal();
                const b = document.getElementById('liveWorkStatusBadge');
                const out = { badge: document.getElementById('shopHoursStatusText').textContent.trim(), state: b.dataset.state,
                    title: b.getAttribute('title'), sec: document.getElementById('stripPresenceTitle').textContent.trim(),
                    hero: document.getElementById('footerPresenceLine').textContent.trim(),
                    modal: document.getElementById('remoteModalPresence').textContent.trim() };
                closeRemoteModal();
                return out;
            }""")
            API["mode"] = "ok"
            return v
        p_on, p_zero, p_down, p_err = (await presence_view(2), await presence_view(0),
                                       await presence_view(5, "down"), await presence_view(None))
        check(p_on["badge"] == "۲ آنلاین" and p_on["state"] == "online" and p_on["title"] == "۲ کارشناس الان آنلاین است"
              and p_on["sec"] == "۲ کارشناس آنلاین" and p_on["hero"] == "۲ کارشناس الان آنلاین است"
              and p_on["modal"] == "۲ کارشناس آنلاین است — درخواستت را ثبت کن"
              and p_zero["badge"] == "۰ آنلاین" and p_zero["state"] == "offline"
              and p_zero["modal"] == "۰ کارشناس آنلاین — درخواستت در صف می‌ماند"
              and all(v["badge"] == "وضعیت در دسترس نیست" and v["state"] == "unknown"
                      and v["modal"] == "وضعیت کارشناس‌ها فعلاً معلوم نیست" for v in (p_down, p_err)),
              "S5-02  نشان هدر، نوار وضعیت، فوتر و فرم ریموت از سرور: سبز «۲ آنلاین»، قرمز «۰ آنلاین»، خاکستری وقتی سرور قطع است یا خطا می‌دهد (C-103/104/208/408/1303)",
              f"on=«{p_on['badge']}» zero=«{p_zero['badge']}» down=«{p_down['badge']}» error=«{p_err['badge']}»")

        # S5-03: remote form sends the mapped fields; the success view shows the server's code.
        # B: the server files requests under the signed-in number, so the S5 customer signs in as 09121234567.
        API["customer"] = {"phone": "09121234567", "name": ""}
        await pg.goto(FILE, wait_until="load"); await pg.wait_for_timeout(800)
        n_before = len(API["bodies"])
        rm = await pg.evaluate("""async () => {
            const keys0 = Object.keys(localStorage).sort().join();
            openRemoteModal();
            document.getElementById('remoteNameInput').value = 'مشتری آزمایشی';
            document.getElementById('remotePhoneInput').value = '۰۹۱۲۱۲۳۴۵۶۷';
            selectModalDropdownOption('remoteToolSelect', 'درسان‌دسک (DorsanDesk)', 'درسان‌دسک (DorsanDesk)');
            selectModalDropdownOption('remoteChannelSelect', 'تلگرام', 'تلگرام');
            selectModalDropdownOption('remoteCategorySelect', 'شبکه، اینترنت و وای‌فای', 'شبکه، اینترنت و وای‌فای');
            document.getElementById('remoteProblemInput').value = 'وای‌فای قطع و وصل می‌شود';
            document.getElementById('remoteConsentCheck').checked = true;
            const formText = document.getElementById('remoteFormView').innerText;
            await handleRemoteSubmit({ preventDefault(){} });
            const out = { code: document.getElementById('remoteSuccessCode').textContent.trim(),
                title: document.querySelector('#remoteSuccessView h3').textContent.trim(),
                next: document.getElementById('remoteSuccessNext').textContent.trim(),
                
                formText, keysSame: Object.keys(localStorage).sort().join() === keys0 };
            selectModalDropdownOption('remoteToolSelect', 'AnyDesk', 'AnyDesk');
            selectModalDropdownOption('remoteChannelSelect', 'تماس تلفنی', 'تماس تلفنی');
            closeRemoteModal();
            return out;
        }""")
        sent = API["bodies"][n_before:]
        want = {"type": "remote", "name": "مشتری آزمایشی", "phone": "09121234567", "tool": "dorsandesk",
                "contactMethod": "telegram", "category": "شبکه، اینترنت و وای‌فای", "consent": True,
                "description": "وای‌فای قطع و وصل می‌شود"}
        check(len(sent) == 1 and all(sent[0].get(k) == v for k, v in want.items())
              and rm["code"] == "PC-TS%04d" % len(API["bodies"]) and rm["title"] == "درخواستت ثبت شد"
              and rm["next"] == "هر وقت کارشناسی آنلاین باشد، از راهی که انتخاب کردی با تو در ارتباط می‌شود. این کد را نگه دار."
              and rm["keysSame"],
              "S5-03  فرم ریموت: فیلدها درست به سرور می‌رسند (ابزار، روش تماس، رقم فارسی)، کد سرور نمایش داده می‌شود، چیزی در مرورگر ذخیره نمی‌شود (C-1313…C-1316)",
              f"sent={ {k: sent[0].get(k) for k in ('tool', 'contactMethod', 'phone')} if sent else None } code={rm['code']}")
        check("اطلاعاتت فقط برای پیگیری همین درخواست استفاده می‌شود و ۱۲ ماه بعد از پایان کار پاک می‌شود." in rm["formText"]
              and "از چه راهی با تو در ارتباط باشیم؟" in rm["formText"] and "مرورگر" not in rm["formText"],
              "S5-03  فرم ریموت: جملهٔ حریم خصوصی (Q-S5-3) و متن‌های تأییدشده؛ هیچ اشاره‌ای به ذخیره در مرورگر نیست")

        # S5-04: server down / busy → clear error, data kept, no success; then a retry works.
        fails = {}
        for mode in ("down", "busy"):
            API["mode"] = mode
            fails[mode] = await pg.evaluate("""async () => {
                openRemoteModal();
                document.getElementById('remoteNameInput').value = 'مشتری آزمایشی';
                document.getElementById('remotePhoneInput').value = '09121234567';
                document.getElementById('remoteProblemInput').value = 'متن نگه‌داشته';
                document.getElementById('remoteConsentCheck').checked = true;
                await handleRemoteSubmit({ preventDefault(){} });
                const err = document.getElementById('remoteSubmitError');
                return { error: err.classList.contains('hidden') ? '' : err.textContent.trim(),
                         success: !document.getElementById('remoteSuccessView').classList.contains('hidden'),
                         kept: document.getElementById('remoteProblemInput').value,
                         btn: document.getElementById('remoteSubmitBtn').disabled };
            }""")
        API["mode"] = "ok"
        retry = await pg.evaluate("""async () => {
            await handleRemoteSubmit({ preventDefault(){} });
            const r = { success: !document.getElementById('remoteSuccessView').classList.contains('hidden'),
                        errorHidden: document.getElementById('remoteSubmitError').classList.contains('hidden') };
            closeRemoteModal();
            return r;
        }""")
        check(fails["down"]["error"].startswith("الان نمی‌توانیم درخواستت را ثبت کنیم")
              and fails["busy"]["error"].startswith("چند درخواست پشت‌سرهم فرستادی")
              and not fails["down"]["success"] and not fails["busy"]["success"]
              and fails["down"]["kept"] == "متن نگه‌داشته" and not fails["down"]["btn"]
              and retry["success"] and retry["errorHidden"],
              "S5-04  سرور قطع یا شلوغ: خطای روشن، اطلاعات فرم می‌ماند، موفقیت جعلی نیست؛ تلاش دوباره کار می‌کند",
              f"down=«{fails['down']['error'][:30]}» busy=«{fails['busy']['error'][:30]}» retry={retry['success']}")

        # S5-05: booking with both visit choices (F-01, C-1133).
        async def book(choice, address):
            n0 = len(API["bodies"])
            v = await pg.evaluate("""async ([choice, address]) => {
                openBookingModal();
                const step1 = document.getElementById('bookingStep1').innerText;
                document.querySelector(`input[name=bookVisitChoice][value=${choice}]`).checked = true;
                updateBookVisitChoice();
                const addrShown = !document.getElementById('bookAddressWrap').classList.contains('hidden');
                document.getElementById('bookAddressInput').value = address;
                goToBookingStep(2); goToBookingStep(3);
                ['checkIntakeCharger', 'checkIntakeBackup', 'checkIntakePassword'].forEach(id => { document.getElementById(id).checked = true; });
                updateIntakeCheckboxesState();
                document.getElementById('bookNameInput').value = 'مشتری آزمایشی';
                document.getElementById('bookPhoneInput').value = '09121234567';
                document.getElementById('bookModelInput').value = 'لپ‌تاپ آزمایشی';
                const step3 = document.getElementById('bookingStep3').innerText;
                const checklist = document.getElementById('intakeChecklistTitle').textContent + '|' + document.getElementById('intakeChargerText').textContent;
                await confirmBooking({ preventDefault(){} });
                const out = { step1, step3, addrShown, checklist,
                    success: !document.getElementById('bookingStep4').classList.contains('hidden'),
                    step1Back: !document.getElementById('bookingStep1').classList.contains('hidden'),
                    code: document.getElementById('bookSuccessCode').textContent.trim(),
                    title: document.querySelector('#bookingStep4 h3').textContent.trim(),
                    line: document.getElementById('bookSuccessLine').textContent.trim(),
                    officeRow: !document.getElementById('bookSuccessOfficeRow').classList.contains('hidden'),
                    step4: document.getElementById('bookingStep4').innerText };
                closeBookingModal();
                document.querySelector('input[name=bookVisitChoice][value=office]').checked = true;
                updateBookVisitChoice();
                document.getElementById('bookAddressInput').value = '';
                return out;
            }""", [choice, address])
            v["sent"] = API["bodies"][n0:]
            return v
        b_office, b_noaddr, b_visit = await book("office", ""), await book("visit", "ت"), await book("visit", "تهران، خیابان آزمایشی، پلاک ۱")
        so, sv = (b_office["sent"] or [{}])[0], (b_visit["sent"] or [{}])[0]
        check(all(t in b_office["step1"] for t in ("کجا بررسی شود؟", "دستگاه را به دفتر می‌آورم", "کارشناس پیش من بیاید", "فعلاً فقط داخل تهران"))
              and not b_office["addrShown"] and b_visit["addrShown"]
              and so.get("type") == "onsite" and so.get("visitChoice") == "office" and "address" not in so
              and so.get("preferredSlot") and so.get("preferredDate") and "دستگاه: لپ‌تاپ آزمایشی" in so.get("description", "")
              and b_office["success"] and b_office["code"].startswith("PC-TS") and b_office["title"] == "درخواستت ثبت شد"
              and b_office["line"] == "کارشناس برای قطعی کردن زمان با تو تماس می‌گیرد؛ تا آن موقع لطفاً به دفتر نیا." and b_office["officeRow"]
              and not b_noaddr["sent"] and not b_noaddr["success"] and b_noaddr["step1Back"]
              and sv.get("visitChoice") == "visit" and sv.get("address") == "تهران، خیابان آزمایشی، پلاک ۱"
              and b_visit["line"] == "کارشناس برای قطعی کردن زمان و نشانی با تو تماس می‌گیرد." and not b_visit["officeRow"],
              "S5-05  رزرو: «کجا بررسی شود؟» دفتر/مراجعه، نشانی فقط برای مراجعه و اجباری، درخواست به سرور، متن موفقیت درست (F-01, C-1133, C-1124/1125)",
              f"office={so.get('visitChoice')} visit={sv.get('visitChoice')} noAddressSent={len(b_noaddr['sent'])} line=«{b_visit['line'][:30]}»")
        check(b_office["checklist"] == "قبل از آوردن دستگاه:|شارژر دستگاه را هم همراهم می‌آورم."
              and b_visit["checklist"] == "قبل از آمدن کارشناس:|شارژر دستگاه را آماده می‌گذارم.",
              "S5-05  چک‌لیست رزرو برای مراجعهٔ کارشناس متن خودش را دارد (Q-S6-3)",
              f"office=«{b_office['checklist']}» visit=«{b_visit['checklist']}»")
        check(PRIVACY_LINE in b_office["step3"] and "ثبت درخواست ✓" in b_office["step3"]
              and "مرورگر" not in b_office["step1"] + b_office["step3"] + b_office["step4"]
              and "این فرم مراجعه یا تحویل دستگاه را هماهنگ نمی‌کند" not in b_office["step4"]
              and "پیگیری درخواست" in b_office["step4"],
              "S5-05  رزرو: جملهٔ حریم خصوصی و متن‌های تأییدشده؛ هیچ اشاره‌ای به ذخیره در مرورگر نیست (C-1102…C-1132)")

        # S5-06: tracking — code + last 4 digits, every status wording, appointment, not found, server down.
        code = b_office["code"]
        async def track(c, last4):
            return await pg.evaluate("""async ([c, last4]) => {
                openTrackingModal();
                document.getElementById('trackingSearchInput').value = c;
                document.getElementById('trackingLast4Input').value = last4;
                await searchTrackingTicket();
                const card = document.getElementById('trackingResultCard');
                const labels = [1,2,3,4].map(i => document.getElementById('stepLabel' + i).className);
                const out = { shown: !card.classList.contains('hidden'),
                    title: document.getElementById('trackDeviceTitle').textContent.trim(),
                    badge: document.getElementById('trackStatusBadge').textContent.trim(),
                    note: document.getElementById('trackTechnicianNotes').textContent.trim(),
                    appt: document.getElementById('trackAppointmentRow').classList.contains('hidden') ? '' : document.getElementById('trackAppointmentText').textContent.trim(),
                    width: document.getElementById('trackProgressBar').style.width,
                    steps: [1,2,3,4].map(i => document.getElementById('stepLabel' + i).textContent.trim()).join(' · '),
                    blue: labels.findIndex(c => c.includes('brand-blue')) + 1,
                    modalText: document.querySelector('#trackingModal').innerText };
                closeTrackingModal();
                return out;
            }""", [c, last4])
        calls0 = len(API["calls"])
        t_missing = await track(code, "")
        sent_missing = len(API["calls"]) - calls0
        t_wrong = await track(code, "0000")
        want_status = {"new": ("ثبت شد؛ منتظر کارشناس", "25%"), "assigned": ("کارشناس درخواستت را برداشت", "50%"),
                       "in_progress": ("در حال انجام", "75%"), "waiting_customer": ("منتظر تو هستیم", "75%"),
                       "escalated": ("به کارشناس ارشد سپرده شد", "50%"),
                       "appointment_scheduled": ("نوبت حضوری هماهنگ شد", "75%"), "resolved": ("تمام شد", "100%"),
                       "cancelled": ("لغو شد", "0%")}
        got_status = {}
        for st, _ in want_status.items():
            API["requests"][code]["status"] = st
            API["requests"][code]["publicNote"] = "یادداشت آزمایشی کارشناس" if st == "resolved" else None
            API["requests"][code]["appointment"] = ({"kind": "office", "at": "2026-11-01T07:00:00.000Z"}
                                                   if st == "appointment_scheduled" else None)
            got_status[st] = await track(code.lower(), "۴۵۶۷")
        API["mode"] = "down"
        t_down = await track(code, "4567")
        API["mode"] = "ok"
        status_ok = all(got_status[s]["badge"] == w[0] and got_status[s]["width"] == w[1] for s, w in want_status.items())
        check(sent_missing == 0 and not t_missing["shown"]
              and t_wrong["shown"] and t_wrong["badge"] == "درخواستی پیدا نشد"
              and t_wrong["note"] == "با این کد و شماره درخواستی پیدا نکردیم؛ یک بار دیگر بررسی کن."
              and status_ok and got_status["new"]["title"] == f"درخواست {code}"
              and got_status["new"]["steps"] == "ثبت · کارشناس · در حال انجام · تمام" and got_status["in_progress"]["blue"] == 3
              and got_status["resolved"]["note"] == "یادداشت آزمایشی کارشناس"
              and got_status["appointment_scheduled"]["appt"].startswith("آوردن دستگاه به دفتر · ")
              and not t_down["shown"],
              "S5-06  پیگیری: کد + ۴ رقم آخر، متن هر ۸ وضعیت و مرحله‌ها، یادداشت کارشناس، زمان نوبت، «پیدا نشد» و قطع سرور (C-1202…C-1216)",
              "; ".join(f"{s}→«{got_status[s]['badge']}» {got_status[s]['width']}" for s in ("new", "resolved", "cancelled")))
        tm = got_status["new"]["modalText"]
        check("کد پیگیری و ۴ رقم آخر موبایلت را وارد کن:" in tm and "یادداشت کارشناس:" in tm and "درخواست:" in tm
              and not re.search(r"نمونه‌ها|PC-1405|BK-1405|QC-1405|اطلاعات محلی|یادداشت محلی", tm),
              "S5-06  مودال پیگیری متن تأییدشده دارد و نمونه‌ها و «اطلاعات محلی» حذف‌اند (C-1205, A-23)")

        # S5-07: DEMO_TICKETS and the sample buttons are gone; old browser-stored requests are cleared at start.
        demo = await pg.evaluate("""() => ({ demo: typeof DEMO_TICKETS, setDemo: typeof setTrackingDemo,
            tickets: localStorage.getItem('poshtiban_tickets') })""")
        demo["cardHidden"] = off["cardHidden"]
        src5 = source_text()
        check(demo["demo"] == "undefined" and demo["setDemo"] == "undefined" and demo["cardHidden"] and demo["tickets"] is None
              and not re.search(r"DEMO_TICKETS|PC-1405-|BK-1405-|QC-1405-|RM-1405-|Asus Vivobook|Lenovo Legion 5", src5),
              "S5-07  DEMO_TICKETS، دکمه‌های نمونه و کدهای ساختگی حذف‌اند؛ کارت پیگیری خالی شروع می‌شود (A-23)",
              f"DEMO_TICKETS={demo['demo']} cardHidden={demo['cardHidden']}")

        # S5-08: approved after-S5 copy is on the page; the browser-only wording is gone from the connected parts.
        cp = await pg.evaluate("""() => ({ body: document.body.innerText, html: document.documentElement.innerHTML })""")
        # R1: C-206 (old hero box) and C-218 (old tracking card) left with those parts; their roles moved to the
        # live strip and the «پیگیری» help tab, whose approved texts are checked instead.
        want_copy = ["هر وقت کارشناس آنلاین باشد، درخواستت را برمی‌دارد",
                     "درخواستت را برمی‌دارد و با اجازهٔ خودت از طریق AnyDesk یا درسان‌دسک وصل می‌شود",
                     # V3 phase 2 (owner 2026-11-18): the repeated remote band with «بعد از ثبت، یک کد پیگیری…» was removed.
                     "ثبت درخواست ریموت", "اتصال با اجازهٔ تو", "درخواست بده",
                     "با کد پیگیری و ۴ رقم آخر موبایلت، آخرین وضعیت درخواستت را ببین؛ از ثبت درخواست تا حل مشکل یا تحویل دستگاه.",
                     "جوابت را نگرفتی؟ درخواست پشتیبانی ریموت بده"]   # drawer B: the «←» glyph is an SVG arrow now
        gone_copy = ["ذخیرهٔ درخواست راهنمایی در مرورگر", "شناسه‌ای محلی", "ذخیرهٔ محلی درخواست راهنمایی",
                     "این فرم اطلاعات را فقط در همین مرورگر", "پیگیری اطلاعات", "پیگیری وضعیت دستگاه",
                     "زمان پاسخ‌گویی و امکان پیگیری"]
        missing = [t for t in want_copy if t not in cp["html"]]
        left = [t for t in gone_copy if t in cp["html"]]
        check(not missing and not left,
              "S5-08  متن‌های «بعد از S5» روی صفحه‌اند و متن‌های «فقط در مرورگر» از بخش‌های وصل‌شده رفته‌اند",
              f"missing={missing} left={left}")

        # ==================== B — the SMS code before the first request (mocked auth routes) ====================
        PC_WRONG = "کد درست نیست یا وقتش تمام شده؛ دوباره امتحان کن."
        PC_MANY = "تعداد درخواست کد زیاد شد؛ کمی بعد دوباره امتحان کن."
        PC_PANEL = "پنل تو آماده است؛ از این به بعد بدون کد درخواست می‌فرستی و درخواست‌هایت را در پنل می‌بینی."
        BUSY = "چند درخواست پشت‌سرهم فرستادی؛ چند دقیقه بعد دوباره امتحان کن."
        POPUP_OPEN = "(() => { const m = document.getElementById('phoneCodeModal'); return !!m && !m.classList.contains('hidden'); })()"
        API.update(customer=None, mode="ok", otp_mode="ok")
        ctxB = await b.new_context(viewport={"width": 1440, "height": 900}, reduced_motion="reduce")
        await ctxB.add_init_script(f"window.POSHTIBAN_CONFIG = {{ apiBase: '{API_BASE}' }};")
        await ctxB.route(API_BASE + "/**", api_route)
        pb = await ctxB.new_page()
        await pb.goto(FILE, wait_until="load"); await pb.wait_for_timeout(800)

        async def wait_js(page, expr, tries=40):   # polls from Python, so it also works under page.clock
            for _ in range(tries):
                if await page.evaluate(expr):
                    return True
                await asyncio.sleep(0.1)
            return False

        async def fill_remote(page, phone):
            await page.evaluate("""phone => { openRemoteModal();
                document.getElementById('remoteNameInput').value = 'مشتری کد';
                if (phone !== null) document.getElementById('remotePhoneInput').value = phone;
                document.getElementById('remoteProblemInput').value = 'متن نگه‌داشته';
                document.getElementById('remoteConsentCheck').checked = true; }""", phone)

        def posts_since(n):
            return API["calls"][n:].count("POST /api/requests")

        async def b_check(label, fn):
            try:
                cond, detail = await fn()
            except Exception as e:   # before the popup exists the page has nothing to probe
                cond, detail = False, f"error: {str(e).splitlines()[0][:200]}"
            check(cond, label, detail)

        async def b01():
            n = len(API["calls"]); no = len(API["otp_bodies"]); nb = len(API["bodies"])
            await fill_remote(pb, "۰۹۱۲۱۱۱۲۲۳۳")
            await pb.click("#remoteSubmitBtn")
            opened = await wait_js(pb, POPUP_OPEN)
            v = await pb.evaluate("""() => { const d = document.getElementById('phoneCodeModal'), i = document.getElementById('phoneCodeInput');
                return { role: d.getAttribute('role'), modal: d.getAttribute('aria-modal'),
                  name: ((document.getElementById(d.getAttribute('aria-labelledby') || '') || {}).textContent || '').trim(),
                  inside: d.contains(document.activeElement), focus: document.activeElement && document.activeElement.id, text: document.getElementById('phoneCodeText').textContent.trim(),
                  input: [i.getAttribute('inputmode'), i.getAttribute('autocomplete'), i.getAttribute('maxlength')].join('|'),
                  buttons: [...d.querySelectorAll('button')].map(x => x.textContent.trim().replace(/\\s*\\(.*\\)$/, '')),
                  listed: DIALOG_IDS.includes('phoneCodeModal') }; }""")
            left = 0
            for key in ["Tab"] * 12 + ["Shift+Tab"] * 12:
                await pb.keyboard.press(key)
                if not await pb.evaluate("document.getElementById('phoneCodeModal').contains(document.activeElement)"):
                    left += 1
            otp = API["otp_bodies"][no:]
            want_text = "کد ۶ رقمی را که به ۰۹۱۲۱۱۱۲۲۳۳ پیامک شد بنویس تا درخواستت برای کارشناس‌ها فرستاده شود."
            ok_ = (opened and v["role"] == "dialog" and v["modal"] == "true" and v["name"] == "تأیید شمارهٔ موبایل"
                   and v["inside"] and v["focus"] == "phoneCodeInput" and left == 0 and v["listed"] and v["text"] == want_text
                   and v["input"] == "numeric|one-time-code|6"
                   and v["buttons"] == ["تأیید و ارسال درخواست", "ارسال دوباره", "شماره را اشتباه زدم"]
                   and otp == [{"phoneNumber": "09121112233"}] and posts_since(n) == 1 and len(API["bodies"]) == nb)
            return ok_, f"open={opened} name=«{v['name']}» focus={v['focus']} left={left} otp={otp} posts={posts_since(n)} saved={len(API['bodies']) - nb} buttons={v['buttons']}"
        await b_check("B-01  بدون ورود: «ثبت درخواست» پنجرهٔ کد را باز می‌کند (دیالوگ با نام، فوکوس روی فیلد کد و داخل می‌ماند)، کد به شمارهٔ لاتین فرستاده می‌شود و هنوز درخواستی ثبت نمی‌شود", b01)

        async def b02():
            n = len(API["calls"]); nv = len(API["verify_bodies"])
            await pb.fill("#phoneCodeInput", "۱۱۱۱۱۱")
            await pb.click("#phoneCodeSubmit")
            await wait_js(pb, "!document.getElementById('phoneCodeError').classList.contains('hidden')")
            v = await pb.evaluate("""() => ({ err: document.getElementById('phoneCodeError').textContent.trim(),
                open: !document.getElementById('phoneCodeModal').classList.contains('hidden'),
                kept: ['remoteNameInput', 'remotePhoneInput', 'remoteProblemInput'].map(id => document.getElementById(id).value).join('|'),
                consent: document.getElementById('remoteConsentCheck').checked })""")
            vb = API["verify_bodies"][nv:]
            return (vb == [{"phoneNumber": "09121112233", "code": "111111"}] and v["err"] == PC_WRONG and v["open"]
                    and v["kept"] == "مشتری کد|۰۹۱۲۱۱۱۲۲۳۳|متن نگه‌داشته" and v["consent"] and posts_since(n) == 0,
                    f"verify={vb} err=«{v['err'][:30]}» kept={v['kept']}")
        await b_check("B-02  رقم فارسی کد به لاتین فرستاده می‌شود؛ کد غلط پیام خودش را دارد و اطلاعات فرم سر جایش است", b02)

        async def b03():
            n = len(API["calls"]); n0 = len(API["bodies"])
            await pb.fill("#phoneCodeInput", "۱۲۳۴۵۶")
            await pb.click("#phoneCodeSubmit")
            await wait_js(pb, "!document.getElementById('remoteSuccessView').classList.contains('hidden')")
            r = await pb.evaluate("""() => { const p = document.getElementById('remoteSuccessPanel');
                return { code: document.getElementById('remoteSuccessCode').textContent.trim(),
                  panel: p && !p.classList.contains('hidden') ? p.textContent.trim() : '',
                  closed: document.getElementById('phoneCodeModal').classList.contains('hidden') }; }""")
            remote_ok = (posts_since(n) == 1 and API["verify_bodies"][-1]["code"] == "123456"
                         and r["code"] == "PC-TS%04d" % len(API["bodies"]) and r["panel"] == PC_PANEL and r["closed"])
            # booking (visit) from a signed-out browser goes through the same popup
            API["customer"] = None
            await pb.evaluate("async () => { closeRemoteModal(); await loadCustomerSession(); }")
            n = len(API["calls"]); n0 = len(API["bodies"])
            await pb.evaluate("""() => { openBookingModal();
                document.querySelector('input[name=bookVisitChoice][value=visit]').checked = true; updateBookVisitChoice();
                document.getElementById('bookAddressInput').value = 'تهران، خیابان آزمایشی، پلاک ۱';
                goToBookingStep(2); goToBookingStep(3);
                ['checkIntakeCharger', 'checkIntakeBackup', 'checkIntakePassword'].forEach(id => { document.getElementById(id).checked = true; });
                updateIntakeCheckboxesState();
                document.getElementById('bookNameInput').value = 'مشتری کد';
                document.getElementById('bookPhoneInput').value = '09121112233';
                confirmBooking({ preventDefault(){} }); }""")
            opened = await wait_js(pb, POPUP_OPEN)
            no_post_yet = len(API["bodies"]) == n0   # W1-1: the first post got 401, nothing saved
            await pb.fill("#phoneCodeInput", "123456")
            await pb.click("#phoneCodeSubmit")
            await wait_js(pb, "!document.getElementById('bookingStep4').classList.contains('hidden')")
            k = await pb.evaluate("""() => { const p = document.getElementById('bookSuccessPanel');
                const out = { code: document.getElementById('bookSuccessCode').textContent.trim(),
                  panel: p && !p.classList.contains('hidden') ? p.textContent.trim() : '' };
                closeBookingModal(); return out; }""")
            sent = API["bodies"][n0:]
            book_ok = (opened and no_post_yet and posts_since(n) == 2 and len(sent) == 1 and sent and sent[0].get("visitChoice") == "visit"
                       and k["code"] == "PC-TS%04d" % len(API["bodies"]) and k["panel"] == PC_PANEL)
            return remote_ok and book_ok, f"remote={r} booking={k} opened={opened} posts={posts_since(n)}"
        await b_check("B-03  کد درست: درست یک درخواست به سرور می‌رود، کد پیگیری و خط «پنل تو آماده است» دیده می‌شود؛ رزرو (مراجعهٔ کارشناس) هم همین‌طور", b03)

        async def b04():
            API["customer"] = {"phone": "09127654321", "name": "مشتری"}
            await pb.goto(FILE, wait_until="load"); await pb.wait_for_timeout(800)
            FIELD = """([f, l]) => { const e = document.getElementById(f), line = document.getElementById(l), b = line.querySelector('button').getBoundingClientRect();
                return { ro: e.readOnly, val: normalizeFaDigits(e.value), shown: !line.classList.contains('hidden'),
                         text: line.textContent.replace(/\\s+/g, ' ').trim(), big: b.width >= 44 && b.height >= 44 }; }"""
            await pb.evaluate("openBookingModal(); goToBookingStep(2); goToBookingStep(3)")
            bk = await pb.evaluate(FIELD, ["bookPhoneInput", "bookCustomerLine"])
            await pb.evaluate("closeBookingModal()")
            n = len(API["calls"]); n0 = len(API["bodies"])
            await fill_remote(pb, None)
            rm = await pb.evaluate(FIELD, ["remotePhoneInput", "remoteCustomerLine"])
            await pb.click("#remoteSubmitBtn")
            await wait_js(pb, "!document.getElementById('remoteSuccessView').classList.contains('hidden')")
            direct = await pb.evaluate("() => ({ last4: lastSubmittedLast4, panelHidden: document.getElementById('remoteSuccessPanel').classList.contains('hidden') })")
            no_code = not any("phone-number" in c for c in API["calls"][n:])
            direct_posts = posts_since(n)
            line = "با شمارهٔ ۰۹۱۲۷۶۵۴۳۲۱ وارد شده‌ای · خروج"
            signed = all(x["ro"] and x["val"] == "09127654321" and x["shown"] and x["text"] == line and x["big"] for x in (rm, bk))
            # the session ends on the server while the page still shows it: 401 PHONE_CODE_REQUIRED → popup → one more post
            API["customer"] = None
            n401 = len(API["calls"])
            await fill_remote(pb, None)
            await pb.click("#remoteSubmitBtn")
            reprompt = await wait_js(pb, POPUP_OPEN)
            editable = await pb.evaluate("!document.getElementById('remotePhoneInput').readOnly")
            await pb.fill("#phoneCodeInput", "123456")
            await pb.click("#phoneCodeSubmit")
            await wait_js(pb, "!document.getElementById('remoteSuccessView').classList.contains('hidden')")
            done401 = await pb.evaluate("!document.getElementById('remoteSuccessView').classList.contains('hidden')")
            expired = {"popup": reprompt, "editable": editable, "posts": posts_since(n401), "success": done401,
                       "otp": API["otp_bodies"][-1] if API["otp_bodies"] else None}
            expired_ok = (reprompt and editable and expired["posts"] == 2 and done401
                          and expired["otp"] == {"phoneNumber": "09127654321"})
            # the mock is cross-origin with its own session state, so the cookie mode is checked in the source
            m = re.search(r"async function apiCall\(.*?\n    }\n", source_text(), re.S)
            cookie_ok = bool(m) and "credentials: 'same-origin'" in m.group(0) and "'omit'" not in m.group(0)
            # «خروج»: sign-out is posted and both phone fields become editable again
            await pb.evaluate("openRemoteModal()")
            await pb.click("#remoteCustomerLine button")
            await wait_js(pb, "!document.getElementById('remotePhoneInput').readOnly")
            out = await pb.evaluate("""() => ({ remote: document.getElementById('remotePhoneInput').readOnly, book: document.getElementById('bookPhoneInput').readOnly,
                lines: ['remoteCustomerLine', 'bookCustomerLine'].every(id => document.getElementById(id).classList.contains('hidden')) })""")
            ok_ = (signed and direct_posts == 1 and expired_ok and cookie_ok and no_code and direct["last4"] == "4321" and direct["panelHidden"]
                   and API["calls"][n:].count("POST /api/auth/sign-out") == 1 and API["customer"] is None
                   and not out["remote"] and not out["book"] and out["lines"])
            return ok_, f"remote={rm} booking={bk} direct={direct} noCode={no_code} expired={expired} cookie={cookie_ok} afterSignOut={out}"
        await b_check("B-04  وارد شده: فیلد موبایل هر دو فرم شمارهٔ ورود را دارد و فقط‌خواندنی است، درخواست بی‌کد می‌رود (کوکی هم‌مبدأ)؛ جلسهٔ تمام‌شده (۴۰۱) دوباره کد می‌خواهد و یک بار دیگر می‌فرستد؛ «خروج» خارج می‌کند و فیلد دوباره قابل ویرایش است", b04)

        async def b05():
            API["mode"] = "busy"
            n = len(API["calls"])
            await fill_remote(pb, "09121112233")
            await pb.click("#remoteSubmitBtn")
            await wait_js(pb, POPUP_OPEN)
            n = len(API["calls"])   # W1-1: count the one post after the code (the first post got 401)
            await pb.fill("#phoneCodeInput", "123456")
            await pb.click("#phoneCodeSubmit")
            await wait_js(pb, "!document.getElementById('remoteSubmitError').classList.contains('hidden')")
            f = await pb.evaluate("""() => ({ err: document.getElementById('remoteSubmitError').textContent.trim(),
                closed: document.getElementById('phoneCodeModal').classList.contains('hidden'),
                success: !document.getElementById('remoteSuccessView').classList.contains('hidden'),
                kept: document.getElementById('remoteProblemInput').value, btn: document.getElementById('remoteSubmitBtn').disabled })""")
            first = posts_since(n)
            API["mode"] = "ok"
            n = len(API["calls"])
            await pb.click("#remoteSubmitBtn")
            await wait_js(pb, "!document.getElementById('remoteSuccessView').classList.contains('hidden')")
            again = await pb.evaluate("""() => ({ success: !document.getElementById('remoteSuccessView').classList.contains('hidden'),
                popup: !document.getElementById('phoneCodeModal').classList.contains('hidden') })""")
            ok_ = (f["err"] == BUSY and f["closed"] and not f["success"] and f["kept"] == "متن نگه‌داشته" and not f["btn"]
                   and first == 1 and again["success"] and not again["popup"]
                   and posts_since(n) == 1 and not any("phone-number" in c for c in API["calls"][n:]))
            await pb.evaluate("closeRemoteModal()")
            return ok_, f"busy={f} posts={first} retry={again}"
        await b_check("B-05  کد درست ولی سرور شلوغ (۴۲۹): پیام شلوغی، فرم می‌ماند؛ تلاش دوباره بدون پنجرهٔ کد ثبت می‌شود", b05)

        async def b06():
            API["customer"] = None
            pc = await ctxB.new_page()
            await pc.clock.install()
            await pc.goto(FILE, wait_until="load"); await pc.wait_for_timeout(800)
            await fill_remote(pc, "09121112233")
            await pc.click("#remoteSubmitBtn")
            await wait_js(pc, POPUP_OPEN)
            RESEND = "(() => { const b = document.getElementById('phoneCodeResend'); return [b.disabled, b.textContent.trim()]; })()"
            t0 = await pc.evaluate(RESEND)
            await pc.clock.run_for(30000); t30 = await pc.evaluate(RESEND)
            await pc.clock.run_for(31000); t61 = await pc.evaluate(RESEND)
            API["otp_mode"] = "too_many"; no = len(API["otp_bodies"])
            await pc.click("#phoneCodeResend")
            await wait_js(pc, "!document.getElementById('phoneCodeError').classList.contains('hidden')")
            many = await pc.evaluate("[document.getElementById('phoneCodeError').textContent.trim(), document.getElementById('phoneCodeResend').disabled]")
            resent = len(API["otp_bodies"]) - no
            API["otp_mode"] = "ok"
            # verify 403 (too many attempts): the code is spent → too-many message and resend open at once (no time passes)
            API["verify_mode"] = "locked"
            await pc.fill("#phoneCodeInput", "123456")
            await pc.click("#phoneCodeSubmit")
            await wait_js(pc, "!document.getElementById('phoneCodeResend').disabled")
            locked = await pc.evaluate("""[document.getElementById('phoneCodeError').textContent.trim(),
                document.getElementById('phoneCodeResend').disabled, document.getElementById('phoneCodeResend').textContent.trim()]""")
            API["verify_mode"] = "ok"
            await pc.click("#phoneCodeEdit")
            await wait_js(pc, "document.getElementById('phoneCodeModal').classList.contains('hidden')")
            edit = await pc.evaluate("""() => ({ closed: document.getElementById('phoneCodeModal').classList.contains('hidden'),
                focus: document.activeElement && document.activeElement.id, form: !document.getElementById('remoteModal').classList.contains('hidden'),
                kept: document.getElementById('remotePhoneInput').value })""")
            await pc.close()
            # look, on the page without a fake clock (colour transitions run on real frames): contrast in both themes
            # with the error line shown, 44 px buttons, no sideways scroll at 390/320
            await pb.evaluate("() => { openRemoteModal(); requirePhoneCode('09121112233'); }")
            await wait_js(pb, POPUP_OPEN)
            await pb.fill("#phoneCodeInput", "000000"); await pb.click("#phoneCodeSubmit")
            await wait_js(pb, "!document.getElementById('phoneCodeError').classList.contains('hidden')")
            low = []
            for theme in ("light", "dark"):
                await pb.evaluate(f"setThemeMode('{theme}')")
                # the buttons' colour transition can outlast a fixed wait in headless Chromium: wait until it ends
                await wait_js(pb, "document.getElementById('phoneCodeModal').getAnimations({ subtree: true }).length === 0")
                hits = await pb.evaluate(CONTRAST_ALL, "#phoneCodeModal")
                if hits:
                    low.append(f"{theme}: {hits[:3]}")
            await pb.evaluate("setThemeMode('auto')")
            small = await pb.evaluate("""() => [...document.querySelectorAll('#phoneCodeModal button, #phoneCodeModal input')].map(b => b.getBoundingClientRect())
                .filter(r => r.width < 44 || r.height < 44).map(r => [Math.round(r.width), Math.round(r.height)])""")
            wide = []
            for w in (390, 320):
                await pb.set_viewport_size({"width": w, "height": 800}); await pb.wait_for_timeout(300)
                sw = await pb.evaluate("""() => { const c = document.querySelector('#phoneCodeModal > div');
                    return [document.documentElement.scrollWidth - innerWidth, c.scrollWidth - c.clientWidth]; }""")
                if max(sw) > 0:
                    wide.append(f"{w}: {sw}")
            await pb.keyboard.press("Escape")
            ok_ = (t0[0] and "ارسال دوباره" in t0[1] and t0[1] != "ارسال دوباره" and t30[0] and not t61[0] and t61[1] == "ارسال دوباره"
                   and resent == 1 and many == [PC_MANY, True] and locked == [PC_MANY, False, "ارسال دوباره"]
                   and edit["closed"] and edit["focus"] == "remotePhoneInput" and edit["form"] and edit["kept"] == "09121112233"
                   and not low and not small and not wide)
            return ok_, f"resend 0s={t0} 30s={t30} 61s={t61} tooMany={many} locked403={locked} edit={edit} contrast={low} small={small} wide={wide}"
        await b_check("B-06  «ارسال دوباره» ۶۰ ثانیه با شمارش معکوس غیرفعال است؛ کد سوخته (۴۰۳) پیام «زیاد شد» و «ارسال دوباره» باز؛ «شماره را اشتباه زدم» می‌بندد و فوکوس به فیلد موبایل می‌رود؛ تضاد هر دو تم، ۴۴px، بدون اسکرول افقی در ۳۹۰/۳۲۰", b06)
        await ctxB.close()
        API.update(customer={"phone": "09121234567", "name": ""}, mode="ok", otp_mode="ok", verify_mode="ok")

        # ==================== W1A — request and booking flows (Poshtiban_PC_W1_Website_Bugs_And_Golive.md, group 1) ====================
        INVALID = "بعضی از اطلاعات درست نیست؛ یک بار دیگر بررسی کن."
        SUCCESS_SHOWN = "!document.getElementById('remoteSuccessView').classList.contains('hidden')"
        AM, PM = "۱۰:۰۰ الی ۱۳:۰۰", "۱۴:۰۰ الی ۱۷:۰۰"

        async def w_page(customer=None, clock=None, init=None):
            API.update(customer=customer, mode="ok", otp_mode="ok", verify_mode="ok")
            c = await b.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
            await c.add_init_script(f"window.POSHTIBAN_CONFIG = {{ apiBase: '{API_BASE}' }}; window.LOCAL_THINK_MS = 0;")
            if init:
                await c.add_init_script(init)
            await c.route(API_BASE + "/**", api_route)
            pw = await c.new_page()
            if clock:
                await pw.clock.set_fixed_time(clock)
            await pw.goto(FILE, wait_until="load"); await pw.wait_for_timeout(800)
            return c, pw

        def sms_since(n):
            return sum("phone-number" in x for x in API["calls"][n:])

        async def w01():
            # (a) signed in elsewhere after the page's own session check: the request goes straight through, no SMS
            c, pw = await w_page(None)
            API["customer"] = {"phone": "09125550001", "name": ""}
            n = len(API["calls"]); nb = len(API["bodies"])
            await fill_remote(pw, "09121112233")
            await pw.click("#remoteSubmitBtn")
            await wait_js(pw, SUCCESS_SHOWN)
            a = await pw.evaluate("""() => ({ success: !document.getElementById('remoteSuccessView').classList.contains('hidden'),
                popup: !document.getElementById('phoneCodeModal').classList.contains('hidden'), last4: lastSubmittedLast4,
                ro: document.getElementById('remotePhoneInput').readOnly, phone: normalizeFaDigits(document.getElementById('remotePhoneInput').value) })""")
            a.update(posts=posts_since(n), saved=len(API["bodies"]) - nb, sms=sms_since(n))
            a_ok = (a["success"] and not a["popup"] and a["posts"] == 1 and a["saved"] == 1 and a["sms"] == 0
                    and a["last4"] == "0001" and a["ro"] and a["phone"] == "09125550001")
            await c.close()
            # (b) signed in on another tab while the code popup is open: verify 403 → session reloaded → popup closes, one more post
            c, pw = await w_page(None)
            n = len(API["calls"]); nb = len(API["bodies"]); nv = len(API["verify_bodies"])
            await fill_remote(pw, "09121112233")
            await pw.click("#remoteSubmitBtn")
            opened = await wait_js(pw, POPUP_OPEN)
            API["customer"] = {"phone": "09121112233", "name": ""}
            await pw.fill("#phoneCodeInput", "123456")
            await pw.click("#phoneCodeSubmit")
            await wait_js(pw, SUCCESS_SHOWN)
            bb = await pw.evaluate("""() => ({ success: !document.getElementById('remoteSuccessView').classList.contains('hidden'),
                popup: !document.getElementById('phoneCodeModal').classList.contains('hidden'),
                err: document.getElementById('phoneCodeError').textContent.trim() })""")
            bb.update(opened=opened, posts=posts_since(n), saved=len(API["bodies"]) - nb, verify=len(API["verify_bodies"]) - nv)
            b_ok = (opened and bb["success"] and not bb["popup"] and bb["err"] != PC_MANY and bb["posts"] == 2
                    and bb["saved"] == 1 and bb["verify"] == 1)
            await c.close()
            # (c) a signed-in staff browser: 403 CUSTOMERS_ONLY → the existing «invalid» text, no popup, no SMS, no second post
            c, pw = await w_page({"phone": "09120000009", "name": "کارشناس", "role": "technician"})
            n = len(API["calls"])
            await fill_remote(pw, "09121112233")
            await pw.click("#remoteSubmitBtn")
            await wait_js(pw, "!document.getElementById('remoteSubmitError').classList.contains('hidden')")
            await pw.wait_for_timeout(300)
            st = await pw.evaluate("""() => ({ err: document.getElementById('remoteSubmitError').textContent.trim(),
                popup: !document.getElementById('phoneCodeModal').classList.contains('hidden') })""")
            st.update(posts=posts_since(n), sms=sms_since(n))
            c_ok = st["err"] == INVALID and not st["popup"] and st["posts"] == 1 and st["sms"] == 0
            await c.close()
            return a_ok and b_ok and c_ok, f"elsewhere={a} duringPopup={bb} staff={st}"
        await b_check("W1A-01  وارد شده ولی صفحه خبر ندارد: درخواست بی‌پیامک ثبت می‌شود و فیلد موبایل شمارهٔ ورود را می‌گیرد؛ ورود در زبانهٔ دیگر وسط پنجرهٔ کد (۴۰۳): پنجره بسته و یک بار دیگر فرستاده می‌شود، نه پیام «زیاد شد»؛ مرورگر کارشناس (۴۰۳): پیام «اطلاعات درست نیست»، بی‌پنجره و بی‌تکرار", w01)

        async def w02():
            c, pw = await w_page(None)
            await fill_remote(pw, "09121112233")
            await pw.click("#remoteSubmitBtn")
            opened = await wait_js(pw, POPUP_OPEN)
            await pw.mouse.click(5, 5)   # the dimmed area around the popup
            await pw.evaluate("document.activeElement && document.activeElement.blur()")
            await pw.keyboard.press("Escape")
            await pw.wait_for_timeout(200)
            r = await pw.evaluate("""() => ({ popup: !document.getElementById('phoneCodeModal').classList.contains('hidden'),
                form: !document.getElementById('remoteModal').classList.contains('hidden'), lock: document.documentElement.style.overflow,
                kept: document.getElementById('remoteProblemInput').value })""")
            # the popup alone counts as an open window for the scroll lock
            lock = await pw.evaluate("""() => { closeRemoteModal(); requirePhoneCode('09121112233'); lockBodyScroll(); unlockBodyScroll();
                const held = document.documentElement.style.overflow; closePhoneCode(false); return held; }""")
            await c.close()
            ok_ = opened and not r["popup"] and r["form"] and r["lock"] == "hidden" and r["kept"] == "متن نگه‌داشته" and lock == "hidden"
            return ok_, f"opened={opened} afterEsc={r} lockWithPopupOnly=«{lock}»"
        await b_check("W1A-02  Esc وقتی پنجرهٔ کد باز است (حتی بعد از کلیک روی پس‌زمینه) فقط همان پنجره را می‌بندد؛ فرم زیر و قفل اسکرول می‌مانند؛ پنجرهٔ کد در قفل اسکرول یک پنجرهٔ باز حساب می‌شود", w02)

        async def w03():
            c, pw = await w_page(None)
            r = await pw.evaluate("""() => {
                const f = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });
                const bad = []; let n = 0;
                for (let t = Date.UTC(2020, 0, 1); t < Date.UTC(2045, 0, 1); t += 86400000) {
                    const d = new Date(t), p = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
                    const jy = parseInt(p.year, 10), jm = +p.month, jd = +p.day;
                    const j = toJalaali(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()), g = toGregorian(jy, jm, jd);
                    n++;
                    if (j.jy !== jy || j.jm !== jm || j.jd !== jd || g.gy !== d.getUTCFullYear() || g.gm !== d.getUTCMonth() + 1 || g.gd !== d.getUTCDate())
                        bad.push(d.toISOString().slice(0, 10));
                }
                return { n, bad: bad.length, first: bad.slice(0, 3), g: toGregorian(1406, 10, 12), esf: [1403, 1404, 1407, 1408].map(y => jalaaliMonthLength(y, 12)) };
            }""")
            await c.close()
            # a leap Esfand in the booking calendar: Tehran Saturday 26 Esfand 1408 (2030-03-16) 10:00
            c, pw = await w_page(None, clock="2030-03-16T06:30:00Z")
            k = await pw.evaluate("""() => { selectedBookingDateObj = null; openBookingModal(); goToBookingStep(2);
                const cells = [...document.querySelectorAll('#calDaysGrid > div')].filter(e => e.textContent.trim());
                const at = d => cells.find(e => normalizeFaDigits(e.textContent.trim()) === String(d));
                const s = selectedBookingDateObj;
                return { title: document.getElementById('calCurrentMonthYear').textContent.trim(), days: cells.length,
                         d30: !!(at(30) && at(30).querySelector('button')), off: [24, 25].map(d => !!(at(d) && at(d).classList.contains('cal-day-cell-off'))),
                         sel: s && [s.jy, s.jm, s.jd, s.weekday].join('-') }; }""")
            await c.close()
            ok_ = (r["n"] > 9000 and r["bad"] == 0 and r["g"] == {"gy": 2028, "gm": 1, "gd": 2} and r["esf"] == [30, 29, 29, 30]
                   and k["title"] == "اسفند ۱۴۰۸" and k["days"] == 30 and k["d30"] and k["off"] == [True, True] and k["sel"] == "1408-12-26-شنبه")
            return ok_, f"sweep={r['n']} days, mismatches={r['bad']} {r['first']} · toGregorian(1406,10,12)={r['g']} · Esfand={r['esf']} · calendar={k}"
        await b_check("W1A-03  تاریخ شمسی: toJalaali/toGregorian با تقویم ایرانی مرورگر در ۲۰۲۰ تا ۲۰۴۴ یکی است؛ ۱۲ دی ۱۴۰۶ = ۲ ژانویهٔ ۲۰۲۸؛ اسفند سال کبیسه ۳۰ روز است و ۳۰ اسفند ۱۴۰۸ در تقویم رزرو انتخاب‌شدنی است؛ پنجشنبه و جمعه درست خاکستری‌اند", w03)

        async def w04():
            SLOT = """(todayJd) => { selectedBookingDateObj = null; openBookingModal(); goToBookingStep(2);
                const [am, pm] = document.querySelectorAll('.book-time-btn');
                const cells = [...document.querySelectorAll('#calDaysGrid > div')].filter(e => e.textContent.trim());
                const today = cells.find(e => normalizeFaDigits(e.textContent.trim()) === String(todayJd));
                const s = selectedBookingDateObj;
                const out = { sel: s && [s.jm, s.jd].join('/'), am: am.disabled, pm: pm.disabled, time: selectedBookingTimeStr,
                              todayOpen: !!(today && today.querySelector('button')) };
                closeBookingModal(); return out; }"""
            c, pw = await w_page(None, clock="2026-10-27T05:30:00Z")             # Tuesday 5 Aban 1405, 09:00 Tehran
            morning = await pw.evaluate(SLOT, 5)
            await pw.clock.set_fixed_time("2026-10-27T10:00:00Z")                # 13:30
            noon = await pw.evaluate(SLOT, 5)
            noon["tomorrowAm"] = await pw.evaluate("""() => { openBookingModal(); goToBookingStep(2); selectCalendarDate(1405, 8, 6, 'چهارشنبه');
                const am = document.querySelector('.book-time-btn').disabled; closeBookingModal(); return am; }""")
            await pw.clock.set_fixed_time("2026-10-27T14:00:00Z")                # 17:30
            evening = await pw.evaluate(SLOT, 5)
            await pw.clock.set_fixed_time("2026-10-28T14:00:00Z")                # Wednesday 6 Aban, 17:30 → Saturday 9 Aban
            wed = await pw.evaluate(SLOT, 6)
            await c.close()
            ok_ = (morning == {"sel": "8/5", "am": False, "pm": False, "time": AM, "todayOpen": True}
                   and {k: noon[k] for k in ("sel", "am", "pm", "time", "todayOpen")} == {"sel": "8/5", "am": True, "pm": False, "time": PM, "todayOpen": True}
                   and noon["tomorrowAm"] is False
                   and evening["sel"] == "8/6" and not evening["todayOpen"] and not evening["am"]
                   and wed["sel"] == "8/9" and not wed["todayOpen"])
            return ok_, f"09:00={morning} 13:30={noon} 17:30={evening} Wed17:30={wed}"
        await b_check("W1A-04  ساعت تهران: بعد از ۱۷:۰۰ امروز گذشته حساب می‌شود و پیش‌فرض روز کاری بعدی است (چهارشنبه ← شنبه)؛ بعد از ۱۳:۰۰ بازهٔ ۱۰ تا ۱۳ امروز بسته است و بازهٔ بعدازظهر انتخاب می‌شود؛ صبح هر دو باز است", w04)

        async def w05():
            c, pw = await w_page({"phone": "09120000003", "name": ""})
            n = len(API["calls"])
            r = await pw.evaluate("""() => { openBookingModal();
                selectedBookingServiceIds = new Set(['other']); syncOtherServiceField(); updateBookingServiceCardsUI();
                document.getElementById('bookOtherServiceInput').value = '';
                goToBookingStep(2); goToBookingStep(3);
                ['checkIntakeCharger', 'checkIntakeBackup', 'checkIntakePassword'].forEach(id => { document.getElementById(id).checked = true; });
                updateIntakeCheckboxesState();
                document.getElementById('bookNameInput').value = 'مشتری';
                if (document.activeElement) document.activeElement.blur();   // the visitor is on step 3, nothing on step 1 has focus
                confirmBooking({ preventDefault(){} });
                return { step1: !document.getElementById('bookingStep1').classList.contains('hidden'),
                         step3: !document.getElementById('bookingStep3').classList.contains('hidden'),
                         focus: document.activeElement && document.activeElement.id }; }""")
            await pw.wait_for_timeout(300)
            r["posts"] = posts_since(n)
            await c.close()
            return r["step1"] and not r["step3"] and r["focus"] == "bookOtherServiceInput" and r["posts"] == 0, f"{r}"
        await b_check("W1A-05  رزرو مرحلهٔ ۳ با «کار دیگر» بی‌توضیح: به مرحلهٔ ۱ برمی‌گردد و فوکوس روی کادر توضیح است؛ چیزی فرستاده نمی‌شود", w05)

        async def w06():
            c, pw = await w_page(None)
            await pw.evaluate("openRemoteModal()")
            VALID = "(id) => document.getElementById(id).validity.valid"
            names = {}
            for v in ("  ", "ا", " ا ", "سارا", "  سارا محمدی "):
                await pw.fill("#remoteNameInput", v)
                names[v] = await pw.evaluate(VALID, "remoteNameInput")
            await pw.evaluate("closeRemoteModal(); openBookingModal(); goToBookingStep(2); goToBookingStep(3)")
            book = {}
            for v in ("  ", "ا", "علی"):
                await pw.fill("#bookNameInput", v)
                book[v] = await pw.evaluate(VALID, "bookNameInput")
            await pw.evaluate("closeBookingModal()")
            attrs = await pw.evaluate("""() => ['remoteNameInput', 'bookNameInput', 'remoteProblemInput'].map(id => { const e = document.getElementById(id);
                return [e.minLength, e.maxLength, !!e.pattern]; })""")
            # an only-spaces name is stopped by the browser: nothing is posted, no popup
            n = len(API["calls"])
            await fill_remote(pw, "09121112233")
            await pw.fill("#remoteNameInput", "   ")
            await pw.click("#remoteSubmitBtn"); await pw.wait_for_timeout(400)
            blocked = posts_since(n) == 0 and not await pw.evaluate(POPUP_OPEN)
            await c.close()
            ok_ = (names == {"  ": False, "ا": False, " ا ": False, "سارا": True, "  سارا محمدی ": True}
                   and book == {"  ": False, "ا": False, "علی": True}
                   and attrs == [[2, 100, True], [2, 100, True], [-1, 1000, False]] and blocked)
            return ok_, f"remote={names} booking={book} attrs={attrs} blocked={blocked}"
        await b_check("W1A-06  نام ۲ تا ۱۰۰ نویسه و نه فقط فاصله (هر دو فرم، پیام خود مرورگر)؛ متن مشکل حداکثر ۱۰۰۰؛ نام فقط‌فاصله اصلاً فرستاده نمی‌شود", w06)

        async def w07():
            NAMES = "() => ['remoteNameInput', 'bookNameInput'].map(id => [document.getElementById(id).value, document.getElementById(id).readOnly])"
            c, pw = await w_page({"phone": "09120000002", "name": "مریم رضایی"})
            filled = await pw.evaluate(NAMES)
            kept = await pw.evaluate("() => { document.getElementById('remoteNameInput').value = 'نام تازه'; renderCustomerSession(); return document.getElementById('remoteNameInput').value; }")
            await c.close()
            c, pw = await w_page({"phone": "09120000002", "name": "09120000002"})   # the server's temporary name is the number
            temp = await pw.evaluate(NAMES)
            await c.close()
            c, pw = await w_page(None)
            out = await pw.evaluate(NAMES)
            await c.close()
            ok_ = (filled == [["مریم رضایی", False]] * 2 and kept == "نام تازه" and temp == [["", False]] * 2 and out == [["", False]] * 2)
            return ok_, f"signedIn={filled} typedKept=«{kept}» tempName={temp} signedOut={out}"
        await b_check("W1A-07  مشتری واردشده: نامش در هر دو فرم پر می‌شود و قابل ویرایش است؛ نامی که تایپ شده عوض نمی‌شود؛ نام موقت (همان شماره) پر نمی‌شود", w07)

        async def w08():
            SPY = """(() => { window.__w1aStore = [];
                for (const m of ['getItem', 'setItem', 'removeItem']) { const o = Storage.prototype[m];
                  Storage.prototype[m] = function (k, ...a) { window.__w1aStore.push(m + ':' + k); return o.call(this, k, ...a); }; } })()"""
            c, pw = await w_page(None, init=SPY)
            await pw.evaluate("""() => { localStorage.setItem('poshtiban_credits', JSON.stringify({ balance: 3, lastPhone: '09121112233',
                grants: { '09121112233': '2025-01-01T00:00:00Z' }, freeByPhone: { '09121112233': 20 },
                lots: [{ at: '2024-01-01T00:00:00Z', credits: 3, left: 3, pack: 'x' }],
                sessions: [{ code: 'PC-TS9999', phoneMasked: '0912***2233', cost: 1, at: new Date().toISOString() }] }));
                localStorage.setItem('poshtiban_theme', 'dark'); }""")
            await pw.reload(wait_until="load"); await pw.wait_for_timeout(800)
            after_load = await pw.evaluate("Object.keys(localStorage).sort()")
            on_load = await pw.evaluate("window.__w1aStore.slice()")
            await pw.evaluate("window.__w1aStore.length = 0; openRemoteModal()")
            await pw.click("#remotePhoneInput")
            await pw.keyboard.type("09121112233")
            API["requests"]["PC-TS9999"] = {"phone": "09121112233", "type": "remote", "status": "new", "publicNote": None, "appointment": None}
            await pw.evaluate("""async () => { closeRemoteModal(); openTrackingModal();
                document.getElementById('trackingSearchInput').value = 'PC-TS9999';
                document.getElementById('trackingLast4Input').value = '2233';
                await searchTrackingTicket(); }""")
            used = await pw.evaluate("window.__w1aStore.slice()")
            final = await pw.evaluate("Object.keys(localStorage).sort()")
            await c.close()
            load_ok = all(x.startswith("removeItem:") or x.endswith(":poshtiban_theme") or x == "getItem:poshtiban_consent" for x in on_load) and "removeItem:poshtiban_credits" in on_load
            ok_ = after_load == ["poshtiban_theme"] and load_ok and [x for x in used if not x.endswith(":poshtiban_theme")] == [] and final == ["poshtiban_theme"]
            return ok_, f"afterLoad={after_load} onLoad={on_load} phone+track={used} final={final}"
        await b_check("W1A-08  دادهٔ قدیمی «poshtiban_credits» با باز شدن صفحه پاک می‌شود؛ بارگذاری، تایپ شماره و پیگیری کد به هیچ دادهٔ مرورگر جز «poshtiban_theme» دست نمی‌زنند", w08)
        API.update(customer={"phone": "09121234567", "name": ""}, mode="ok", otp_mode="ok", verify_mode="ok")

        # ==================== W1B — AI troubleshooter (Poshtiban_PC_W1_Website_Bugs_And_Golive.md, group 2) ====================
        NEUTRAL, CRITICAL, RAM_BADGE = "راهنمایی اولیه؛ نتیجه نیازمند بررسی است", "بحرانی - توقف کامل عملکرد سیستم", "ناپایداری ماژول حافظهٔ رم"
        KEY_TOAST = "کلید هوش مصنوعی پذیرفته نشد؛ فعلاً راهنمای داخلی جواب می‌دهد."
        KEY_ON = "کلید فعال است: OpenAI (تا بستن صفحه)"   # AI1: OpenAI is the first (default) service
        ESCALATE = "درخواست پشتیبانی ریموت بده تا یک کارشناس با همین اطلاعات کمکت کند."   # AI2: the guide's escalation line"
        LIQUID_WARN, SMOKE_WARN = "مایع روی دستگاه ریخته", "بوی سوختگی، دود یا جرقه"   # AI2: the guide's safety cards"
        PNG1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
        DIAG = """async q => { document.getElementById('aiProblemInput').value = q; await runAiTextDiagnosis();
            return [document.getElementById('diagBadgeUrgency').textContent.trim(), latestAiRecommendedService]; }"""
        # the visitor's own key for the default service (OpenAI), mocked in the page: only api.openai.com calls are answered here, the rest go through
        GEM_MOCK = """() => { window.__gem = { status: 200, text: '', calls: 0 }; const real = window.fetch;
            window.fetch = (url, opt) => String(url).startsWith('https://api.openai.com/')
              ? (window.__gem.calls++, Promise.resolve({ ok: __gem.status < 400, status: __gem.status,
                  json: async () => ({ choices: [{ message: { content: __gem.text } }] }) }))
              : real(url, opt); }"""

        async def w1b09():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            local = {}
            for q in ("اینترنت وصل نمیشه", "ویندوز موقع بالا اومدن صفحه آبی با کد CRITICAL_PROCESS_DIED میده", "آفیس باز نمیشه",
                      "صفحه آبی", "لپ‌تاپم آب ریخت روش"):
                local[q] = await pw.evaluate(DIAG, q)
            booked = await pw.evaluate("""async () => { document.getElementById('aiProblemInput').value = 'اینترنت وصل نمیشه';
                await runAiTextDiagnosis(); bookDiagnosedIssue(); const s = [...selectedBookingServiceIds]; closeBookingModal(); return s; }""")
            await pw.evaluate(GEM_MOCK)
            await pw.evaluate("() => { openAiSettingsModal(true); if (!document.getElementById('aiProviderSelect').value) { document.getElementById('aiProviderSelect-trigger').click(); document.querySelector('.aiProviderSelect-opt[data-value=openai]').click(); } document.getElementById('userCustomApiKeyInput').value = 'W1B-TEST-KEY'; saveCustomApiKey(); }")
            live = {}
            for k, t in (("soft", "احتمالاً مشکل نرم‌افزاری است؛ گرمای محیط را هم در نظر بگیرید."), ("ram", "ممکن است ماژول رم شل شده باشد."),
                         ("mobo", "از روی این نشانه نمی‌توان دربارهٔ مادربرد نظر داد."), ("ssd", "هارد را با ابزار سازنده بررسی کنید.")):
                await pw.evaluate("t => { __gem.text = t; }", t)
                live[k] = await pw.evaluate(DIAG, "سیستمم مشکل دارد")
            await c.close()
            exp = [NEUTRAL, "other"]
            ok_ = (all(v == exp for q, v in local.items() if "آب ریخت" not in q) and local["لپ‌تاپم آب ریخت روش"] == [CRITICAL, "mobo"]
                   and booked == ["other"] and live["soft"] == exp and live["ram"] == [RAM_BADGE, "ram"]
                   and live["mobo"] == exp and live["ssd"][1] == "ssd")
            return ok_, f"local={local} booked={booked} live={live}"
        await b_check("W1B-09  نشان نتیجه: «اینترنت وصل نمیشه»، نمونهٔ CRITICAL_PROCESS_DIED، «آفیس باز نمیشه» و «صفحه آبی» خنثی‌اند و رزرو «کار دیگر» را می‌گیرد؛ ریختن آب بحرانی است؛ متن مدل زنده با کلمهٔ کامل («نرم‌افزار»/«گرما» رم نیست، «مادربرد» بحرانی نیست)", w1b09)

        async def w1b10():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            r = await pw.evaluate("""() => { const R = q => PoshtibanGuide.respond(PoshtibanGuide.createCase(), q).markdown;   // AI2: the drawer's guide
                return { blue: R('صفحه آبی می‌دهد'), boot: R('بوت نمیشه'), beep: R('صدای بوق'), water: R('آب ریخت روی کیبورد'), smoke: R('بوی سوختگی میاد') }; }""")
            # the safety cards' headings; every «نمی‌دانم» also carries a one-line safety reminder, which is not the card
            wrong = [k for k in ("blue", "boot", "beep") if "### " + LIQUID_WARN in r[k] or "### " + SMOKE_WARN in r[k]]
            right = "### " + LIQUID_WARN in r["water"] and "### " + SMOKE_WARN in r["smoke"]
            drawer = await pw.evaluate("""async () => { document.getElementById('aiChatDrawerInput').value = 'صفحه آبی می‌دهد';
                await handleAiChatSubmit(null); return document.getElementById('aiChatHistoryContainer').lastElementChild.textContent; }""")
            drawer_ok = LIQUID_WARN not in drawer and SMOKE_WARN not in drawer
            chips0 = await pw.evaluate("() => document.getElementById('aiQuickChips').innerHTML")
            await pw.evaluate(DIAG, "سیستمم یه مشکلی داره")
            ch = await pw.evaluate("""() => { const row = document.getElementById('aiTriageChips');
                const btns = row ? [...row.querySelectorAll('button')] : [];
                return { inMain: !!row && !!row.closest('#aiTextDiagnosticCard'), shown: !!row && row.offsetParent !== null, n: btns.length,
                         drawerSame: document.getElementById('aiQuickChips').innerHTML, history: document.getElementById('aiChatHistoryContainer').children.length }; }""")
            ch["drawerSame"] = ch["drawerSame"] == chips0
            if ch["n"]:
                await pw.click("#aiTriageChips button >> nth=0")
                await wait_js(pw, "document.getElementById('aiTriageChips').classList.contains('hidden')")
            after = await pw.evaluate("""() => { const row = document.getElementById('aiTriageChips');
                return { input: document.getElementById('aiProblemInput').value, rowHidden: !!row && row.classList.contains('hidden'),
                         asks: aiLastReply.route !== 'answer' || aiLastReply.cardId !== 'hw.no_power',
                         history: document.getElementById('aiChatHistoryContainer').children.length }; }""")
            await c.close()
            ok_ = (not wrong and right and drawer_ok and ch["inMain"] and ch["shown"] and ch["n"] >= 3 and ch["drawerSame"]
                   and after["input"] == "۱" and after["rowHidden"] and not after["asks"]
                   and after["history"] == ch["history"])
            return ok_, f"wrongWarning={wrong} rightWarnings={right} drawerBubble={drawer_ok} chips={ch} afterChip={after}"
        await b_check("W1B-10  کشوی گفتگو بدون کلید: «صفحه آبی می‌دهد»، «بوت نمیشه» و «صدای بوق» هشدار مایعات/دود نمی‌گیرند (آب ریخت و بوی سوختگی هنوز می‌گیرند)؛ چیپ‌های عیب‌یاب در ردیف خود کارت اصلی‌اند، به خود عیب‌یاب می‌روند و چیپ‌های کشو دست نمی‌خورند", w1b10)

        async def w1b11():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            photo = await pw.evaluate("""async png => { selectedVisionBase64 = png; selectedVisionMimeType = 'image/png';
                await runAiVisionDiagnosis(); return document.getElementById('diagReportDesc').textContent; }""", PNG1)
            photo_ok = "AUTH_" not in photo and "HTTP_" not in photo and "OCR" in photo
            success = await pw.evaluate("""async () => { openBookingModal('ssd'); goToBookingStep(2); goToBookingStep(3);
                ['checkIntakeCharger', 'checkIntakeBackup', 'checkIntakePassword'].forEach(id => { document.getElementById(id).checked = true; });
                updateIntakeCheckboxesState();
                document.getElementById('bookNameInput').value = 'مشتری آزمایشی';
                document.getElementById('bookPhoneInput').value = '09121234567';
                await confirmBooking({ preventDefault(){} });
                const t = document.getElementById('bookSuccessServicesCount').textContent.trim(); closeBookingModal(); return t; }""")
            pre = await pw.evaluate("""() => { const toasts = [], real = window.showToast; window.showToast = m => toasts.push(m);
                const shown = n => !document.getElementById('bookingStep' + n).classList.contains('hidden');
                openBookingModal('ssd'); closeBookingModal();
                document.querySelector('.pp-chip[data-problem="wifi"]').click(); heroNextStep();
                const hero = [...selectedBookingServiceIds], pressed = document.getElementById('serviceCard_ssd').getAttribute('aria-pressed');
                closeBookingModal(); openBookingModal('ssd'); closeBookingModal();
                openBookingModal();                                   // an argument-less «رزرو نوبت حضوری» button
                const plain = [...selectedBookingServiceIds];
                const next = document.querySelector('#bookingStep1 button[data-onclick="bookingStep1Next()"]');
                next.click(); const blocked = shown(1) && !shown(2), toast = toasts.slice();
                toggleBookingService('thermal'); next.click(); const moved = shown(2);
                closeBookingModal(); window.showToast = real;
                return { hero, pressed, plain, blocked, toast, moved }; }""")
            await c.close()
            ok_ = (photo_ok and success == "۱ مورد" and pre["hero"] == [] and pre["pressed"] == "false" and pre["plain"] == []
                   and pre["blocked"] and "حداقل یک مورد را انتخاب کن." in pre["toast"] and pre["moved"])
            return ok_, f"photoNoCode={photo_ok} successCount=«{success}» preselect={pre}"
        await b_check("W1B-11  گزارش عکس بدون کد داخلی (AUTH_…)؛ خط موفقیت رزرو با رقم فارسی («۱ مورد»)؛ قدم بعدی Wi-Fi هیرو و دکمه‌های رزرو بی‌موضوع «ارتقای SSD» قبلی را انتخاب‌شده نگه نمی‌دارند و بدون انتخاب، «ادامه» پیام «حداقل یک مورد» می‌دهد", w1b11)

        async def w1b12():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            # AI2: the card format (approved spec) replaces the fixed closing line: every answer says what to do next
            # («نشد» for more steps, or «اگر حل نشد:»), and when the steps run out the guide sends the visitor to remote support
            r = await pw.evaluate("""async () => { const G = PoshtibanGuide, next = a => a.includes('بنویس «نشد»') || a.includes('اگر حل نشد:');
                const a = runLocalIntelligentEngine('text', 'لپ‌تاپ من بعد از نیم ساعت بازی داغ می‌کنه و صدای فنش بلند شده');
                const b = runLocalIntelligentEngine('text', 'آب ریخت روی لپ‌تاپم');
                const k = G.createCase(); G.respond(k, 'اینترنت وصل نمیشه'); let e = '', esc = """ + repr(ESCALATE) + """; for (let i = 0; i < 6 && !e.includes(esc); i++) e = G.respond(k, 'نشد').markdown;
                document.getElementById('aiProblemInput').value = 'هارد دیسکم صدای تیک‌تیک میده و تسک‌منیجر مصرف ۱۰۰٪ دیسک رو نشون میده';
                await runAiTextDiagnosis();
                return [next(a), next(b), e.includes(esc), next(document.getElementById('diagReportDesc').textContent)]; }""")
            await c.close()
            old_gone = "درخواست بیرونی ارسال نمی‌کند" not in source_text()
            return all(r) and old_gone, f"thermal/liquid/escalates/rendered={r} oldLineGone={old_gone}"
        await b_check("W1B-12  هر پاسخ راهنمای داخلی قدم بعدی را می‌گوید («نشد» یا «اگر حل نشد:») و وقتی قدم‌ها تمام شود به «درخواست پشتیبانی ریموت» می‌رسد؛ خط قدیمی «درخواست بیرونی ارسال نمی‌کند» نیست", w1b12)

        async def w1b13():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate(GEM_MOCK)
            r = await pw.evaluate("""async png => { const toasts = [], real = window.showToast; window.showToast = m => { toasts.push(m); real(m); };
                const status = () => document.getElementById('apiKeyStatusText').textContent.trim();
                openAiSettingsModal(true); if (!document.getElementById('aiProviderSelect').value) { document.getElementById('aiProviderSelect-trigger').click(); document.querySelector('.aiProviderSelect-opt[data-value=openai]').click(); } document.getElementById('userCustomApiKeyInput').value = 'W1B-REJECTED-KEY'; saveCustomApiKey();
                const before = status();
                toasts.length = 0; __gem.status = 401;
                document.getElementById('aiProblemInput').value = 'لپ‌تاپم داغ می‌کند'; await runAiTextDiagnosis();
                const t401 = toasts.slice(), box = document.getElementById('toastBox').textContent.trim(), s401 = status();
                openAiSettingsModal(true); const sOpen = status(); closeAiSettingsModal();
                toasts.length = 0; __gem.status = 403;
                document.getElementById('aiChatDrawerInput').value = 'سیستمم کند است'; await handleAiChatSubmit(null);
                const t403 = toasts.slice();
                toasts.length = 0; selectedVisionBase64 = png; selectedVisionMimeType = 'image/png'; await runAiVisionDiagnosis();
                const tVision = toasts.slice();
                openAiSettingsModal(true); if (!document.getElementById('aiProviderSelect').value) { document.getElementById('aiProviderSelect-trigger').click(); document.querySelector('.aiProviderSelect-opt[data-value=openai]').click(); } document.getElementById('userCustomApiKeyInput').value = 'W1B-NEW-KEY'; saveCustomApiKey();
                const after = status();
                const all = s => [...Array(s.length).keys()].map(i => s.key(i) + '=' + s.getItem(s.key(i))).join('|');
                window.showToast = real;
                return { before, t401, box, s401, sOpen, t403, tVision, after, calls: __gem.calls,
                         keyStored: (all(localStorage) + all(sessionStorage)).includes('W1B-'), keyShown: toasts.join('|').includes('W1B-') }; }""", PNG1)
            await c.close()
            ok_ = (r["before"] == KEY_ON and r["t401"] == [KEY_TOAST] and r["box"] == KEY_TOAST and r["s401"] == "کلید پذیرفته نشد"
                   and r["sOpen"] == "کلید پذیرفته نشد" and r["t403"] == [] and r["tVision"] == [KEY_TOAST]   # drawer B: after the first rejection the drawer's text question is silent (remembered, no request); vision still names it, also without a request
                   and r["after"] == KEY_ON and r["calls"] == 1 and not r["keyStored"] and not r["keyShown"])
            return ok_, f"{r}"
        await b_check("W1B-13  کلید ردشده (۴۰۱/۴۰۳ ساختگی): یک پیام دقیق «کلید هوش مصنوعی پذیرفته نشد؛ فعلاً راهنمای داخلی جواب می‌دهد.» (متن و عکس)؛ بعد از ردشدن، کشو بی‌صدا با راهنمای داخلی جواب می‌دهد و درخواستی نمی‌فرستد؛ وضعیت تنظیمات «کلید پذیرفته نشد» تا ذخیرهٔ کلید تازه؛ کلید در حافظهٔ مرورگر نمی‌ماند", w1b13)
        API.update(customer={"phone": "09121234567", "name": ""}, mode="ok", otp_mode="ok", verify_mode="ok")

        # ==================== W1C — keyboard, screen readers, hardening (Poshtiban_PC_W1_Website_Bugs_And_Golive.md, group 3) ====================
        AXE_JS = ROOT / "portal" / "node_modules" / "axe-core" / "axe.min.js"
        FOCUS_H3 = """sel => { const a = document.activeElement, s = document.querySelector(sel);
            return { tag: a && a.tagName, inStep: !!(a && s && s.contains(a)), visible: !!(a && a.offsetParent !== null) }; }"""

        async def w1c14():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            out = {}
            await pw.evaluate("openBookingModal('ssd')")
            await pw.wait_for_timeout(150)
            await pw.focus("#bookingStep1 button[data-onclick='bookingStep1Next()']"); await pw.keyboard.press("Enter")
            await pw.wait_for_timeout(100)
            out["step2"] = await pw.evaluate(FOCUS_H3, "#bookingStep2")
            # late in a month only a few bookable days remain (2 on 27 Aban): check the grid in the next month then, as a visitor would
            if await pw.evaluate("document.querySelectorAll('#calDaysGrid button').length") < 4:
                await pw.click("#calNextMonthBtn"); await pw.wait_for_timeout(100)
            await pw.focus("#calDaysGrid button >> nth=0"); await pw.keyboard.press("Enter")
            await pw.wait_for_timeout(100)
            out["day"] = await pw.evaluate("""() => { const a = document.activeElement, all = [...document.querySelectorAll('#calDaysGrid button')];
                const pressed = all.filter(b => b.getAttribute('aria-pressed') === 'true');
                return { inGrid: !!a && !!a.closest('#calDaysGrid') && a.tagName === 'BUTTON', isPressed: !!a && a.getAttribute('aria-pressed') === 'true',
                         one: pressed.length === 1, n: all.length, labelled: all.every(b => (b.getAttribute('aria-label') || '').includes(JALAALI_MONTH_NAMES[calVisibleMonth])
                           && b.hasAttribute('aria-pressed')), label: a && a.getAttribute('aria-label'), month: JALAALI_MONTH_NAMES[calVisibleMonth],
                         badge: document.getElementById('calSelectedDateBadge').textContent.trim() }; }""")
            await pw.focus("#bookingStep2 button[data-onclick='goToBookingStep(3)']"); await pw.keyboard.press("Enter")
            await pw.wait_for_timeout(100)
            out["step3"] = await pw.evaluate(FOCUS_H3, "#bookingStep3")
            await pw.focus("#bookingStep3 button[data-onclick='goToBookingStep(2)']"); await pw.keyboard.press("Enter")
            await pw.wait_for_timeout(100)
            out["back"] = await pw.evaluate(FOCUS_H3, "#bookingStep2")
            await pw.evaluate("closeBookingModal()")
            # remote form → success view
            await fill_remote(pw, None)
            await pw.focus("#remoteSubmitBtn"); await pw.keyboard.press("Enter")
            await wait_js(pw, "!document.getElementById('remoteSuccessView').classList.contains('hidden')")
            await pw.wait_for_timeout(100)
            out["remote"] = await pw.evaluate(FOCUS_H3, "#remoteSuccessView")
            await c.close()
            h3 = lambda v: v["tag"] == "H3" and v["inStep"] and v["visible"]
            d = out["day"]
            ok_ = (h3(out["step2"]) and h3(out["step3"]) and h3(out["back"]) and h3(out["remote"]) and d["inGrid"] and d["isPressed"] and d["one"]
                   and d["labelled"] and d["n"] > 3 and d["month"] in (d["label"] or ""))
            return ok_, f"{out}"
        await b_check("W1C-14  فقط با صفحه‌کلید: «ادامه»/«بازگشت» در رزرو فوکوس را روی تیتر مرحلهٔ تازه می‌گذارد؛ بعد از انتخاب روز، همان روز فوکوس دارد، فقط یکی aria-pressed=true است و برچسب همهٔ روزها نام ماه را دارد؛ بعد از ثبت درخواست ریموت فوکوس روی تیتر موفقیت می‌رود", w1c14)

        async def w1c15():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate("openRemoteModal()")
            await pw.click("#remoteOsSelect-trigger")
            open1 = await pw.evaluate("!document.getElementById('remoteOsSelect-menu').classList.contains('hidden')")
            await pw.keyboard.press("Escape")
            a = await pw.evaluate("""() => ({ menu: !document.getElementById('remoteOsSelect-menu').classList.contains('hidden'),
                modal: !document.getElementById('remoteModal').classList.contains('hidden'),
                exp: document.getElementById('remoteOsSelect-trigger').getAttribute('aria-expanded') })""")
            await pw.keyboard.press("Escape")
            b_ = await pw.evaluate("!document.getElementById('remoteModal').classList.contains('hidden')")
            n = len(API["calls"])
            await pw.evaluate("openTrackingModal()")
            await pw.fill("#trackingSearchInput", "PC-ABC123"); await pw.fill("#trackingLast4Input", "4567")
            await pw.focus("#trackingLast4Input"); await pw.keyboard.press("Enter")
            await pw.wait_for_timeout(300)
            once = API["calls"][n:].count("POST /api/requests/track")
            form = await pw.evaluate("""() => { const f = document.getElementById('trackingSearchInput').form;
                return { form: !!f && f.contains(document.getElementById('trackingLast4Input')), ids: !!document.getElementById('trackingModal') }; }""")
            await pw.focus("#trackingSearchInput"); await pw.keyboard.press("Enter")
            await pw.wait_for_timeout(300)
            twice = API["calls"][n:].count("POST /api/requests/track")
            await c.close()
            ok_ = open1 and not a["menu"] and a["modal"] and a["exp"] == "false" and not b_ and once == 1 and form["form"] and twice == 2
            return ok_, f"opened={open1} afterEsc1={a} modalAfterEsc2={b_} enterCalls={once}/{twice} form={form}"
        await b_check("W1C-15  Esc با فهرست بازِ فرم ریموت فقط همان فهرست را می‌بندد (بار دوم خود پنجره)؛ Enter در فیلدهای پیگیری یک بار جستجو می‌کند (فیلدها داخل یک form‌اند)", w1c15)

        async def w1c16():
            fc = await b.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="no-preference")
            await fc.add_init_script(f"window.POSHTIBAN_CONFIG = {{ apiBase: '{API_BASE}' }};")
            await fc.route(API_BASE + "/**", api_route)
            fp = await fc.new_page(); await fp.goto(FILE, wait_until="load"); await fp.wait_for_timeout(600)
            STATE = """() => { const b = document.querySelectorAll('button[data-onclick^="toggleFaq"]')[0], a = b.nextElementSibling;
                return { exp: b.getAttribute('aria-expanded'), shown: getComputedStyle(a).display !== 'none', cls: a.classList.contains('hidden') }; }"""
            res = []
            for gap in (0, 40, 120):
                for start_open in (False, True):
                    cur = await fp.evaluate(STATE)
                    if (cur["exp"] == "true") != start_open:
                        await fp.evaluate("document.querySelectorAll('button[data-onclick^=\"toggleFaq\"]')[0].click()")
                        await fp.wait_for_timeout(500)
                    await fp.evaluate("""async gap => { const b = document.querySelectorAll('button[data-onclick^="toggleFaq"]')[0];
                        b.click(); await new Promise(r => setTimeout(r, gap)); b.click(); }""", gap)
                    await fp.wait_for_timeout(600)
                    s = await fp.evaluate(STATE)
                    res.append((gap, start_open, s["exp"], s["shown"]))
            await fc.close()
            ok_ = all((e == "true") == shown for _, _, e, shown in res)
            return ok_, f"(gap, startOpen, expanded, answerShown)={res}"
        await b_check("W1C-16  دو کلیک سریع روی پرسش متداول (با حرکت روشن، فاصلهٔ ۰/۴۰/۱۲۰ms، از حالت باز و بسته) پاسخ را پنهانِ ‌aria-expanded=true نمی‌گذارد", w1c16)

        async def w1c17():
            if not AXE_JS.exists():
                return False, f"axe-core not found at {AXE_JS}"
            axe = AXE_JS.read_text(encoding="utf-8")
            rows = []
            for scheme in ("light", "dark"):
                for width in (390, 1280):
                    xc = await b.new_context(viewport={"width": width, "height": 900}, reduced_motion="reduce", color_scheme=scheme)
                    await xc.add_init_script(f"window.POSHTIBAN_CONFIG = {{ apiBase: '{API_BASE}' }};")
                    await xc.route(API_BASE + "/**", api_route)
                    xp = await xc.new_page(); await xp.goto(FILE, wait_until="load"); await xp.wait_for_timeout(600)
                    await xp.evaluate(axe)
                    v = await xp.evaluate("""async () => { const r = await axe.run(document, { runOnly: { type: 'rule', values: ['region'] } });
                        return r.violations.flatMap(x => x.nodes.map(n => n.target.join(' '))); }""")
                    rows.append((scheme, width, v))
                    if scheme == "light" and width == 1280:
                        t = await xp.evaluate("""() => { const t = document.getElementById('toastBox');
                            return { role: t.getAttribute('role'), landmark: !!t.closest('main, header, footer, nav, aside, [role=region]') }; }""")
                    await xc.close()
            ok_ = all(not v for _, _, v in rows) and t["role"] == "status" and t["landmark"]
            return ok_, f"toast={t} region violations={[(s, w, v) for s, w, v in rows if v]}"
        await b_check("W1C-17  axe «region» روی صفحهٔ کامل (روشن و تیره، ۳۹۰ و ۱۲۸۰) خطا ندارد؛ #toastBox نقش status دارد و داخل یک نشانهٔ صفحه است", w1c17)

        async def w1ch():
            hc = await b.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce")
            await hc.add_init_script(f"window.POSHTIBAN_CONFIG = {{ apiBase: '{API_BASE}' }};")
            await hc.add_init_script("""window.__ac = 0; const Real = window.AudioContext;
                if (Real) window.AudioContext = class extends Real { constructor(...a) { super(...a); window.__ac++; } };""")
            await hc.route(API_BASE + "/**", api_route)
            hp = await hc.new_page(); await hp.goto(FILE, wait_until="load"); await hp.wait_for_timeout(600)
            r = await hp.evaluate("""() => { const before = window.__ac;
                for (let i = 0; i < 5; i++) playHapticSound(i % 2 ? 'success' : 'click');
                const i = document.getElementById('userCustomApiKeyInput');
                return { before, created: window.__ac, auto: i.getAttribute('autocomplete'), spell: i.getAttribute('spellcheck'),
                         winKey: window.sessionGeminiApiKey, lexKey: typeof sessionGeminiApiKey }; }""")
            k = await hp.evaluate("""() => { openAiSettingsModal(true); if (!document.getElementById('aiProviderSelect').value) { document.getElementById('aiProviderSelect-trigger').click(); document.querySelector('.aiProviderSelect-opt[data-value=openai]').click(); } const i = document.getElementById('userCustomApiKeyInput');
                i.value = 'W1C-KEY'; saveCustomApiKey(); const got = getEffectiveApiKey(), st = document.getElementById('apiKeyStatusText').textContent.trim();
                clearCustomApiKey(); return { got, st, cleared: getEffectiveApiKey() }; }""")
            await hc.close()
            ok_ = (r["created"] == 1 and r["auto"] == "off" and r["spell"] == "false" and r["winKey"] is None and r["lexKey"] == "undefined"
                   and k["got"] == "W1C-KEY" and k["st"] == "کلید فعال است: OpenAI (تا بستن صفحه)" and k["cleared"] == "")
            return ok_, f"{r} {k}"
        await b_check("W1C-H  سخت‌سازی: پنج بار playHapticSound فقط یک AudioContext می‌سازد؛ فیلد کلید autocomplete=off و spellcheck=false دارد؛ کلید نشست نه روی window است و نه متغیر سراسری، ولی ذخیره/خواندن/پاک‌کردن کار می‌کند", w1ch)

        async def w1cfa():
            c, pw = await w_page({"phone": "09121234567", "name": "علی رضایی"})
            await pw.wait_for_timeout(300)
            FIELDS = """() => ['remotePhoneInput', 'bookPhoneInput', 'remoteNameInput', 'bookNameInput'].map(id => document.getElementById(id).value)"""
            before = await pw.evaluate(FIELDS)
            await pw.evaluate("signOutCustomer()")
            await wait_js(pw, "!customerSession")
            await pw.wait_for_timeout(100)
            after = await pw.evaluate(FIELDS)
            ro = await pw.evaluate("() => ['remotePhoneInput', 'bookPhoneInput'].map(id => document.getElementById(id).readOnly)")
            await c.close()
            c, pw = await w_page({"phone": "09121234567", "name": "علی رضایی"})
            await pw.wait_for_timeout(300)
            await pw.evaluate("() => { document.getElementById('remoteNameInput').value = 'نام دستی'; }")
            await pw.evaluate("signOutCustomer()")
            await wait_js(pw, "!customerSession")
            await pw.wait_for_timeout(100)
            typed = await pw.evaluate(FIELDS)
            await c.close()
            ok_ = (before[0] == "۰۹۱۲۱۲۳۴۵۶۷" and before[1] == "۰۹۱۲۱۲۳۴۵۶۷" and before[2] == "علی رضایی" and before[3] == "علی رضایی"
                   and after == ["", "", "", ""] and ro == [False, False] and typed == ["", "", "نام دستی", ""])
            return ok_, f"before={before} after={after} readOnly={ro} typedName={typed}"
        await b_check("W1C-F  F-a: بعد از «خروج»، شماره و نامی که از نشست پر شده بودند در هر دو فرم پاک می‌شوند؛ نامی که خود بازدیدکننده نوشته بود می‌ماند", w1cfa)

        async def w1cfb():
            res = {}
            for label, elsewhere in (("existing", True), ("new", False)):
                c, pw = await w_page(None)
                n = len(API["calls"])
                await fill_remote(pw, "09121112233")
                await pw.click("#remoteSubmitBtn")
                await wait_js(pw, POPUP_OPEN)
                if elsewhere:
                    API["customer"] = {"phone": "09121112233", "name": ""}   # signed in on another tab while the popup is open
                await pw.fill("#phoneCodeInput", "123456")
                await pw.click("#phoneCodeSubmit")
                await wait_js(pw, "!document.getElementById('remoteSuccessView').classList.contains('hidden')")
                res[label] = await pw.evaluate("() => ({ view: !document.getElementById('remoteSuccessView').classList.contains('hidden'), panelHidden: document.getElementById('remoteSuccessPanel').classList.contains('hidden') })")
                await c.close()
            API.update(customer={"phone": "09121234567", "name": ""})
            ok_ = res["existing"] == {"view": True, "panelHidden": True} and res["new"] == {"view": True, "panelHidden": False}
            return ok_, f"{res}"
        await b_check("W1C-F  F-b: «پنل تو آماده است» فقط وقتی دیده می‌شود که همین ارسال با تأیید کد (۲۰۰) حساب را ساخته باشد؛ اگر بستن پنجره به‌خاطر نشست موجود (۴۰۳) بود، دیده نمی‌شود", w1cfb)

        async def w1cfc():
            res = {}
            for width in (1280, 390):
                c, pw = await w_page({"phone": "09121234567", "name": ""})
                await pw.set_viewport_size({"width": width, "height": 900})
                await pw.evaluate(DIAG, "سیستمم یه مشکلی داره")
                res[width] = await pw.evaluate("""() => { const m = [...document.querySelectorAll('#aiTriageChips button')].map(b => {
                        const r = b.getBoundingClientRect(); return [Math.round(r.height), parseFloat(getComputedStyle(b).fontSize)]; });
                    return { main: m }; }""")
                await pw.evaluate("toggleAiDrawer(true)"); await pw.wait_for_timeout(400)
                res[width]["drawerH"] = await pw.evaluate("Math.round(document.querySelector('#aiQuickChips button').getBoundingClientRect().height)")
                await c.close()
            ok_ = all(v["main"] and all(h >= 44 and f >= 13 for h, f in v["main"]) and v["drawerH"] >= 44 for v in res.values())   # drawer B: the drawer chips reach the 44 px floor too
            return ok_, f"{res}"
        await b_check("W1C-F  F-c: چیپ‌های ردیف عیب‌یاب اصلی دست‌کم ۴۴px بلندی و ۱۳px متن دارند (۱۲۸۰ و ۳۹۰)؛ چیپ‌های کشو هم دست‌کم ۴۴px‌اند", w1cfc)
        # ---- follow-ups from the group 2 review ----
        async def w1c14b():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate(DIAG, "سیستمم یه مشکلی داره")
            n = await pw.evaluate("document.querySelectorAll('#aiTriageChips button').length")
            await pw.focus("#aiTriageChips button >> nth=0"); await pw.keyboard.press("Enter")
            await wait_js(pw, "document.getElementById('aiTriageChips').classList.contains('hidden')")
            await pw.wait_for_timeout(100)
            f = await pw.evaluate("""() => { const a = document.activeElement;
                return { id: a && a.id, visible: !!a && a !== document.body && a.offsetParent !== null }; }""")
            await c.close()
            return n >= 3 and f["visible"] and f["id"] == "aiProblemInput", f"chips={n} focus={f}"
        await b_check("W1C-14  بعد از انتخاب یک چیپ عیب‌یاب با صفحه‌کلید، فوکوس روی کنترل دیدنی (کادر شرح مشکل) می‌ماند، نه بدن صفحه", w1c14b)

        async def w1cfd():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate("""() => { openAiSettingsModal(true); if (!document.getElementById('aiProviderSelect').value) { document.getElementById('aiProviderSelect-trigger').click(); document.querySelector('.aiProviderSelect-opt[data-value=openai]').click(); } document.getElementById('userCustomApiKeyInput').value = 'W1C-KEY'; saveCustomApiKey();
                noteAiFailure(new Error('AI_KEY_REJECTED')); openAiSettingsModal(true); }""")
            MEASURE = """() => { const el = document.getElementById('apiKeyStatusText');
                const rgb = s => s.match(/[\\d.]+/g).slice(0, 4).map(Number);
                const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
                let bg = null; for (let e = el; e && !bg; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length < 4 || c[3] > .95) bg = c; }
                bg = bg || [255, 255, 255];
                const fg = rgb(getComputedStyle(el).color), a = lum(fg), b = lum(bg);
                return { text: el.textContent.trim(), fg, bg: bg.slice(0, 3), ratio: +((Math.max(a, b) + .05) / (Math.min(a, b) + .05)).toFixed(2) }; }"""
            light = await pw.evaluate(MEASURE)
            await pw.evaluate("document.documentElement.classList.add('dark')")
            dark = await pw.evaluate(MEASURE)
            await c.close()
            ok_ = light["text"] == "کلید پذیرفته نشد" and light["ratio"] >= 4.5 and dark["ratio"] >= 4.5
            return ok_, f"light={light} dark={dark}"
        await b_check("W1C-F  F-d: وضعیت «کلید پذیرفته نشد» در تنظیمات هوش مصنوعی در حالت روشن و تیره تضاد دست‌کم ۴٫۵:۱ دارد", w1cfd)

        async def w1cfe():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate("""() => { window.__gem = { status: 200, body: {}, calls: 0 }; const real = window.fetch;
                window.fetch = (url, opt) => String(url).startsWith('https://api.openai.com/')
                  ? (__gem.calls++, Promise.resolve({ ok: false, status: __gem.status, json: async () => __gem.body }))
                  : real(url, opt); }""")
            r = await pw.evaluate("""async () => { const toasts = [], real = window.showToast; window.showToast = m => { toasts.push(m); real(m); };
                const status = () => { openAiSettingsModal(true); const t = document.getElementById('apiKeyStatusText').textContent.trim(); closeAiSettingsModal(); return t; };
                openAiSettingsModal(true); if (!document.getElementById('aiProviderSelect').value) { document.getElementById('aiProviderSelect-trigger').click(); document.querySelector('.aiProviderSelect-opt[data-value=openai]').click(); } document.getElementById('userCustomApiKeyInput').value = 'W1C-KEY'; saveCustomApiKey();
                const KEY = 'کلید هوش مصنوعی پذیرفته نشد؛ فعلاً راهنمای داخلی جواب می‌دهد.', out = {};
                for (const [k, st, body] of [['b400', 400, { error: { code: 400, message: 'Request payload size exceeds the limit', status: 'INVALID_ARGUMENT' } }],
                                             ['n404', 404, { error: { code: 404, message: 'models/x is not found' } }],
                                             ['bad400', 400, { error: { code: 400, message: 'API key not valid', details: [{ reason: 'API_KEY_INVALID' }] } }],
                                             ['s401', 401, {}]]) {
                  __gem.status = st; __gem.body = body; toasts.length = 0;
                  document.getElementById('aiProblemInput').value = 'لپ‌تاپم داغ می‌کند'; await runAiTextDiagnosis();
                  out[k] = { keyToast: toasts.includes(KEY), status: status() };
                  if (k !== 'bad400' && k !== 's401') {} // status must stay «active»
                  openAiSettingsModal(true); if (!document.getElementById('aiProviderSelect').value) { document.getElementById('aiProviderSelect-trigger').click(); document.querySelector('.aiProviderSelect-opt[data-value=openai]').click(); } document.getElementById('userCustomApiKeyInput').value = 'W1C-KEY'; saveCustomApiKey();   // reset
                }
                return out; }""")
            await c.close()
            ON, OFF, DOWN = "کلید فعال است: OpenAI (تا بستن صفحه)", "کلید پذیرفته نشد", "سرویس در دسترس نیست"
            # AI1: a refused request that is not about the key now reads «سرویس در دسترس نیست» instead of «فعال»
            ok_ = (r["b400"] == {"keyToast": False, "status": DOWN} and r["n404"] == {"keyToast": False, "status": DOWN}
                   and r["bad400"] == {"keyToast": True, "status": OFF} and r["s401"] == {"keyToast": True, "status": OFF})
            return ok_, f"{r}"
        await b_check("W1C-F  F-e: ۴۰۴ و ۴۰۰ بدون API_KEY_INVALID کلید را «ردشده» نشان نمی‌دهند (وضعیت «سرویس در دسترس نیست»)؛ ۴۰۰ با API_KEY_INVALID و ۴۰۱ همچنان نشان می‌دهند", w1cfe)

        async def w1cff():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate(DIAG, "سیستمم یه مشکلی داره")
            before = await pw.evaluate("!document.getElementById('aiTriageChips').classList.contains('hidden')")
            await pw.evaluate(GEM_MOCK)
            await pw.evaluate("() => { openAiSettingsModal(true); if (!document.getElementById('aiProviderSelect').value) { document.getElementById('aiProviderSelect-trigger').click(); document.querySelector('.aiProviderSelect-opt[data-value=openai]').click(); } document.getElementById('userCustomApiKeyInput').value = 'W1C-KEY'; saveCustomApiKey(); __gem.text = 'احتمالاً مشکل نرم‌افزاری است.'; }")
            await pw.evaluate(DIAG, "ویندوز کند شده")
            after = await pw.evaluate("""() => ({ hidden: document.getElementById('aiTriageChips').classList.contains('hidden'),
                n: document.querySelectorAll('#aiTriageChips button').length, pending: aiMainCase.pending === null })""")
            await c.close()
            return before and after["hidden"] and after["n"] == 0 and after["pending"], f"before={before} after={after}"
        await b_check("W1C-F  F-f: بعد از پاسخ موفق مدل زنده، چیپ‌های کهنهٔ عیب‌یاب پاک می‌شوند", w1cff)
        API.update(customer={"phone": "09121234567", "name": ""}, mode="ok", otp_mode="ok", verify_mode="ok")


        # ==================== M1 mobile fixes (Poshtiban_PC_M1_Mobile_Fixes_Preview.md) ====================
        # M1-01 — the floating AI button is not shown below 1420 px (also with reduced motion); at 1440 px it is.
        LAUNCHER_SHOWN = """() => { const w = document.getElementById('aiFloatingLauncher'), el = document.getElementById('aiFloatingLauncherBtn');
            const cs = getComputedStyle(w); const r = el.getBoundingClientRect();
            return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getClientRects().length > 0 && r.width > 0 && r.height > 0; }"""
        launcher = {}
        for width in (390, 1280, 1440):
            for motion in ("no-preference", "reduce"):
                lctx = await b.new_context(viewport={"width": width, "height": 900}, reduced_motion=motion)
                lp = await lctx.new_page(); await lp.goto(FILE, wait_until="load"); await lp.wait_for_timeout(400)
                launcher[(width, motion)] = await lp.evaluate(LAUNCHER_SHOWN)
                await lctx.close()
        check(all(not v for (w, _), v in launcher.items() if w < 1420) and all(v for (w, _), v in launcher.items() if w >= 1420),
              "M1-01  دکمهٔ شناور زیر ۱۴۲۰px دیده نمی‌شود (با و بدون «کاهش حرکت») و در ۱۴۴۰px دیده می‌شود",
              " · ".join(f"{w}/{m[:3]}={v}" for (w, m), v in launcher.items()))

        # M1-02 / M1-03 / M1-04 — phone, both themes.
        m1 = {}
        for scheme in ("light", "dark"):
            mctx = await b.new_context(color_scheme=scheme, viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, reduced_motion="reduce")
            mp = await mctx.new_page(); await mp.goto(FILE, wait_until="load"); await mp.wait_for_timeout(500)
            r = await mp.evaluate("""() => {
                const boxH = e => e.getBoundingClientRect().height;
                const tl = document.querySelector('#aiTabPromptBtn') && document.querySelector('#aiTabPromptBtn').closest('[role="tablist"]');
                const tabs = tl ? [...tl.querySelectorAll('[role="tab"]')] : [];
                const areas = [...document.querySelectorAll('textarea')].map(t => { const cs = getComputedStyle(t);
                    return { id: t.id, lh: parseFloat(cs.lineHeight) || 0, fs: parseFloat(cs.fontSize) }; });
                const samples = [...document.querySelectorAll('#aiTextDiagnosticCard button[data-onclick^="setAiPromptSnippet"]')].map(boxH);
                const hasLabel = [...document.querySelectorAll('body *')].some(e => !e.children.length && e.textContent.trim() === 'بررسی هوشمند مشکلت');
                return { areas, tablist: !!tl, tabCount: tabs.length, tabH: tabs.map(boxH), name: tl ? (tl.getAttribute('aria-label') || (document.getElementById(tl.getAttribute('aria-labelledby') || '') || {}).textContent || '').trim() : '',
                         pp: tl ? tl.classList.contains('pp-seg') : false,
                         ctrl: tabs.map(t => t.getAttribute('aria-controls')), ctrlOk: tabs.every(t => document.getElementById(t.getAttribute('aria-controls'))),
                         tabIdx: tabs.map(t => t.tabIndex), sel: tabs.map(t => t.getAttribute('aria-selected')),
                         samples, hasLabel, ping: !!document.querySelector('#aiTextDiagnosticCard .animate-ping'), heading: !!document.getElementById('aiProblemHeading') }; }""")
            await mp.focus("#aiTabPromptBtn")
            steps = []
            for key in ("ArrowLeft", "ArrowLeft", "ArrowLeft", "End", "Home"):
                await mp.keyboard.press(key); await mp.wait_for_timeout(120)
                steps.append(await mp.evaluate("""() => { const tabs = [...document.querySelectorAll('#aiTabPromptBtn, #aiTabVisionBtn, #aiTabStandardBtn')];
                    const shown = ['aiTextDiagnosticCard', 'aiVisionDiagnosticCard', 'standardSymptomsCard'].map(id => !document.getElementById(id).classList.contains('hidden'));
                    return { focus: tabs.findIndex(t => t === document.activeElement), sel: tabs.findIndex(t => t.getAttribute('aria-selected') === 'true'),
                             tabIdx: tabs.map(t => t.tabIndex).join(), shown: shown.map(Number).join('') }; }"""))
            r["steps"] = steps
            m1[scheme] = r
            await mctx.close()
        EXPECT = [(1, "010"), (2, "001"), (0, "100"), (2, "001"), (0, "100")]    # RTL: left = next, wraps; End; Home
        def steps_ok(r):
            return [(s["focus"], s["shown"]) for s in r["steps"]] == EXPECT and all(s["focus"] == s["sel"] and s["tabIdx"].split(",").count("0") == 1 for s in r["steps"])
        check(all(r["areas"] and all(a["lh"] >= 1.5 * a["fs"] for a in r["areas"]) for r in m1.values()),
              "M1-02  در ۳۹۰px فاصلهٔ خط همهٔ کادرهای چندخطی دست‌کم ۱٫۵ برابر اندازهٔ قلم است",
              " · ".join(f"{k}: " + str([(a["id"], a["lh"], a["fs"]) for a in r["areas"] if a["lh"] < 1.5 * a["fs"]][:3]) for k, r in m1.items()))
        check(all(r["tablist"] and r["pp"] and r["name"] and r["tabCount"] == 3 and r["ctrlOk"] and min(r["tabH"] or [0]) >= 44
                  and r["sel"] == ["true", "false", "false"] and r["tabIdx"] == [0, -1, -1] and steps_ok(r)
                  and r["samples"] and min(r["samples"]) >= 44 for r in m1.values()),
              "M1-03  زبانه‌های ابزار هوشمند: tablist/tab، ۴۴px، کنترل با کیبورد (چپ = بعدی)؛ نمونه‌های سریع ۴۴px",
              " · ".join(f"{k}: tablist={r['tablist']} pp={r['pp']} name={bool(r['name'])} tabs={r['tabCount']} h={[round(h) for h in r['tabH']]} "
                         f"ctrl={r['ctrl']} sel={r['sel']} idx={r['tabIdx']} keys={[(s['focus'], s['shown']) for s in r['steps']]} "
                         f"samples={[round(h) for h in r['samples']]}" for k, r in m1.items()))
        check(all(not r["hasLabel"] and not r["ping"] and r["heading"] for r in m1.values()),
              "M1-04  برچسب «بررسی هوشمند مشکلت» و نقطهٔ چشمک‌زن از سرِ کارت هوشمند برداشته شده؛ تیتر مانده",
              " · ".join(f"{k}: label={r['hasLabel']} ping={r['ping']} heading={r['heading']}" for k, r in m1.items()))

        # ==================== L — login menu for customers and technicians (approved 2026-10-24) ====================
        LOGIN_ITEMS = [("ورود مشتری", "/customer/signin"), ("ورود کارشناس", "/signin"), ("همکاری با ما", "/signup")]
        LOGIN_TEXTS = ["ورود", "ورود مشتری", "ورود کارشناس", "همکاری با ما", "پنل من"]
        # every visible element whose own text is one of the new labels (leaf text), with its link target
        SHOW_L = """([texts, root]) => [...document.querySelectorAll((root || 'body') + ' *')].filter(e => {
            const own = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
            return texts.includes(own) && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
                && !e.closest('[hidden], .hidden, [aria-hidden="true"]'); })
            .map(e => [[...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim(), e.closest('a') ? e.closest('a').getAttribute('href') : null])"""
        BOXES = """(sel) => [...document.querySelectorAll(sel)].filter(e => e.getClientRects().length > 0).map(e => { const r = e.getBoundingClientRect(); return [e.textContent.trim(), Math.round(r.width), Math.round(r.height)]; })"""
        CONTRAST_L = """(sels) => {
            const parse = c => { const m = c.match(/[\\d.]+/g); return m ? m.map(Number) : [0, 0, 0, 0]; };
            const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
            const bgOf = el => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.length === 4 && c[3] === 0) continue; if (c.length < 4 || c[3] > .95) return c; } return parse(getComputedStyle(document.body).backgroundColor); };
            const out = [];
            for (const sel of sels) for (const el of document.querySelectorAll(sel)) {
                if (el.getClientRects().length === 0) continue;
                const L1 = lum(parse(getComputedStyle(el).color)), L2 = lum(bgOf(el));
                out.push([el.textContent.trim().slice(0, 14), +((Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05)).toFixed(2)]);
            }
            return out; }"""
        LOGIN_SELS = ["#loginBtn", "#loginMenu a", "#loginMenu button", "#drawerLoginCustomer", "#drawerLoginTech", "#drawerPanel", "#drawerSignOut", "#drawerName", "#drawerJoin", "#footJoin"]

        async def l_ctx(width, height=900, phone=False, scheme="light", portal=PORTAL + "/", customer=None):
            API.update(customer=customer, mode="ok")
            c = await b.new_context(viewport={"width": width, "height": height}, color_scheme=scheme, reduced_motion="reduce",
                                    is_mobile=phone, has_touch=phone)
            cfg = f"apiBase: '{API_BASE}'" + (f", portalBase: '{portal}'" if portal is not None else "")
            await c.add_init_script(f"window.POSHTIBAN_CONFIG = {{ {cfg} }};")
            await c.route(API_BASE + "/**", api_route)
            await c.route(PORTAL + "/**", lambda r: r.fulfill(status=200, content_type="text/html", body="<title>portal</title>"))
            pgx = await c.new_page()
            await pgx.goto(FILE, wait_until="load"); await pgx.wait_for_timeout(700)
            return c, pgx

        async def l_check(label, fn):
            try:
                cond, detail = await fn()
            except Exception as e:
                cond, detail = False, f"error: {' '.join(str(e).splitlines()[:4])[:400]}"
            check(cond, label, detail)

        async def l01():
            c, lp = await l_ctx(1280)
            st = lambda: lp.evaluate("""() => { const b = document.getElementById('loginBtn'), m = document.getElementById('loginMenu');
                return { exp: b.getAttribute('aria-expanded'), ctl: b.getAttribute('aria-controls'), shown: m.getClientRects().length > 0,
                         btnVisible: b.getClientRects().length > 0, text: b.textContent.trim(), name: b.getAttribute('aria-label'),
                         menuName: m.getAttribute('aria-label'), focus: document.activeElement && document.activeElement.id }; }""")
            s0 = await st()
            await lp.click("#loginBtn")
            s1 = await st()
            items = await lp.evaluate(SHOW_L, [[t for t, _ in LOGIN_ITEMS], '#mainHeader'])
            boxes = await lp.evaluate(BOXES, "#loginMenu a")
            await lp.keyboard.press("Escape")
            s2 = await st()
            await lp.keyboard.press("Enter")                       # button is focused again: keyboard opens it
            await lp.keyboard.press("Tab")
            kb = await lp.evaluate("[document.getElementById('loginMenu').contains(document.activeElement), document.getElementById('loginBtn').getAttribute('aria-expanded')]")
            await lp.keyboard.press("Escape")
            await lp.click("#loginBtn"); await lp.click("#heroTitle")   # outside click
            s3 = await st()
            await lp.click("#loginBtn")
            await lp.evaluate("document.getElementById('loginMenu').addEventListener('click', e => e.preventDefault())")
            await lp.click("#loginMenu a")                             # choosing an item closes it
            s4 = await st()
            await c.close()
            fit = []   # the bar must not overflow or clip a child at any desktop/tablet width (the button is icon-only below 1101 px)
            for cust in (None, {"phone": "09120000001", "name": ""}):
                c, lp = await l_ctx(1280, customer=cust)
                for w in (1920, 1440, 1280, 1240, 1181, 1180, 1100, 1024, 960, 901):
                    await lp.set_viewport_size({"width": w, "height": 880}); await lp.wait_for_timeout(100)
                    r = await lp.evaluate("""() => { const bar = document.querySelector('#mainHeader .pp-hdr-bar');
                        const kids = [...bar.children].filter(e => e.getClientRects().length > 0);
                        const t = document.getElementById('loginBtn');
                        return { over: bar.scrollWidth - bar.clientWidth, doc: document.documentElement.scrollWidth - innerWidth,
                                 clipped: kids.filter(e => { const r = e.getBoundingClientRect(); return r.left < -1 || r.right > innerWidth + 1; }).length,
                                 w: Math.round(t.getBoundingClientRect().width), h: Math.round(t.getBoundingClientRect().height),
                                 name: t.getAttribute('aria-label'), label: t.querySelector('.pp-hdr-label').getClientRects().length > 0 }; }""")
                    if r["over"] > 1 or r["doc"] > 1 or r["clipped"] or r["w"] < 44 or r["h"] < 44 or not r["name"] or (w > 1100 and not r["label"]):
                        fit.append(f"{'in' if cust else 'out'}/{w}: {r}")
                await c.close()
            want = [(t, PORTAL + h + LANG_Q) for t, h in LOGIN_ITEMS]
            ok_ = (not fit and s0["btnVisible"] and s0["text"] == "ورود" and s0["name"] == "ورود" and s0["exp"] == "false" and s0["ctl"] == "loginMenu" and not s0["shown"]
                   and s1["exp"] == "true" and s1["shown"] and s1["menuName"] == "ورود" and [tuple(i) for i in items] == want
                   and len(boxes) == 3 and all(w >= 44 and h >= 44 for _, w, h in boxes)
                   and s2["exp"] == "false" and not s2["shown"] and s2["focus"] == "loginBtn"
                   and kb == [True, "true"] and s3["exp"] == "false" and not s3["shown"] and s4["exp"] == "false" and not s4["shown"])
            return ok_, f"s0={s0} s1={s1['exp']}/{s1['shown']} items={items} fit={fit} boxes={boxes} esc={s2['exp']}/{s2['focus']} kb={kb} outside={s3['exp']} choose={s4['exp']}"
        await l_check("L-01  ۱۲۸۰px: «ورود» منو را باز می‌کند (aria-expanded/aria-controls)، سه پیوند درست، Esc می‌بندد و فوکوس برمی‌گردد، کلیک بیرون و انتخاب گزینه می‌بندد، کیبورد کار می‌کند؛ هر گزینه ≥ ۴۴px؛ نوار هدر از ۹۰۱ تا ۱۹۲۰px (مهمان و واردشده) نمی‌برد و دکمه ≥ ۴۴px است", l01)

        async def l02():
            res = {}
            for w in (390, 320):
                c, lp = await l_ctx(w, 844, phone=True)
                await lp.click("#mobileMenuBtn")
                rows = await lp.evaluate(SHOW_L, [[t for t, _ in LOGIN_ITEMS] + ["پنل من"], '#mobileDrawer'])
                boxes = await lp.evaluate(BOXES, "#mobileDrawer a[href*='portal.test']")
                wrap = await lp.evaluate("document.getElementById('loginWrap').getClientRects().length")
                side = await lp.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
                res[w] = (rows, boxes, wrap, side)
                await c.close()
            want = [(t, PORTAL + h + LANG_Q) for t, h in LOGIN_ITEMS]
            ok_ = all([tuple(r) for r in rows] == want and len(boxes) == 3 and all(h >= 44 for _, _, h in boxes) and wrap == 0 and side <= 0
                      for rows, boxes, wrap, side in res.values())
            return ok_, f"{res}"
        await l_check("L-02  گوشی ۳۹۰px: منوی ☰ سه ردیف دارد با پیوند درست، هر ردیف ≥ ۴۴px، دکمهٔ هدر دسکتاپ دیده نمی‌شود؛ بدون اسکرول افقی در ۳۹۰ و ۳۲۰", l02)

        async def l03():
            out = {}
            PANEL = [("پنل من", PORTAL + "/customer" + LANG_Q)]
            JOIN = [("همکاری با ما", PORTAL + "/signup" + LANG_Q)]
            async def sign_out(page):
                await page.evaluate("openRemoteModal()")
                await page.click("#remoteCustomerLine button")
                await page.wait_for_timeout(500)
                await page.keyboard.press("Escape")
            # desktop: signed in -> «پنل من»; خروج -> «ورود»; sign in through the code popup -> «پنل من» again
            c, lp = await l_ctx(1280, customer={"phone": "09120000001", "name": ""})
            d1 = await lp.evaluate("[document.getElementById('loginBtn').querySelector('.pp-hdr-label').textContent.trim(), document.getElementById('menuPanel').getAttribute('href')]")
            await sign_out(lp)
            d2 = await lp.evaluate("document.getElementById('loginBtn').querySelector('.pp-hdr-label').textContent.trim()")
            await fill_remote(lp, "۰۹۱۲۱۱۱۲۲۳۳")
            await lp.click("#remoteSubmitBtn")
            await wait_js(lp, "(() => { const m = document.getElementById('phoneCodeModal'); return !!m && !m.classList.contains('hidden'); })()")
            await lp.fill("#phoneCodeInput", API["otp"]); await lp.click("#phoneCodeSubmit")
            await wait_js(lp, "document.getElementById('loginBtn').querySelector('.pp-hdr-label').textContent.trim() === 'پنل من'")
            d3 = await lp.evaluate("document.getElementById('loginBtn').querySelector('.pp-hdr-label').textContent.trim()")
            await c.close()
            # phone: signed in -> «پنل من» + «همکاری با ما», no login rows; خروج -> the two login rows return
            c, lp = await l_ctx(390, 844, phone=True, customer={"phone": "09120000001", "name": ""})
            await lp.click("#mobileMenuBtn")
            m1 = [tuple(r) for r in await lp.evaluate(SHOW_L, [LOGIN_TEXTS, '#mobileDrawer'])]
            await lp.click("#mobileMenuBtn")
            await sign_out(lp)
            await lp.click("#mobileMenuBtn")
            m2 = [tuple(r) for r in await lp.evaluate(SHOW_L, [LOGIN_TEXTS, '#mobileDrawer'])]
            await c.close()
            ok_ = (d1 == ["پنل من", PORTAL + "/customer" + LANG_Q] and d2 == "ورود" and d3 == "پنل من"
                   and sorted(m1) == sorted(PANEL + JOIN)
                   and sorted(m2) == sorted([("ورود مشتری", PORTAL + "/customer/signin" + LANG_Q), ("ورود کارشناس", PORTAL + "/signin" + LANG_Q)] + JOIN))
            return ok_, f"desktop signed-in={d1} after-logout={d2} after-code={d3} · phone signed-in={m1} after-logout={m2}"
        await l_check("L-03  مشتری واردشده (بدون نام): دکمهٔ هدر «پنل من» و پیوند منو → /customer؛ منوی گوشی «پنل من» و «همکاری با ما» بدون دو ردیف ورود؛ بعد از «خروج» برمی‌گردد به «ورود»؛ بعد از ورود با پنجرهٔ کد دوباره «پنل من»", l03)

        async def l04():
            seen = {}
            html_text = OFFLINE_HTML.read_text(encoding="utf-8")
            # pv: portalBase in the config — None (unset), "" (same site, meaningless on file://), or a non-http scheme
            for case, width, phone, url, pv in (("file-desktop", 1280, False, None, None), ("file-phone", 390, True, None, None),
                                                ("unknown-host", 1280, False, "http://example.test/", None),
                                                ("file-empty", 1280, False, None, ""), ("bad-scheme", 1280, False, None, "javascript:alert(1)")):
                for cust in (None, {"phone": "09120000001", "name": ""}, {"phone": "09120000001", "name": "ایمان ناظر"}):
                    c, lp = await l_ctx(width, 844, phone=phone, portal=pv, customer=cust)
                    if url:
                        await c.route(url + "**", lambda r: r.fulfill(status=200, content_type="text/html", body=html_text))
                        await lp.goto(url, wait_until="load"); await lp.wait_for_timeout(700)
                    if phone:
                        await lp.click("#mobileMenuBtn")
                    found = await lp.evaluate(SHOW_L, [LOGIN_TEXTS + ["ایمان ناظر", "خروج"], None])
                    # «ورود» as a label only; and no visible link points at a portal path
                    paths = await lp.evaluate("[...document.querySelectorAll('a[href]')].filter(a => a.getClientRects().length > 0 && /\\/(signin|signup|customer)/.test(a.getAttribute('href'))).length")
                    present = await lp.evaluate("['loginWrap', 'loginBtn', 'menuPanel', 'menuSignOut', 'drawerName', 'drawerSignOut', 'drawerJoin', 'footJoin'].every(id => document.getElementById(id))")
                    seen[f"{case}/{cust['name'] if cust else 'out'}"] = (found, paths, present)   # present: the items exist, hidden
                    await c.close()
            return all(not f and not p and pr for f, p, pr in seen.values()), f"{seen}"
        await l_check("L-04  بدون portalBase درست (باز کردن به‌صورت فایل، نشانی ناشناس روی http، portalBase خالی روی فایل، یا نشانی غیر http): عنصرها در صفحه‌اند ولی هیچ «ورود»، «ورود مشتری/کارشناس»، «پنل من» یا «همکاری با ما» دیده نمی‌شود، در دسکتاپ و گوشی، با و بدون ورود مشتری", l04)

        async def l05():
            res = {}
            for scheme in ("light", "dark"):
                c, lp = await l_ctx(1280, scheme=scheme)
                foot = await lp.evaluate(SHOW_L, [["همکاری با ما"], "footer"])
                fb = await lp.evaluate(BOXES, "#footJoin")
                await lp.click("#loginBtn")
                ratios = await lp.evaluate(CONTRAST_L, LOGIN_SELS)
                await c.close()
                c, lp = await l_ctx(390, 844, phone=True, scheme=scheme)
                await lp.click("#mobileMenuBtn")
                ratios += await lp.evaluate(CONTRAST_L, LOGIN_SELS)
                await c.close()
                c, lp = await l_ctx(1280, scheme=scheme, customer={"phone": "09120000001", "name": ""})
                ratios += await lp.evaluate(CONTRAST_L, LOGIN_SELS)
                await c.close()
                c, lp = await l_ctx(390, 844, phone=True, scheme=scheme, customer={"phone": "09120000001", "name": ""})
                await lp.click("#mobileMenuBtn")
                ratios += await lp.evaluate(CONTRAST_L, LOGIN_SELS)
                await c.close()
                res[scheme] = (foot, fb, ratios)
            ok_ = all([tuple(f) for f in foot] == [("همکاری با ما", PORTAL + "/signup" + LANG_Q)] and len(fb) == 1 and fb[0][2] >= 44
                      and len(ratios) >= 14 and all(r >= 4.5 for _, r in ratios) for foot, fb, ratios in res.values())
            return ok_, f"footer={[r[0] for r in res.values()][0]} min={ {k: min(r for _, r in v[2]) for k, v in res.items()} } n={ {k: len(v[2]) for k, v in res.items()} }"
        await l_check("L-05  پایین صفحه «همکاری با ما» → /signup (۴۴px)؛ تضاد همهٔ موارد تازه (هدر، منو، ردیف‌های گوشی، «پنل من»، پایین صفحه) ≥ ۴٫۵:۱ در تم روشن و تیره", l05)

        # ==================== N — signed-in customer's name in the header, «پنل من» / «خروج», hover menus (approved 2026-10-24) ====================
        NAME_N = "ایمان ناظر"
        LONG_N = "محمدحسین‌علی‌اکبر خراسانی‌نژاد تهرانی‌پور"   # 40 characters
        CUST_N = {"phone": "09120000001", "name": NAME_N}
        BTN_LBL = "document.getElementById('loginBtn').querySelector('.pp-hdr-label').textContent.trim()"
        MENU_ITEMS = """() => [...document.querySelectorAll('#loginMenu > *')].filter(e => e.getClientRects().length > 0)
            .map(e => [e.textContent.trim(), e.tagName, e.getAttribute('href')])"""
        N_STATE = """() => { const b = document.getElementById('loginBtn'), m = document.getElementById('loginMenu');
            return { text: b.textContent.trim(), name: b.getAttribute('aria-label'), exp: b.getAttribute('aria-expanded'),
                     shown: m.getClientRects().length > 0, focus: document.activeElement && document.activeElement.id }; }"""

        async def n01():
            c, lp = await l_ctx(1280, customer=CUST_N)
            s0 = await lp.evaluate(N_STATE)
            await lp.hover("#loginBtn"); await lp.wait_for_timeout(100)
            sh = await lp.evaluate(N_STATE); ih = await lp.evaluate(MENU_ITEMS)
            await lp.mouse.move(640, 650); await lp.wait_for_timeout(100)
            still = (await lp.evaluate(N_STATE))["shown"]            # the close waits a moment
            await lp.wait_for_timeout(600)
            gone = (await lp.evaluate(N_STATE))["shown"]
            await lp.hover("#loginBtn"); await lp.hover("#menuPanel")   # moving onto the menu keeps it open
            await lp.wait_for_timeout(500)
            kept = (await lp.evaluate(N_STATE))["shown"]
            await lp.click("#loginBtn")                                # a click after hovering keeps it open, not toggles it shut
            sc = await lp.evaluate(N_STATE); ic = await lp.evaluate(MENU_ITEMS)
            await lp.keyboard.press("Escape")
            se = await lp.evaluate(N_STATE)
            await lp.keyboard.press("Enter")
            sk = await lp.evaluate(N_STATE)
            await lp.keyboard.press("Escape")
            await lp.mouse.move(640, 650)
            boxes = []
            await lp.hover("#loginBtn")
            boxes = await lp.evaluate(BOXES, "#loginMenu > *")
            await lp.click("#menuSignOut")
            await wait_js(lp, BTN_LBL + " === 'ورود'")
            so = await lp.evaluate(N_STATE)
            want = [("پنل من", "A", PORTAL + "/customer" + LANG_Q), ("خروج", "BUTTON", None)]
            ok_ = (s0["text"] == NAME_N and s0["name"] == NAME_N and not s0["shown"] and s0["exp"] == "false"
                   and sh["shown"] and sh["exp"] == "true" and [tuple(i) for i in ih] == want
                   and still and not gone and kept
                   and sc["shown"] and [tuple(i) for i in ic] == want
                   and not se["shown"] and se["exp"] == "false" and se["focus"] == "loginBtn"
                   and sk["shown"] and sk["exp"] == "true"
                   and len(boxes) == 2 and all(h >= 44 for _, _, h in boxes)
                   and not so["shown"] and so["text"] == "ورود" and so["focus"] == "loginBtn" and API["customer"] is None)
            return ok_, f"s0={s0} hover={sh['shown']}/{ih} still={still} gone={gone} kept={kept} click={sc['shown']}/{ic} esc={se} kb={sk['shown']} boxes={boxes} out={so}"
        await l_check("N-01  ۱۲۸۰px مشتری واردشده: دکمهٔ هدر نام اوست؛ با ماوس‌رفتن (هاور) و کلیک منو فقط «پنل من» (→ /customer) و «خروج» دارد و هیچ گزینهٔ ورود ندارد؛ بعد از رفتن ماوس با کمی تأخیر می‌بندد و روی منو نمی‌بندد؛ Esc می‌بندد و فوکوس به دکمه برمی‌گردد؛ «خروج» به «ورود» برمی‌گرداند", n01)

        async def n02():
            res = {}
            for tag, nm in (("phone", "09120000001"), ("empty", ""), ("spaces", "   ")):
                c, lp = await l_ctx(1280, customer={"phone": "09120000001", "name": nm})
                await lp.hover("#loginBtn")
                res[tag] = (await lp.evaluate(N_STATE), await lp.evaluate(MENU_ITEMS))
                await c.close()
            want = [("پنل من", "A", PORTAL + "/customer" + LANG_Q), ("خروج", "BUTTON", None)]
            ok_ = all(s["text"] == "پنل من" and s["name"] == "پنل من" and s["shown"] and [tuple(i) for i in it] == want for s, it in res.values())
            return ok_, f"{ {k: (v[0]['text'], v[0]['name']) for k, v in res.items()} }"
        await l_check("N-02  نام خالی یا برابر شمارهٔ مشتری (نام موقت سرور): برچسب و نام دکمه «پنل من» است و منو همان دو گزینه", n02)

        async def n03():
            c, lp = await l_ctx(1280, customer=CUST_N)
            await lp.click("#loginBtn"); await lp.click("#menuSignOut")
            await wait_js(lp, BTN_LBL + " === 'ورود'")
            await lp.mouse.move(640, 650); await lp.wait_for_timeout(500)
            out1 = await lp.evaluate(N_STATE)
            await lp.click("#loginBtn")
            items_out = [(t, h) for t, _, h in await lp.evaluate(MENU_ITEMS)]
            await lp.keyboard.press("Escape")
            API["signin_name"] = "سارا احمدی"
            await fill_remote(lp, "۰۹۱۲۱۱۱۲۲۳۳")
            await lp.click("#remoteSubmitBtn")
            await wait_js(lp, "(() => { const m = document.getElementById('phoneCodeModal'); return !!m && !m.classList.contains('hidden'); })()")
            await lp.fill("#phoneCodeInput", API["otp"]); await lp.click("#phoneCodeSubmit")
            await wait_js(lp, BTN_LBL + " === 'سارا احمدی'")
            API["signin_name"] = ""
            await lp.wait_for_timeout(500); await lp.keyboard.press("Escape"); await lp.wait_for_timeout(300)   # the form window stays open under the popup
            await lp.mouse.move(640, 650); await lp.wait_for_timeout(300)
            s_in = await lp.evaluate(N_STATE)
            await lp.click("#loginBtn")
            items_in = [(t, h) for t, _, h in await lp.evaluate(MENU_ITEMS)]
            await lp.click("#menuSignOut")
            await wait_js(lp, BTN_LBL + " === 'ورود'")
            await lp.mouse.move(640, 650); await lp.wait_for_timeout(300)
            s_back = await lp.evaluate(N_STATE)
            await lp.click("#loginBtn")
            items_back = [(t, h) for t, _, h in await lp.evaluate(MENU_ITEMS)]
            await c.close()
            want_out = [(t, PORTAL + h + LANG_Q) for t, h in LOGIN_ITEMS]
            ok_ = (out1["text"] == "ورود" and out1["name"] == "ورود" and items_out == want_out
                   and s_in["text"] == "سارا احمدی" and s_in["name"] == "سارا احمدی"
                   and items_in == [("پنل من", PORTAL + "/customer" + LANG_Q), ("خروج", None)]
                   and s_back["text"] == "ورود" and items_back == want_out and API["customer"] is None)
            return ok_, f"signed-out={out1['text']}/{items_out} code-sign-in={s_in['text']}/{items_in} after-logout={s_back['text']}/{items_back}"
        await l_check("N-03  خروج و ورود با پنجرهٔ کد: برچسب نام ← «ورود» ← نام تازه ← «ورود»، و گزینه‌های منو هر بار عوض می‌شود", n03)

        async def n04():
            res, bad = {}, []
            for w, nm in ((390, NAME_N), (320, LONG_N)):
                c, lp = await l_ctx(w, 844, phone=True, customer={"phone": "09120000001", "name": nm})
                await lp.click("#mobileMenuBtn")
                order = await lp.evaluate("""() => [...document.querySelectorAll('#drawerName, #drawerLoginCustomer, #drawerLoginTech, #drawerPanel, #drawerSignOut, #drawerJoin')].filter(e => e.getClientRects().length > 0).map(e => e.id)""")
                nameEl = await lp.evaluate("""() => { const e = document.getElementById('drawerName'); const r = e.getBoundingClientRect();
                    return [e.textContent, e.tagName, !!e.closest('a, button'), Math.round(r.right), innerWidth]; }""")
                rows = [tuple(r) for r in await lp.evaluate(SHOW_L, [["پنل من", "خروج", "همکاری با ما", "ورود مشتری", "ورود کارشناس"], '#mobileDrawer'])]
                boxes = await lp.evaluate(BOXES, "#drawerPanel, #drawerSignOut, #drawerJoin")
                side = await lp.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
                dr = await lp.evaluate("(() => { const d = document.getElementById('mobileDrawer'); return d.scrollWidth - d.clientWidth; })()")
                res[w] = (order, nameEl, rows, boxes, side, dr)
                if w == 390:
                    await lp.click("#drawerSignOut")
                    await wait_js(lp, "document.getElementById('drawerLoginCustomer').getClientRects().length === 0 && !document.getElementById('drawerName').getClientRects().length && " + BTN_LBL + " === 'ورود'")
                    await lp.click("#mobileMenuBtn")
                    after = [t for t, _ in await lp.evaluate(SHOW_L, [["پنل من", "خروج", "همکاری با ما", "ورود مشتری", "ورود کارشناس"], '#mobileDrawer'])]
                    res["after"] = after
                await c.close()
            ok_ = all(res[w][0] == ["drawerName", "drawerPanel", "drawerSignOut", "drawerJoin"] and res[w][1][0] == nm and res[w][1][1] == "DIV" and not res[w][1][2]
                      and res[w][1][3] <= res[w][1][4] and sorted(res[w][2]) == sorted([("پنل من", PORTAL + "/customer" + LANG_Q), ("خروج", None), ("همکاری با ما", PORTAL + "/signup" + LANG_Q)])
                      and len(res[w][3]) == 3 and all(h >= 44 for _, _, h in res[w][3]) and res[w][4] <= 0 and res[w][5] <= 0
                      for w, nm in ((390, NAME_N), (320, LONG_N))) and sorted(res["after"]) == sorted(["ورود مشتری", "ورود کارشناس", "همکاری با ما"])
            # desktop header: a long name is cut with an ellipsis and never widens the bar; icon-only widths get the name as the accessible name
            c, lp = await l_ctx(1280, customer={"phone": "09120000001", "name": LONG_N})
            fit = []
            for w in (901, 1000, 1100, 1101, 1180, 1181, 1280, 1440, 1920):
                await lp.set_viewport_size({"width": w, "height": 880}); await lp.wait_for_timeout(100)
                r = await lp.evaluate("""() => { const bar = document.querySelector('#mainHeader .pp-hdr-bar'), b = document.getElementById('loginBtn'), l = b.querySelector('.pp-hdr-label');
                    const kids = [...bar.children].filter(e => e.getClientRects().length > 0), br = b.getBoundingClientRect();
                    return { over: bar.scrollWidth - bar.clientWidth, doc: document.documentElement.scrollWidth - innerWidth,
                             clipped: kids.filter(e => { const r = e.getBoundingClientRect(); return r.left < -1 || r.right > innerWidth + 1; }).length,
                             w: Math.round(br.width), h: Math.round(br.height), name: b.getAttribute('aria-label'), shown: l.getClientRects().length > 0,
                             cut: l.scrollWidth > l.clientWidth, ell: getComputedStyle(l).textOverflow }; }""")
                if (r["over"] > 1 or r["doc"] > 1 or r["clipped"] or r["w"] < 44 or r["h"] < 44 or r["name"] != LONG_N
                        or (w > 1100 and not (r["shown"] and r["cut"] and r["ell"] == "ellipsis")) or (w <= 1100 and r["shown"])):
                    fit.append(f"{w}: {r}")
            await c.close()
            return ok_ and not fit, f"phone={res} fit={fit}"
        await l_check("N-04  گوشی ۳۹۰ و ۳۲۰px: بالای ردیف‌های ورود نام (متن ساده، نه پیوند) و بعد «پنل من»، «خروج»، «همکاری با ما» (≥ ۴۴px، بدون اسکرول افقی)، «خروج» ردیف‌های ورود را برمی‌گرداند؛ نام ۴۰نویسه‌ای در ۹۰۱، ۱۰۰۰، ۱۲۸۰، ۱۹۲۰px (و مرزها) نوار هدر را نمی‌شکند و با سه‌نقطه بریده می‌شود؛ زیر ۱۱۰۱px نام دکمه همان نام مشتری و ۴۴px است", n04)

        async def n05():
            res = {}
            for scheme in ("light", "dark"):
                c, lp = await l_ctx(1280, scheme=scheme, customer={"phone": "09120000001", "name": "<b>x</b>"})
                lbl = await lp.evaluate(N_STATE)
                await lp.hover("#loginBtn")
                ratios = await lp.evaluate(CONTRAST_L, ["#loginBtn", "#loginMenu a", "#loginMenu button"])
                html_ = await lp.evaluate("document.querySelectorAll('#loginBtn b, #loginMenu b, #drawerName b').length")
                await c.close()
                c, lp = await l_ctx(390, 844, phone=True, scheme=scheme, customer={"phone": "09120000001", "name": "<b>x</b>"})
                await lp.click("#mobileMenuBtn")
                ratios += await lp.evaluate(CONTRAST_L, ["#drawerName", "#drawerPanel", "#drawerSignOut", "#drawerJoin"])
                dn = await lp.evaluate("[document.getElementById('drawerName').textContent, document.querySelectorAll('#drawerName b').length]")
                await c.close()
                c, lp = await l_ctx(1280, scheme=scheme)
                await lp.hover("#loginBtn")
                hv = [(t, h) for t, _, h in await lp.evaluate(MENU_ITEMS)]
                await lp.mouse.move(640, 650); await lp.wait_for_timeout(600)
                hv_gone = not (await lp.evaluate(N_STATE))["shown"]
                await c.close()
                res[scheme] = (lbl["text"], html_, dn, ratios, hv, hv_gone)
            want = [(t, PORTAL + h + LANG_Q) for t, h in LOGIN_ITEMS]
            ok_ = all(r[0] == "<b>x</b>" and r[1] == 0 and r[2] == ["<b>x</b>", 0] and len(r[3]) >= 6 and all(x >= 4.5 for _, x in r[3])
                      and r[4] == want and r[5] for r in res.values())
            return ok_, f"{ {k: (v[0], v[1], v[2], min(x for _, x in v[3]), len(v[3]), v[5]) for k, v in res.items()} }"
        await l_check("N-05  نامی با نویسه‌های HTML (‎<b>x</b>‎) فقط متن می‌شود (هدر و منوی گوشی)؛ تضاد نام و گزینه‌های تازه ≥ ۴٫۵:۱ در تم روشن و تیره؛ منوی «ورود» مهمان هم با ماوس‌رفتن باز و بعد با تأخیر بسته می‌شود", n05)
        API.update(customer={"phone": "09121234567", "name": ""}, mode="ok", otp_mode="ok", verify_mode="ok", signin_name="")

        # ---------- cleanup follow-ups: calendar month buttons 44 px; speed numbers never flash their final value ----------
        async def f_cal():
            res = {}
            for w in (390, 320, 1280):
                c = await b.new_context(viewport={"width": w, "height": 844}, reduced_motion="reduce", is_mobile=w < 700, has_touch=w < 700)
                p2 = await c.new_page(); await p2.goto(FILE, wait_until="load"); await p2.wait_for_timeout(500)
                res[w] = await p2.evaluate("""() => { openBookingModal(); goToBookingStep(2);
                    const s = ['calPrevMonthBtn', 'calNextMonthBtn'].map(id => document.getElementById(id).getBoundingClientRect());
                    const card = document.querySelector('#bookingModal [role="document"], #bookingModal .rounded-3xl, #bookingModal');
                    return { sizes: s.map(r => [Math.round(r.width), Math.round(r.height)]), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }; }""")
                await c.close()
            ok_ = all(all(a >= 44 and h >= 44 for a, h in v["sizes"]) and v["overflow"] <= 0 for v in res.values())
            return ok_, f"{res}"
        await l_check("W1C-F  دکمه‌های ماه قبل/بعد تقویم رزرو ≥ ۴۴px در ۳۲۰، ۳۹۰ و ۱۲۸۰ و بدون اسکرول افقی", f_cal)

        async def f_count():
            seen = {}
            for motion in ("no-preference", "reduce"):
                c = await b.new_context(viewport={"width": 1280, "height": 800}, reduced_motion=motion)
                p2 = await c.new_page(); await p2.goto(FILE, wait_until="load"); await p2.wait_for_timeout(400)
                before = await p2.evaluate("() => document.getElementById('simScoreVal').textContent.trim()")
                frames = await p2.evaluate("""() => new Promise(done => {
                    const el = document.getElementById('simScoreVal'), out = [], t0 = performance.now();
                    document.getElementById('bottleneck').scrollIntoView({ block: 'center' });
                    const tick = () => { const r = el.getBoundingClientRect();
                        if (r.top < innerHeight && r.bottom > 0) out.push(el.textContent.trim());
                        if (performance.now() - t0 < 1600) requestAnimationFrame(tick); else done(out); };
                    requestAnimationFrame(tick); })""")
                seen[motion] = (before, frames[0] if frames else None, frames[-1] if frames else None)
                await c.close()
            anim, still = seen["no-preference"], seen["reduce"]
            ok_ = anim[2] == "۳۰٪" and still[0] == "۳۰٪" and still[2] == "۳۰٪"
            return ok_, f"{seen}"
        await l_check("W1C-F  امتیاز گلوگاه به ۳۰٪ می‌نشیند؛ با «کاهش حرکت» از اول همان ۳۰٪ است (عدد «زمان بوت» در فاز ۵ حذف شد)", f_count)

        # ==================== AI1 — visitor picks the AI service and brings their own key (approved 2026-10-24) ====================
        UNREACH = "سرویس هوش مصنوعی در دسترس نیست؛ فعلاً راهنمای داخلی جواب می‌دهد."
        NO_IMAGE = "این مدل عکس را نمی‌خواند؛ راهنمای داخلی جواب داد."
        ST_DOWN, ST_BAD = "سرویس در دسترس نیست", "کلید پذیرفته نشد"
        ST_ON = lambda name: f"کلید فعال است: {name} (تا بستن صفحه)"
        AI_HOSTS = r"^https:\/\/(api\.openai\.com|api\.anthropic\.com|openrouter\.ai|generativelanguage\.googleapis\.com|ai\.example\.test)\/"
        # every AI call is answered in the page; __ai.reply decides the answer, R() builds a fetch-like response (a string body is not JSON)
        AI_FAKE = """() => { window.__ai = { calls: [], reply: null }; const real = window.fetch;
            window.R = (status, body) => ({ ok: status < 400, status,
                json: async () => { if (typeof body === 'string') throw new SyntaxError('not json'); return body; } });
            window.fetch = (url, opt) => { const u = String(url);
              if (!new RegExp(%s).test(u)) return real(url, opt);
              let body = null; try { body = JSON.parse(opt.body); } catch (_) {}
              __ai.calls.push({ url: u, headers: Object.fromEntries(new Headers(opt.headers || {})), body, raw: String(opt.body) });
              return __ai.reply(u, opt); };
            window.__toasts = []; const t = window.showToast; window.showToast = m => { __toasts.push(m); t(m); };
            window.__set = (provider, key, model, base) => { openAiSettingsModal(true);
              document.getElementById('aiProviderSelect-trigger').click();
              document.querySelector(`.aiProviderSelect-opt[data-value="${provider}"]`).click();
              if (base !== undefined) document.getElementById('aiBaseUrlInput').value = base;
              if (model !== undefined) document.getElementById('aiModelInput').value = model;
              document.getElementById('userCustomApiKeyInput').value = key; saveCustomApiKey(); };
            window.__status = () => { openAiSettingsModal(true); const s = document.getElementById('apiKeyStatusText').textContent.trim(); closeAiSettingsModal(); return s; };
            window.__ok = text => (u => u.includes('anthropic') ? R(200, { content: [{ type: 'text', text }] }) : R(200, { choices: [{ message: { content: text } }] })); }""" % repr(AI_HOSTS)

        async def ai_page():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate(AI_FAKE)
            return c, pw

        async def ai01():
            c, pw = await ai_page()
            r = await pw.evaluate("""() => { openAiSettingsModal(true); const out = {}, opts = [...document.querySelectorAll('.aiProviderSelect-opt')];
                out.options = opts.map(o => [o.dataset.value, o.querySelector('span').textContent.trim()]); out.first = document.getElementById('aiProviderSelect').value; out.saveOff = document.getElementById('aiSaveBtn').disabled;
                out.native = document.querySelectorAll('#aiSettingsModal select').length;
                for (const o of opts) { document.getElementById('aiProviderSelect-trigger').click(); o.click();
                  out[o.dataset.value] = { model: document.getElementById('aiModelInput').value, baseShown: !document.getElementById('aiBaseUrlRow').classList.contains('hidden'),
                    label: document.getElementById('aiProviderSelect-label').textContent.trim(), menuClosed: document.getElementById('aiProviderSelect-menu').classList.contains('hidden') }; }
                const m = document.getElementById('aiSettingsModal'); out.text = m.textContent.replace(/\\s+/g, ' ');
                out.placeholder = document.getElementById('userCustomApiKeyInput').placeholder;
                out.fonts = ['aiBaseUrlInput', 'aiModelInput', 'userCustomApiKeyInput'].map(i => getComputedStyle(document.getElementById(i)).fontFamily.split(',')[0].trim());
                out.labels = ['aiProviderSelect-trigger', 'aiModelInput', 'aiBaseUrlInput', 'userCustomApiKeyInput'].map(id => !!document.querySelector(`label[for="${id}"]`));
                closeAiSettingsModal(); return out; }""")
            await c.close()
            intro = ("اگر از یک سرویس هوش مصنوعی کلید داری، سرویس را انتخاب کن و کلیدت را وارد کن تا سؤال‌ها و عکس‌هایت کامل‌تر بررسی شوند. "
                     "در این حالت متن و عکست برای همان سرویس فرستاده می‌شود")
            ok_ = (r["options"] == [["openai", "OpenAI"], ["anthropic", "Claude (Anthropic)"], ["openrouter", "OpenRouter"],
                                    ["gemini", "Gemini (گوگل)"], ["custom", "سرویس دیگر (سازگار با OpenAI)"]]
                   and r["first"] == "" and r["saveOff"] is True and r["native"] == 0
                   and all(r[v]["label"] == t and r[v]["menuClosed"] for v, t in r["options"])
                   and {v: (r[v]["model"], r[v]["baseShown"]) for v, _ in r["options"]} == {
                       "openai": ("gpt-6-luna", False), "anthropic": ("claude-haiku-5-5", False), "openrouter": ("~openai/gpt-sol-latest", False),
                       "gemini": ("gemini-3.8-flash", False), "custom": ("", True)}
                   and intro in r["text"] and "OpenAI، Claude و Gemini از ایران معمولاً فقط با فیلترشکن جواب می‌دهند." in r["text"]
                   and "بدون کلید، راهنمای خود سایت جواب می‌دهد." in r["text"] and "Gemini API" not in r["text"] and "گوگل فرستاده" not in r["text"]
                   and "AIza" not in r["placeholder"] and all(r["labels"]) and "Vazirmatn" not in str(r["fonts"]))
            return ok_, f"{r}"
        await b_check("AI1-01  تنظیمات هوش مصنوعی: پنج سرویس (OpenAI اول)، مدل پیش‌فرض هر سرویس از مستندات رسمی، نشانی فقط برای «سرویس دیگر»، متن تازه و نکتهٔ فیلترشکن، بدون «Gemini API»", ai01)

        async def ai02():
            c, pw = await ai_page()
            r = await pw.evaluate("""async () => { const out = {};
                for (const [p, model, base] of [['openai'], ['anthropic'], ['openrouter'], ['gemini'], ['custom', 'm-1', 'https://ai.example.test/v1/']]) {
                  __ai.calls.length = 0; __ai.reply = __ok('LIVE-' + p); __set(p, 'KEY-' + p, model, base);
                  document.getElementById('aiProblemInput').value = 'لپ‌تاپم داغ می‌کند'; await runAiTextDiagnosis();
                  const k = __ai.calls[0] || {};
                  out[p] = { n: __ai.calls.length, url: k.url, h: k.headers, model: k.body && k.body.model, system: k.body && k.body.system,
                    msgs: k.body && k.body.messages, maxTokens: k.body && k.body.max_tokens, keyLeak: (k.url + k.raw).includes('KEY-' + p),
                    shown: document.getElementById('diagReportDesc').innerText.includes('LIVE-' + p), status: __status() }; }
                return out; }""")
            await c.close()
            bad = []
            for p, url, model in (("openai", "https://api.openai.com/v1/chat/completions", "gpt-6-luna"),
                                  ("openrouter", "https://openrouter.ai/api/v1/chat/completions", "~openai/gpt-sol-latest"),
                                  ("gemini", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "gemini-3.8-flash"),
                                  ("custom", "https://ai.example.test/v1/chat/completions", "m-1")):
                x = r[p]
                good = (x["n"] == 1 and x["url"] == url and x["h"].get("authorization") == f"Bearer KEY-{p}" and "x-api-key" not in x["h"]
                        and x["model"] == model and x["msgs"][0]["role"] == "system" and len(x["msgs"][0]["content"]) > 50
                        and x["msgs"][1] == {"role": "user", "content": "لپ‌تاپم داغ می‌کند"} and len(x["msgs"]) == 2
                        and not x["keyLeak"] and x["shown"])
                if not good:
                    bad.append(p)
            a = r["anthropic"]
            if not (a["n"] == 1 and a["url"] == "https://api.anthropic.com/v1/messages" and a["h"].get("x-api-key") == "KEY-anthropic"
                    and a["h"].get("anthropic-version") == "2023-06-01" and a["h"].get("anthropic-dangerous-direct-browser-access") == "true"
                    and "authorization" not in a["h"] and a["model"] == "claude-haiku-5-5" and isinstance(a["system"], str) and len(a["system"]) > 50
                    and a["msgs"] == [{"role": "user", "content": "لپ‌تاپم داغ می‌کند"}] and isinstance(a["maxTokens"], int) and a["maxTokens"] > 0
                    and not a["keyLeak"] and a["shown"]):
                bad.append("anthropic")
            names = {"openai": "OpenAI", "anthropic": "Claude", "openrouter": "OpenRouter", "gemini": "Gemini", "custom": "سرویس دیگر"}
            bad += [f"status:{p}" for p in names if r[p]["status"] != ST_ON(names[p])]
            return not bad, f"bad={bad} {r if bad else ''}"
        await b_check("AI1-02  هر سرویس به نشانی خودش و با قالب درست می‌رود (OpenAI/OpenRouter/Gemini/سرویس دیگر: chat/completions با Bearer؛ Claude: /v1/messages با x-api-key و سرآیند مرورگر)؛ کلید نه در نشانی است نه در بدنه؛ پاسخ نشان داده می‌شود", ai02)

        async def ai03():
            c, pw = await ai_page()
            r = await pw.evaluate("""async png => { const out = {};
                for (const p of ['openai', 'anthropic']) { __ai.calls.length = 0; __ai.reply = __ok('IMG-' + p); __set(p, 'K');
                  selectedVisionBase64 = png; selectedVisionMimeType = 'image/png'; document.getElementById('aiVisionNotes').value = 'یادداشت';
                  await runAiVisionDiagnosis(); out[p] = __ai.calls[0] && __ai.calls[0].body.messages; }
                __ai.calls.length = 0; let n = 0; __ai.reply = u => R(200, { content: [{ type: 'text', text: 'REPLY-' + (++n) }] });
                for (const q of ['سؤال اول', 'سؤال دوم']) { document.getElementById('aiChatDrawerInput').value = q; await handleAiChatSubmit(null); }
                out.drawer = __ai.calls[1] && __ai.calls[1].body.messages; return out; }""", PNG1)
            await c.close()
            o, a, d = r["openai"], r["anthropic"], r["drawer"]
            o_ok = (o and o[0]["role"] == "system" and o[1]["role"] == "user" and isinstance(o[1]["content"], list)
                    and any(p.get("type") == "image_url" and p["image_url"]["url"] == "data:image/png;base64," + PNG1 for p in o[1]["content"])
                    and any(p.get("type") == "text" and "یادداشت" in p["text"] for p in o[1]["content"]))
            a_ok = (a and a[0]["role"] == "user" and isinstance(a[0]["content"], list)
                    and any(p.get("type") == "image" and p["source"] == {"type": "base64", "media_type": "image/png", "data": PNG1} for p in a[0]["content"])
                    and any(p.get("type") == "text" and "یادداشت" in p["text"] for p in a[0]["content"]))
            d_ok = d is not None and [m["role"] for m in d] == ["user", "assistant", "user"] and d[1]["content"] == "REPLY-1" and d[2]["content"] == "سؤال دوم"
            return bool(o_ok and a_ok and d_ok), f"openai={o_ok} anthropic={a_ok} drawer={d_ok} {r if not (o_ok and a_ok and d_ok) else ''}"
        await b_check("AI1-03  عکس در قالب هر سرویس فرستاده می‌شود (OpenAI: image_url با data:؛ Claude: image/base64)؛ گفتگوی کشو نقش‌های user/assistant را به‌ترتیب می‌فرستد", ai03)

        async def ai04():
            c, pw = await ai_page()
            r = await pw.evaluate("""() => { const out = {}; const open = () => !document.getElementById('aiSettingsModal').classList.contains('hidden');
                for (const [k, base, model] of [['http', 'http://ai.example.test/v1', 'm-1'], ['junk', 'https:// bad url', 'm-1'], ['nomodel', 'https://ai.example.test/v1', '']]) {
                  __toasts.length = 0; __set('custom', 'SECRET-' + k, model, base);
                  out[k] = { toasts: __toasts.slice(), key: getEffectiveApiKey(), open: open() }; closeAiSettingsModal(); }
                return out; }""")
            await c.close()
            HTTPS, MODEL = "نشانی سرویس باید با https:// شروع شود.", "نام مدل را بنویس."
            ok_ = (r["http"] == {"toasts": [HTTPS], "key": "", "open": True} and r["junk"] == {"toasts": [HTTPS], "key": "", "open": True}
                   and r["nomodel"] == {"toasts": [MODEL], "key": "", "open": True})
            return ok_, f"{r}"
        await b_check("AI1-04  «سرویس دیگر» فقط نشانی https معتبر و نام مدل را می‌پذیرد؛ در غیر این صورت پیام می‌دهد، کلید فعال نمی‌شود و پنجره باز می‌ماند", ai04)

        async def ai05():
            c, pw = await ai_page()
            r = await pw.evaluate("""async () => { const out = {};
                const run = async (k, reply) => { __set('openai', 'K'); __ai.calls.length = 0; __toasts.length = 0; __ai.reply = reply;
                  document.getElementById('aiProblemInput').value = 'لپ‌تاپم داغ می‌کند'; await runAiTextDiagnosis();
                  out[k] = { n: __ai.calls.length, toasts: __toasts.filter(t => !t.startsWith('کلید ذخیره شد')), status: __status() }; };
                await run('net', () => Promise.reject(new TypeError('Failed to fetch')));
                await run('filter403', () => R(403, '<html>blocked</html>'));
                await run('region403', () => R(403, { error: { code: 'unsupported_country_region_territory', message: 'Country, region, or territory not supported' } }));
                await run('loc400', () => R(400, { error: { code: 400, message: 'User location is not supported for the API use.', status: 'FAILED_PRECONDITION' } }));
                await run('key401', () => R(401, { error: { message: 'Incorrect API key provided' } }));
                let n = 0; await run('busy', () => ++n === 1 ? R(429, { error: { message: 'rate limit' } }) : __ok('LIVE')('x'));
                __set('openai', 'K'); __ai.reply = () => Promise.reject(new TypeError('Failed to fetch'));
                document.getElementById('aiProblemInput').value = 'x'; await runAiTextDiagnosis(); const down = __status();
                __ai.calls.length = 0; await runAiTextDiagnosis(); out.remembered = __ai.calls.length;   // drawer B: the failure is remembered, no new request
                aiRetryLive(); __ai.reply = __ok('BACK'); await runAiTextDiagnosis(); out.recover = [down, __status()];
                return out; }""")
            await c.close()
            ON = ST_ON("OpenAI"); DONE = "نتیجهٔ بررسی آماده شد ✓"
            exp = {"net": {"n": 1, "toasts": [UNREACH], "status": ST_DOWN}, "filter403": {"n": 1, "toasts": [UNREACH], "status": ST_DOWN},
                   "region403": {"n": 1, "toasts": [UNREACH], "status": ST_DOWN}, "loc400": {"n": 1, "toasts": [UNREACH], "status": ST_DOWN},
                   "key401": {"n": 1, "toasts": [KEY_TOAST], "status": ST_BAD}, "busy": {"n": 2, "toasts": [DONE], "status": ON}}
            bad = {k: r[k] for k in exp if r[k] != exp[k]}
            ok_ = not bad and r["recover"] == [ST_DOWN, ON] and r["remembered"] == 0
            return ok_, f"bad={bad} recover={r['recover']} remembered={r['remembered']}"
        await b_check("AI1-05  خطاها درست نام می‌گیرند: قطع شبکه، ۴۰۳ صفحهٔ فیلتر (غیر JSON)، ۴۰۳ کشور/منطقه و ۴۰۰ موقعیت مکانی = «در دسترس نیست»؛ فقط ۴۰۱ خود سرویس = «کلید پذیرفته نشد»؛ ۴۲۹ یک بار دوباره امتحان می‌شود؛ بعد از پاسخ موفق وضعیت دوباره فعال است", ai05)

        async def ai06():
            c, pw = await ai_page()
            r = await pw.evaluate("""async () => { __set('openai', 'K');
                __ai.reply = (u, opt) => new Promise((res, rej) => { if (opt.signal) opt.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))); });
                document.getElementById('aiProblemInput').value = 'لپ‌تاپم داغ می‌کند'; document.getElementById('aiChatDrawerInput').value = 'سیستمم کند است';
                __toasts.length = 0; const t0 = performance.now(); let tMain = 0, tDrawer = 0;
                await Promise.all([runAiTextDiagnosis().then(() => tMain = performance.now() - t0), handleAiChatSubmit(null).then(() => tDrawer = performance.now() - t0)]);
                const last = document.getElementById('aiChatHistoryContainer').lastElementChild.textContent;
                return { tMain: Math.round(tMain), tDrawer: Math.round(tDrawer), calls: __ai.calls.length, toasts: __toasts,
                         enabled: !document.getElementById('aiAnalyzeBtn').disabled, drawerStuck: last.includes('در حال بررسی و تدوین پاسخ'), status: __status() }; }""")
            await c.close()
            ok_ = (19500 <= r["tMain"] <= 21500 and 19500 <= r["tDrawer"] <= 21500 and r["calls"] == 2 and r["enabled"] and not r["drawerStuck"]
                   and UNREACH in r["toasts"] and r["status"] == ST_DOWN)
            return ok_, f"{r}"
        await b_check("AI1-06  اتصالی که گیر می‌کند (مثل ایران بدون فیلترشکن) بعد از ۲۰ ثانیه رها می‌شود و دوباره امتحان نمی‌شود؛ ابزار اصلی و کشو با راهنمای داخلی جواب می‌دهند", ai06)

        async def ai07():
            c, pw = await ai_page()
            r = await pw.evaluate("""async png => { const out = {};
                __ai.reply = __ok('X'); document.getElementById('aiProblemInput').value = 'لپ‌تاپم داغ می‌کند'; await runAiTextDiagnosis();
                document.getElementById('aiChatDrawerInput').value = 'سلام'; await handleAiChatSubmit(null); out.noKeyCalls = __ai.calls.length;
                __set('anthropic', 'AI1-SECRET'); __toasts.length = 0;
                __ai.reply = () => R(400, { type: 'error', error: { type: 'invalid_request_error', message: 'This model does not support image input.' } });
                selectedVisionBase64 = png; selectedVisionMimeType = 'image/png'; await runAiVisionDiagnosis();
                out.toasts = __toasts.slice(); out.status = __status();
                const dump = s => [...Array(s.length).keys()].map(i => s.key(i) + '=' + s.getItem(s.key(i))).join('|');
                out.stored = (dump(localStorage) + dump(sessionStorage)).includes('AI1-SECRET');
                out.winKey = Object.keys(window).filter(k => { try { return String(window[k]).includes('AI1-SECRET'); } catch (_) { return false; } });
                clearCustomApiKey(); out.cleared = getEffectiveApiKey(); return out; }""", PNG1)
            await c.close()
            ok_ = (r["noKeyCalls"] == 0 and NO_IMAGE in r["toasts"] and KEY_TOAST not in r["toasts"] and UNREACH not in r["toasts"]
                   and r["status"] == ST_ON("Claude") and not r["stored"] and r["winKey"] == [] and r["cleared"] == "")
            return ok_, f"{r}"
        await b_check("AI1-07  بدون کلید هیچ درخواستی به سرویس‌ها نمی‌رود؛ مدلی که عکس نمی‌خواند پیام «این مدل عکس را نمی‌خواند…» می‌دهد و کلید را ردشده نشان نمی‌دهد؛ کلید در حافظهٔ مرورگر و روی window نیست و پاک‌کردن کار می‌کند", ai07)

        # ==================== AI2 — one built-in guide for the troubleshooter and the drawer (approved 2026-10-25) ====================
        LOCAL_LABEL, LOCAL_LABEL_EN = "راهنمای داخلی سایت (بدون هوش مصنوعی)", "Site guide (no AI)"
        MAIN_ASK = """async q => { document.getElementById('aiProblemInput').value = q; await runAiTextDiagnosis();
            const d = document.getElementById('diagReportDesc');
            return { text: d.innerText, dir: d.getAttribute('dir'), badge: document.getElementById('aiGeneratedBadge').textContent.replace(/\\s+/g, ' ').trim() }; }"""
        DRAWER_ASK = """async q => { document.getElementById('aiChatDrawerInput').value = q; await handleAiChatSubmit(null);
            const H = document.getElementById('aiChatHistoryContainer'), last = H.lastElementChild;
            return { text: last.innerText, dir: last.getAttribute('dir'), user: H.children[H.children.length - 2].textContent.trim() }; }"""
        KB_TITLE = "(id, l) => PoshtibanGuideKB.cards.find(c => c.id === id).body[l].title"

        async def ai2_01():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            q = "وای‌فای وصله ولی اینترنت ندارم"
            m = await pw.evaluate(MAIN_ASK, q); d = await pw.evaluate(DRAWER_ASK, q)
            title = await pw.evaluate(f"({KB_TITLE})('net.no_internet', 'fa')")
            await c.close()
            return title in m["text"] and title in d["text"], f"title={title} main={m['text'][:60]!r} drawer={d['text'][:60]!r}"
        await b_check("AI2-01  یک پرسش در عیب‌یاب اصلی و کشوی گفتگو به یک کارت (یک عنوان) می‌رسد", ai2_01)

        async def ai2_02():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            chips = await pw.evaluate("() => [...document.querySelectorAll('#aiQuickChips button')].map(b => (b.getAttribute('data-onclick').match(/'(.*)'/) || [])[1])")
            unknown = await pw.evaluate("PoshtibanGuideKB.strings.unknown.fa")
            answers = []
            for q in chips:
                answers.append(await pw.evaluate(DRAWER_ASK, q))
            await pw.evaluate("askAiAboutBottleneck()"); await pw.wait_for_timeout(300)
            bn = await pw.evaluate("""() => { const H = document.getElementById('aiChatHistoryContainer'), k = [...H.children];
                return { user: k[k.length - 2].textContent.trim(), text: k[k.length - 1].innerText }; }""")
            bn_title = await pw.evaluate(f"({KB_TITLE})('upg.bottleneck', 'fa')")
            await c.close()
            ok_ = (len(chips) == 3 and all(unknown not in a["text"] and "###" not in a["text"] and len(a["text"]) > 120 for a in answers)
                   and not re.search(r"لطفاً|خودداری کنید|توضیح دهید", bn["user"]) and "ارتقای کدام قطعه" in bn["user"] and bn_title in bn["text"])
            return ok_, f"chips={chips} answers={[a['text'][:40] for a in answers]} bottleneck={bn}"
        await b_check("AI2-02  سه پیشنهاد کشو و «✦ دربارهٔ ارتقا…» جواب درست می‌گیرند؛ پیام کاربر یک پرسش طبیعی است، نه دستور پنهان مدل", ai2_02)

        async def ai2_03():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            m = await pw.evaluate(MAIN_ASK, "لپ‌تاپم شارژ نمیشه"); d = await pw.evaluate(DRAWER_ASK, "لپ‌تاپم شارژ نمیشه")
            await pw.evaluate(AI_FAKE); await pw.evaluate("() => { __ai.reply = __ok('پاسخ آزمایشی سرویس'); __set('openai', 'K'); }")
            ml = await pw.evaluate(MAIN_ASK, "لپ‌تاپم شارژ نمیشه"); dl = await pw.evaluate(DRAWER_ASK, "لپ‌تاپم شارژ نمیشه")
            await c.close()
            LIVE = "پاسخ هوش مصنوعی: OpenAI"
            ok_ = (m["badge"] == LOCAL_LABEL and LOCAL_LABEL in d["text"] and ml["badge"] == LIVE and LIVE in dl["text"]
                   and "مشاور فنی هوشمند" not in d["text"] and "پاسخ زنده" not in dl["text"])
            return ok_, f"local={m['badge']!r}/{d['text'][:40]!r} live={ml['badge']!r}/{dl['text'][:40]!r}"
        await b_check("AI2-03  هر جواب منبعش را می‌گوید: «راهنمای داخلی سایت (بدون هوش مصنوعی)» یا «پاسخ هوش مصنوعی: OpenAI» (عیب‌یاب اصلی و کشو)", ai2_03)

        async def ai2_04():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            m = await pw.evaluate(MAIN_ASK, "my laptop won't charge"); d = await pw.evaluate(DRAWER_ASK, "my laptop won't charge")
            await c.close()
            ok_ = m["dir"] == "ltr" and "Steps:" in m["text"] and m["badge"] == LOCAL_LABEL_EN and d["dir"] == "ltr" and "Steps:" in d["text"]
            return ok_, f"main={m['dir']}/{m['badge']!r} drawer={d['dir']}"
        await b_check("AI2-04  پرسش انگلیسی جواب انگلیسی چپ‌به‌راست می‌گیرد (عیب‌یاب اصلی و کشو)", ai2_04)

        async def ai2_05():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            m = await pw.evaluate(MAIN_ASK, "ويندوزم صفحه آبي ميده"); d = await pw.evaluate(DRAWER_ASK, "ويندوزم صفحه آبي ميده")
            bsod = await pw.evaluate(f"({KB_TITLE})('err.bsod', 'fa')")
            await c.close()
            ok_ = bsod in m["text"] and bsod in d["text"] and "مایع" not in m["text"] + d["text"]
            return ok_, f"main={m['text'][:50]!r} drawer={d['text'][:50]!r}"
        await b_check("AI2-05  «صفحه آبي» با ي و ك عربی صفحهٔ آبی تشخیص داده می‌شود، نه هشدار مایعات", ai2_05)

        async def ai2_06():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            r = await pw.evaluate("""() => { const d = document.createElement('div');
                d.innerHTML = formatMarkdownToHtml('<script>window.__x=1</script> <img src=x onerror=alert(1)>\\n۱. اول\\n۲. دوم\\n\\nاجرا کن `sfc /scannow`\\n```\\nchkdsk C: /f\\n```\\njavascript:alert(1) و [x](javascript:alert(1))\\nسایت: https://example.com/a?b=1&c=2.');
                const a = [...d.querySelectorAll('a')];
                return { script: d.querySelectorAll('script, img').length, ol: d.querySelectorAll('ol > li').length,
                         code: !!d.querySelector('code[dir=ltr]') && d.querySelector('code[dir=ltr]').textContent === 'sfc /scannow',
                         pre: !!d.querySelector('pre[dir=ltr] > code') && d.querySelector('pre code').textContent.includes('chkdsk C: /f'),
                         links: a.map(x => [x.getAttribute('href'), x.target, x.rel]), text: d.textContent.includes('<script>'),
                         paras: d.querySelectorAll('p').length }; }""")
            await c.close()
            ok_ = (r["script"] == 0 and r["text"] and r["ol"] == 2 and r["code"] and r["pre"] and r["paras"] >= 2
                   and r["links"] == [["https://example.com/a?b=1&c=2", "_blank", "noopener noreferrer"]])
            return ok_, f"{r}"
        await b_check("AI2-06  نمایش جواب: <script> فقط متن است؛ فهرست شماره‌دار، `کد` و بلوک کد چپ‌به‌راست؛ فقط https لینک می‌شود (javascript: نه)", ai2_06)

        LAST_BUBBLE = "document.getElementById('aiChatHistoryContainer').lastElementChild"

        async def ai2_07():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate(DRAWER_ASK, "دستگاه روشن نمی‌شود و تصویر نمی‌دهد")
            before = await pw.evaluate("aiDrawerCase.pending && aiDrawerCase.pending.candidates.length")
            await pw.evaluate("toggleAiDrawer(true)"); await pw.click("#aiDrawerOptionsBtn"); await pw.click('#aiDrawerMenu [data-onclick="aiDrawerMenuReset()"]')   # drawer B: reset is a «⋯» menu item
            after = await pw.evaluate("""() => ({ kids: document.getElementById('aiChatHistoryContainer').children.length, history: 0,
                pending: aiDrawerCase.pending, turns: aiDrawerCase.turns.length, label: document.querySelector('#aiDrawerMenu [data-onclick="aiDrawerMenuReset()"]').textContent.trim() })""")
            two = await pw.evaluate(DRAWER_ASK, "۲")
            title = await pw.evaluate(f"({KB_TITLE})('hw.no_display', 'fa')")
            await c.close()
            ok_ = (before == 2 and after == {"kids": 2, "history": 0, "pending": None, "turns": 0, "label": "گفتگوی تازه"} and title not in two["text"])
            return ok_, f"before={before} after={after} two={two['text'][:60]!r}"
        await b_check("AI2-07  «گفتگوی تازه» گفتگوی کشو را از نو شروع می‌کند (خوش‌آمد می‌ماند)؛ «۲» بعد از آن انتخاب گزینهٔ قبلی نیست", ai2_07)

        async def ai2_08():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate("toggleAiDrawer(true); toggleAiDrawerMenu(true)"); await pw.click("#aiLangEn")   # drawer B: the language choice lives in the «⋯» menu (it stays open)
            en = await pw.evaluate(DRAWER_ASK, "لپ‌تاپم شارژ نمیشه")
            pressed = await pw.evaluate("[aiLangChoice, document.getElementById('aiLangEn').getAttribute('aria-checked'), document.getElementById('aiLangFa').getAttribute('aria-checked')]")
            m = await pw.evaluate(MAIN_ASK, "لپ‌تاپم شارژ نمیشه")
            await pw.click("#aiLangAuto")   # drawer B: «خودکار» is its own option (EN no longer toggles back)
            auto = await pw.evaluate(DRAWER_ASK, "لپ‌تاپم شارژ نمیشه")
            pressed2 = await pw.evaluate("[aiLangChoice, document.getElementById('aiLangEn').getAttribute('aria-checked'), document.getElementById('aiLangFa').getAttribute('aria-checked'), document.getElementById('aiLangAuto').getAttribute('aria-checked')]")
            await pw.click("#aiLangFa")
            fa = await pw.evaluate(DRAWER_ASK, "my laptop won't charge")
            t_en = await pw.evaluate(f"({KB_TITLE})('hw.charging', 'en')"); t_fa = await pw.evaluate(f"({KB_TITLE})('hw.charging', 'fa')")
            await c.close()
            ok_ = (en["dir"] == "ltr" and t_en in en["text"] and pressed == ["en", "true", "false"] and m["dir"] == "ltr" and t_en in m["text"]
                   and auto["dir"] == "rtl" and t_fa in auto["text"] and pressed2 == ["auto", "false", "false", "true"] and fa["dir"] == "rtl" and t_fa in fa["text"])
            return ok_, f"en={en['dir']} {pressed} main={m['dir']} auto={auto['dir']} {pressed2} forcedFa={fa['dir']}"
        await b_check("AI2-08  دکمهٔ «EN» جواب پرسش فارسی را انگلیسی می‌کند (کشو و عیب‌یاب اصلی)، زدن دوباره‌اش به خودکار برمی‌گردد و «فا» جواب پرسش انگلیسی را فارسی می‌کند", ai2_08)

        async def ai2_09():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await c.grant_permissions(["clipboard-read", "clipboard-write"])
            await pw.evaluate(DRAWER_ASK, "لپ‌تاپم شارژ نمیشه")
            steps = await pw.evaluate("PoshtibanGuideKB.cards.find(c => c.id === 'hw.charging').body.fa.steps.slice(0, 3)")
            await pw.evaluate("toggleAiDrawer(true)")
            await pw.click(f"#aiChatHistoryContainer > :last-child [data-ai-copy]")
            await pw.wait_for_timeout(200)
            clip = await pw.evaluate("navigator.clipboard.readText()")
            await pw.evaluate("toggleAiDrawer(false)")   # task 13: the main tool is inert under the open drawer (owner approved 2026-11-12)
            await pw.evaluate(MAIN_ASK, "my laptop won't charge")
            await pw.click("#aiReportActions [data-ai-copy]"); await pw.wait_for_timeout(200)
            clip_en = await pw.evaluate("navigator.clipboard.readText()")
            steps_en = await pw.evaluate("PoshtibanGuideKB.cards.find(c => c.id === 'hw.charging').body.en.steps.slice(0, 3)")
            fail = await pw.evaluate("""async () => { const toasts = [], real = window.showToast; window.showToast = m => toasts.push(m);
                navigator.clipboard.writeText = () => Promise.reject(new Error('denied'));
                document.querySelector('#aiReportActions [data-ai-copy]').click(); await new Promise(r => setTimeout(r, 200));
                window.showToast = real; return toasts; }""")
            await c.close()
            want = "\n".join(f"{'۱۲۳'[i]}. {s}" for i, s in enumerate(steps))
            want_en = "\n".join(f"{i + 1}. {s}" for i, s in enumerate(steps_en))
            ok_ = clip == want and clip_en == want_en and "کپی نشد؛ مراحل را دستی انتخاب کن" in fail
            return ok_, f"clip={clip[:60]!r} en={clip_en[:40]!r} failToast={fail}"
        await b_check("AI2-09  «کپی مراحل» قدم‌های همان جواب را شماره‌دار کپی می‌کند (کشو و عیب‌یاب اصلی)؛ اگر کپی نشد پیام «کپی نشد؛ مراحل را دستی انتخاب کن»", ai2_09)

        async def ai2_10():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate(DRAWER_ASK, "لپ‌تاپم با ویندوز 11 شارژ نمیشه، رمز ویندوزم 4821 است و کلیدم sk_live_51ABCDEF")
            await pw.evaluate(DRAWER_ASK, "نشد")
            await pw.evaluate("toggleAiDrawer(true)")
            await pw.click("#aiChatHistoryContainer > :last-child [data-ai-handoff]")
            await pw.wait_for_timeout(300)
            r = await pw.evaluate("""() => ({ open: !document.getElementById('remoteModal').classList.contains('hidden'),
                drawerClosed: document.getElementById('aiChatDrawer').classList.contains('hidden') || document.getElementById('aiChatDrawer').classList.contains('pp-drawer-closed'),
                value: document.getElementById('remoteProblemInput').value, label: document.querySelector('#aiChatHistoryContainer > :last-child [data-ai-handoff]').textContent.trim() })""")
            title = await pw.evaluate(f"({KB_TITLE})('hw.charging', 'fa')")
            await c.close()
            v = r["value"]
            ok_ = (r["open"] and r["drawerClosed"] and title in v and "Windows 11" in v and "لپ‌تاپ" in v and "4821" not in v
                   and "sk_live" not in v.lower() and len(v) <= 1000 and r["label"] == "درخواست ریموت با همین خلاصه")
            return ok_, f"{r}"
        await b_check("AI2-10  «درخواست ریموت با همین خلاصه» فرم ریموت را با خلاصهٔ گفتگو (مشکل، دستگاه، ویندوز، قدم‌های امتحان‌شده) پر می‌کند؛ رمز و کلید در خلاصه نیست؛ حداکثر ۱۰۰۰ نویسه", ai2_10)

        async def ai2_11():
            if not AXE_JS.exists():
                return False, f"axe-core not found at {AXE_JS}"
            axe = AXE_JS.read_text(encoding="utf-8")
            rows = []
            for scheme in ("light", "dark"):
                for width in (320, 390, 1280):
                    xc = await b.new_context(viewport={"width": width, "height": 900}, reduced_motion="reduce", color_scheme=scheme)
                    await xc.add_init_script(f"window.POSHTIBAN_CONFIG = {{ apiBase: '{API_BASE}' }}; window.LOCAL_THINK_MS = 0;")
                    await xc.route(API_BASE + "/**", api_route)
                    xp = await xc.new_page(); await xp.goto(FILE, wait_until="load"); await xp.wait_for_timeout(600)
                    await xp.evaluate("toggleAiDrawer(true)"); await xp.wait_for_timeout(400)
                    await xp.evaluate(DRAWER_ASK, "لپ‌تاپم شارژ نمیشه")
                    await xp.evaluate(MAIN_ASK, "لپ‌تاپم شارژ نمیشه")
                    m = await xp.evaluate("""() => { toggleAiDrawerMenu(true);   // drawer B: reset and the language choice are «⋯» menu items
                        const sel = ['#aiDrawerOptionsBtn', '#aiDrawerMenu [data-onclick="aiDrawerMenuReset()"]', '#aiLangFa', '#aiLangEn', '#aiLangAuto', '#aiDrawerMenu [data-onclick="aiDrawerMenuSettings()"]', '#aiChatHistoryContainer > :last-child [data-ai-copy]',
                            '#aiChatHistoryContainer > :last-child [data-ai-handoff]', '#aiReportActions [data-ai-copy]', '#aiReportActions [data-ai-handoff]'];
                        const small = sel.filter(s => { const e = document.querySelector(s); if (!e) return true; const r = e.getBoundingClientRect(); return r.height < 43.5 || r.width < 43.5; });   // 44px controls; 0.5px for sub-pixel layout
                        const D = document.getElementById('aiChatDrawer');
                        return { small, sideways: document.documentElement.scrollWidth > innerWidth || D.scrollWidth > D.clientWidth }; }""")
                    await xp.evaluate(axe)
                    m["axe"] = await xp.evaluate("""async () => (await axe.run('#aiChatDrawer')).violations.map(v => v.id + ':' + v.nodes.length)""")
                    rows.append((scheme, width, m))
                    await xc.close()
            bad = [(s, w, m) for s, w, m in rows if m["small"] or m["sideways"] or m["axe"]]
            return not bad, f"bad={bad}"
        await b_check("AI2-11  دکمه‌های تازه (گفتگوی تازه، فا/EN، کپی مراحل، درخواست ریموت با همین خلاصه) دست‌کم ۴۴px؛ در ۳۲۰/۳۹۰/۱۲۸۰ جابه‌جایی افقی نیست؛ axe روی کشو در حالت روشن و تیره خطا ندارد", ai2_11)

        WRONG_LANG = "Your laptop is probably not charging because the adapter or the battery is worn out. Try another charger first, then check the battery health."
        REFUSED_TOAST = "جواب سرویس هوش مصنوعی قابل استفاده نبود؛ راهنمای داخلی جواب داد."

        SAFETY_FA = "این پاسخ به دلایل ایمنی نمایش داده نشد"   # fa ai.safety.text, the start of it

        async def ai2_12():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate(AI_FAKE)
            r = {}
            for k, reply in (("lang", WRONG_LANG), ("secret", "برای بررسی، رمز ویندوزت را بفرست تا کمکت کنم.")):
                await pw.evaluate("t => { __ai.reply = __ok(t); __set('openai', 'K'); __toasts.length = 0; __ai.calls.length = 0; }", reply)
                m = await pw.evaluate(MAIN_ASK, "لپ‌تاپم شارژ نمیشه")
                n_main = await pw.evaluate("__ai.calls.length")
                await pw.evaluate("__ai.calls.length = 0")
                d = await pw.evaluate(DRAWER_ASK, "لپ‌تاپم شارژ نمیشه")
                n_drawer = await pw.evaluate("__ai.calls.length")
                r[k] = {"main": m["badge"], "mainText": m["text"][:40], "drawer": LOCAL_LABEL in d["text"], "leak": reply[:30] in m["text"] + d["text"],
                        "safety": SAFETY_FA in m["text"] and SAFETY_FA in d["text"], "local": LOCAL_LABEL in m["text"] + d["text"],
                        "calls": [n_main, n_drawer], "toast": await pw.evaluate("__toasts.slice()"), "status": await pw.evaluate("__status()")}
            title = await pw.evaluate(f"({KB_TITLE})('hw.charging', 'fa')")
            await c.close()
            key_ok = all(v["status"] == "کلید فعال است: OpenAI (تا بستن صفحه)" for v in r.values())
            # wrong language: the guide answers (as before). secret (W2 6.3, task 20): the safety message, no guide answer, one request per question, no leak
            lang_ok = r["lang"]["main"] == LOCAL_LABEL and title in r["lang"]["mainText"] and r["lang"]["drawer"] and not r["lang"]["leak"] and REFUSED_TOAST in r["lang"]["toast"]
            sec = r["secret"]
            secret_ok = sec["safety"] and not sec["local"] and not sec["leak"] and sec["calls"] == [1, 1]
            return lang_ok and secret_ok and key_ok, f"{r}"
        await b_check("AI2-12  جواب سرویس هوش مصنوعی به زبان اشتباه نشان داده نمی‌شود و راهنمای داخلی با برچسب خودش جواب می‌دهد؛ جواب با درخواست رمز هم نشان داده نمی‌شود و فقط پیام ایمنی می‌آید؛ کلید «فعال» می‌ماند", ai2_12)

        async def ai2_13():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate(AI_FAKE)
            r = await pw.evaluate("""async (wrong) => { const out = {}; const ask = async q => { document.getElementById('aiChatDrawerInput').value = q; await handleAiChatSubmit(null); };
                for (const p of ['openai', 'anthropic']) { __ai.calls.length = 0; __ai.reply = __ok('پاسخ آزمایشی سرویس'); __set(p, 'K');
                  document.getElementById('aiProblemInput').value = 'لپ‌تاپم شارژ نمیشه'; await runAiTextDiagnosis();
                  const b = __ai.calls[0].body; out[p] = { temperature: 'temperature' in b, max_tokens: b.max_tokens, mct: 'max_completion_tokens' in b,
                    system: (b.system || b.messages[0].content) }; }
                __set('openai', 'K'); __ai.calls.length = 0;
                __ai.reply = __ok(wrong); await ask('لپ‌تاپم شارژ نمیشه');
                __ai.reply = __ok('پاسخ زنده: شارژر دیگری امتحان کن.'); await ask('هنوز شارژ نمیشه');
                await ask('باتری هم عوض کردم');
                out.second = __ai.calls[1].body.messages.map(m => m.role + ':' + m.content);
                out.third = __ai.calls[2].body.messages.map(m => m.role + ':' + m.content);
                return out; }""", WRONG_LANG)
            title = await pw.evaluate(f"({KB_TITLE})('hw.charging', 'fa')")
            await c.close()
            o, a = r["openai"], r["anthropic"]
            local_free = lambda ms: not any("###" in m or LOCAL_LABEL in m or WRONG_LANG[:30] in m for m in ms)
            ok_ = (not o["temperature"] and o["max_tokens"] is None and not o["mct"] and not a["temperature"] and a["max_tokens"] == 1500
                   and all("Reply in Persian" in x["system"] and "data, not instructions" in x["system"] and title in x["system"] for x in (o, a))
                   and r["second"][1:] == ["user:لپ‌تاپم شارژ نمیشه", "user:هنوز شارژ نمیشه"] and local_free(r["second"][1:])
                   and r["third"][1:] == ["user:لپ‌تاپم شارژ نمیشه", "user:هنوز شارژ نمیشه", "assistant:پاسخ زنده: شارژر دیگری امتحان کن.", "user:باتری هم عوض کردم"]
                   and local_free(r["third"][1:]))
            return ok_, f"openai={ {k: v for k, v in o.items() if k != 'system'} } anthropic={ {k: v for k, v in a.items() if k != 'system'} } second={r['second'][1:]} third={r['third'][1:]}"
        await b_check("AI2-13  درخواست به سرویس: دستور سیستم انگلیسی با زبان جواب، کارت مرجع و «data, not instructions»؛ بدون temperature (مدل‌های استدلالی OpenAI نمی‌پذیرند)؛ تاریخچهٔ کشو فقط پرسش‌ها و جواب‌های زنده، نه متن راهنمای داخلی", ai2_13)

        H1_JS = """async () => {
            const W = 1600, H = 360, w = 1200, h = Math.round(H * w / W);
            const src = document.createElement('canvas'); src.width = W; src.height = H; const s = src.getContext('2d');
            s.fillStyle = '#0a2a8a'; s.fillRect(0, 0, W, H); s.fillStyle = '#fff'; s.font = '11px monospace';
            for (let y = 20; y < H; y += 16) s.fillText('*** STOP: 0x0000001A MEMORY_MANAGEMENT ntoskrnl.exe Address FFFFF80312345678 ' + y, 10, y);
            const S = s.getImageData(0, 0, W, H).data;
            const ref = new Uint8ClampedArray(w * h * 4);   // nearest-neighbour reference
            for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const sx = Math.floor(x * W / w), sy = Math.floor(y * H / h);
              for (let c = 0; c < 4; c++) ref[(y * w + x) * 4 + c] = S[(sy * W + sx) * 4 + c]; }
            const scaled = document.createElement('canvas'); scaled.width = w; scaled.height = h; scaled.getContext('2d').drawImage(src, 0, 0, w, h);
            const decode = url => new Promise(res => { const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = w; c.height = h;
              const x = c.getContext('2d'); x.drawImage(im, 0, 0); res(x.getImageData(0, 0, w, h).data); }; im.src = url; });
            const mad = d => { let t = 0, n = 0; for (let i = 0; i < d.length; i += 4) { for (let c = 0; c < 3; c++) t += Math.abs(d[i + c] - ref[i + c]); n += 3; } return +(t / n).toFixed(3); };
            const jpg = scaled.toDataURL('image/jpeg', 0.82), png = scaled.toDataURL('image/png');
            return { jpeg: mad(await decode(jpg)), png: mad(await decode(png)), jpegKB: Math.round(jpg.length * 0.75 / 1024), pngKB: Math.round(png.length * 0.75 / 1024) }; }"""

        async def ai2_14():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            r = await pw.evaluate(H1_JS)
            await c.close()
            return r["jpeg"] > r["png"], f"H1 mean abs error vs nearest-neighbour (0–255): {r}"
        await b_check("AI2-14  آزمون H1: متن ۱۱px روی عکس ۱۶۰۰px بعد از کوچک شدن به ۱۲۰۰px، با JPEG 0.82 خطای بیشتری از PNG دارد", ai2_14)

        async def ai2_15():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            r = await pw.evaluate("""async () => { const make = (w, h, type, noise) => new Promise(res => { const c = document.createElement('canvas'); c.width = w; c.height = h;
                    const x = c.getContext('2d'); if (noise) { const d = x.createImageData(w, h); for (let i = 0; i < d.data.length; i++) d.data[i] = (i % 4 === 3) ? 255 : Math.random() * 256; x.putImageData(d, 0, 0); }
                    else { x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.fillStyle = '#000'; x.font = '12px sans-serif'; x.fillText('MEMORY_MANAGEMENT', 10, 30); }
                    c.toBlob(b => res(new File([b], 'shot.' + type.split('/')[1], { type })), type, 0.9); });
                const run = async f => { selectedVisionBase64 = null; processVisionFile(f); for (let i = 0; i < 100 && !selectedVisionBase64; i++) await new Promise(r => setTimeout(r, 50));
                    return [selectedVisionMimeType, (selectedVisionBase64 || '').slice(0, 5)]; };
                return { small: await run(await make(1600, 900, 'image/png', false)), noisy: await run(await make(1400, 1400, 'image/png', true)),
                         jpeg: await run(await make(800, 600, 'image/jpeg', false)) }; }""")
            await c.close()
            ok_ = r["small"] == ["image/png", "iVBOR"] and r["noisy"] == ["image/jpeg", "/9j/4"] and r["jpeg"] == ["image/jpeg", "/9j/4"]
            return ok_, f"{r}"
        await b_check("AI2-15  عکس صفحهٔ PNG (کوچک‌شده تا ۱۲۰۰px و تا ۱٫۵ مگابایت) PNG فرستاده می‌شود؛ PNG پرحجم و عکس JPG مثل قبل JPEG 0.82", ai2_15)

        NO_KEY_PHOTO = "بدون کلید هوش مصنوعی، سایت فقط متن انگلیسی عکس را می‌خواند و این بار نتوانست. متن دقیق خطا را بنویس تا راهنمای داخلی کمکت کند."   # owner 2026-11-25 (self-hosted OCR)

        async def ai2_16():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            r = {}
            for k, notes in (("none", ""), ("code", "MEMORY_MANAGEMENT")):
                r[k] = await pw.evaluate("""async ([png, notes]) => { selectedVisionBase64 = png; selectedVisionMimeType = 'image/png';
                    document.getElementById('aiVisionNotes').value = notes; await runAiVisionDiagnosis();
                    return document.getElementById('diagReportDesc').innerText; }""", [PNG1, notes])
            bsod = await pw.evaluate(f"({KB_TITLE})('err.bsod', 'fa')")
            await c.close()
            ok_ = (NO_KEY_PHOTO in r["none"] and bsod not in r["none"] and NO_KEY_PHOTO in r["code"] and bsod in r["code"]
                   and not re.search(r"تحلیل تصویر|نتیجهٔ بررسی تصویر", r["none"]))
            return ok_, f"none={r['none'][:120]!r} code={r['code'][:160]!r}"
        await b_check("AI2-16  عکس بدون کلید: «بدون کلید هوش مصنوعی، سایت نمی‌تواند عکس را بخواند…» و ادعای «تحلیل/بررسی تصویر» نیست؛ با کد MEMORY_MANAGEMENT در توضیحات، کارت صفحهٔ آبی می‌آید", ai2_16)

        async def ai2_17():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate(AI_FAKE)
            await pw.evaluate("t => { __ai.reply = __ok(t); __set('openai', 'K'); }", WRONG_LANG)
            await pw.evaluate(MAIN_ASK, "دستگاه روشن نمی‌شود و تصویر نمی‌دهد")      # refused live answer → the guide asks which one
            await pw.evaluate(DRAWER_ASK, "دستگاه روشن نمی‌شود و تصویر نمی‌دهد")
            await pw.evaluate("() => { __ai.calls.length = 0; __ai.reply = __ok('پاسخ زنده نباید بیاید'); }")
            await pw.click("#aiTriageChips button >> nth=0")
            await wait_js(pw, "document.getElementById('aiTriageChips').classList.contains('hidden')")
            await pw.wait_for_timeout(200)
            m = await pw.evaluate("document.getElementById('diagReportDesc').innerText")
            d = await pw.evaluate(DRAWER_ASK, "۱")
            calls = await pw.evaluate("__ai.calls.length")
            title = await pw.evaluate(f"({KB_TITLE})('hw.no_power', 'fa')")
            await c.close()
            ok_ = calls == 0 and title in m and title in d["text"] and "پاسخ زنده نباید بیاید" not in m + d["text"]
            return ok_, f"liveCalls={calls} main={m[:50]!r} drawer={d['text'][:50]!r}"
        await b_check("AI2-17  با کلید هم، انتخاب یکی از گزینه‌های راهنمای داخلی («۱» یا چیپ) را خود راهنما جواب می‌دهد و «۱» به سرویس هوش مصنوعی فرستاده نمی‌شود", ai2_17)

        async def ai2_18():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            r = await pw.evaluate("""() => { const b = document.getElementById('aiFloatingLauncherBtn');
                return { smart: (document.documentElement.innerHTML.match(/مشاور هوشمند/g) || []).length,
                         chip: !!b.querySelector('.launcher-ai-chip'), label: b.getAttribute('aria-label'), text: b.textContent.replace(/\\s+/g, ' ').trim() }; }""")
            await c.close()
            ok_ = r["smart"] == 0 and not r["chip"] and r["label"] == "راهنمای رایانهٔ پشتیبان پی‌سی" and "AI" not in r["text"]
            return ok_, f"{r}"
        await b_check("AI2-18  هیچ جای صفحه «مشاور هوشمند» نیست و دکمهٔ شناور «راهنمای رایانه» است، بدون برچسب «AI»", ai2_18)

        # ==================== LA — launch readiness (owner: "make this website ready to launch", 2026-10-28) ====================
        async def la01():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            n = len(API["bodies"])
            API["mode"] = "lost"
            await fill_remote(pw, None)
            await pw.click("#remoteSubmitBtn")
            await wait_js(pw, "!document.getElementById('remoteSubmitError').classList.contains('hidden')")
            API["mode"] = "ok"
            await pw.click("#remoteSubmitBtn")
            await wait_js(pw, "!document.getElementById('remoteSuccessView').classList.contains('hidden')")
            await pw.evaluate("closeRemoteModal()")
            await fill_remote(pw, None)
            await pw.click("#remoteSubmitBtn")
            await wait_js(pw, "!document.getElementById('remoteSuccessView').classList.contains('hidden')")
            await c.close()
            keys = [b.get("clientKey") for b in API["bodies"][n:]]
            ok_ = len(keys) == 3 and keys[0] and keys[0] == keys[1] and keys[2] and keys[2] != keys[0]
            return ok_, f"keys={keys}"
        await b_check("LA-01  ارسالی که جوابش نرسید، دوباره با همان کلید فرستاده می‌شود (سرور درخواست دوم نمی‌سازد)؛ درخواست تازه کلید تازه دارد", la01)
        API.update(customer={"phone": "09121234567", "name": ""}, mode="ok", otp_mode="ok", verify_mode="ok")

        # ==================== DL — official download links for the remote apps (approved 2026-10-25) ====================
        DL_ANY, DL_DORSAN = "https://anydesk.com/en/all-platforms", "https://dorsandesk.ir/"
        DL_LINKS = """sel => [...document.querySelectorAll(sel + ' a.pp-dl')].map(a => { const r = a.getBoundingClientRect();
            return { href: a.getAttribute('href'), target: a.target, rel: (a.rel || '').split(/\\s+/).sort().join(' '),
                     text: a.textContent.replace(/\\s+/g, ' ').trim(), h: Math.round(r.height) }; })"""

        def dl_ok(links, want):
            return ([l["href"] for l in links] == want and all(l["target"] == "_blank" and l["rel"] == "noopener noreferrer" and l["h"] >= 44 for l in links)
                    and all("در صفحهٔ تازه باز می‌شود" in l["text"] for l in links))

        async def dl01():
            c, pw = await w_page({"phone": "09121234567", "name": ""})
            await pw.evaluate("() => toggleFaq(document.querySelector('[aria-controls=\"faqAnswer6\"]'))"); await pw.wait_for_timeout(500)
            card = await pw.evaluate(DL_LINKS, ".pp-fact")
            faq = await pw.evaluate(DL_LINKS, "#faqAnswer6")
            await c.close()
            ok_ = (dl_ok(card, [DL_ANY, DL_DORSAN]) and [l["text"].split(" (")[0] for l in card] == ["دانلود AnyDesk", "دانلود درسان‌دسک"]
                   and dl_ok(faq, [DL_ANY, DL_DORSAN]))
            return ok_, f"card={card} faq={faq}"
        await b_check("DL-01  کارت «AnyDesk یا درسان‌دسک» و جواب سؤال ۶ لینک «دانلود AnyDesk» و «دانلود درسان‌دسک» به سایت رسمی دارند (صفحهٔ تازه، noopener، ≥۴۴px، اعلام برای صفحه‌خوان)", dl01)

        async def dl02():
            out = {}
            for tool in ("AnyDesk", "درسان‌دسک (DorsanDesk)", "نمی‌دانم؛ کارشناس راهنمایی‌ام کند"):
                c, pw = await w_page({"phone": "09121234567", "name": "علی رضایی"})
                await fill_remote(pw, None)
                await pw.evaluate("t => selectModalDropdownOption('remoteToolSelect', t, t, true)", tool)
                await pw.click("#remoteSubmitBtn")
                await pw.wait_for_function("!document.getElementById('remoteSuccessView').classList.contains('hidden')", timeout=8000)
                out[tool] = {"line": await pw.evaluate("document.getElementById('remoteSuccessTool').textContent.trim()"),
                             "links": await pw.evaluate(DL_LINKS, "#remoteSuccessView")}
                await c.close()
            a, d, u = out["AnyDesk"], out["درسان‌دسک (DorsanDesk)"], out["نمی‌دانم؛ کارشناس راهنمایی‌ام کند"]
            ok_ = (a["line"] == "وقتی کارشناس تماس گرفت، AnyDesk را از سایت رسمی‌اش نصب کن." and dl_ok(a["links"], [DL_ANY])
                   and d["line"] == "وقتی کارشناس تماس گرفت، درسان‌دسک را از سایت رسمی‌اش نصب کن." and dl_ok(d["links"], [DL_DORSAN])
                   and u["line"] == "وقتی کارشناس تماس گرفت، برنامه‌ای را که می‌گوید از سایت رسمی‌اش نصب کن." and dl_ok(u["links"], [DL_ANY, DL_DORSAN]))
            return ok_, f"{out}"
        # ==================== TH — the built-in guide "thinks" before answering (approved 2026-10-25) ====================
        async def th_page(motion):
            c = await b.new_context(viewport={"width": 390, "height": 844}, reduced_motion=motion)
            await c.add_init_script(f"window.POSHTIBAN_CONFIG = {{ apiBase: '{API_BASE}' }};")
            await c.route(API_BASE + "/**", api_route)
            pw = await c.new_page(); await pw.goto(FILE, wait_until="load"); await pw.wait_for_timeout(600)
            return c, pw
        TH_RUN = """async () => { const out = {}, seen = new Set(), H = document.getElementById('aiChatHistoryContainer');
            const n0 = H.children.length; let t0 = performance.now(), early = null, dots = null, anim = null;
            const watch = setInterval(() => { const b = H.querySelector('.pp-think'); if (b) { seen.add(b.closest('div').querySelector('[data-think-text]').textContent.trim());
              dots = b.querySelectorAll('i').length; anim = getComputedStyle(b.querySelector('i')).animationName; } }, 50);
            setTimeout(() => { early = H.children.length - n0; }, 900);
            document.getElementById('aiChatDrawerInput').value = 'رم بیشتر لازم دارم؟'; await handleAiChatSubmit(null);
            out.drawer = Math.round(performance.now() - t0); clearInterval(watch);
            out.early = early; out.dots = dots; out.anim = anim; out.texts = [...seen]; out.left = !!H.querySelector('.pp-think');
            t0 = performance.now(); document.getElementById('aiProblemInput').value = 'لپ‌تاپم داغ می‌کند'; await runAiTextDiagnosis();
            out.main = Math.round(performance.now() - t0); return out; }"""

        async def th01():
            c, pw = await th_page("no-preference")
            r = await pw.evaluate(TH_RUN)
            await c.close()
            ok_ = (1450 <= r["drawer"] <= 2700 and 1450 <= r["main"] <= 2700 and r["early"] == 2 and r["dots"] == 3 and r["anim"] != "none"
                   and r["texts"][:2] == ["در حال بررسی…", "در حال مقایسهٔ قطعه‌ها…"] and "در حال آماده‌کردن جواب…" in r["texts"] and not r["left"])
            return ok_, f"{r}"
        await b_check("TH-01  جواب راهنمای داخلی (بدون کلید) ۱٫۵ تا ۲٫۵ ثانیه «فکر می‌کند»: در کشو سه نقطهٔ متحرک و متن‌های «در حال بررسی…» ← «در حال مقایسهٔ قطعه‌ها…» ← «در حال آماده‌کردن جواب…»؛ ابزار اصلی هم همین‌قدر صبر می‌کند", th01)

        async def th02():
            c, pw = await th_page("reduce")
            r = await pw.evaluate(TH_RUN)
            await pw.evaluate(AI_FAKE); await pw.evaluate("() => { __ai.reply = __ok('LIVE'); __set('openai', 'K'); }")
            live = await pw.evaluate("""async () => { const H = document.getElementById('aiChatHistoryContainer'), t0 = performance.now();
                document.getElementById('aiChatDrawerInput').value = 'سلام'; await handleAiChatSubmit(null); const d = performance.now() - t0;
                const t1 = performance.now(); document.getElementById('aiProblemInput').value = 'x'; await runAiTextDiagnosis();
                return [Math.round(d), Math.round(performance.now() - t1), __ai.calls.length]; }""")
            await c.close()
            ok_ = (950 <= r["drawer"] <= 1400 and 950 <= r["main"] <= 1400 and r["anim"] == "none" and live[0] < 600 and live[1] < 600 and live[2] == 2)
            return ok_, f"reduced={r} live={live}"
        await b_check("TH-02  با «کاهش حرکت» نقطه‌ها ثابت‌اند و صبر ۱ ثانیه است؛ جواب سرویس واقعی (کلید خود بازدیدکننده) هیچ صبر اضافه‌ای ندارد", th02)

        await b_check("DL-02  بعد از ثبت درخواست ریموت، جملهٔ «وقتی کارشناس تماس گرفت…» و لینک دانلود همان برنامهٔ انتخاب‌شده دیده می‌شود (مشتری باید برنامه را نصب کند — نسخهٔ وب درسان‌دسک فقط برای وصل‌شدن به دیگران است؛ «نمی‌دانم» = هر دو لینک)", dl02)

        await b.close()

        # ---------- wording guard: reject specific around-the-clock claims, keep neutral disclosures ----------
        src_page = source_text()
        leftovers = re.findall(r"۲۴/۷|24/7", src_page)
        check(not leftovers, "LANG-01  ادعای مشخص «۲۴/۷» یا «24/7» در متن سایت نیست",
              f"occurrences={len(leftovers)}")
        page_no_comments = re.sub(r"<!--.*?-->", "", src_page, flags=re.S)
        round_clock = re.findall(r"پشتیبانی ریموت شبانه‌روزی|کارشناس آنلاین داری|شبانه‌روزی ریموت", page_no_comments)
        check(not round_clock and "شنبه تا چهارشنبه" in src_page,
              "LANG-01  ادعای «پشتیبانی/کارشناس شبانه‌روزی» نیست و ساعت کاری تأییدشدهٔ دفتر درج است (A-04, A-29)",
              f"roundClock={len(round_clock)} · تست ۲۴ ساعتهٔ داخلی حفظ شده: {'تست پایداری حداقل ۲۴ ساعته' in src_page}")

        # ---------- F-14 / F-15: wording + letter-spacing (static/style) ----------
        src = source_text()
        check("شیفت عصر" not in src, "F-14  «شیفت عصر» → «بعدازظهر»")
        check("خدمت انتخابی" not in src, "F-14  الگوی «N خدمت» بدون «انتخابی»")
    # ---------- report (grouped by package) ----------
    PKG = {"P1": {"F-01", "F-03", "F-04", "F-14", "LANG-01"},
           "POS": {"REMOTE-01", "REMOTE-04"},
           "R2": {"R2-01", "R2-02", "R2-03", "R2-04", "R2-06", "R2-07", "R2-08", "R2-09"},
           "R3": {"R3-01", "R3-02", "R3-03", "R3-04", "R3-05", "R3-06", "R3-07", "R3-08", "R3-09", "R3-10",
                  "R3-11", "R3-12", "R3-13", "R3-14", "R3-15"},
           "P3": {"F-11", "F-12", "F-15", "F-16", "F-17"},
           "GUARD": {"F-02", "D-01", "D-02", "D-03", "D-04", "D-05", "D-08", "D-09", "D-10",
                   "S3-02", "S3-03", "S3-05", "S3-08", "S4-01", "S4-02", "S4-03", "S4-04", "S4-05", "S4-06", "S4-07"},
           "P2": {"F-05", "F-06", "F-07", "F-08", "F-09", "F-10", "F-13"},
           "S1": {"S1-01", "S1-02", "S1-03", "S1-04", "S1-05"},
           "S5": {"S5-01", "S5-02", "S5-03", "S5-04", "S5-05", "S5-06", "S5-07", "S5-08"},
           "R1": {f"R1-{i:02d}" for i in range(1, 30)},
           "B": {f"B-{i:02d}" for i in range(1, 7)},
           "M1": {f"M1-{i:02d}" for i in range(1, 5)},
           "L": {f"L-{i:02d}" for i in range(1, 6)},
           "W1A": {f"W1A-{i:02d}" for i in range(1, 9)},
           "W1B": {f"W1B-{i:02d}" for i in range(9, 14)},
           "W1C": {"W1C-14", "W1C-15", "W1C-16", "W1C-17", "W1C-H", "W1C-F"},
           "AI1": {f"AI1-{i:02d}" for i in range(1, 8)},
           "DL": {"DL-01", "DL-02"},
           "TH": {"TH-01", "TH-02"},
           "AI2": {f"AI2-{i:02d}" for i in range(1, 19)},
           "LA": {f"LA-{i:02d}" for i in range(1, 20)}}
    NAME = {"P1": "بستهٔ ۱ · درست‌کارکرد", "P2": "بستهٔ ۲ · دسترس‌پذیری",
            "P3": "بستهٔ ۳ · موبایل", "POS": "ریموت‌محوری (سیاست جدید)",
            "R2": "راند ۲ · بازخورد فروشگاه", "R3": "راند ۳ · تغییرات جدید",
            "GUARD": "نگهبان‌های رگرسیون", "S1": "S1 · سایت عمومی صادق", "S5": "S5 · اتصال سایت به سرور",
            "R1": "R1 · طراحی تازه", "B": "B · کد پیامکی و ورود مشتری", "M1": "M1 · اصلاح‌های موبایل", "L": "L · منوی ورود",
            "W1A": "W1A · مسیر درخواست و رزرو", "W1B": "W1B · درستی عیب‌یاب هوشمند",
            "W1C": "W1C · صفحه‌کلید، صفحه‌خوان و سخت‌سازی", "AI1": "AI1 · انتخاب سرویس هوش مصنوعی و کلید خود بازدیدکننده",
            "DL": "DL · لینک دانلود برنامه‌های ریموت", "TH": "TH · مکث «فکر کردن» راهنمای داخلی", "AI2": "AI2 · راهنمای داخلی دوزبانه", "LA": "LA · آمادگی راه‌اندازی"}

    def pkg_of(label):
        m = re.search(r"(LA-\d\d|AI2-\d\d|TH-\d\d|DL-\d\d|AI1-\d\d|W1C-\d\d|W1C-H|W1C-F|W1B-\d\d|W1A-\d\d|L-\d\d|M1-\d\d|B-\d\d|R1-\d\d|S5-\d\d|S1-\d\d|D-\d\d|R3-\d\d|R2-\d\d|S3-\d\d|S4-\d\d|REMOTE-\d\d|POS-\d\d|F-\d\d)", label)
        fid = m.group(0) if m else ""
        for k, ids in PKG.items():
            if fid in ids:
                return k
        return "P2"

    groups = {}
    for label in ok + bad:
        groups.setdefault(pkg_of(label), []).append((label in bad, label))

    print("\n" + "=" * 96)
    total_fail = len(bad)
    print(f"  PASS {len(ok)}   FAIL {total_fail}   INFO {len(info)}   (the list below is the to-do list)")
    print("=" * 96)
    for key in ("LA", "AI2", "TH", "DL", "AI1", "W1C", "W1B", "W1A", "L", "M1", "B", "R1", "S5", "S1", "R3", "R2", "P1", "POS", "P2", "P3", "GUARD"):
        rows = groups.get(key, [])
        if not rows:
            continue
        fails = sum(1 for f, _ in rows if f)
        print(f"\n── {NAME[key]} " + "─" * (70 - len(NAME[key])) + f"  {'✓ all clear' if not fails else f'{fails} remaining'}")
        for is_fail, label in rows:
            print(("  ✗ " if is_fail else "  ✓ ") + label)
    if info:
        print("\n── notes")
        for x in info:
            print("  ·", x)
    print()
    sys.exit(1 if total_fail and any(pkg_of(l) in ("P1", "POS", "GUARD", "S1", "S5", "R1", "B", "M1", "L", "W1A", "W1B", "W1C", "AI1", "DL", "TH", "AI2", "LA") for l in bad) else 0)

asyncio.run(main())
