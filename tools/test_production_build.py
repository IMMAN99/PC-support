#!/usr/bin/env python3
"""LA: the production website build (tools/ops/assemble_offline.py with POSHTIBAN_BUILD_MODE=production).
Checks: real title, same-origin API, the portal address, no script/stylesheet from another site (W1-18), photo text
reading (Tesseract) loaded from the site's own assets/vendor/ folder only on use (page load requests nothing there), and no page errors. Usage: python3 tools/test_production_build.py"""
import fnmatch, asyncio, base64, functools, hashlib, http.server, json, os, re, subprocess, sys, tempfile, threading
from html.parser import HTMLParser
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
SOURCE_TITLE = re.search(r"<title>(.*?)</title>", (ROOT / "پشتیبان_رایانه.html").read_text(encoding="utf-8")).group(1)


def build(out: Path, **env) -> subprocess.CompletedProcess:
    e = {**os.environ, "POSHTIBAN_BUILD_MODE": "production", "POSHTIBAN_OUT": str(out), **env}
    return subprocess.run([sys.executable, "tools/ops/assemble_offline.py"], cwd=ROOT, env=e, capture_output=True, text=True)


async def guide_on_first_use(browser, origin):
    """Nothing of the guide loads with the page; a blocked load shows the busy state, then the call / remote-support fallback; the next
    question tries again and is answered; opening the chat alone already loads it, once."""
    out, seen, block = {}, [], [True]
    pg = await browser.new_page()
    async def route(r):
        seen.append(r.request.url.split("/")[-1].split(".")[0])
        await asyncio.sleep(0.3)
        await (r.abort() if block[0] else r.continue_())
    await pg.route(re.compile(r"/assets/js/(guide-knowledge|local-guide)\."), route)
    await pg.goto(origin + "/index.html"); await pg.wait_for_timeout(400)
    out["loaded"] = list(seen)
    ask = """async q => { window.LOCAL_THINK_MS = 0; document.getElementById('aiChatDrawerInput').value = q; const done = handleAiChatSubmit();
        const busy = !!document.querySelector('.pp-ai-think'); await done; const last = document.getElementById('aiChatHistoryContainer').lastElementChild;
        return busy + (last.querySelector('.pp-ai-src') ? ' answer' : last.querySelector('a[href^="tel:"]') ? ' fallback' : ' nothing'); }"""
    await pg.evaluate("toggleAiDrawer(true)")
    r = await pg.evaluate(ask, "کامپیوترم روشن نمی‌شود")
    out["failed"] = r.removeprefix("true ")
    block[0] = False
    out["answer"] = await pg.evaluate(ask, "کامپیوترم روشن نمی‌شود") == "true answer"
    await pg.close()
    pg = await browser.new_page(); seen.clear()
    await pg.route(re.compile(r"/assets/js/(guide-knowledge|local-guide)\."), route)
    await pg.goto(origin + "/index.html")
    await pg.evaluate("toggleAiDrawer(true); toggleAiDrawer(false); toggleAiDrawer(true)"); await pg.wait_for_timeout(900)
    out["opened"] = len(seen)
    out["main"] = await pg.evaluate("""async () => { window.LOCAL_THINK_MS = 0; document.getElementById('aiProblemInput').value = 'لپ‌تاپم خیلی داغ می‌شه';
        await runAiTextDiagnosis(); return document.getElementById('diagReportCard').innerText.includes('راهنمای داخلی سایت (بدون'); }""")
    await pg.close()
    return out


class Leftover(HTMLParser):
    """Persian words a reader or a search engine gets outside lang="fa" parts: text, shown attributes, JSON-LD. Form values stay Persian: they go to our staff."""
    def __init__(self, page):
        super().__init__(); self.stack, self.found = [], []; self.feed(page)
    def handle_starttag(self, tag, attrs):
        a = dict(attrs); fa = a["lang"] == "fa" if "lang" in a else bool(self.stack and self.stack[-1][1])
        if not fa: self.found += [f"{tag} {k}: {a[k][:40]}" for k in ("title", "alt", "placeholder", "aria-label", "content") if re.search("[ء-ی۰-۹]", a.get(k) or "")]
        if tag not in ("area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"): self.stack.append((tag, fa, a.get("type")))
    def handle_endtag(self, tag):
        while any(t[0] == tag for t in self.stack) and self.stack.pop()[0] != tag: pass
    def handle_data(self, data):
        tag, fa, kind = self.stack[-1] if self.stack else ("", False, None)
        if not fa and (tag not in ("script", "style") or kind == "application/ld+json") and re.search("[ء-ی۰-۹]", data): self.found.append(f"{tag}: {data.strip()[:40]}")


