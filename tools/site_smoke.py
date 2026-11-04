#!/usr/bin/env python3
"""W2 site smoke harness (parts 2a and 2b: server, browser-health collector, matrix, focus, visibility, header, zoom and perf groups).

  python3 tools/site_smoke.py --target dev --only matrix,header,zoom,perf [--shots DIR] [--out reports/w2_smoke.json]
  python3 tools/site_smoke.py --target dev --only focus,visibility [--ids F-,FC-,V-,3a-]   (--ids narrows a long run)

Groups are registered once in GROUPS. A group that is not built yet (None) is refused by --only, never silently skipped.
Everything a run finds is reported; nothing is hidden. Exit code 1 when any result failed, 2 for a usage problem.
Spec: docs/superpowers/specs/2026-11-01-w2-website-redesign-design.md (13 matrix and browser health, 7.3 header, 10 perf, 19 screenshots,
3.1 focus ring and visibility with the F and V fixtures in tools/fixtures/focus_ring_fixtures.html).
"""
import argparse, datetime, functools, http.server, io, json, math, os, re, subprocess, sys, tempfile, threading, urllib.parse
from pathlib import Path
from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SOURCE_HTML = ROOT / "پشتیبان_رایانه.html"
AXE = ROOT / "portal/node_modules/axe-core/axe.min.js"
TAILWIND_STUB = ("window.tailwind={};var l=document.createElement('link');l.rel='stylesheet';"
                 "l.href='/assets/tailwind-frozen.css';document.head.appendChild(l);")
# Spec 19: a fixed Saturday (office day), 11:00 Tehran time (UTC+3:30, no DST since 2022)
FROZEN_TIME = datetime.datetime(2026, 11, 7, 7, 30, tzinfo=datetime.timezone.utc)
VIEWPORT_H = {320: 700, 375: 800, 768: 1024, 1024: 800, 1280: 800, 1440: 900}
MATRIX_WIDTHS = (320, 375, 768, 1024, 1280, 1440)
HEADER_WIDTHS = (320, 360, 375)
GROUP_NAMES = ("matrix", "focus", "visibility", "header", "zoom", "lang", "loader", "probes", "blocked", "partial",
               "recovery", "layers", "hero", "tabs", "ai", "perf", "links")

# ----------------------------------------------------------------------------------------------- health
CATEGORIES = ("pageerror", "onerror", "console_error", "console_warning", "requestfailed", "http", "missing_asset", "unhandledrejection")
CATEGORY_TITLES = {"pageerror": "page errors", "onerror": "window.onerror", "console_error": "console errors",
                   "console_warning": "console warnings", "requestfailed": "failed requests", "http": "HTTP >= 400 or redirect",
                   "missing_asset": "missing assets", "unhandledrejection": "unhandled rejections"}
EXPECTED = []          # Expected(test_id, category, exact, source, reason); anything not listed fails (spec 13)
REDIRECTS_F = []       # classification (f): {"test", "source", "status", "target"}; starts empty, one entry per intentional redirect


class Health:
    """Eight browser-health categories (spec 13) for one page and one test ID."""
    INIT = """(() => { const h = window.__w2h = {onerror: [], rejection: []};
      window.addEventListener('error', e => { if (e.target === window || !e.target) h.onerror.push({message: String(e.message), source: e.filename || ''}); });
      window.addEventListener('unhandledrejection', e => h.rejection.push({message: String((e.reason && e.reason.message) || e.reason), source: ''})); })();"""

    def __init__(self, page, test_id, origin, lang="fa"):
        self.test_id, self.origin, self.lang = test_id, origin, lang
        self.items = {c: [] for c in CATEGORIES}
        self.responses = {}                      # url -> status, for the missing-asset category
        page.add_init_script(self.INIT)
        page.on("pageerror", lambda e: self._add("pageerror", getattr(e, "message", str(e)), self._src(getattr(e, "stack", "") or "")))
        page.on("console", self._console)
        page.on("requestfailed", lambda r: self._add("requestfailed", r.url, ""))
        page.on("response", self._response)
        self.page = page

    @staticmethod
    def expect(test_id, category, exact, source, reason):
        """Register one allowed item for one test. `exact` is the exact URL or exact message, `source` the file; no wildcards."""
        assert category in CATEGORIES and exact and reason and "*" not in exact, "expected items are exact and carry a reason"
        EXPECTED.append({"test": test_id, "category": category, "exact": exact, "source": source, "reason": reason})

    def _path(self, url):
        u = urllib.parse.urlsplit(url)
        return u.path.lstrip("/") if f"{u.scheme}://{u.netloc}" == self.origin else url

    def _src(self, text):
        m = re.search(r"(https?://[^\s)]+?):\d+:\d+", text or "")
        return self._path(m.group(1)) if m else ""

    def _add(self, cat, key, source, **extra):
        self.items[cat].append({"key": key, "source": source, **extra})

    def _console(self, m):
        if m.type in ("error", "warning"):
            self._add("console_" + m.type, m.text, self._path(m.location.get("url", "")) if m.location else "")

    def _response(self, r):
        u = urllib.parse.urlsplit(r.url); same = f"{u.scheme}://{u.netloc}" == self.origin
        self.responses[r.url] = r.status
        if 300 <= r.status < 400:
            loc = r.headers.get("location", "")
            tgt = urllib.parse.urljoin(r.url, loc)
            listed = same and any(e["test"] == self.test_id and e["source"] == r.url and e["status"] == r.status and e["target"] == tgt
                                  and tgt.startswith(self.origin) for e in REDIRECTS_F)
            self._add("http", f"redirect {r.status} {r.url} -> {tgt}", "", redirect=True, listed=listed)
        elif same and r.status >= 400:
            self._add("http", f"{r.status} {r.url}", "")

    def finish(self, required=()):
        """Collect the injected listeners and the missing-asset category; returns the per-category report."""
        try:
            w = self.page.evaluate("window.__w2h || {onerror: [], rejection: []}")
        except Exception as e:     # never silently empty: the collector itself failing is a failing health item
            w = {"onerror": [{"message": f"health collector failed to read onerror/unhandledrejection data: {type(e).__name__}: {e}"[:300], "source": ""}], "rejection": []}
        for e in w["onerror"]: self._add("onerror", e["message"], self._path(e["source"]))
        for e in w["rejection"]: self._add("unhandledrejection", e["message"], "")
        need = set(required)
        try:
            need.update(self.page.evaluate("""[...document.querySelectorAll('script[src],link[rel=stylesheet][href]')].map(e => e.src || e.href)""" ))
        except Exception as e:
            self._add("missing_asset", f"required-asset scan failed: {type(e).__name__}: {e}"[:300], "")
        if self.lang == "en":
            need.add(self.origin + "/assets/i18n/en.js")
        for u in sorted(need):
            if u.startswith(self.origin) and self.responses.get(u) != 200:
                self._add("missing_asset", f"{u} -> {self.responses.get(u, 'not requested')}", "")
        if self.lang != "en":
            for u in self.responses:
                if u.split("?")[0].endswith("/assets/i18n/en.js"):
                    self._add("missing_asset", f"English dictionary requested in a Persian state: {u}", "")
        out = {}
        for c in CATEGORIES:
            exp, unexp = [], []
            for it in self.items[c]:
                hit = next((e for e in EXPECTED if e["test"] == self.test_id and e["category"] == c and e["exact"] == it["key"]
                            and e["source"] == it["source"]), None)
                (exp if hit or it.get("listed") else unexp).append(it)
            out[c] = {"unexpected": unexp, "expected": exp}
        return out


def health_summary(rep):
    return {c: len(rep[c]["unexpected"]) for c in CATEGORIES}


# ----------------------------------------------------------------------------------------------- server
class Site:
    """Read-only, GET-only server on 127.0.0.1:0. `inject` maps a path to a replacement (status, body, content type) and the
    response then carries `x-w2-inject: <test id>` (the failure modes of part 2b build on it)."""

    def __init__(self, root, csp=None):
        self.root, self.csp, self.inject, self.log = Path(root), csp, {}, []
        site = self

        class H(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *a): pass
            def _method_not_allowed(self): self.send_error(405)
            do_POST = do_PUT = do_DELETE = do_PATCH = _method_not_allowed
            def end_headers(self):
                if site.csp: self.send_header("Content-Security-Policy", site.csp)
                super().end_headers()
            def do_GET(self):
                path = urllib.parse.urlsplit(self.path).path
                site.log.append(path)
                if path in site.inject:
                    status, body, ctype, test_id = site.inject[path]
                    self.send_response(status); self.send_header("Content-Type", ctype); self.send_header("x-w2-inject", test_id)
                    self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body); return
                if path == FIXTURE_PATH and not (site.root / FIXTURE_PATH.lstrip("/")).exists():   # prod root: the test-only page from the repo
                    b = (ROOT / FIXTURE_PATH.lstrip("/")).read_bytes(); self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b); return
                if path == "/api/presence":      # fixed test data (spec 19); no real request leaves the test server
                    return self._json({"online": 3})
                if path == "/api/auth/get-session":
                    return self._json(None)
                if path.startswith("/api/"):
                    return self.send_error(404)
                return super().do_GET()
            def _json(self, obj):
                b = json.dumps(obj).encode(); self.send_response(200); self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(H, directory=str(self.root)))
        self.origin = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def url(self, query=""):
        name = "index.html" if (self.root / "index.html").exists() and not (self.root / SOURCE_HTML.name).exists() else SOURCE_HTML.name
        return f"{self.origin}/{urllib.parse.quote(name)}{query}"

    def close(self):
        self.httpd.shutdown()


def start_site(target):
    """dev: repo root. prod: dist/site if built, else a production build in a temp dir; CSP header from deploy/Caddyfile."""
    if target == "dev":
        return Site(ROOT), None
    csp = re.findall(r'header Content-Security-Policy "([^"]*)"', (ROOT / "deploy/Caddyfile").read_text(encoding="utf-8"))[0]
    dist = ROOT / "dist/site"
    tmp = None
    if not (dist / "index.html").exists():
        tmp = tempfile.TemporaryDirectory()
        env = {**os.environ, "POSHTIBAN_BUILD_MODE": "production", "POSHTIBAN_PORTAL_BASE": "https://portal.poshtiban.example", "POSHTIBAN_OUT": str(Path(tmp.name) / "site/index.html")}
        r = subprocess.run([sys.executable, "tools/ops/assemble_offline.py"], cwd=ROOT, env=env, capture_output=True, text=True)
        if r.returncode:
            raise SystemExit("production build failed: " + r.stderr[-300:])
        dist = Path(tmp.name) / "site"
    return Site(dist, csp), tmp


# ----------------------------------------------------------------------------------------------- page setup
def consent_version():
    return re.search(r"VERSION\s*=\s*'([^']+)'", (ROOT / "assets/js/site/consent.js").read_text(encoding="utf-8")).group(1)


