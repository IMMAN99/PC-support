#!/usr/bin/env python3
"""The Glisse website's builds (tools/ops/build_glisse_site.py), in Chromium, under the exact security policy of deploy/Caddyfile.
The counterpart of tools/test_production_build.py for today's page. The page's own rules are tested by `npm test` in site/.
A pretend API answers here; no request may leave this machine. Needs `npm ci` in site/ and Playwright's Chromium.
Usage: python3 tools/test_glisse_site_build.py"""
import functools, http.server, json, os, re, subprocess, sys, tempfile, threading
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
LIVE = (ROOT / "پشتیبان_رایانه.html").read_text(encoding="utf-8")
FA, EN = (json.loads((ROOT / f"site/src/copy.{x}.json").read_text(encoding="utf-8")) for x in ("fa", "en"))
CADDY = (ROOT / "deploy/Caddyfile").read_text(encoding="utf-8")
CSP = re.findall(r'header Content-Security-Policy "([^"]*)"', CADDY)[0]
PORTAL, URL = "https://portal.poshtiban.example", "https://poshtiban.example/"
bad = []


def ok(what, good, detail=""):
    print(("ok   " if good else "FAIL ") + what)
    if not good:
        bad.append(f"{what} {str(detail)[:300]}")


def build(out, **env):
    return subprocess.run([sys.executable, "tools/ops/build_glisse_site.py"], cwd=ROOT, env={**os.environ, "POSHTIBAN_OUT": str(out), **env}, capture_output=True, text=True)


def files(site, html):
    ok("title is today's title", re.search(r"<title>(.*?)</title>", LIVE)[0] in html)
    ok("description, sharing texts and icon are today's", all(t in html for t in re.findall(r'<meta (?:name="description"|property="og:[a-z_]+") content="[^"]*">|<link rel="icon"[^>]*>', LIVE)))
    ok("one canonical address, open to search engines", html.count(f'<link rel="canonical" href="{URL}">') == 1 and "noindex" not in html)
    share = re.search(r'property="og:image" content="https://poshtiban\.example/(assets/img/share\.[0-9a-f]{10}\.png)"', html)
    ok("share picture", share and (site / share[1]).is_file())
    data = [json.loads(x) for x in re.findall(r'<script type="application/ld\+json"[^>]*>(.*?)</script>', html, re.S)]
    office = json.loads(re.search(r'id="ldLocalBusiness">(.*?)</script>', LIVE, re.S)[1])
    ok("business data is today's, with the address", len(data) == 2 and {k: v for k, v in data[1].items() if k not in ("url", "image")} == office and data[1]["url"] == URL and "aggregateRating" not in data[1], data)
    ok("robots.txt and sitemap.xml", f"Sitemap: {URL}sitemap.xml" in (site / "robots.txt").read_text() and f"<loc>{URL}</loc>" in (site / "sitemap.xml").read_text())
    ok("home-screen icon", (site / "apple-touch-icon.png").read_bytes() == (ROOT / "assets/img/apple-touch-icon.png").read_bytes())
    ok("notice without JavaScript, with the phone link", 'href="tel:+982188972211"' in html.split("<noscript>")[1].split("</noscript>")[0])
    texts = {p: p.read_text(encoding="utf-8", errors="ignore") for p in site.rglob("*") if p.suffix in (".html", ".js", ".css", ".json") and "vendor" not in p.parts}
    ok("no prototype words or test data", not [p.name for p, t in texts.items() if re.search(r"نمونهٔ طراحی|design prototype|glisse-(?:lang|theme|consent)|w2\.fixture|FIXTURE TITLE|PC-ABC234|127\.0\.0\.1:5173", t)])
    for name in ("index.html", "404.html", "50x.html"):
        t = (site / name).read_text(encoding="utf-8")
        ok(f"{name}: scripts and styles only as files of this site", not re.search(r'<script(?![^>]*\bsrc="/assets/js/)(?![^>]*type="application/ld\+json")', t) and not re.search(r'\son[a-z]+=["\']|<link[^>]*stylesheet[^>]*https?:', t))
        ok(f"{name}: every file it names exists", not [u for u in re.findall(r'(?:src|href)="(/[^"?#]+)"', t) if not (site / u[1:]).is_file()])
    for name, lines in (("404.html", ("این صفحه پیدا نشد", "This page was not found")), ("50x.html", (FA["error.50x.title"], EN["error.50x.title"]))):
        t = (site / name).read_text(encoding="utf-8")
        ok(f"{name}: both languages, no app script, not for search engines", all(x in t for x in lines) and 'lang="en" dir="ltr"' in t and 'type="module"' not in t and "noindex" in t)
    # the year-long cache of deploy/Caddyfile: only names that change with their content
    cached = re.search(r"@hashed path (.*)", CADDY)[1].split()
    ok("the web server caches assets/{js,fonts,img,vendor}", cached == ["/assets/js/*", "/assets/fonts/*", "/assets/img/*", "/assets/vendor/*"], cached)
    ok("only those four folders, every file with a content hash", {p.name for p in (site / "assets").iterdir()} == {"js", "fonts", "img", "vendor"} and all(re.search(r"\.[\w-]{8,10}\.\w+$", p.name) for d in ("js", "fonts", "img") for p in (site / "assets" / d).iterdir()))
    ok("fonts are files, not fetched before the page's own style (that delays the first text)", len(list((site / "assets/fonts").glob("*.woff2"))) == 6 and 'rel="preload"' not in html and "font/woff2;base64" not in "".join(texts.values()))
    vendor = "assets/vendor/tesseract-7.0.0"
    ok("photo reader copied unchanged", {p.name: p.read_bytes() for p in (site / vendor).iterdir()} == {p.name: p.read_bytes() for p in (ROOT / vendor).iterdir()})
    notices = (site / "licenses.md").read_text(encoding="utf-8")
    ok("licences: Glisse, React, the font and the photo reader", all(f"## {n}" in notices for n in ("glisse", "react", "Vazirmatn", "tesseract.js")))
    script = CSP.split("script-src", 1)[1].split(";", 1)[0]
    ok("policy: no inline scripts, WebAssembly allowed for the photo reader", "'unsafe-inline'" not in script and "'unsafe-eval'" not in script and "'wasm-unsafe-eval'" in script)