def english_file(site, html):
    """/en/index.html as a file: English without running anything, its own address, the same scripts and the same inline script as the Persian page."""
    en, out, base = (site / "en/index.html").read_text(encoding="utf-8"), [], "https://poshtiban.example/"
    if '<html lang="en" dir="ltr"' not in en or '<html lang="fa" dir="rtl"' not in html: out.append("html lang / dir")
    if left := Leftover(en).found: out.append(f"Persian left: {left[:8]}")
    if len(Leftover(html.replace('<html lang="fa"', "<html", 1)).found) < 300: out.append("the leftover check finds nothing on the Persian page either")
    for page, own, other, locale in ((html, base, "en_US", "fa_IR"), (en, base + "en/", "fa_IR", "en_US")):
        for tag in (f'<link rel="canonical" href="{own}">', f'<meta property="og:url" content="{own}">', f'<meta property="og:locale" content="{locale}">', f'<meta property="og:locale:alternate" content="{other}">',
                    f'<link rel="alternate" hreflang="fa" href="{base}">', f'<link rel="alternate" hreflang="en" href="{base}en/">', f'<link rel="alternate" hreflang="x-default" href="{base}">'):
            if page.count(tag) != 1: out.append(f"{own}: {page.count(tag)} x {tag}")
    ld = [json.loads(x) for x in re.findall(r'<script type="application/ld\+json"[^>]*>(.*?)</script>', en, re.S)]
    if [(x["@type"], x.get("inLanguage")) for x in ld] != [("WebSite", "en"), ("LocalBusiness", None)] or ld[1]["url"] != base or ld[1]["address"]["addressLocality"] != "Tehran": out.append(f"JSON-LD {ld}")
    boot = [re.search(r'<script id="designStep4ThemeBoot">(.*?)</script>', p, re.S).group(1) for p in (html, en)]
    if boot[0] != boot[1]: out.append("the two pages have different inline scripts")
    files = [re.findall(r'(?:src|href)="(/?assets/[^"]+)"|url\((/?assets/[^)]+)\)', p) for p in (html, en)]
    for a, b in files[0] + files[1]:
        if not (a or b).startswith("/") or not (site / (a or b)[1:]).is_file(): out.append(f"address of a file: {a or b}")
    tag = re.findall(r'<script data-i18n-inline src="(/assets/js/en\.[0-9a-f]{10}\.js)"></script>', en)
    if len(tag) != 1 or len(files[1]) != len(files[0]) + 1: out.append(f"English dictionary on /en/: {tag}")
    sitemap = (site / "sitemap.xml").read_text()
    if any(f"<loc>{u}</loc>" not in sitemap for u in (base, base + "en/")) or sitemap.count(f'hreflang="en" href="{base}en/"') != 2 or sitemap.count(f'hreflang="fa" href="{base}"') != 2: out.append("sitemap")
    cache = re.search(r"@page path (.*)", (ROOT / "deploy/Caddyfile").read_text())[1].split()
    if not {"/", "/en/", "/*.html"} <= set(cache): out.append(f"no-cache paths {cache}")
    return out


CONSENT = re.search(r"VERSION = '([^']+)'", (ROOT / "assets/js/site/consent.js").read_text(encoding="utf-8"))[1]