class Ctx:
    """Browser, site and run options shared by the groups."""
    def __init__(self, pw, site, target, shots):
        self.browser, self.site, self.target, self.shots = pw.chromium.launch(), site, target, shots
        self.axe = AXE.read_text(encoding="utf-8") if AXE.exists() else None
        self.version = self.browser.version

    def page(self, width, height, lang="fa", theme="light", dpr=1, test_id="t", consent_dismissed=True):
        """A fresh page under the spec 19 conditions: DPR as asked, reduced motion, clock frozen at Tehran office hours, API answered by
        fixed data, consent dismissed, theme and language set explicitly. Returns (context, page, health)."""
        ctx = self.browser.new_context(viewport={"width": width, "height": height}, device_scale_factor=dpr, locale="en-US" if lang == "en" else "fa-IR",
                                       timezone_id="Asia/Tehran", color_scheme=theme, reduced_motion="reduce")
        ctx.route(lambda u: not u.startswith(self.site.origin) and not u.startswith("data:") and not u.startswith("blob:"),
                  lambda r: r.abort())             # nothing leaves the machine; an aborted request shows up as a failed request
        if self.target == "dev":
            ctx.route("https://cdn.tailwindcss.com/**", lambda r: r.fulfill(status=200, content_type="application/javascript", body=TAILWIND_STUB))
            # dev only, like the Tailwind stub: the source HTML links Google Fonts; the production build inlines this same face
            ctx.route("https://fonts.googleapis.com/**", lambda r: r.fulfill(status=200, content_type="text/css",
                      body=(ROOT / "assets/vazirmatn-inlined.css").read_text(encoding="utf-8")))
        page = ctx.new_page()
        page.clock.set_fixed_time(FROZEN_TIME)
        init = []
        if consent_dismissed:
            init.append(f"localStorage.setItem('poshtiban_consent', JSON.stringify({{v:'{consent_version()}', region:'other', prefs:false, at:'2026-11-07T00:00:00Z'}}));")
        page.add_init_script("try{" + "".join(init) + "}catch(_){}")
        health = Health(page, test_id, self.site.origin, lang)
        return ctx, page, health

    def load(self, page, lang="fa"):
        page.goto(self.site.url("?lang=en" if lang == "en" else ""), wait_until="load")
        settle(page)


# check() is true when no such face exists, so readiness also needs a Vazirmatn FontFace that is actually loaded
SETTLE = """async () => { await document.fonts.ready; return document.fonts.check('16px Vazirmatn') &&
  [...document.fonts].some(f => f.family.replace(/["']/g, '') === 'Vazirmatn' && f.status === 'loaded'); }"""


def settle(page):
    """Spec 7.3: wait for document.fonts.ready, check 16px Vazirmatn, then two rAF. A measurement before this is discarded and retaken."""
    ready = False
    for _ in range(3):
        ready = page.evaluate(SETTLE)
        page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
        if ready:
            break
        page.wait_for_timeout(300)
    return ready


def conditions(page, width, dpr, zoom, theme, lang, fonts_ready):
    return {"viewport": width, "dpr": dpr, "zoom": zoom, "theme": theme, "lang": lang, "fonts_ready": bool(fonts_ready),
            "reduced_motion": True, "clock": FROZEN_TIME.isoformat(), "tz": "Asia/Tehran"}


# ----------------------------------------------------------------------------------------------- measurements
PAGE_CHECKS_JS = r"""(lang) => {
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[hidden],[inert]'); };
  // visually hidden controls that appear on focus (the skip link) are measured in their focused state
  const sy = scrollY, hidden = new Set();
  const measure = e => { const r0 = e.getBoundingClientRect(); if (r0.width > 2 || r0.height > 2) return e.getBoundingClientRect();
    e.focus({preventScroll: true}); const r = e.getBoundingClientRect(); hidden.add(e); return r; };
  const targets = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab],[tabindex]:not([tabindex="-1"])')]
    .filter(e => !e.disabled && vis(e)).map(e => { const r = measure(e); if (hidden.has(e)) { e.blur(); scrollTo(0, sy); }
      return {sel: e.id ? '#' + e.id : e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/)[0] : ''),
              w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, text: (e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 30)}; });
  const small = targets.filter(t => t.w < 44 || t.h < 44);
  const h1 = document.querySelector('h1'); let lines = null;
  if (h1) { const lh = parseFloat(getComputedStyle(h1).lineHeight) || parseFloat(getComputedStyle(h1).fontSize) * 1.2; lines = Math.round(h1.getBoundingClientRect().height / lh); }
  const de = document.documentElement;
  const AR = /[؀-ۿ]/; let leaks = 0, leakSample = [];
  if (lang === 'en') for (const el of document.body.querySelectorAll('*')) {
    if (['SCRIPT','STYLE','NOSCRIPT','TEMPLATE'].includes(el.tagName) || el.closest('#langToggleBtn,[data-i18n-skip],[lang="fa"]:not(html)')) continue;
    const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('');
    if (AR.test(own) || ['placeholder','aria-label','title','alt'].some(a => AR.test(el.getAttribute(a) || ''))) { leaks++; if (leakSample.length < 3) leakSample.push((own || el.id || el.tagName).trim().slice(0, 30)); } }
  return {scrollWidth: de.scrollWidth, clientWidth: de.clientWidth, bodyScrollWidth: document.body.scrollWidth,
          targets: targets.length, small: small.length, smallSample: small.slice(0, 6), h1Lines: lines, htmlLang: de.lang, htmlDir: de.dir,
          fontsOk: [...document.fonts].some(f => f.family.replace(/["']/g, '') === 'Vazirmatn' && f.status === 'loaded'), persianLeaks: leaks, leakSample};
}"""


def run_axe(ctx, page):
    if ctx.axe is None:
        return {"status": "not run", "detail": "portal/node_modules/axe-core/axe.min.js is absent"}
    page.evaluate(ctx.axe)
    res = page.evaluate("async () => { const r = await axe.run(document, {resultTypes: ['violations'], preload: false}); return r.violations.map(v => ({id: v.id, impact: v.impact, nodes: v.nodes.length})); }")
    bad = [v for v in res if v["impact"] in ("serious", "critical")]
    return {"status": "fail" if bad else "pass", "serious_critical": bad, "all_violations": len(res)}


def result(test_id, checks, **extra):
    """checks: {name: (status, detail)}; the result fails if any check failed or did not run (reported as `not run` in its check)."""
    failed = [n for n, (s, _) in checks.items() if s in ("fail", "not run")]   # a check that did not run is never a pass
    return {"id": test_id, "status": "fail" if failed else "pass", "failed_checks": failed,
            "checks": {n: {"status": s, "detail": d} for n, (s, d) in checks.items()}, **extra}


def health_check(rep):
    n = {c: len(rep[c]["unexpected"]) for c in CATEGORIES}
    bad = {c: [i["key"][:140] for i in rep[c]["unexpected"][:3]] for c in CATEGORIES if n[c]}
    return ("fail" if bad else "pass", f"unexpected {n}" + (f" e.g. {bad}" if bad else "")), {"counts": n, "expected": {c: len(rep[c]["expected"]) for c in CATEGORIES}}


# ----------------------------------------------------------------------------------------------- group: matrix
def run_matrix(ctx):
    out = []
    for lang in ("fa", "en"):
        for theme in ("light", "dark"):
            for w in MATRIX_WIDTHS:
                tid = f"M-{lang}-{theme}-{w}"
                c, page, health = ctx.page(w, VIEWPORT_H[w], lang, theme, test_id=tid)
                try:
                    ctx.load(page, lang)
                    fonts = settle(page)
                    m = page.evaluate(PAGE_CHECKS_JS, lang)
                    axe = run_axe(ctx, page)
                    rep = health.finish()
                    hc, hextra = health_check(rep)
                    checks = {
                        "health": hc,
                        "fonts": ("pass" if fonts else "fail", f"Vazirmatn FontFace loaded and check('16px Vazirmatn') = {fonts}"),
                        "lang_dir": ("pass" if (m["htmlLang"], m["htmlDir"]) == (("fa", "rtl") if lang == "fa" else ("en", "ltr")) else "fail",
                                     f"html lang={m['htmlLang']!r} dir={m['htmlDir']!r}, expected {lang}"),
                        "no_sideways_scroll": ("pass" if m["scrollWidth"] <= m["clientWidth"] and m["bodyScrollWidth"] <= m["clientWidth"] else "fail",
                                               f"scrollWidth {m['scrollWidth']} body {m['bodyScrollWidth']} clientWidth {m['clientWidth']}"),
                        "axe": (axe["status"], axe.get("detail") or f"serious/critical {axe.get('serious_critical')}, all violations {axe.get('all_violations')}"),
                        "touch_targets_44": ("pass" if m["small"] == 0 else "fail", f"{m['small']} of {m['targets']} enabled interactive elements under 44x44, e.g. {m['smallSample'][:3]}"),
                    }
                    if w >= 1024:
                        checks["h1_max_2_lines"] = ("pass" if (m["h1Lines"] or 0) <= 2 else "fail", f"h1 lines {m['h1Lines']}")
                    if lang == "en":
                        checks["no_persian_outside_allow_list"] = ("pass" if m["persianLeaks"] == 0 else "fail", f"{m['persianLeaks']} Persian text nodes, e.g. {m['leakSample']}")
                    shot = None
                    if ctx.shots:
                        shot = str(Path(ctx.shots) / f"{lang}-{theme}-{w}.png"); page.screenshot(path=shot, full_page=True)
                    out.append(result(tid, checks, conditions=conditions(page, w, 1, 100, theme, lang, fonts), health=hextra, axe=axe, screenshot=shot,
                                      other_checks_elsewhere=["focus ring and 3b: group focus; 3a: group visibility (same 24 states)"]))
                except Exception as e:     # a crashed state is a failed state, never a skipped one
                    out.append({"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:300]})
                finally:
                    c.close()
    return out


# ----------------------------------------------------------------------------------------------- group: header
HEADER_JS = r"""(w) => {
  const bar = document.querySelector('#mainHeader');
  const row = bar.querySelector('.pp-hdr-bar') || bar.firstElementChild;
  const vis = e => { if (!e) return false; const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const sels = {logo: '.pp-logo', lang: '#langToggleBtn', online: '#liveWorkStatusBadge', remote: '#remoteRequestHeaderCta', menu: '#mobileMenuBtn', theme: '#themeToggleBtn'};
  const items = {}, missing = [];
  for (const [k, s] of Object.entries(sels)) {
    const e = document.querySelector(s);
    if (!e) { if (k !== 'theme') missing.push(k); continue; }
    if (!vis(e)) { if (k !== 'theme') missing.push(k + ' (not shown)'); continue; }
    const r = e.getBoundingClientRect(), lines = (() => { let worst = 0, tw = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);   // wrapping = one text node on several lines
      for (let n; (n = tw.nextNode());) { if (!n.textContent.trim()) continue; const rg = document.createRange(); rg.selectNodeContents(n);
        worst = Math.max(worst, new Set([...rg.getClientRects()].filter(q => q.width > 0).map(q => Math.round(q.top / 6))).size); }
      return worst; })();
    items[k] = {x: r.left, y: r.top, w: r.width, h: r.height, cy: r.top + r.height / 2, clipped: e.scrollWidth > e.clientWidth + 1,
                lines, inBar: !!e.closest('#mainHeader > .pp-hdr-bar, #mainHeader > div:first-child'), inDrawer: !!e.closest('#mobileDrawer')};
  }
  const rr = row.getBoundingClientRect(), rowCy = rr.top + rr.height / 2;
  const keys = Object.keys(items), overlaps = [];
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
    const a = items[keys[i]], b = items[keys[j]];
    if (a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5) overlaps.push(keys[i] + '/' + keys[j]); }
  const off = keys.filter(k => items[k].inBar).map(k => [k, Math.round((items[k].cy - rowCy) * 10) / 10]).filter(([, d]) => Math.abs(d) > 2);
  let gap = null;
  if (items.menu) { const m = items.menu; gap = Math.min(...keys.filter(k => k !== 'menu' && items[k].inBar).map(k => { const o = items[k];
    return Math.max(o.x - (m.x + m.w), m.x - (o.x + o.w)); }), 1e9); if (gap === 1e9) gap = null; }
  const small = keys.filter(k => items[k].w < 43.5 || items[k].h < 43.5).map(k => k + ' ' + Math.round(items[k].w) + 'x' + Math.round(items[k].h));
  const de = document.documentElement;
  const drawer = document.querySelector('#mobileDrawer'), drawerOpen = drawer && vis(drawer);
  let longest = null;
  if (drawerOpen) {
    const links = [...drawer.querySelectorAll('a,button')].filter(vis);
    const withText = links.map(l => ({l, t: (l.textContent || '').trim()})).sort((a, b) => b.t.length - a.t.length)[0];
    if (withText) { const r = withText.l.getBoundingClientRect(), rg = document.createRange(); rg.selectNodeContents(withText.l);
      longest = {text: withText.t.slice(0, 40), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), left: Math.round(r.left),
                 clipped: withText.l.scrollWidth > withText.l.clientWidth + 1, lines: new Set([...rg.getClientRects()].filter(q => q.width > 0).map(q => Math.round(q.top / 6))).size}; }
  }
  const widths = Object.fromEntries(keys.map(k => [k, Math.round(items[k].w * 10) / 10]));
  return {missing, widths, overlaps, off, gap, small, wrapped: keys.filter(k => items[k].lines > 1), clipped: keys.filter(k => items[k].clipped),
          rowClipped: row.scrollWidth > row.clientWidth + 1, pageOverflow: de.scrollWidth > de.clientWidth, drawerOpen, longest,
          langPlace: items.lang ? (items.lang.inDrawer ? 'menu' : items.lang.inBar ? 'bar' : 'elsewhere') : null, vw: de.clientWidth};
}"""


def header_checks(m, w, menu_open):
    checks = {}
    want_lang_in_menu = w < 360
    # below 360 px the language button lives in the menu: not required in the bar, required in the open menu's top row
    miss = [x for x in m["missing"] if not (want_lang_in_menu and x.startswith("lang") and not menu_open)]
    checks["items_present"] = ("fail" if miss else "pass", f"missing {miss}" if miss else f"widths {m['widths']}")
    checks["no_overlap"] = ("fail" if m["overlaps"] else "pass", f"overlaps {m['overlaps']}")
    checks["centred_2px"] = ("fail" if m["off"] else "pass", f"off-centre {m['off']}")
    checks["menu_gap_8px"] = ("fail" if m["gap"] is not None and m["gap"] < 8 else "pass", f"gap to nearest neighbour {m['gap']}")
    checks["controls_44"] = ("fail" if m["small"] else "pass", f"under 44x44: {m['small']}")
    checks["no_clipping"] = ("fail" if m["clipped"] or m["rowClipped"] or m["pageOverflow"] else "pass", f"clipped {m['clipped']} row {m['rowClipped']} page {m['pageOverflow']}")
    checks["no_wrapping"] = ("fail" if m["wrapped"] else "pass", f"wrapped {m['wrapped']}")
    lp = m["langPlace"]
    if want_lang_in_menu and not menu_open:
        checks["language_button_placement"] = ("pass", f"{w}px, menu closed: the language button is in the menu, not required in the bar (found in {lp!r})")
    else:
        ok = lp == ("menu" if want_lang_in_menu else "bar")
        checks["language_button_placement"] = ("pass" if ok else "fail", f"language button in {lp!r}, spec: {'menu top row' if want_lang_in_menu else 'bar'} at {w}px")
    if menu_open:
        lg = m["longest"]
        ok = lg and not lg["clipped"] and lg["lines"] <= 1 and lg["h"] >= 44 and lg["left"] >= 0 and lg["right"] <= m["vw"]
        checks["longest_menu_label"] = ("pass" if ok else "fail", f"{lg}")
        checks["menu_open"] = ("pass" if m["drawerOpen"] else "fail", f"drawer shown {m['drawerOpen']}")
    return checks


def measure_header(ctx, w, h, lang, theme, menu_open, dpr, zoom, tid):
    c, page, health = ctx.page(w, h, lang, theme, dpr=dpr, test_id=tid)
    try:
        ctx.load(page, lang)
        fonts = settle(page)
        if menu_open:
            page.click("#mobileMenuBtn"); page.wait_for_timeout(200); settle(page)
        m = page.evaluate(HEADER_JS, w)
        checks = header_checks(m, w, menu_open)
        checks["fonts"] = ("pass" if fonts else "fail", f"document.fonts.check = {fonts}")
        got = page.evaluate("document.documentElement.lang")
        checks["language_applied"] = ("pass" if got == lang else "fail", f"html lang {got!r}, state asks for {lang!r} (English arrives in task 16)")
        hc, hextra = health_check(health.finish())
        checks["health"] = hc
        return result(tid, checks, conditions=conditions(page, w, dpr, zoom, theme, lang, fonts), measured=m)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:300]}
    finally:
        c.close()