class Server(http.server.SimpleHTTPRequestHandler):
    """The website as Caddy sends it: its policy, 404.html for unknown paths, and an API that has just gone down unless `api` says otherwise."""
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".woff2": "font/woff2", ".webp": "image/webp"}
    api, asked = {}, []

    def log_message(self, *a): pass

    def end_headers(self):
        self.send_header("Content-Security-Policy", CSP)
        super().end_headers()

    def answer(self):
        self.asked.append(self.path)
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        status, body = self.api.get(self.path, (502, {"error": "unavailable"}))
        self.send_response(status); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(json.dumps(body).encode())

    def do_POST(self): self.answer()

    def do_GET(self):
        if self.path.startswith("/api/"): return self.answer()
        self.asked.append(self.path)
        if not Path(self.translate_path(self.path)).exists():
            page = (Path(self.directory) / "404.html").read_bytes()
            self.send_response(404); self.send_header("Content-Type", "text/html; charset=utf-8"); self.end_headers(); return self.wfile.write(page)
        super().do_GET()


def browser(site, one_file):
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Server, directory=str(site)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    home = f"http://127.0.0.1:{srv.server_port}/"
    Server.api = {"/api/presence": (200, {"online": 2, "freeNow": 1, "urgentFeeCredits": 30, "urgentMinutes": 15, "visitFeeCredits": 50}), "/api/auth/get-session": (200, None)}
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--no-proxy-server"])

        def page(js=True, dark=False, keep=None, **k):
            c = b.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce", java_script_enabled=js, color_scheme="dark" if dark else "light", **k)
            if keep: c.add_init_script(f"for (const [k, v] of Object.entries({json.dumps(keep)})) localStorage.setItem(k, v)")
            g = c.new_page(); g.set_default_timeout(20000); g.errors, g.away = [], []
            g.on("pageerror", lambda e: g.errors.append(str(e)))
            g.on("console", lambda m: g.errors.append(m.text) if m.type == "error" and "status of 502" not in m.text else None)
            g.on("request", lambda r: g.away.append(r.url) if r.url.startswith("http") and not r.url.startswith(home) else None)
            return g

        def clean(what, g): ok(f"{what}: no page error, nothing blocked, nothing sent elsewhere", not g.errors and not g.away, g.errors + g.away)

        Server.asked.clear(); g = page(); g.goto(home); g.get_by_text(FA["presence.tile.online"].replace("{n}", "۲")).first.wait_for()
        ok("page load leaves the guide, English and the photo reader alone", not [u for u in Server.asked if re.search(r"vendor|guide|copy\.en|photo", u)], Server.asked)
        ok("links open the portal of this domain", g.locator("#plans a").first.get_attribute("href") == PORTAL + "/customer/credits?lang=fa")
        g.get_by_role("button", name=FA["consent.btn.essential"], exact=True).click()
        g.locator("#problem").fill("کامپیوترم کند شده"); g.locator("#check form button[type=submit]").first.click(); g.locator(".answer-card").wait_for(); ok("the guide answers", True)
        g.locator("#check .segrow").get_by_role("radio", name=FA["ai.tab.vision"]).click(force=True)
        g.locator("input[type=file]").set_input_files(ROOT / "tools/ai_eval/fixtures/bsod-memory-management.png"); g.get_by_role("button", name=FA["ai.photo.btn"], exact=True).click()
        g.locator(".answer-card").wait_for(); ok("a photo is read with our own files", "MEMORY_MANAGEMENT" in g.locator(".answer-card").inner_text())
        ok("after «essential only» the browser holds only that choice", g.evaluate("(async () => [Object.keys(localStorage), (await indexedDB.databases()).length, document.cookie, (await caches.keys()).length])()") == [["poshtiban_consent"], 0, "", 0])
        # the API is down: no fake success, the text stays
        Server.api = {}; g.get_by_role("button", name=FA["header.remote.long"], exact=True).first.click()
        g.locator("#remote-name").fill("مشتری آزمایشی"); g.locator("#remote-phone").fill("09120000000"); g.locator("#remote-problem").fill("متن آزمایشی"); g.locator("#remote-consent").check(force=True); g.locator("button[form=remote-form]").click()
        g.locator("#remote-form [role=alert]").filter(has_text=re.compile(r"\S")).first.wait_for()
        ok("server down: the form says so and keeps the text", g.locator("#remote-problem").input_value() == "متن آزمایشی" and not g.locator(".code").count())
        clean("whole visit", g)

        yes = {"poshtiban_consent": json.dumps({"v": re.search(r"VERSION = '([^']+)'", (ROOT / "assets/js/site/consent.js").read_text())[1], "prefs": True}), "poshtiban_theme": "dark", "poshtiban_lang": "en"}
        first = "new MutationObserver((l, o) => { if (document.body) { window.first = [document.documentElement.dataset.theme, document.documentElement.lang, document.documentElement.dir]; o.disconnect(); } }).observe(document, { childList: true, subtree: true })"
        g = page(keep=yes); g.add_init_script(first); g.goto(home); g.get_by_role("heading", name=EN["help.title"]).wait_for()
        ok("a kept theme and language are there before the first paint", g.evaluate("window.first") == ["dark", "en", "ltr"], g.evaluate("window.first")); ok("English title", g.title() == EN["meta.title"]); clean("kept choices", g)
        g = page(); g.goto(home + "?lang=en#privacy"); g.locator("dialog[open] .legal").wait_for(); ok("?lang=en and #privacy", g.evaluate("document.documentElement.lang") == "en"); clean("addresses", g)
        g = page(); g.goto(home + "#remote-support"); g.wait_for_timeout(900); ok("today's section addresses still work", abs(g.locator("#remote").bounding_box()["y"]) < 200)
        g = page(); g.route("**/copy.en*", lambda r: r.abort()); g.goto(home + "?lang=en"); g.get_by_role("heading", name=FA["help.title"]).wait_for(); ok("English cannot be downloaded: the Persian page works", g.evaluate("document.documentElement.dir") == "rtl")
        g = page(js=False); g.goto(home); ok("without JavaScript: the page, prices and the phone notice", g.locator("#noscriptNotice").is_visible() and g.get_by_text("۱٬۹۹۵٬۰۰۰").first.is_visible())
        g = page(dark=True); r = g.goto(home + "no/such/page"); ok("unknown address: a real 404 page with its style", r.status == 404 and g.locator(".cta").first.evaluate("e => getComputedStyle(e).borderRadius") == "99px" and g.evaluate("document.documentElement.dataset.theme") == "dark")
        ok("404 page: only the missing page itself is reported", all("404" in e for e in g.errors), g.errors)

        # dropdowns: the whole field opens the list, the arrow stands at the end side, no text runs over it
        fields = """() => [...document.querySelectorAll('dialog[open] .lg-select')].map((f) => { const s = f.querySelector('select'), a = f.querySelector('svg').getBoundingClientRect(), F = f.getBoundingClientRect(), S = s.getBoundingClientRect(), c = getComputedStyle(s), x = document.createElement('canvas').getContext('2d'); x.font = c.font;
            const end = c.direction === 'rtl' ? a.left - F.left : F.right - a.right, pad = parseFloat(c.direction === 'rtl' ? c.paddingLeft : c.paddingRight);
            return { full: Math.abs(F.width - S.width) < 3, arrow: end >= 0 && end < 20 && pad >= 30, text: x.measureText(s.selectedOptions[0].text).width <= S.width - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) + 1 }; })"""
        for w in (1440, 1000, 375, 320):
            for lang, T in (("fa", FA), ("en", EN)):
                g = page(); g.set_viewport_size({"width": w, "height": 860}); g.goto(home + "?lang=" + lang)
                g.get_by_role("button", name=T["header.remote.long"], exact=True).first.evaluate("e => e.click()"); g.locator("#remote-name").wait_for(); got = g.evaluate(fields)
                side = g.evaluate("(() => { const b = document.querySelector('dialog[open] .lg-modal-body'); return b.scrollWidth - b.clientWidth })()")
                ok(f"dropdowns of the remote form, {w} {lang}", len(got) == 4 and side <= 0 and all(x["full"] and x["arrow"] and (x["text"] or w == 320) for x in got), (got, side))   # the smallest phone may shorten a long choice with "…"
                g.keyboard.press("Escape"); g.locator("#remote-name").wait_for(state="hidden"); g.get_by_role("button", name=T["header.remote.long"], exact=True).first.wait_for(state="attached")
                g.evaluate("document.querySelectorAll('details').forEach((d) => { d.open = true; })"); tight = g.evaluate("[...document.querySelectorAll('summary')].filter((s) => { const r = document.createRange(); r.selectNodeContents(s); return s.getBoundingClientRect().bottom - r.getBoundingClientRect().bottom < 6 }).length")
                ok(f"fold-outs: space between question and answer, {w} {lang}", tight == 0, tight)

        # the open list: its own colours, never the browser's (Windows draws it white, also on a dark page)
        listed = """() => { const s = document.querySelector('dialog[open] .lg-select select'), lum = (c) => { const v = c.match(/[\\d.]+/g).map(Number); if (v.length > 3 && v[3] < 1) return NaN; const [r, g, b] = v.map((x) => (x /= 255) <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
            const list = CSS.supports('selector(::picker(select))') ? getComputedStyle(s, '::picker(select)').backgroundColor : null;
            return { list, worst: Math.min(...[...s.options].map((o) => { const c = getComputedStyle(o), a = lum(c.color), b = lum(c.backgroundColor); return Number.isNaN(b) ? 0 : (Math.max(a, b) + .05) / (Math.min(a, b) + .05); })), tall: Math.min(...[...s.options].map((o) => o.getBoundingClientRect().height)), inside: [...s.options].every((o) => { const r = o.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.width > 0; }) }; }"""
        for dark in (False, True):
            for w in (1280, 320):
                g = page(dark=dark); g.set_viewport_size({"width": w, "height": 860}); g.goto(home); g.get_by_role("button", name=FA["header.remote.long"], exact=True).first.evaluate("e => e.click()")
                s = g.locator("dialog[open] .lg-select select").first; s.click(); g.wait_for_timeout(200); got = g.evaluate(listed)
                ok(f"open list readable and in the page's style, {'dark' if dark else 'light'} {w}", got["worst"] >= 4.5 and got["list"] and got["tall"] >= 40 and got["inside"], got)
                was = s.input_value(); g.keyboard.press("ArrowDown"); g.keyboard.press("Enter"); moved = s.input_value() != was; s.click(); g.keyboard.press("Escape"); g.wait_for_timeout(200)
                ok("arrow and Enter choose; Escape closes the list, not the window", moved and g.locator("dialog[open]").count() == 1)

        # the one-file page, from disk
        g = page(); g.goto(one_file.as_uri()); g.locator("#problem").fill("کامپیوترم کند شده"); g.locator("#check form button[type=submit]").first.click(); g.locator(".answer-card").wait_for(); ok("one file: opens from disk and the guide answers", True)
        g.get_by_role("button", name="English", exact=True).click(); g.get_by_role("heading", name=EN["help.title"]).wait_for(); g.get_by_role("button", name="فارسی", exact=True).click(); g.get_by_role("heading", name=FA["help.title"]).wait_for()
        g.locator("#check .segrow").get_by_role("radio", name=FA["ai.tab.vision"]).click(force=True); g.locator("input[type=file]").set_input_files(ROOT / "tools/ai_eval/fixtures/bsod-memory-management.png"); g.get_by_role("button", name=FA["ai.photo.btn"], exact=True).click()
        g.locator(".answer-card").wait_for(); ok("one file: says photo reading is off", FA["ai.ocr.offline"] in g.locator(".answer-card").inner_text())
        g.get_by_role("button", name=FA["header.remote.long"], exact=True).first.click(); g.locator("#remote-name").fill("مشتری آزمایشی"); g.locator("#remote-phone").fill("09120000000"); g.locator("#remote-problem").fill("متن"); g.locator("#remote-consent").check(force=True); g.locator("button[form=remote-form]").click()
        g.locator("#remote-form [role=alert]").filter(has_text=re.compile(r"\S")).first.wait_for(); ok("one file: a form says there is no connection", not g.locator(".code").count()); clean("one file", g)
        b.close()
    srv.shutdown()