async def two_addresses(browser, origin):
    """In the browser: /en/ without JavaScript and without en.js, old ?lang links, the stored choice, the language button and its question."""
    out, path = [], lambda pg: pg.url.removeprefix(origin)
    async def check(name, got, want):
        if got != want: out.append(f"{name}: {got!r}, expected {want!r}")
    async def shown(pg):
        await pg.wait_for_load_state("load")
        return await pg.evaluate("[document.documentElement.lang, document.documentElement.dir, curLang(), getComputedStyle(document.querySelector('main')).visibility, document.querySelector('h1').innerText.slice(0, 5), !!document.getElementById('i18nNotice')]")
    EN, FA = ["en", "ltr", "en", "visible", "A sma", False], ["fa", "rtl", "fa", "visible", "عیب‌ی", False]
    ctx = await browser.new_context(java_script_enabled=False); pg = await ctx.new_page(); await pg.goto(origin + "/en/")
    await check("no script", [await pg.locator("h1").first.inner_text() != "", await pg.locator("#stripPresenceTitle").inner_text()], [True, "Technician status isn't known right now"]); await ctx.close()
    yes = "localStorage.getItem('poshtiban_consent') || localStorage.setItem('poshtiban_consent', JSON.stringify({v: '" + CONSENT + "', region: 'other', prefs: true}));"
    async def visit(url, lang=None, **kw):
        c = await browser.new_context(**kw)
        await c.add_init_script(yes + (f"localStorage.getItem('poshtiban_lang') || localStorage.setItem('poshtiban_lang', '{lang}');" if lang else ""))
        p = await c.new_page(); p.hops = []
        p.on("framenavigated", lambda f: p.hops.append(f.url.removeprefix(origin)))
        await p.goto(origin + url, wait_until="commit")
        await p.wait_for_timeout(900)
        return p
    for url, lang, want, state in (("/", None, "/", FA), ("/en/", None, "/en/", EN), ("/?lang=en", None, "/en/", EN), ("/?a=1&lang=en#faq", None, "/en/?a=1#faq", EN), ("/?lang=fa", "en", "/?lang=fa", FA),
                                   ("/en/?lang=fa#faq", "en", "/?lang=fa#faq", FA), ("/en/?lang=en", "fa", "/en/?lang=en", EN), ("/#faq", "en", "/en/#faq", EN), ("/en/", "fa", "/en/", EN), ("/?lang=de", None, "/", FA)):
        pg = await visit(url, lang)
        await check(f"open {url} (stored {lang})", [path(pg), await shown(pg)], [want, state])
        if len(pg.hops) > 2 + url.endswith("lang=de"): out.append(f"open {url}: {pg.hops}")
        await pg.context.close()
    # a crawler keeps nothing and sends no choice: Persian at /, no second address
    pg = await visit("/", locale="en-US"); await check("English browser at /", pg.hops, ["/"])
    # the button: the other address, the choice kept, the #hash carried, one history entry; nothing typed: no question
    await pg.evaluate("location.hash = '#faq'"); before = await pg.evaluate("history.length")
    await pg.click("#langToggleBtn"); await pg.wait_for_url("**/en/#faq"); await check("button to English", [await shown(pg), await pg.evaluate("[localStorage.getItem('poshtiban_lang'), history.length]")], [EN, ["en", before]])
    await pg.click("#langToggleBtn"); await pg.wait_for_url(origin + "/#faq"); await check("button to Persian", [await shown(pg), await pg.evaluate("localStorage.getItem('poshtiban_lang')")], [FA, "fa"])
    # something typed: the question; Esc and "stay" keep the text, "change" goes
    for where, title in (("/", "زبان سایت عوض شود؟"), ("/en/", "Change the language?")):
        await pg.goto(origin + where); await pg.wait_for_timeout(300)
        await pg.evaluate("document.getElementById('remoteProblemInput').value = 'printer'")
        for leave in ("Escape", "stay"):
            await pg.click("#langToggleBtn"); await pg.wait_for_timeout(150)
            await check(f"{where} question", await pg.evaluate("[layerTop()?.id, document.getElementById('langLeaveTitle').innerText, document.activeElement.id]"), ["langLeaveModal", title, "langLeaveTitle"])
            await (pg.keyboard.press("Escape") if leave == "Escape" else pg.click("#langLeaveModal .pp-btn")); await pg.wait_for_timeout(100)
            await check(f"{where} {leave}", [path(pg), await pg.evaluate("[layerTop()?.id ?? null, document.getElementById('remoteProblemInput').value, document.activeElement.id]")], [where, [None, "printer", "langToggleBtn"]])
        await pg.click("#langToggleBtn"); await pg.click("#langLeaveModal .pp-btn-ghost"); await pg.wait_for_url(origin + ("/en/" if where == "/" else "/"))
    # an example question goes into the box in the page's language
    await pg.goto(origin + "/en/"); await pg.wait_for_timeout(300)
    asks = await pg.evaluate("[...document.querySelectorAll('[data-ask-key^=\"ai.example\"]')].map(b => { setAiPromptSnippet(b); return document.getElementById('aiProblemInput').value; })")
    if len(asks) != 3 or any(not a or re.search("[ء-ی]", a) for a in asks): out.append(f"example questions {asks}")
    await pg.context.close()
    # first visit at /en/: an English banner; accepting keeps English for the next visit at /, refusing keeps nothing
    for button, kept, later in (("#consentAccept", "en", "/en/"), ("#consentReject", None, "/")):
        c = await browser.new_context(); pg = await c.new_page(); await pg.goto(origin + "/en/"); await pg.wait_for_timeout(300)
        banner = await pg.inner_text("#consentBanner"); await pg.click(button)
        stored = await pg.evaluate("localStorage.getItem('poshtiban_lang')"); await pg.goto(origin + "/", wait_until="commit"); await pg.wait_for_timeout(900)
        await check(f"{button} at /en/", [bool(re.search("[ء-ی]", banner)), stored, path(pg)], [False, kept, later]); await c.close()
    # en.js lost once: asked again, everything English; lost for good: the page stays English and left to right, with the notice
    for lost, notice in ((1, False), (99, True)):
        c = await browser.new_context(); pg = await c.new_page(); n = [0]
        async def route(r):
            n[0] += 1
            await (r.abort() if n[0] <= lost else r.continue_())
        await pg.route(re.compile(r"/assets/js/en\."), route); await pg.goto(origin + "/en/"); await pg.wait_for_timeout(900)
        await check(f"en.js lost {lost}x", [await shown(pg), n[0]], [EN[:5] + [notice], 2])
        if not notice: await check("texts after the second try", await pg.inner_text("#stripPresenceTitle"), "Technician status isn't known right now")
        await c.close()
    return out