def run_header(ctx):
    return [measure_header(ctx, w, 800, lang, theme, mo, 1, 100, f"H-{lang}-{theme}-{w}-{'open' if mo else 'closed'}")
            for w in HEADER_WIDTHS for lang in ("fa", "en") for theme in ("light", "dark") for mo in (False, True)]


# ----------------------------------------------------------------------------------------------- group: zoom
def run_zoom(ctx):
    """200% zoom emulated as the equivalent CSS viewport at DPR 2: a 1280 window is 640 CSS px, a 1440 window 720 (spec 7.3)."""
    out = []
    for win in (1280, 1440):
        css_w = win // 2
        for lang in ("fa", "en"):
            for mo in (False, True):
                tid = f"Z-{win}-{lang}-light-{'open' if mo else 'closed'}"
                r = measure_header(ctx, css_w, 450, lang, "light", mo, 2, 200, tid)
                if "checks" in r:       # the page must not scroll sideways at 200% either (SC 1.4.10)
                    r["window"] = win
                out.append(r)
    return out


# ----------------------------------------------------------------------------------------------- group: perf
PERF_JS = r"""async () => {
  const supported = (PerformanceObserver.supportedEntryTypes || []).includes('event');
  if (!supported) return {supported};
  const seen = window.__w2PerfSeen = [];
  const po = new PerformanceObserver(l => seen.push(...l.getEntries().map(e => ({name: e.name, id: e.interactionId, d: e.duration, target: e.target && e.target.id}))));
  po.observe({type: 'event', durationThreshold: 16, buffered: false});
  const mk = (id, ms, top) => { const b = document.createElement('button'); b.id = id; b.textContent = id; b.style.cssText = 'position:fixed;top:' + top + 'px;left:10px;width:120px;height:48px;z-index:99999';
    b.addEventListener('click', () => { const t = performance.now(); while (performance.now() - t < ms); }); document.body.appendChild(b); return b; };
  mk('w2PerfSlow', 60, 10); mk('w2PerfMid', 24, 80);
  return {supported, ready: true};
}"""