with tempfile.TemporaryDirectory() as d:
    out, one = Path(d) / "site/index.html", Path(d) / "offline.html"
    (out.parent / "assets/js").mkdir(parents=True); (out.parent / "assets/js/old.0123456789.js").write_text("old"); (out.parent / "keep.txt").write_text("mine")
    for r in (build(out, POSHTIBAN_BUILD_MODE="production", POSHTIBAN_PORTAL_BASE=PORTAL), build(one, POSHTIBAN_BUILD_MODE="")):
        if r.returncode: sys.exit(f"FAIL build: {r.stdout[-600:]}{r.stderr[-600:]}")
    ok("a new build removes old scripts and touches nothing else", not (out.parent / "assets/js/old.0123456789.js").exists() and (out.parent / "keep.txt").read_text() == "mine")
    files(out.parent, out.read_text(encoding="utf-8"))
    ok("one file: no file beside it", not re.search(r'<script[^>]*\ssrc=|<link[^>]*stylesheet', one.read_text(encoding="utf-8")))
    for wrong in ("http://portal.poshtiban.example", "https://poshtiban.example", ""):
        ok(f"portal address refused: {wrong or 'missing'}", build(Path(d) / "x/index.html", POSHTIBAN_BUILD_MODE="production", POSHTIBAN_PORTAL_BASE=wrong).returncode != 0)
    browser(out.parent, one)
print("PASS" if not bad else "FAIL:\n- " + "\n- ".join(bad))
sys.exit(1 if bad else 0)