async def map_in_its_frame(browser, site):
    """With the exact headers of deploy/Caddyfile and a fake Neshan: the sandboxed frame draws, reports positions, can't reach the page, asks only Neshan."""
    sys.path.insert(0, str(ROOT / "tools/ops"))
    from rehearse_production import caddy_headers
    hs, asked, out, tiles, slow = caddy_headers(), [], [], [True], [0]
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==")
    async def serve(r):
        path = r.request.url.split("/", 3)[3].split("?")[0]
        if not r.request.url.startswith("https://site.example/"):
            asked.append(r.request.url)
            await asyncio.sleep(slow[0])
            if "/quota" in r.request.url: return await r.fulfill(status=204 if tiles[0] else 403, headers={"access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*"})   # Neshan's own "key is good" answer
            return await (r.fulfill(body=png, content_type="image/png", headers={"access-control-allow-origin": "*"}) if tiles[0] else r.abort())
        if path == "": return await r.fulfill(body="<!doctype html><p id=secret>x</p>", content_type="text/html")
        head = {**hs["common"], "Content-Security-Policy": hs["site"]}
        for l in hs["late"]:
            if not l["paths"] or any(fnmatch.fnmatch("/" + path, p) for p in l["paths"]): head[l["name"]] = l["value"]
        kind = {"html": "text/html", "js": "text/javascript", "css": "text/css", "png": "image/png"}[path.rsplit(".", 1)[1]]
        await r.fulfill(body=(site / path).read_bytes(), headers={**head, "Content-Type": kind})
    for works, wait in ((True, 0), (True, 11), (False, 0)):   # 11 s: a first answer as slow as on the owner's connection (2026-12-24)
        tiles[0], slow[0] = works, wait
        pg = await browser.new_page(); notes = []
        pg.on("console", lambda m: notes.append(m.text) if m.type == "error" and "ERR_FAILED" not in m.text and "status of 403" not in m.text else None)
        await pg.route("**/*", serve); await pg.goto("https://site.example/")
        got = await pg.evaluate("""() => new Promise(done => { const got = [], f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts'); f.width = f.height = 400; f.src = '/map.html';
            addEventListener('message', e => { if (e.source !== f.contentWindow) return; got.push([e.data.type, e.origin, e.data.byUser, e.data.lat && Math.round(e.data.lat * 1000) / 1000]);
              if (e.data.type === 'loaded') f.contentWindow.postMessage({ type: 'init', key: 'web.' + '0123456789abcdef'.repeat(2), lat: 35.7, lng: 51.4, dark: false }, '*');
              if (e.data.type === 'ready') f.contentWindow.postMessage({ type: 'go', lat: 35.75, lng: 51.42 }, '*');
              if (e.data.type === 'failed' || e.data.type === 'moved' && e.data.lat > 35.74) done(got); });
            document.body.append(f); setTimeout(() => done(got), 26000); })""")
        want = [["loaded", "null", None, None], ["ready", "null", None, None], ["moved", "null", False, 35.75]] if works else [["loaded", "null", None, None], ["failed", "null", None, None]]
        if got != want: out.append(f"works={works} after {wait}s: {got}")
        if notes: out.append(f"works={works}: {notes[:3]}")
        await pg.close()
    if not asked or any(not re.match(r"https://(\w+\.)?neshan\.org/", u) for u in asked): out.append(f"asked {sorted(set(asked))[:5]}")
    return out