def run_perf(ctx):
    tid = "PERF-probe"
    c, page, health = ctx.page(375, 800, "fa", "light", test_id=tid)
    try:
        ctx.load(page)
        info = page.evaluate(PERF_JS)
        checks = {"event_timing_supported": ("pass" if info["supported"] else "fail",
                                              f"PerformanceObserver.supportedEntryTypes includes 'event': {info['supported']}")}
        extra = {"supported": info["supported"], "browser": f"chromium {ctx.version}"}
        if info["supported"]:
            for ident in ("w2PerfSlow", "w2PerfMid"):
                bb = page.locator(f"#{ident}").bounding_box()
                page.mouse.click(bb["x"] + bb["width"] / 2, bb["y"] + bb["height"] / 2); page.wait_for_timeout(400)
            page.wait_for_timeout(300)
            seen = page.evaluate("window.__w2PerfSeen")
            slow = [e for e in seen if e["target"] == "w2PerfSlow" and e["d"] >= 50]
            mid = [e for e in seen if e["target"] == "w2PerfMid"]
            checks["control_observed"] = ("pass" if slow else "fail",
                                          f"60 ms test-only handler: {len(slow)} Event Timing entries >= 50 ms (max {max([e['d'] for e in slow], default=0)})")
            extra["control_slow"] = slow[:3]
            extra["threshold_16ms_reports_24ms_handler"] = bool(mid)
            extra["control_mid"] = mid[:3]
            checks["threshold_16ms_note"] = ("pass", f"24 ms handler reported with durationThreshold 16: {bool(mid)} (recorded, informational)")
        hc, hextra = health_check(health.finish())
        checks["health"] = hc
        return [result(tid, checks, conditions=conditions(page, 375, 1, 100, "light", "fa", True), **extra)]
    except Exception as e:
        return [{"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:300]}]
    finally:
        c.close()


# ----------------------------------------------------------------------------------------------- focus ring and visibility (spec 3.1)
# Test settings from spec 3.1 (never tuned silently: a fixture that disagrees is reported, and 3a stays pending until corrected).
FIXTURE_PATH = "/tools/fixtures/focus_ring_fixtures.html"
RING = {"light": ("#FFFFFF", "#13213C"), "dark": ("#0B1424", "#FFB48F")}   # (inner band B1, outer band B2), spec 3 tokens
CLEAR, MIN_PX, SPREAD_MAX, MIN_SIDE, BAND_MIN = 8, 4, 0.10, 12, 2
# Hidden in the step 3 reference capture (spec 3.1 step 3): the site's overlays and the fixtures' named occluders.
REF_HIDE = ["#mainHeader", "#consentBanner", "#aiChatDrawer", "#toastBox", ".modal-glass-blur:not(.hidden)",
            "#v02-overlay", "#v10-panel", "#v11-panel", "#v12-panel", "#v13-overlay", "[data-w2-occluder]"]
# Elements hidden through their pseudo-elements only (the element itself stays as it is, spec V-03).
REF_PSEUDO = {"#v03-sibling": "#v03-sibling::after",
              "[data-w2-occluder-pseudo]": "[data-w2-occluder-pseudo]::before, [data-w2-occluder-pseudo]::after"}
REVEAL_KEYS = ("Escape", "PageDown", "PageUp", "ArrowDown", "ArrowUp")   # step 5; Space and Enter never (they would activate)

FOCUS_LIB = r"""() => { if (window.__w2f) return true; const F = window.__w2f = {regs: [], saved: {}, ids: new WeakMap(), n: 0};
  const REPL = new Set(['img','video','canvas','svg','iframe','input','select','textarea','button','object','embed']);
  const r2 = v => Math.round(v * 100) / 100;
  F.desc = e => !e || !e.tagName ? String(e) : e.id ? '#' + e.id :
    e.localName + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
  F.grab = () => { const a = document.activeElement; F.el = a && a !== document.body && a !== document.documentElement ? a : null; F.regs = []; F.saved = {};
    if (!F.el) return null; if (!F.ids.has(F.el)) F.ids.set(F.el, ++F.n); F.hadStyle = F.el.hasAttribute('style');
    return {d: F.desc(F.el), id: F.ids.get(F.el), tag: F.el.localName, cls: (typeof F.el.className === 'string' ? F.el.className.trim().split(/\s+/)[0] : '') || '', role: F.el.getAttribute('role') || ''}; };
  F.state = () => { const r = F.el.getBoundingClientRect(), de = document.documentElement;
    return {vw: de.clientWidth, vh: de.clientHeight, sx: scrollX, sy: scrollY, same: document.activeElement === F.el, box: [r.left, r.top, r.right, r.bottom].map(r2)}; };
  F.frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  // focus starts transitions (e.g. transition-all on the ring): measure the settled state; infinite animations are not awaited, 1.5 s cap
  F.settle = async () => { const as = F.el.getAnimations({subtree: true}).filter(a => a.effect && a.effect.getComputedTiming().iterations !== Infinity);
    await Promise.race([Promise.all(as.map(a => a.finished.catch(() => null))), new Promise(r => setTimeout(r, 1500))]); await F.frames(); return as.length; };
  F.snap = () => { const s = getComputedStyle(F.el); return [s.outlineStyle, s.outlineWidth, s.outlineColor, s.outlineOffset, s.boxShadow, s.opacity, s.visibility].join('|'); };
  F.set = props => { for (const [k, v] of Object.entries(props)) { if (!(k in F.saved)) F.saved[k] = [F.el.style.getPropertyValue(k), F.el.style.getPropertyPriority(k)];
    F.el.style.setProperty(k, v, 'important'); } };
  F.restore = () => { for (const [k, [v, p]] of Object.entries(F.saved)) { if (v) F.el.style.setProperty(k, v, p); else F.el.style.removeProperty(k); }
    F.saved = {}; if (!F.hadStyle && F.el.getAttribute('style') === '') F.el.removeAttribute('style'); };
  F.css = (k, css) => { let s = document.querySelector('style[data-w2-test="' + k + '"]'); if (!s) { s = document.createElement('style'); s.setAttribute('data-w2-test', k); document.head.appendChild(s); } s.textContent = css; };
  F.uncss = k => { document.querySelectorAll('style[data-w2-test="' + k + '"]').forEach(s => s.remove()); };
  const alpha = c => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return c === 'transparent' ? 0 : 1; const p = m[1].split(/[\s,\/]+/).filter(Boolean); return p.length > 3 ? parseFloat(p[3]) : 1; };
  const effOp = e => { let o = 1; for (let x = e; x && x.nodeType === 1; x = x.parentElement) o *= parseFloat(getComputedStyle(x).opacity); return o; };
  const cls1 = (s, replaced, op) => { const a = alpha(s.backgroundColor), img = s.backgroundImage, bd = s.backdropFilter || 'none';
    if (a === 0 && img === 'none' && bd === 'none' && !replaced) return 'transparent';
    if (op < 1 || (!replaced && img === 'none' && a > 0 && a < 1)) return 'translucent';
    return 'opaque'; };
  const RANK = {transparent: 0, translucent: 1, opaque: 2};
  F.classify = e => { const op = effOp(e), replaced = e instanceof SVGElement || REPL.has(e.localName); let c = cls1(getComputedStyle(e), replaced, op);
    for (const p of ['::before', '::after']) { const s = getComputedStyle(e, p); if (s.content === 'none' || s.content === 'normal' || s.display === 'none') continue;
      const pc = cls1(s, false, op * parseFloat(s.opacity)); if (RANK[pc] > RANK[c]) c = pc; }
    return c; };
  const blurR = v => { const m = /blur\(([\d.]+)px\)/.exec(v || ''); return m ? parseFloat(m[1]) : 0; };
  const layer = e => { for (let x = e; x && x.nodeType === 1; x = x.parentElement) { const p = getComputedStyle(x).position; if ((p === 'fixed' || p === 'sticky') && !x.contains(F.el)) return F.desc(x); } return null; };
  F.reg = e => { let i = F.regs.indexOf(e); if (i < 0) { i = F.regs.length; F.regs.push(e); } const s = getComputedStyle(e);
    return {i, d: F.desc(e), cls: F.classify(e), blur: blurR(s.backdropFilter), layer: layer(e), op: r2(effOp(e)),
            style: {background: s.backgroundColor, image: s.backgroundImage.slice(0, 60), backdrop: s.backdropFilter, opacity: s.opacity, position: s.position, zIndex: s.zIndex}}; };
  // paint-order stack: test-only pointer-events:auto, elementsFromPoint, style removed; above = listed before the component (not its descendants)
  F.stack = pts => { F.css('pe', '*, *::before, *::after { pointer-events: auto !important; }');
    try { return pts.map(([x, y]) => { const L = document.elementsFromPoint(x, y); let k = L.findIndex(e => e.contains(F.el)); if (k < 0) k = L.length;
      return {x, y, has: L.includes(F.el), above: L.slice(0, k).filter(e => !F.el.contains(e)).map(F.reg)}; }); }
    finally { F.uncss('pe'); } };
  F.hit = pts => pts.map(([x, y]) => { const e = document.elementFromPoint(x, y); return {x, y, hit: !!e && F.el.contains(e), el: F.desc(e), owner: F.desc(e && (e.closest('[id]') || e))}; });
  F.filterBlur = () => { let r = 0; for (let x = F.el; x && x.nodeType === 1; x = x.parentElement) r = Math.max(r, blurR(getComputedStyle(x).filter)); return r; };
  const tf = t => { if (!t || t === 'none') return null; if (t.startsWith('matrix3d')) return '3D transform'; const m = /^matrix\(([^)]+)\)$/.exec(t); if (!m) return 'transform ' + t;
    const [a, b, c, d] = m[1].split(',').map(Number);
    if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6) return Math.abs(a - d) < 1e-6 && Math.abs(b + c) < 1e-6 ? 'transform rotate' : 'transform skew';
    return a <= 0 || d <= 0 ? 'transform negative scale' : null; };
  const cbOf = (e, pos) => { for (let x = e.parentElement; x; x = x.parentElement) { const s = getComputedStyle(x);
    const mk = s.transform !== 'none' || s.perspective !== 'none' || s.filter !== 'none' || (s.backdropFilter && s.backdropFilter !== 'none') ||
      /transform|perspective|filter/.test(s.willChange) || /paint|strict|content|layout/.test(s.contain);   // these also contain position: fixed
    if (pos === 'absolute' ? s.position !== 'static' || mk : mk) return x; } return null; };
  const inter = (a, b) => { const q = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]; return q[2] > q[0] && q[3] > q[1] ? q.map(r2) : null; };
  // step 0: the effective clip region (viewport + clipping ancestors the component doesn't escape) and the unsupported mechanisms
  F.geom = () => { const de = document.documentElement, vp = [0, 0, de.clientWidth, de.clientHeight], r = F.el.getBoundingClientRect(), box = [r.left, r.top, r.right, r.bottom].map(r2);
    const rs = getComputedStyle(de), rootVisible = rs.overflowX === 'visible' && rs.overflowY === 'visible';
    const uns = [], clippers = []; let clip = vp.slice(), skipTo;     // skipTo: undefined = not skipping, null = escapes to the viewport
    for (let x = F.el; x; x = x.parentElement) { const s = getComputedStyle(x);
      if (s.clipPath !== 'none') uns.push('clip-path');
      if ((s.maskImage && s.maskImage !== 'none') || (s.webkitMaskImage && s.webkitMaskImage !== 'none')) uns.push('mask');
      if (s.clip && s.clip !== 'auto') uns.push('clip');
      if (s.overflowClipMargin && s.overflowClipMargin !== '0px') uns.push('overflow-clip-margin');
      const t = tf(s.transform); if (t) uns.push(t);
      if (s.perspective !== 'none') uns.push('perspective');
      let skipping = false;          // inside an escape (below the containing block) an ancestor's own position changes nothing
      if (x !== F.el) { skipping = skipTo !== undefined && skipTo !== x; if (skipTo === x) skipTo = undefined;
        if (!skipping && x !== de && !(x === document.body && rootVisible)) { const cp = /paint|strict|content/.test(s.contain);
          const cx = s.overflowX !== 'visible' || cp, cy = s.overflowY !== 'visible' || cp;
          if (cx || cy) { const b = x.getBoundingClientRect(), sx = x.offsetWidth ? b.width / x.offsetWidth : 1, sy = x.offsetHeight ? b.height / x.offsetHeight : 1;
            const l = b.left + x.clientLeft * sx, tp = b.top + x.clientTop * sy;
            const cr = [cx ? l : -1e9, cy ? tp : -1e9, cx ? l + x.clientWidth * sx : 1e9, cy ? tp + x.clientHeight * sy : 1e9];
            clippers.push({el: F.desc(x), rect: cr.map(r2), overflow: s.overflowX + '/' + s.overflowY + (cp ? ' contain:' + s.contain : '')});
            clip = [Math.max(clip[0], cr[0]), Math.max(clip[1], cr[1]), Math.min(clip[2], cr[2]), Math.min(clip[3], cr[3])]; } } }
      if (!skipping && (s.position === 'fixed' || s.position === 'absolute')) skipTo = cbOf(x, s.position); }
    const u = [...new Set(uns)];
    return {box, vp, clip: clip.map(r2), clippers, unsupported: u, region: u.length ? inter(box, vp) : inter(box, clip)}; };
  F.ring = () => { const s = getComputedStyle(F.el), r = F.el.getBoundingClientRect(), sh = [];
    for (const p of s.boxShadow === 'none' ? [] : s.boxShadow.split(/,(?![^(]*\))/)) { const col = (/rgba?\([^)]*\)/.exec(p) || [''])[0];
      const n = p.replace(col, '').replace('inset', '').trim().split(/\s+/).map(parseFloat);
      sh.push({color: col, inset: /inset/.test(p), x: n[0] || 0, y: n[1] || 0, blur: n[2] || 0, spread: n[3] || 0}); }
    const rad = k => { const v = s[k].split(' ')[0]; return v.endsWith('%') ? parseFloat(v) / 100 * Math.min(r.width, r.height) : parseFloat(v) || 0; };
    return {box: [r.left, r.top, r.right, r.bottom].map(r2), outline: {style: s.outlineStyle, width: parseFloat(s.outlineWidth) || 0, offset: parseFloat(s.outlineOffset) || 0, color: s.outlineColor},
            border: {top: parseFloat(s.borderTopWidth) || 0, right: parseFloat(s.borderRightWidth) || 0, bottom: parseFloat(s.borderBottomWidth) || 0, left: parseFloat(s.borderLeftWidth) || 0},
            shadows: sh, radius: {tl: rad('borderTopLeftRadius'), tr: rad('borderTopRightRadius'), br: rad('borderBottomRightRadius'), bl: rad('borderBottomLeftRadius')}}; };
  // step 3 reference: hide the named overlays, their pseudo-only entries and every element above the component; guard first
  F.hideRef = (sels, pseudo, idx) => { const els = new Set(); sels.forEach(q => document.querySelectorAll(q).forEach(e => els.add(e)));
    const pseudoEls = new Set(); Object.keys(pseudo).forEach(q => document.querySelectorAll(q).forEach(e => pseudoEls.add(e)));
    idx.forEach(i => { const e = F.regs[i]; if (e && !pseudoEls.has(e)) els.add(e); });
    const bad = [...els].filter(e => e === F.el || e.contains(F.el)).map(F.desc);
    if (bad.length) return {invalid: true, guard: bad};
    els.forEach(e => e.setAttribute('data-w2-hide', ''));
    const pq = Object.entries(pseudo).filter(([q]) => document.querySelector(q)).map(([, v]) => v);
    F.css('ref', '[data-w2-hide], [data-w2-hide] * { visibility: hidden !important; }' + (pq.length ? pq.join(', ') + ' { visibility: hidden !important; }' : ''));
    return {invalid: false, hidden: [...els].map(F.desc).concat(pq)}; };
  F.unhideRef = () => { F.uncss('ref'); document.querySelectorAll('[data-w2-hide]').forEach(e => e.removeAttribute('data-w2-hide'));
    return !document.querySelector('[data-w2-hide], style[data-w2-test]'); };
  // 3b cover: elements above the component near each side (interior points) and fixed/sticky layers over the ring band
  F.cover = (inner, band, userSel) => { const U = userSel ? [...document.querySelectorAll(userSel)] : [];
    const tag = e => ({d: F.desc(e), cls: effOp(e) > 0 ? F.classify(e) : 'transparent', user: U.some(u => u === e || u.contains(e))});   // opacity 0 paints nothing: never a cover for 3b
    F.css('pe', '*, *::before, *::after { pointer-events: auto !important; }');
    try { const a = inner.map(([x, y]) => { const L = document.elementsFromPoint(x, y); let k = L.findIndex(e => e.contains(F.el)); if (k < 0) k = L.length;
            return L.slice(0, k).filter(e => !F.el.contains(e)).map(tag).filter(t => t.cls !== 'transparent'); });
          const b = band.map(([x, y]) => { const L = document.elementsFromPoint(x, y); let k = L.findIndex(e => e.contains(F.el)); if (k < 0) k = L.length;
            return L.slice(0, k).filter(e => !F.el.contains(e) && layer(e)).map(tag).filter(t => t.cls !== 'transparent'); });
          return {inner: a, band: b}; }
    finally { F.uncss('pe'); } };
  F.shown = q => { const e = document.querySelector(q); return !!e && !e.hidden && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden'; };
  return true; }"""


def _hex(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def _rgb(css):
    """'rgb(19, 33, 60)' or 'rgba(...)' -> ((r, g, b), alpha)."""
    m = re.search(r"rgba?\(([^)]+)\)", css or "")
    if not m:
        return None, 0.0
    p = [float(x) for x in re.split(r"[\s,/]+", m.group(1).strip()) if x]
    return tuple(int(round(v)) for v in p[:3]), (p[3] if len(p) > 3 else 1.0)


def lum(c):
    f = lambda v: v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = (f(x / 255) for x in c[:3])
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a, b):
    la, lb = sorted((lum(a), lum(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


assert round(contrast(_hex("#FFFFFF"), _hex("#13213C")), 2) == 16.02 and round(contrast(_hex("#0B1424"), _hex("#FFB48F")), 2) == 10.68


def shot(page):
    """One viewport capture at the context's scale (1 in every focus/visibility run), caret hidden, animations stopped."""
    return Image.open(io.BytesIO(page.screenshot(animations="disabled", caret="hide"))).convert("RGB")


def _ibox(r, img):
    l, t, rr, b = max(0, math.floor(r[0])), max(0, math.floor(r[1])), min(img.width, math.ceil(r[2])), min(img.height, math.ceil(r[3]))
    return (l, t, rr, b) if rr > l and b > t else None


def chan_diff(a, b, region):
    """Per-pixel largest channel difference inside region, as an 'L' image (None when the region is empty)."""
    bx = _ibox(region, a)
    if not bx:
        return None
    r, g, bl = ImageChops.difference(a.crop(bx), b.crop(bx)).split()
    return ImageChops.lighter(ImageChops.lighter(r, g), bl)


def diff_counts(a, b, region, t):
    d = chan_diff(a, b, region)
    if d is None:
        return {"max": 0, "clear": 0, "residual": 0}
    h = d.histogram()
    return {"max": max((i for i, n in enumerate(h) if n), default=0), "clear": sum(h[CLEAR + 1:]), "residual": sum(h[t:])}


def grid9(r):
    w, h = r[2] - r[0], r[3] - r[1]
    return [[round(r[0] + w * (i + .5) / 3, 2), round(r[1] + h * (j + .5) / 3, 2)] for j in range(3) for i in range(3)]


def frames(page):
    page.evaluate("() => __w2f.frames()")


def lib(page):
    page.evaluate(FOCUS_LIB)


class Invalid(Exception):
    """An asserted state changed during a measurement: the run is invalid (a run failure), never a pass or a fail."""


def _same(page, st0, where):
    st = page.evaluate("() => __w2f.state()")
    bad = [k for k in ("vw", "vh", "sx", "sy", "box") if st[k] != st0[k]] + ([] if st["same"] else ["activeElement"])
    if bad:
        raise Invalid(f"{where}: changed {bad} ({ {k: st[k] for k in ('sx', 'sy', 'box')} } vs { {k: st0[k] for k in ('sx', 'sy', 'box')} })")


def _restore(page, snap0, where):
    """Every test-only style is removed after each capture and the removal is checked (computed values back)."""
    page.evaluate("() => __w2f.restore()")
    for _ in range(20):
        if page.evaluate("() => __w2f.snap()") == snap0 and not page.evaluate("() => !!document.querySelector('[data-w2-hide], style[data-w2-test]')"):
            return
        page.wait_for_timeout(100)
    raise Invalid(f"{where}: a test-only style was not removed (computed values differ from before the test)")


def captures(page, st0):
    """A1, A2 (ring off) and B1, B2 (ring off, component paint off); returns the four images. opacity:0 stands in for the spec's
    visibility:hidden, which makes Chromium drop focus from the component (measured: activeElement becomes body)."""
    snap0 = page.evaluate("() => __w2f.snap()")
    try:
        page.evaluate("() => __w2f.set({'outline-style': 'none', 'box-shadow': 'none', 'transition': 'none'})"); frames(page)
        a1 = shot(page); _same(page, st0, "capture A1"); a2 = shot(page); _same(page, st0, "capture A2")
        page.evaluate("() => __w2f.set({'opacity': '0'})"); frames(page)
        b1 = shot(page); _same(page, st0, "capture B1"); b2 = shot(page); _same(page, st0, "capture B2")
    finally:
        _restore(page, snap0, "captures A/B")
    return a1, a2, b1, b2


def steps_0_to_2(page):
    """Check 3a steps 0, 1 and 2. Returns (record, decided result or None, data for step 3)."""
    st0 = page.evaluate("() => __w2f.state()")
    g = page.evaluate("() => __w2f.geom()")
    rec = {"geometry": {k: g[k] for k in ("box", "clip", "clippers", "unsupported", "region")}}
    if not g["unsupported"] and g["region"] is None:
        return rec, "entirely hidden (clipped)", None
    if g["region"] is None:          # unsupported mechanism and the box is outside the viewport: no pixels to read
        return rec, "inconclusive (unsupported clipping: " + ", ".join(g["unsupported"]) + ")", None
    region = g["region"]; grid = grid9(region)
    stack = page.evaluate("p => __w2f.stack(p)", grid)
    above = {a["i"]: a for p in stack for a in p["above"]}
    grow = 3 * max([a["blur"] for a in above.values()] + [page.evaluate("() => __w2f.filterBlur()")])
    lim = g["vp"] if g["unsupported"] else g["clip"]
    reg = [max(region[0] - grow, lim[0]), max(region[1] - grow, lim[1]), min(region[2] + grow, lim[2]), min(region[3] + grow, lim[3])]
    a1, a2, b1, b2 = captures(page, st0)
    n = max(diff_counts(a1, a2, reg, 255)["max"], diff_counts(b1, b2, reg, 255)["max"])
    t = max(4, n + 2)
    d = diff_counts(a1, b1, reg, t)
    rec.update({"region": [round(v, 2) for v in reg], "grown_by": grow, "N": n, "T": t, "largest_diff": d["max"], "clear_px": d["clear"],
                "stack": [{"x": p["x"], "y": p["y"], "component_hit": p["has"], "above": [f"{a['d']} ({a['cls']})" for a in p["above"]]} for p in stack]})
    translucent = any(a["cls"] == "translucent" or a["blur"] for a in above.values())
    if n >= 8:
        return rec, "inconclusive (unstable capture, N >= 8)", None
    if d["clear"] >= MIN_PX:
        return rec, "visible", None
    if n <= 3:
        rec["residual_px"] = d["residual"]
        if d["residual"] >= MIN_PX:
            return rec, "visible (faint) through translucent content" if translucent else "visible (faint)", None
    else:
        rec["residual_px"] = "not run (N 4..7)"
    if g["unsupported"]:
        return rec, "inconclusive (unsupported clipping: " + ", ".join(g["unsupported"]) + ")", None
    if n >= 4:
        return rec, "inconclusive (N >= 4 without clearly visible pixels)", None
    return rec, None, {"st0": st0, "reg": reg, "grid": grid, "stack": stack, "A": a1, "B": b1}


def step_3_4(page, rec, data, evidence=None):
    st0, reg, grid, stack = data["st0"], data["reg"], data["grid"], data["stack"]
    idx = sorted({a["i"] for p in stack for a in p["above"]})
    snap0 = page.evaluate("() => __w2f.snap()")
    h = page.evaluate("([s, p, i]) => __w2f.hideRef(s, p, i)", [REF_HIDE, REF_PSEUDO, idx])
    if h["invalid"]:
        page.evaluate("() => __w2f.unhideRef()")
        raise Invalid(f"step 3 guard: a hidden element is or contains the focused component: {h['guard']}")
    rec["reference_hidden"] = h["hidden"]
    try:
        page.evaluate("() => __w2f.set({'outline-style': 'none', 'box-shadow': 'none', 'transition': 'none'})"); frames(page)
        r1 = shot(page); _same(page, st0, "reference R1")
        page.evaluate("() => __w2f.set({'opacity': '0'})"); frames(page)
        r2 = shot(page); _same(page, st0, "reference R2")
    finally:
        page.evaluate("() => __w2f.unhideRef()"); _restore(page, snap0, "reference run")
    frames(page)
    d = chan_diff(r1, r2, reg)
    mask = d.point(lambda v: 255 if v > CLEAR else 0) if d else None
    fp = sum(mask.histogram()[255:]) if mask else 0
    rec["footprint_px"] = fp
    if not fp:
        return "inconclusive (no footprint)"
    ox, oy = max(0, math.floor(reg[0])), max(0, math.floor(reg[1]))
    pts = [p for p in stack if mask.getpixel((min(mask.width - 1, int(p["x"]) - ox), min(mask.height - 1, int(p["y"]) - oy)))]
    if not pts:
        bb = mask.getbbox()
        pts = page.evaluate("p => __w2f.stack(p)", [[ox + (bb[0] + bb[2]) / 2, oy + (bb[1] + bb[3]) / 2]])
    classes = [[a["cls"] for a in p["above"]] for p in pts]
    rec["footprint_points"] = [{"x": p["x"], "y": p["y"], "above": [f"{a['d']} ({a['cls']})" for a in p["above"]]} for p in pts]
    if all("opaque" in c for c in classes):
        hits = page.evaluate("p => __w2f.hit(p)", grid)
        rec["opaque_cover"] = True
        return "hit-testable but visually obscured" if any(x["hit"] for x in hits) else "entirely hidden"
    if any("opaque" not in c and "translucent" in c for c in classes):
        # evidence for the manual rule: computed styles above, A and B at 100%, A - B amplified x32, and whether A == B on the footprint
        dab = chan_diff(data["A"], data["B"], reg)
        rec["ab_differing_footprint_px"] = ImageChops.darker(dab.point(lambda v: 255 if v else 0), mask).histogram()[255]
        rec["above_styles"] = {a["d"]: a["style"] for p in stack for a in p["above"]}
        if evidence:
            bx = _ibox(reg, data["A"]); Path(evidence).parent.mkdir(parents=True, exist_ok=True)
            data["A"].crop(bx).save(f"{evidence}-A.png"); data["B"].crop(bx).save(f"{evidence}-B.png")
            dab.point(lambda v: min(255, v * 32)).save(f"{evidence}-AminusB-x32.png")
            rec["manual_evidence"] = [f"{evidence}-A.png", f"{evidence}-B.png", f"{evidence}-AminusB-x32.png"]
        return "inconclusive (translucent occluder below the residual threshold)"
    return "inconclusive (footprint found but no cover measured)"


PASS_3A = ("visible", "visible (faint)", "visible (faint) through translucent content", "not hidden: user-opened exception")


def verdict_3a(r):
    return "pass" if r in PASS_3A else "inconclusive" if r.startswith("inconclusive") else "fail"


def check_3a(page, user_panel=None, evidence=None):
    """Check 3a, steps 0-5 (spec 3.1), for the element that holds focus (reached by key presses, never focus() in script)."""
    region0 = page.evaluate("() => __w2f.geom()")["region"]
    rec = {"hit_test": page.evaluate("p => __w2f.hit(p)", grid9(region0)) if region0 else "not used (empty region)"}
    r, res, data = steps_0_to_2(page)
    rec.update(r)
    if res is None:
        res = step_3_4(page, rec, data, evidence)
    rec["steps_result"] = res
    if user_panel and verdict_3a(res) == "fail" and not res.endswith("(clipped)"):
        rec["keys"] = []
        st0 = page.evaluate("() => __w2f.state()")
        for key in REVEAL_KEYS:
            page.keyboard.press(key); _scroll_settle(page)
            st = page.evaluate("() => __w2f.state()")
            k = {"key": key, "focus_advanced": not st["same"], "scrollY": st["sy"], "panel_shown": page.evaluate("q => __w2f.shown(q)", user_panel)}
            r2, res2, _ = steps_0_to_2(page) if st["same"] else ({}, "not measured (focus advanced)", None)
            k["steps_0_2"] = res2 or "none"
            k.update({x: r2.get(x) for x in ("N", "clear_px", "residual_px") if x in r2})
            rec["keys"].append(k)
            if st["same"] and res2 in PASS_3A:
                return "not hidden: user-opened exception", rec
            if key == "Escape":
                st0 = st
        rec["keys_note"] = "no key revealed the component: the covered result is final"
    return res, rec


def _scroll_settle(page):
    last = None
    for _ in range(15):
        frames(page); y = page.evaluate("scrollY")
        if y == last:
            return
        last = y; page.wait_for_timeout(60)


def ring_geometry(rs):
    o = rs["outline"]
    b2 = (o["offset"], o["offset"] + o["width"]) if o["style"] != "none" and o["width"] > 0 else None
    sh = [s for s in rs["shadows"] if not s["inset"] and s["spread"] > 0 and s["blur"] == 0 and s["x"] == 0 and s["y"] == 0]
    b1 = (0.0, min(sh[0]["spread"], o["offset"]) if b2 else sh[0]["spread"]) if sh else None
    return b1, b2, (sh[0] if sh else None)


def ring_computed(rs, theme):
    """Evidence 1, computed style (C40's conditions). Never a pass on its own."""
    inner, outer = RING[theme]
    b1, b2, sh = ring_geometry(rs)
    o = rs["outline"]
    oc, oa = _rgb(o["color"]); ic, ia = _rgb(sh["color"]) if sh else (None, 0)
    fails = []
    if o["style"] == "none" or o["width"] < BAND_MIN: fails.append(f"outer band (outline) {o['style']} {o['width']}px")
    if not sh or sh["spread"] < BAND_MIN: fails.append("inner band (non-inset box-shadow spread >= 2px) missing")
    if oc != _hex(outer) or oa < 1: fails.append(f"outer colour {o['color']} != {outer}")
    if sh and (ic != _hex(inner) or ia < 1): fails.append(f"inner colour {sh['color']} != {inner}")
    if oc and ic and contrast(oc, ic) < 9: fails.append(f"band-to-band {contrast(oc, ic):.2f} < 9")
    if o["offset"] < 0 or any(s["inset"] for s in rs["shadows"]): fails.append("ring not drawn outside the component")
    geo = bool(b1 and b2 and b1[1] - b1[0] >= BAND_MIN and b2[1] - b2[0] >= BAND_MIN and o["offset"] <= sh["spread"])
    if not geo: fails.append(f"B1 does not exist geometrically between A and B2 (B1 {b1}, B2 {b2})")
    return {"status": "fail" if fails else "ok (not a pass on its own)", "fails": fails, "B1": b1, "B2": b2, "B1_geometric": geo}


def _side_pts(box, rad, side, d, fracs=(.25, .5, .75)):
    """Pixel coordinates at distance d outside (d < 0: inside) the border edge of one side, at fractions of its straight segment."""
    l, t, r, b = box
    if side in ("top", "bottom"):
        r1, r2 = (rad["tl"], rad["tr"]) if side == "top" else (rad["bl"], rad["br"])
        lo, hi = l + min(r1, (r - l) / 2), r - min(r2, (r - l) / 2)
        y = t - d + .5 if side == "top" else b + d - .5
        return [(math.floor(lo + f * (hi - lo)), math.floor(y)) for f in fracs], hi - lo
    r1, r2 = (rad["tl"], rad["bl"]) if side == "left" else (rad["tr"], rad["br"])
    lo, hi = t + min(r1, (b - t) / 2), b - min(r2, (b - t) / 2)
    x = l - d + .5 if side == "left" else r + d - .5
    return [(math.floor(x), math.floor(lo + f * (hi - lo))) for f in fracs], hi - lo


SIDES = ("top", "right", "bottom", "left")


def _pix(img, p):
    return img.getpixel(p) if 0 <= p[0] < img.width and 0 <= p[1] < img.height else None


def ring_pixels(img, rs, comp):
    """Evidence 2, rendered pixels: A, B1, B2, S at 3 points per side placed from the computed geometry; adjacency rule and
    band-to-band. Result pass / fail / inconclusive (spread > 10% luminance along a side, rounded side, or a control < 12 px)."""
    b1, b2, _ = ring_geometry(rs)
    box, rad = rs["box"], rs["radius"]
    w, h = box[2] - box[0], box[3] - box[1]
    outer = b2[1] if b2 else (b1[1] if b1 else 0)
    dist = {"A": None, "B1": (b1[0] + b1[1]) / 2 if b1 else None, "B2": (b2[0] + b2[1]) / 2 if b2 else None, "S": outer + 2}
    sides, out = {}, "pass"
    for side in SIDES:
        straight = _side_pts(box, rad, side, 0)[1]
        # A = the component's edge colour that B1 meets: the middle of the border when it is >= 1 px (d = 0 is the outermost
        # inside row/column), else 1 px inside the edge (clear of the anti-aliased edge pixel)
        bw = rs.get("border", {}).get(side, 0)
        dist["A"] = 0.5 - bw / 2 if bw >= 1 else -1
        pts = {k: (_side_pts(box, rad, side, d)[0] if d is not None else None) for k, d in dist.items()}
        col = {k: ([_pix(img, p) for p in v] if v else None) for k, v in pts.items()}
        s = {"samples": {k: v for k, v in col.items()}}
        if any(v is not None and None in v for v in col.values()):
            s.update(status="fail", why="ring not in view (sample point outside the viewport)")
        elif col["B1"] is None or col["B2"] is None:
            s.update(status="fail", why="a band is missing (B1 or B2 not drawn)")
        else:
            pairs = [{"B1/A": round(contrast(col["B1"][i], col["A"][i]), 2), "B2/S": round(contrast(col["B2"][i], col["S"][i]), 2),
                      "B1/B2": round(contrast(col["B1"][i], col["B2"][i]), 2)} for i in range(3)]
            s["pairs"] = pairs
            spread = {k: round(max(map(lum, v)) - min(map(lum, v)), 3) for k, v in col.items()}
            if any(v > SPREAD_MAX for v in spread.values()):
                s.update(status="inconclusive", why=f"luminance spread along the side {spread}")
            elif straight < 6:
                s.update(status="inconclusive", why=f"rounded side (straight segment {straight:.1f}px)")
            else:
                bad = [p for p in pairs if not ((p["B1/A"] >= 3 or p["B2/S"] >= 3) and p["B1/B2"] >= 9)]
                s.update(status="fail" if bad else "pass", why=f"{len(bad)} of 3 points miss the adjacency or band-to-band rule" if bad else "")
        sides[side] = s
    st = [s["status"] for s in sides.values()]
    out = "fail" if "fail" in st else "inconclusive" if "inconclusive" in st else "pass"
    if out == "pass" and min(w, h) < MIN_SIDE:
        out = "inconclusive"
    if comp["status"] == "fail" and not comp["B1_geometric"]:
        out = "fail"                     # B1 must exist geometrically; a fail is never downgraded
    return {"status": out, "sides": sides, "size": [round(w, 2), round(h, 2)]}


def check_3b(page, on, off, rs, g, user_sel):
    """3b (W2 project rule): on every side the ring is in view, not clipped, present in the pixels (ring on vs ring off) and not
    covered (elements above the component near the side, or a fixed/sticky layer over the ring band)."""
    b1, b2, _ = ring_geometry(rs)
    box, rad = rs["box"], rs["radius"]
    outer = b2[1] if b2 else (b1[1] if b1 else 0)
    vp, clip, supported = g["vp"], g["clip"], not g["unsupported"]
    sides, coverers = {}, set()
    for side in SIDES:
        why = []
        ext = {"top": box[1] - outer, "bottom": box[3] + outer, "left": box[0] - outer, "right": box[2] + outer}[side]
        axis = 1 if side in ("top", "bottom") else 0
        if not (vp[axis] <= ext <= vp[axis + 2]) or not outer:
            why.append("not in view" if outer else "no ring")
        elif supported and not (clip[axis] <= ext <= clip[axis + 2]):
            why.append("clipped by an overflow ancestor")
        bands = [d for d in ((b1[0] + b1[1]) / 2 if b1 else None, (b2[0] + b2[1]) / 2 if b2 else None) if d is not None]
        present = 0
        for i in range(3):
            ps = [_side_pts(box, rad, side, d)[0][i] for d in bands]
            if any((_pix(on, p) and _pix(off, p) and max(abs(x - y) for x, y in zip(_pix(on, p), _pix(off, p))) > CLEAR) for p in ps):
                present += 1
        if present < 3:
            why.append(f"missing ({present} of 3 points show ring pixels)")
        inner = _side_pts(box, rad, side, -1.5)[0]
        band = _side_pts(box, rad, side, bands[-1])[0] if bands else []
        cv = page.evaluate("([a, b, u]) => __w2f.cover(a, b, u)", [inner, band, user_sel])
        cov = [c for pt in cv["inner"] + cv["band"] for c in pt]
        if cov:
            kind = "user-opened content" if all(c["user"] for c in cov) else "author content"
            why.append(f"covered by {kind} ({', '.join(sorted({c['d'] for c in cov}))})")
            coverers.add(kind)
        sides[side] = {"status": "fail" if why else "pass", "why": "; ".join(why)}
    status = "pass" if all(s["status"] == "pass" for s in sides.values()) else "fail"
    return {"status": status, "sides": sides, "covered_by": sorted(coverers)}


def check_ring(page, theme, user_sel=None, shot_path=None):
    """Focus-ring evidence for the focused element: computed style, rendered pixels (ring present, overlays in place) and 3b."""
    rs = page.evaluate("() => __w2f.ring()")
    g = page.evaluate("() => __w2f.geom()")
    st0 = page.evaluate("() => __w2f.state()")
    comp = ring_computed(rs, theme)
    on = shot(page)
    snap0 = page.evaluate("() => __w2f.snap()")
    try:
        page.evaluate("() => __w2f.set({'outline-style': 'none', 'box-shadow': 'none', 'transition': 'none'})"); frames(page)
        off = shot(page); _same(page, st0, "ring-off capture")
    finally:
        _restore(page, snap0, "ring-off capture")
    frames(page)
    pix = ring_pixels(on, rs, comp)
    ring = "fail" if comp["status"] == "fail" or pix["status"] == "fail" else pix["status"]
    b3 = check_3b(page, on, off, rs, g, user_sel)
    shotp = None
    if shot_path and (ring == "inconclusive"):
        bx = _ibox([rs["box"][0] - 24, rs["box"][1] - 24, rs["box"][2] + 24, rs["box"][3] + 24], on)
        if bx:
            Path(shot_path).parent.mkdir(parents=True, exist_ok=True); on.crop(bx).save(shot_path); shotp = str(shot_path)
    return {"computed": comp, "pixels": pix, "ring": ring, "3b": b3, "screenshot": shotp}


# ----------------------------------------------------------------------------------------------- fixtures: F and V (expected values from spec 3.1)
F_EXPECTED = {"F-01": "fail", "F-02": "fail", "F-03": "pass", "F-04": "pass", "F-05": "pass", "F-06": "pass", "F-07": "fail",
              "F-08": "fail", "F-09": "pass", "F-10": "inconclusive",
              "F-R1": "pass"}   # F-R1: regression fixture, not a spec F id (fix round 1): a 1 px navy border on a white fill decides the inner edge
F_THEME = {"F-02": "dark", "F-06": "dark", "F-07": "dark"}
F_MUST_FAIL = ("F-01", "F-02", "F-07", "F-08")
_INC_U = "inconclusive (unsupported clipping: {})"
# run id -> (query, expected 3a, expected 3b, expected ring or None when the spec states none, expected hit ids or None = not used,
#            user-opened panel or None)
V_RUNS = {
    "V-01": ("fixture=v01", "visible", "pass", "pass", {"component"}, None),
    "V-02": ("fixture=v02", "hit-testable but visually obscured", "fail", None, {"component"}, None),
    "V-03": ("fixture=v03", "entirely hidden", "fail", None, {"#v03-sibling"}, None),
    "V-04": ("fixture=v04", "inconclusive (no footprint)", "fail", "fail", {"component"}, None),
    "V-05": ("fixture=v05", "entirely hidden (clipped)", "fail", None, None, None),
    "V-06": ("fixture=v06", "entirely hidden", "fail", None, {"#mainHeader"}, None),
    "V-07": ("fixture=v07", "visible", "fail", None, {"#mainHeader", "component"}, None),
    "V-08": ("fixture=v08", "entirely hidden", "fail", None, {"#consentBanner"}, None),
    "V-09": ("fixture=v09", "visible", "fail", None, {"#consentBanner", "component"}, None),
    "V-10": ("fixture=v10", "not hidden: user-opened exception", "pass", "pass", {"#v10-panel"}, "#v10-panel"),
    "V-11": ("fixture=v11", "entirely hidden", "fail", "fail", {"#v11-panel"}, "#v11-panel"),
    "V-12": ("fixture=v12", "not hidden: user-opened exception", "pass", "pass", {"#v12-panel"}, "#v12-panel"),
    **{f"V-13{v}": (f"fixture=v13&variant={v}", r, "fail", "fail", {"#v13-overlay"}, None) for v, r in (
        ("a", "visible"), ("b", "visible (faint) through translucent content"),
        ("c", "inconclusive (translucent occluder below the residual threshold)"),
        ("d", "inconclusive (translucent occluder below the residual threshold)"),
        ("e", "inconclusive (translucent occluder below the residual threshold)"),
        ("f", "visible (faint) through translucent content"))},
    **{f"V-14{v}": (f"fixture=v14&variant={v}", _INC_U.format(m), "fail", "fail", None, None) for v, m in (
        ("a", "clip-path"), ("b", "mask"), ("c", "clip"), ("d", "overflow-clip-margin"), ("e", "transform rotate"), ("f", "3D transform"))},
    "V-14g": ("fixture=v14&variant=g", "visible", "pass", "pass", {"component"}, None),
}
# Regression runs, not spec V ids (fix round 1) and not part of the 25-run 3a acceptance: step 0's containing-block chain.
# V-R1: a fixed button under an absolute ancestor inside an overflow:hidden box escapes the box (visible).
# V-R2: a fixed button directly in an overflow:hidden box with will-change: transform is contained by it and sits above its scrollport (clipped).
V_REGRESSION = {
    "V-R1": ("fixture=vr1&variant=a", "visible", "pass", "pass", {"component"}, None),
    "V-R2": ("fixture=vr1&variant=b", "entirely hidden (clipped)", "fail", None, None, None),
}
# Expected manual outcomes (spec V-13 table); the automated expectation is the inconclusive result above.
V_MANUAL = {"V-13c": "fail (A and B identical)", "V-13d": "fail (a 2-level trace near white; not identifiable at 100% zoom)",
            "V-13e": "fail (a 1-level trace)"}
V_KEYS = {"V-10": ["Escape"], "V-11": list(REVEAL_KEYS), "V-12": ["Escape", "PageDown"]}   # step 5 keys pressed (V-10..V-12 setup table)
IDS = ()               # --ids: result-id prefixes that narrow the focus and visibility groups (empty = everything)


def want(rid):
    return not IDS or rid.startswith(IDS)
assert len(V_RUNS) == 25 and len(F_EXPECTED) == 11


def fixture_page(ctx, query, tid):
    c, page, health = ctx.page(1280, 800, "fa", "light", test_id=tid)
    page.goto(ctx.site.origin + FIXTURE_PATH + "?" + query, wait_until="load")
    lib(page); frames(page)
    return c, page, health


def _assert(cond, msg):
    if not cond:
        raise Invalid(msg)


def tab_to(page, want):
    """Load state asserted (activeElement body, scrollY 0), then one Tab; the expected element must hold focus."""
    _assert(page.evaluate("document.activeElement === document.body && scrollY === 0"), "on load: activeElement is not body or scrollY is not 0")
    page.keyboard.press("Tab"); frames(page)
    got = page.evaluate("() => __w2f.grab()")
    _assert(got and got["d"] == want, f"after Tab: activeElement {got and got['d']}, expected {want}")


def run_f(ctx, fid):
    theme = F_THEME.get(fid, "light")
    c = None
    try:            # page creation and navigation inside: a failure is a recorded failed run, never an aborted group
        c, page, health = fixture_page(ctx, f"fixture=f{fid[2:].lower()}", fid)
        tab_to(page, "#ctl")
        r = check_ring(page, theme, shot_path=_shot_dir(ctx) / f"{fid}.png")
        hc, _ = health_check(health.finish())
        exp = F_EXPECTED[fid]
        checks = {"expected_result": ("pass" if r["ring"] == exp else "fail", f"observed {r['ring']}, expected {exp} (pixels {r['pixels']['status']}, computed {r['computed']['status']})"),
                  "health": hc}
        if fid in F_MUST_FAIL:
            checks["must_fail"] = ("fail" if r["ring"] == "pass" else "pass", "the check is defective if this fixture passes")
        out = result(fid, checks, observed=r["ring"], expected=exp, evidence=_slim_ring(r))
        if r["ring"] == "inconclusive":
            out["manual"] = [{"id": fid, "screenshot": r["screenshot"], "why": "rendered-pixel check inconclusive; manual perception review required"}]
        return out
    except Invalid as e:
        return {"id": fid, "status": "fail", "failed_checks": ["invalid"], "error": f"invalid run: {e}"}
    except Exception as e:
        return {"id": fid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def _slim_ring(r):
    pix = {s: {"status": v["status"], "why": v.get("why", ""), "pairs": v.get("pairs"),
               "samples": {k: (v["samples"][k][1] if v["samples"].get(k) else None) for k in ("A", "B1", "B2", "S")}} for s, v in r["pixels"]["sides"].items()}
    return {"computed": r["computed"], "pixels": {"status": r["pixels"]["status"], "size": r["pixels"]["size"], "sides": pix}, "ring": r["ring"],
            "3b": r["3b"], "screenshot": r["screenshot"]}


def _shot_dir(ctx):
    return Path(ctx.shots) if ctx.shots else ROOT / "reports/w2_focus_shots"


def _hit_ids(h):
    if not isinstance(h, list):
        return None
    return {"component" if x["hit"] else x["owner"] for x in h}      # a hit on a panel's text counts as the panel (nearest id)


def run_v(ctx, vid):
    query, e3a, e3b, ering, ehit, panel = {**V_RUNS, **V_REGRESSION}[vid]
    c, rec = None, {}
    try:
        c, page, health = fixture_page(ctx, query, vid)
        fx = query.split("=")[1].split("&")[0]
        if panel:                                   # user-opened: Tab to the opener, Enter, then Tab once to the covered button
            _assert(page.evaluate("document.activeElement === document.body && scrollY === 0"), "on load: activeElement is not body or scrollY is not 0")
            page.keyboard.press("Tab"); frames(page)
            _assert(page.evaluate(f"document.activeElement.id === '{fx}-open'"), "after Tab: the opener does not hold focus")
            page.keyboard.press("Enter"); frames(page)
            _assert(page.evaluate(f"""!document.getElementById('{fx}-panel').hidden && document.getElementById('{fx}-open').getAttribute('aria-expanded') === 'true'
                                      && document.activeElement.id === '{fx}-open'"""), "after Enter: panel not shown, aria-expanded not true, or focus moved")
            page.keyboard.press("Tab"); frames(page)
            got = page.evaluate("() => __w2f.grab()")
            _assert(got and got["d"] == f"#{fx}-target", f"after the second Tab: activeElement {got and got['d']}")
            _assert(page.evaluate(f"!document.getElementById('{fx}-panel').hidden && !document.querySelector('[inert]') && scrollY === 0"),
                    "covered state: panel hidden, an element is inert, or scrollY is not 0")
        else:
            tab_to(page, f"#{fx}-target")
            _assert(page.evaluate("scrollY") == 0, "focusing the target scrolled the page")
        before = check_ring(page, "light", user_sel=panel) if panel else None
        r3a, rec = check_3a(page, user_panel=panel, evidence=_shot_dir(ctx) / vid)
        ks = rec.get("keys", [])
        for k in ks:         # setup table: activeElement stays the target after every key; any deviation is an invalid run
            _assert(not k["focus_advanced"], f"{vid}: after {k['key']} activeElement is no longer #{fx}-target")
        if vid == "V-10" and ks:
            _assert(not ks[0]["panel_shown"] and ks[0]["scrollY"] == 0, f"V-10: after Escape the panel is still shown or the page scrolled ({ks[0]})")
        if vid == "V-12":
            if len(ks) >= 2:
                _assert(ks[0]["panel_shown"] and ks[1]["key"] == "PageDown" and 110 <= ks[1]["scrollY"] <= 200,
                        f"V-12: after PageDown scrollY {ks[1]['scrollY']} (must be 110..200) or the panel closed on Escape")
        if vid == "V-11":
            for k in rec.get("keys", []):
                _assert(k["panel_shown"] and k["scrollY"] == 0 and not k["focus_advanced"], f"V-11: after {k['key']} {k}")
        ring = check_ring(page, "light", user_sel=panel, shot_path=_shot_dir(ctx) / f"{vid}.png")
        b3 = ring["3b"]["status"]
        hits = _hit_ids(rec.get("hit_test"))
        checks = {"3a": ("pass" if r3a == e3a else "fail", f"observed {r3a!r}, expected {e3a!r}"),
                  "3b": ("pass" if b3 == e3b else "fail", f"observed {b3} {ring['3b']['covered_by'] or ''}, expected {e3b}"),
                  "ring": ("pass" if ering is None or ring["ring"] == ering else "fail", f"observed {ring['ring']}, expected {ering or 'not stated (recorded)'}"),
                  "hit_test": ("pass" if ehit is None or hits == ehit else "fail", f"observed {sorted(hits) if hits else 'not used'}, expected {sorted(ehit) if ehit else 'not used'}")}
        keys = [k["key"] for k in rec.get("keys", [])]
        if panel:
            checks["keys_pressed"] = ("pass" if keys == V_KEYS[vid] else "fail", f"observed {keys}, expected {V_KEYS[vid]}")
        hc, _ = health_check(health.finish())
        checks["health"] = hc
        out = result(vid, checks, observed={"3a": r3a, "3b": b3, "ring": ring["ring"], "N": rec.get("N"), "clear_px": rec.get("clear_px"),
                                            "residual_px": rec.get("residual_px"), "largest_diff": rec.get("largest_diff"), "footprint_px": rec.get("footprint_px"),
                                            "keys": [{x: k[x] for x in ("key", "focus_advanced", "scrollY", "panel_shown", "steps_0_2")} for k in rec.get("keys", [])]},
                     expected={"3a": e3a, "3b": e3b, "ring": ering}, record=rec, ring_evidence=_slim_ring(ring),
                     ring_before_reveal=_slim_ring(before) if before else None)
        if verdict_3a(r3a) == "inconclusive":
            out["manual"] = [{"id": vid, "screenshot": _save_full(page, ctx, vid), "evidence": rec.get("manual_evidence"), "why": r3a,
                              "expected_manual": V_MANUAL.get(vid, "reviewer decides")}]
        return out
    except Invalid as e:
        return {"id": vid, "status": "fail", "failed_checks": ["invalid"], "error": f"invalid run: {e}", "record": rec}
    except Exception as e:
        return {"id": vid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400], "record": rec}
    finally:
        if c: c.close()


def _save_full(page, ctx, name):
    p = _shot_dir(ctx) / f"{name}-viewport.png"; p.parent.mkdir(parents=True, exist_ok=True); page.screenshot(path=str(p)); return str(p)


# ----------------------------------------------------------------------------------------------- site controls (every control reached by Tab)
def tab_walk(page, limit=400):
    """Yields once per focus stop, reached by real Tab presses; stops when focus returns to body or to a control seen before."""
    seen = set()
    for _ in range(limit):
        page.keyboard.press("Tab"); _scroll_settle(page)
        g = page.evaluate("() => __w2f.grab()")
        if not g or g["id"] in seen:
            return
        seen.add(g["id"])
        page.evaluate("() => __w2f.settle()")
        yield g


def _site_states():
    return [(lang, theme, w) for lang in ("fa", "en") for theme in ("light", "dark") for w in MATRIX_WIDTHS]


def run_site_state(ctx, lang, theme, w, what):
    tid = f"{'FR' if what == 'focus' else 'VIS'}-{lang}-{theme}-{w}"
    c, page, health = ctx.page(w, VIEWPORT_H[w], lang, theme, test_id=tid)
    try:
        ctx.load(page, lang); fonts = settle(page); lib(page)
        controls, manual, invalid = [], [], []
        for n, g in enumerate(tab_walk(page)):
            try:
                if what == "focus":
                    r = check_ring(page, theme, shot_path=_shot_dir(ctx) / f"{tid}-{n:03d}.png")
                    controls.append({"n": n, "el": g["d"], "ring": r["ring"], "computed": r["computed"]["status"], "pixels": r["pixels"]["status"],
                                     "3b": r["3b"]["status"], "why": (r["computed"]["fails"][:2] + [f"{s}: {v['why']}" for s, v in r["pixels"]["sides"].items() if v["status"] != "pass"][:2]
                                                                      + [f"3b {s}: {v['why']}" for s, v in r["3b"]["sides"].items() if v["status"] != "pass"][:2])})
                    if r["ring"] == "inconclusive":
                        manual.append({"id": f"{tid}#{n} {g['d']}", "screenshot": r["screenshot"], "why": "ring pixels inconclusive"})
                else:
                    res, rec = check_3a(page, evidence=_shot_dir(ctx) / f"{tid}-{n:03d}")
                    controls.append({"n": n, "el": g["d"], "3a": res, "N": rec.get("N"), "clear_px": rec.get("clear_px"), "residual_px": rec.get("residual_px")})
                    if verdict_3a(res) == "inconclusive":
                        manual.append({"id": f"{tid}#{n} {g['d']}", "screenshot": _save_full(page, ctx, f"{tid}-{n:03d}"), "why": res})
            except Invalid as e:
                invalid.append(f"#{n} {g['d']}: {e}"); controls.append({"n": n, "el": g["d"], "invalid": str(e)[:200]})
        hc, _ = health_check(health.finish())
        key = "ring" if what == "focus" else "3a"
        counts = {}
        for x in controls:
            v = "invalid" if "invalid" in x else (x[key] if what == "focus" else verdict_3a(x[key]))
            counts[v] = counts.get(v, 0) + 1
        checks = {"fonts": ("pass" if fonts else "fail", f"Vazirmatn FontFace loaded and check('16px Vazirmatn') = {fonts}"),
                  "controls_reached": ("pass" if controls else "fail", f"{len(controls)} focus stops reached by Tab"),
                  ("ring" if what == "focus" else "3a"): ("fail" if counts.get("fail") or counts.get("invalid") else "pass", f"{counts}"),
                  "health": hc}
        if what == "focus":
            b3 = {}
            for x in controls:
                if "3b" in x: b3[x["3b"]] = b3.get(x["3b"], 0) + 1
            checks["3b"] = ("fail" if b3.get("fail") else "pass", f"{b3}")
        reasons = {}
        for x in controls:
            for y in x.get("why", []):
                k = re.sub(r"\b\d+(?:\.\d+)?\b", "#", y)[:90]; reasons[k] = reasons.get(k, 0) + 1
        out = result(tid, checks, conditions=conditions(page, w, 1, 100, theme, lang, fonts), counts=counts, controls=controls,
                     top_reasons=sorted(reasons.items(), key=lambda kv: -kv[1])[:8], invalid=invalid)
        if manual:
            out["manual"] = manual
        return out
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        c.close()


def run_fc01(ctx):
    """FC-01: emulated forced-colors: active; for one control of each type, the focused control keeps an outline >= 2px."""
    tid = "FC-01"
    c, page, health = ctx.page(1280, 800, "fa", "light", test_id=tid)
    try:
        page.emulate_media(forced_colors="active")
        ctx.load(page); lib(page)
        active = page.evaluate("matchMedia('(forced-colors: active)').matches")
        types = {}
        for g in tab_walk(page):
            t = f"{g['tag']}{'.' + g['cls'] if g['cls'] else ''}{'[role=' + g['role'] + ']' if g['role'] else ''}"
            if t in types:
                continue
            o = page.evaluate("() => { const s = getComputedStyle(document.activeElement); return [s.outlineStyle, parseFloat(s.outlineWidth) || 0]; }")
            types[t] = {"el": g["d"], "outline_style": o[0], "outline_width": o[1], "ok": o[0] != "none" and o[1] >= 2}
        shot_p = _save_full(page, ctx, "FC-01")
        bad = {k: v for k, v in types.items() if not v["ok"]}
        hc, _ = health_check(health.finish())
        return result(tid, {"forced_colors_emulated": ("pass" if active else "fail", f"matchMedia('(forced-colors: active)') = {active}"),
                            "forced_colors_outline": ("fail" if bad or not types else "pass", f"{len(types) - len(bad)} of {len(types)} control types keep an outline >= 2px; failing: {list(bad)[:8]}"),
                            "health": hc}, types=types, screenshot=shot_p, note="emulation only; FC-02 (manual, real Windows contrast theme) is task 22")
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        c.close()


def run_focus(ctx):
    out = [run_f(ctx, f) for f in F_EXPECTED if want(f)]
    if want("FC-01"):
        out.append(run_fc01(ctx))
    out += [run_site_state(ctx, lang, theme, w, "focus") for lang, theme, w in _site_states() if want(f"FR-{lang}-{theme}-{w}")]
    return out


def page_step(ctx):
    """Step 10 record: Chromium's PageDown distance at an 800 px viewport, on a page long enough not to cap it (V-12 needs >= 110)."""
    tid, c = "V-12-page-step", None
    try:
        c, page, health = fixture_page(ctx, "fixture=v01", tid)
        page.evaluate("document.body.style.height = '4000px'"); frames(page)
        page.keyboard.press("PageDown"); _scroll_settle(page)
        y = page.evaluate("scrollY")
        hc, _ = health_check(health.finish())
        return result(tid, {"page_step_ge_110": ("pass" if y >= 110 else "fail", f"PageDown from scrollY 0 at 1280x800 moved to scrollY {y}"),
                            "health": hc}, page_step_px=y, browser=f"chromium {ctx.version}")
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def run_visibility(ctx):
    ran = [run_v(ctx, v) for v in V_RUNS if want(v)]
    out = ran + [run_v(ctx, v) for v in V_REGRESSION if want(v)] + ([page_step(ctx)] if want("V-12-page-step") else [])
    if want("3a-acceptance"):
        bad = [r["id"] for r in ran if r["status"] != "pass"]
        why = (f"PENDING: fixtures disagree with the spec: {', '.join(bad)}" if bad else
               f"PENDING: only {len(ran)} of {len(V_RUNS)} V runs ran (narrowed run)" if len(ran) < len(V_RUNS) else
               "accepted: all 25 V runs give their expected results")
        ok = not bad and len(ran) == len(V_RUNS)
        out.append({"id": "3a-acceptance", "status": "pass" if ok else "fail", "failed_checks": [] if ok else ["fixtures"],
                    "checks": {"fixtures": {"status": "pass" if ok else "fail", "detail": f"check 3a is {why}"}}})
    out += [run_site_state(ctx, lang, theme, w, "visibility") for lang, theme, w in _site_states() if want(f"VIS-{lang}-{theme}-{w}")]
    return out


# ----------------------------------------------------------------------------------------------- registry and CLI
GROUPS = {name: None for name in GROUP_NAMES}      # None = not built yet (parts 2b and 2c)
GROUPS.update({"matrix": run_matrix, "focus": run_focus, "visibility": run_visibility, "header": run_header, "zoom": run_zoom, "perf": run_perf})


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--target", choices=("dev", "prod"), default="dev")
    ap.add_argument("--only", help="comma-separated groups: " + ",".join(GROUP_NAMES))
    ap.add_argument("--shots", metavar="DIR")
    ap.add_argument("--out", default="reports/w2_smoke.json")
    ap.add_argument("--coverage", action="store_true")
    ap.add_argument("--ids", help="focus/visibility only: comma-separated result-id prefixes to narrow a run, e.g. F-,V-13 or FR-fa-light "
                                  "(a narrowed run says so in its report; 3a acceptance needs all 25 V runs)")
    a = ap.parse_args()
    if a.coverage:
        print("coverage: not implemented (part 2c)"); return 2
    names = [n.strip() for n in a.only.split(",")] if a.only else [n for n, f in GROUPS.items() if f]
    for n in names:
        if n not in GROUPS:
            print(f"unknown group {n!r}; groups: {', '.join(GROUP_NAMES)}"); return 2
        if GROUPS[n] is None:
            print(f"group {n!r} is not built yet (part 2b/2c); refusing to skip it silently"); return 2
    if a.ids:
        if set(names) - {"focus", "visibility"}:
            print("--ids narrows only the focus and visibility groups; pass --only focus,visibility"); return 2
        global IDS
        IDS = tuple(p.strip() for p in a.ids.split(",") if p.strip())
        known = (list(F_EXPECTED) + ["FC-01"] + [f"FR-{l}-{t}-{w}" for l, t, w in _site_states()] if "focus" in names else []) + \
                (list(V_RUNS) + list(V_REGRESSION) + ["V-12-page-step", "3a-acceptance"] + [f"VIS-{l}-{t}-{w}" for l, t, w in _site_states()]
                 if "visibility" in names else [])
        dead = [p for p in IDS if not any(k.startswith(p) for k in known)]
        if not IDS or dead:
            print(f"--ids {a.ids!r}: {dead or 'empty'} matches no result id of {', '.join(names)}; refusing an empty run"); return 2
    if a.shots: Path(a.shots).mkdir(parents=True, exist_ok=True)
    site, tmp = start_site(a.target)
    report = {"target": a.target, "commit": subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip(),
              "narrowed_to": list(IDS) or None, "groups": {}}
    try:
        with sync_playwright() as pw:
            ctx = Ctx(pw, site, a.target, a.shots)
            report["browser"] = f"chromium {ctx.version}"; report["axe"] = "present" if ctx.axe else "absent: axe results are 'not run'"
            for n in names:
                print(f"== {n}", flush=True)
                res = GROUPS[n](ctx); report["groups"][n] = res
                for r in res:
                    print(f"  {r['status'].upper():4} {r['id']}" + (f"  [{', '.join(r['failed_checks'])}]" if r["failed_checks"] else "") + (f"  {r['error']}" if r.get("error") else ""))
            ctx.browser.close()
    finally:
        site.close()
        if tmp: tmp.cleanup()
    report["manual"] = [m for res in report["groups"].values() for r in res for m in r.get("manual", [])]
    out = Path(a.out); out = out if out.is_absolute() else ROOT / out
    out.parent.mkdir(parents=True, exist_ok=True); out.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    total = fail = 0
    for n, res in report["groups"].items():
        f = sum(r["status"] == "fail" for r in res); total += len(res); fail += f
        print(f"{n}: {len(res) - f} pass, {f} fail of {len(res)}")
    print(f"manual review items: {len(report['manual'])}")
    print(f"SMOKE: {total - fail} passed, {fail} failed -> {out}")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