async def main():
    bad = []
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "site" / "index.html"
        r = build(out, POSHTIBAN_PORTAL_BASE="https://portal.poshtiban.example")
        if r.returncode != 0:
            raise SystemExit(f"FAIL build: {r.stderr[-400:]}")
        html = out.read_text(encoding="utf-8")
        if chars := re.findall(r">\s*([✕✖×✦⋯⋮])\s*</(?:button|div|span)>", html): bad.append(f"text characters used as icons (use an #ic- symbol): {chars}")
        if f"<title>{SOURCE_TITLE}</title>" not in html: bad.append("title is not the site's own title")
        if "پیش‌نمایش آفلاین" in re.search(r"<title>(.*?)</title>", html).group(1): bad.append("offline-preview title in production")
        cfg = re.search(r'<script type="application/json" id="poshtiban-config">(\{.*?\})</script>', html)
        # Task 21: the config block carries the hashed English dictionary (same origin path; the boot script validates it)
        en_files = sorted((out.parent / "assets/js").glob("en.*.js"))
        en_url = "/assets/js/" + en_files[0].name if len(en_files) == 1 else None
        worker_files = sorted((out.parent / "assets/js").glob("human-check-worker.*.js"))
        worker_url = "/assets/js/" + worker_files[0].name if len(worker_files) == 1 else None   # the config must point at the emitted, hashed worker
        # the built-in guide is not a page script: the config names its two hashed files, in load order, and app.js loads them on first use
        guide_urls = ["/assets/js/" + f.name for n in ("guide-knowledge", "local-guide") for f in (out.parent / "assets/js").glob(n + ".*.js")]
        if len(guide_urls) != 2 or re.search(r'<script[^>]*src="[^"]*(guide-knowledge|local-guide)', html): bad.append(f"guide files {guide_urls} / a script tag loads them with the page")
        if not cfg or json.loads(cfg.group(1)) != {"apiBase": "", "portalBase": "https://portal.poshtiban.example", "i18n": {"en": en_url, "page": "/en/"}, "humanCheckWorker": worker_url, "guide": guide_urls}: bad.append(f"config {cfg and cfg.group(1)} dictionary {en_files}")
        if len(en_files) == 1:
            src = (ROOT / "assets/i18n/en.js").read_bytes()
            if en_files[0].read_bytes() != src or not re.fullmatch(r"en\.%s\.js" % hashlib.sha256(src).hexdigest()[:10], en_files[0].name): bad.append("dictionary file is not assets/i18n/en.js under its content hash")
        if re.search(r'<script[^>]*src="[^"]*/en\.', html) or "<script data-i18n-inline" in html: bad.append("production page links or inlines the dictionary (the boot script loads it from the config)")
        if '<meta property="og:locale" content="fa_IR">' not in html: bad.append("static og:locale is not fa_IR")
        if "<noscript>" not in html or 'href="tel:+982188972211"' not in html.split("<noscript>")[1].split("</noscript>")[0]: bad.append("no <noscript> notice with the tel: link")
        if re.search(r'<script[^>]*\ssrc=["\']https?:', html, re.I): bad.append("external <script src>")
        if re.search(r'<link[^>]*rel=["\']stylesheet["\'][^>]*href=["\']https?:', html, re.I): bad.append("external stylesheet")
        if 'content="production"' not in html: bad.append("no production build marker")
        # QA-1 (S-01/P-01): scripts and fonts are separate files; the only inline script is allowed by the Caddyfile hash
        js = sorted(p.name for p in (out.parent / "assets/js").glob("*.js"))
        fonts = sorted(p.name for p in (out.parent / "assets/fonts").glob("*.woff2"))
        js = [n for n in js if not n.startswith("en.")]     # the dictionary is checked above; 13 files, two of them the human check and its worker, one the map frame
        if len(js) != 13 or len(fonts) != 6 or sum(bool(re.fullmatch(r"human-check(-worker)?\.[0-9a-f]{10}\.js", n)) for n in js) != 2: bad.append(f"emitted files js={js} fonts={fonts}")
        if any(re.match("provider-contract|mock-provider", n) for n in js) or re.search("provider-contract|mock-provider", html): bad.append("test-only AI scripts are published")
        if "base64," in html and "font/woff2;base64" in html: bad.append("fonts still inline")
        inline = [m.group(1) for m in re.finditer(r'<script(?![^>]*\bsrc=)(?![^>]*type="application/(?:ld\+)?json")[^>]*>(.*?)</script>', html, re.S)]
        site_csp = re.findall(r'header Content-Security-Policy "([^"]*)"', (ROOT / "deploy/Caddyfile").read_text())[0]
        for body in inline:
            h = "'sha256-" + base64.b64encode(hashlib.sha256(body.encode("utf-8")).digest()).decode() + "'"
            if h not in site_csp: bad.append(f"inline script hash {h} is not in deploy/Caddyfile's website CSP")
        if "'unsafe-inline'" in site_csp.split("script-src", 1)[1].split(";", 1)[0]: bad.append("script-src allows 'unsafe-inline'")
        # the map: Neshan's files exactly as recorded, used by map.html only
        vend_map = ROOT / "assets/vendor/neshan-leaflet-1.0.8"
        sums = dict(reversed(l.split()) for l in re.search(r"```\n(.*?)```", (vend_map / "README.md").read_text(), re.S)[1].splitlines())
        if len(sums) != 5 or any(hashlib.sha256((out.parent / vend_map.relative_to(ROOT) / n).read_bytes()).hexdigest() != h for n, h in sums.items()): bad.append("Neshan files differ from their checksums")
        page = (out.parent / "map.html").read_text(encoding="utf-8") if (out.parent / "map.html").is_file() else ""
        if "{{" in page or any(not (out.parent / u.lstrip("/")).is_file() for u in re.findall(r'(?:src|href)="([^"]+)"', page)) or page.count("<script") != 2: bad.append("map.html is missing or names a file that is not there")
        if re.search(r'<(script|link)[^>]*neshan', html): bad.append("the main page loads Neshan's code")
        # QA-1 SEO-01/02, L-01/02: search files, error pages, icon, share image and business data for https://poshtiban.example/
        site = out.parent
        for f in ("robots.txt", "sitemap.xml", "404.html", "50x.html", "apple-touch-icon.png"):
            if not (site / f).is_file(): bad.append(f"missing {f}")
        if "Sitemap: https://poshtiban.example/sitemap.xml" not in (site / "robots.txt").read_text(): bad.append("robots.txt sitemap line")
        if '<link rel="canonical" href="https://poshtiban.example/">' not in html: bad.append("canonical")
        share = re.search(r'<meta property="og:image" content="https://poshtiban\.example/(assets/img/share\.[0-9a-f]{10}\.png)">', html)
        if not share or not (site / share.group(1)).is_file(): bad.append("og:image")
        lb = json.loads(re.search(r'<script type="application/ld\+json" id="ldLocalBusiness">(.*?)</script>', html, re.S).group(1))
        if lb.get("@type") != "LocalBusiness" or lb.get("url") != "https://poshtiban.example/" or "aggregateRating" in lb: bad.append(f"LocalBusiness {lb}")
        for page_name, lines in (("404.html", ("صفحه پیدا نشد", "This page was not found")), ("50x.html", ("سایت الان در دسترس نیست", "The site is not available right now"))):
            t = (site / page_name).read_text(encoding="utf-8")
            if not all(x in t for x in lines) or 'lang="en" dir="ltr"' not in t or "<script" in t: bad.append(f"{page_name}: needs the Persian and English lines, an English block and no script")
        # the legal texts also have their own address: same words as the window on the home page, a date, no script, in the sitemap
        for name, source in (("privacy", "customer-privacy"), ("terms", "customer-terms"), ("cookies", "cookies")):
            f = site / f"{name}.html"
            if not f.is_file(): bad.append(f"missing {name}.html"); continue
            t = f.read_text(encoding="utf-8")
            md = (ROOT / "policies" / f"{source}.fa.md").read_text(encoding="utf-8")
            heads = [l.lstrip("# ").strip() for l in md.splitlines() if l.startswith("#")]
            if not all(h in t for h in heads) or not re.search("آخرین به‌روزرسانی: [۰-۹]+ \\S+ ۱۴[۰-۹]{2}", t) or "<script" in t or "{{" in t or t.count("<h1>") != 1: bad.append(f"{name}.html content")
            if any(not (site / u).is_file() for u in re.findall(r"url\((?!data:)/?([^)]+)\)", t)): bad.append(f"{name}.html names a font that is not there")
            if f"<loc>https://poshtiban.example/{name}.html</loc>" not in (site / "sitemap.xml").read_text(): bad.append(f"{name}.html is not in the sitemap")
        bad += [f"/en/: {x}" for x in english_file(site, html)]
        # fixture_not_shipped: neither test file is in the production tree, and the offline single file has no fixture text either
        shipped = [f.name for f in site.rglob("*") if f.is_file() and f.name in ("i18n_en_fixture.js", "focus_ring_fixtures.html")]
        offline = Path(d) / "offline.html"
        ro = subprocess.run([sys.executable, "tools/ops/assemble_offline.py"], cwd=ROOT, env={**os.environ, "POSHTIBAN_OUT": str(offline)}, capture_output=True, text=True)
        if ro.returncode != 0: raise SystemExit(f"FAIL offline build: {ro.stderr[-400:]}")
        off = offline.read_text(encoding="utf-8")
        texts = [off] + [f.read_text(encoding="utf-8", errors="ignore") for f in site.rglob("*") if f.suffix in (".html", ".js", ".json")]
        marks = ("w2.fixture", "FIXTURE TITLE", "focus_ring_fixtures", "i18n_en_fixture", "tools/fixtures")
        if shipped or any(m in t for t in texts for m in marks): bad.append(f"test fixture shipped: {shipped} / text marker")
        if off.count("<script data-i18n-inline>") != 1 or "assets/i18n/en.js" not in off or re.search(r"<script[^>]*\ssrc=", off): bad.append("offline file: expected one inline dictionary and no script src")
        if '<meta property="og:locale" content="fa_IR">' not in off: bad.append("offline og:locale is not fa_IR")
        vendor_hits = []
        class Quiet(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *a): vendor_hits.append(a[1]) if "/assets/vendor/" in str(a[1]) else None
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(site)))
        srv.handle_error = lambda *a: None   # a page that leaves for the other address drops its downloads
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{srv.server_port}"
        try:
            async with async_playwright() as p:
                b = await p.chromium.launch(); pg = await b.new_page(); errs = []
                pg.on("pageerror", lambda e: errs.append(str(e)))
                await pg.goto(origin + "/index.html"); await pg.wait_for_timeout(600)
                guide = await guide_on_first_use(b, origin)
                missing = await pg.evaluate("""() => { const out = [];
                    document.querySelectorAll('*').forEach(el => [...el.attributes].filter(a => a.name.startsWith('data-on')).forEach(a =>
                      (a.value.match(/[A-Za-z_$][\\w$]*(?=\\()/g) || []).forEach(n => { if (!['event', 'preventDefault', 'stopPropagation'].includes(n) && typeof window[n] !== 'function') out.push(n); })));
                    return out; }""")
                v = await pg.evaluate("""(u) => { const f = window.__poshtibanI18nBoot.validateDictUrl; return [f(u, 'https://poshtiban.example/'), f('//x.example/a.js', 'https://poshtiban.example/')]; }""", en_url)
                if not v[0].get("ok") or v[0].get("url") != "https://poshtiban.example" + str(en_url) or v[1].get("reason") != "protocol-relative": bad.append(f"validateDictUrl: {v}")
                if missing: bad.append(f"data-on* handlers name missing functions: {sorted(set(missing))}")
                foreign = []
                pg.on("request", lambda r: foreign.append(r.url) if r.url.startswith("http") and not r.url.startswith(origin) else None)
                await pg.wait_for_timeout(300); loaded_hits = len(vendor_hits)
                ocr = await pg.evaluate("""async () => { let e = '', ok = false; try { ok = typeof (await loadTesseractOcr()).recognize === 'function'; } catch (x) { e = x.message; }
                    return { e, ok, srcs: [...document.querySelectorAll('script[src*="tesseract"]')].map(s => s.src) }; }""")
                report = await pg.evaluate("""async (b64) => { window.LOCAL_THINK_MS = 0; selectedVisionBase64 = b64; selectedVisionMimeType = 'image/png';
                    await runAiVisionDiagnosis(); return document.getElementById('diagReportDesc').innerText; }""", base64.b64encode((ROOT / "tools/ai_eval/fixtures/bsod-memory-management.png").read_bytes()).decode())
                kept = await pg.evaluate("indexedDB.databases().then(l => l.map(d => d.name))")
                en = await b.new_page(); await en.goto(origin + "/index.html?lang=en"); await en.wait_for_function("curLang() === 'en'")
                counts = [await en.evaluate("""n => { setPresenceOnline(n); return ['stripPresenceTitle', 'footerPresenceLine', 'remoteModalPresence'].map(i => document.getElementById(i).textContent); }""", n) for n in (1, 2)]
                await en.close()
                two = await two_addresses(b, origin)
                sealed = await map_in_its_frame(b, site)
        finally:
            srv.shutdown()
        bad += [f"two addresses: {x}" for x in two]
        if sealed: bad.append(f"map frame: {sealed}")
        if guide != {"loaded": [], "failed": "fallback", "opened": 2, "answer": True, "main": True}: bad.append(f"guide on first use: {guide}")
        if ocr["e"] or not ocr["ok"] or len(ocr["srcs"]) != 1 or not ocr["srcs"][0].startswith(origin + "/"): bad.append(f"ocr {ocr}")
        if loaded_hits: bad.append(f"page load requested assets/vendor/: {vendor_hits[:loaded_hits]}")
        if foreign: bad.append(f"request left the origin: {foreign}")
        if "پیش‌نمایش آفلاین" in report: bad.append(f"photo report wording: {report[-160:]!r}")
        if "MEMORY_MANAGEMENT" not in report: bad.append(f"photo not read on the production build: {report[:160]!r}")
        if kept: bad.append(f"reading a photo left a database in the visitor's browser: {kept}")
        if counts != [["1 technician online", "1 technician online now", "1 technician online — send your request"], ["2 technicians online", "2 technicians online now", "2 technicians online — send your request"]]: bad.append(f"English technician count: {counts}")
        vend = "assets/vendor/tesseract-7.0.0"
        want = sorted(x.name for x in (ROOT / vend).iterdir())
        got = sorted(x.name for x in (site / vend).iterdir()) if (site / vend).is_dir() else []
        if len(want) != 6 or got != want or any((site / vend / n).read_bytes() != (ROOT / vend / n).read_bytes() for n in want): bad.append(f"vendor copy {got}")
        if "'wasm-unsafe-eval'" not in site_csp.split("script-src", 1)[1].split(";", 1)[0]: bad.append("Caddyfile script-src lacks 'wasm-unsafe-eval'")
        if errs: bad.append(f"page errors {errs}")
        r2 = build(Path(d) / "x.html", POSHTIBAN_PORTAL_BASE="http://portal.poshtiban.example")
        if r2.returncode == 0: bad.append("an http:// portal address was accepted for production")
    print("PASS" if not bad else "FAIL:\n- " + "\n- ".join(bad))
    sys.exit(1 if bad else 0)


asyncio.run(main())
