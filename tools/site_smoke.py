#!/usr/bin/env python3
"""W2 site smoke harness (parts 2a-2c: server, browser-health collector, matrix, focus, visibility, header, zoom, perf, functional probes,
failure injection with the blocked and partial tests, recovery sequences, coverage counts).

  python3 tools/site_smoke.py --target dev --only matrix,header,zoom,perf [--shots DIR] [--out reports/w2_smoke.json]
  python3 tools/site_smoke.py --target dev --only focus,visibility [--ids F-,FC-,V-,3a-]   (--ids narrows a long run)
  python3 tools/site_smoke.py --target dev --only probes,partial,recovery | --only blocked --ids S-02,S-09-block
  python3 tools/site_smoke.py --coverage        (writes reports/w2_coverage.json from the section 12 tables encoded in this file)

Groups are registered once in GROUPS. A group that is not built yet (None) is refused by --only, never silently skipped.
Everything a run finds is reported; nothing is hidden. Exit code 1 when any result failed, 2 for a usage problem.
Spec: docs/superpowers/specs/2026-11-01-w2-website-redesign-design.md (13 matrix and browser health, 7.3 header, 10 perf, 19 screenshots,
3.1 focus ring and visibility with the F and V fixtures in tools/fixtures/focus_ring_fixtures.html, 12 failure injection, P points,
evidence rules, Q sequences and coverage accounting, 13 functional probes).
"""
import hashlib
import argparse, base64, datetime, functools, http.server, io, json, math, os, re, subprocess, sys, tempfile, threading, time, urllib.parse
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
               "recovery", "layers", "hero", "tiles", "tabs", "remote", "ai", "plans", "office", "faq", "consent", "perf", "links", "direction_mirror",
               "production", "v3shell", "v3sections", "v3bg", "aifail", "drawer", "humancheck", "urgent", "booking", "map", "credit")

# ----------------------------------------------------------------------------------------------- health
CATEGORIES = ("pageerror", "onerror", "console_error", "console_warning", "requestfailed", "http", "missing_asset", "unhandledrejection")
CATEGORY_TITLES = {"pageerror": "page errors", "onerror": "window.onerror", "console_error": "console errors",
                   "console_warning": "console warnings", "requestfailed": "failed requests", "http": "HTTP >= 400 or redirect",
                   "missing_asset": "missing assets", "unhandledrejection": "unhandled rejections"}
EXPECTED = []          # Expected(test_id, category, exact, source, reason); anything not listed fails (spec 13)
EN_DICT_RE = re.compile(r"^/assets/(?:i18n/en|js/en\.[0-9a-f]{10})\.js$")
REDIRECTS_SEEN = []    # every redirect any page saw: {"test", "source", "status", "location", "target", "listed"} (spec 13 category 6 report)
REDIRECTS_F = []       # classification (f): {"test", "source", "status", "target"}; starts empty, one entry per intentional redirect


class Health:
    """Eight browser-health categories (spec 13) for one page and one test ID."""
    INIT = r"""(() => { const h = window.__w2h = {onerror: [], rejection: []};
      // source: the first script URL on the error's stack (as for page errors), so an error a test hook throws on behalf of a file
      // is attributed to that file; else the event's filename (a parse error has no stack location)
      const src = e => { const m = e.error && e.error.stack && String(e.error.stack).match(/(https?:\/\/[^\s)]+?):\d+:\d+/); return m ? m[1] : (e.filename || ''); };
      window.addEventListener('error', e => { if (e.target === window || !e.target) h.onerror.push({message: String(e.message), source: src(e), t: performance.now()}); });
      window.addEventListener('unhandledrejection', e => h.rejection.push({message: String((e.reason && e.reason.message) || e.reason), source: '', t: performance.now()})); })();"""

    # S-09 / Q-06 (spec v2.4.11 section 12 app.js row): with app.js missing, each activation of a data-on* control whose handler is
    # not a function makes actions.js throw `Unknown handler function: <name>` once. This mirror of actions.js's walk logs each such
    # activation (console.debug survives reloads); finish() allows exactly that many errors per handler name, from actions.js only.
    UNKNOWN_HANDLER_TESTS = ("S-09-block", "S-09-syntax", "S-09-early")
    UNK_JS = r"""(() => { const CALL = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(/;
      for (const type of ['click', 'change', 'submit', 'keydown', 'input']) window.addEventListener(type, ev => { try {
        for (let el = ev.target; el && el !== document; el = el.parentNode) {
          if (el.nodeType !== 1 || !el.hasAttribute('data-on' + type)) continue;
          let stop = false;
          for (const c of el.getAttribute('data-on' + type).split(';').map(x => x.trim()).filter(Boolean)) {
            const m = CALL.exec(c); if (!m) return;
            if (m[1] === 'event.stopPropagation') { stop = true; continue; }
            if (m[1] === 'event.preventDefault') continue;
            if (typeof (m[1].includes('.') ? undefined : window[m[1]]) !== 'function') { console.debug('w2-unk:' + m[1]); return; }
          }
          if (stop) return;
        } } catch (_) {} }, true); })();"""
    UNK_SRC = "assets/js/site/actions.js"

    def __init__(self, page, test_id, origin, lang="fa"):
        self.test_id, self.origin, self.lang = test_id, origin, lang
        self.items = {c: [] for c in CATEGORIES}
        self.responses = {}                      # url -> status, for the missing-asset category
        self.unk = []                            # handler names of data-on* activations that actions.js can't dispatch (S-09)
        page.add_init_script(self.INIT)
        if test_id in self.UNKNOWN_HANDLER_TESTS:
            page.add_init_script(self.UNK_JS)
        page.on("pageerror", lambda e: self._add("pageerror", getattr(e, "message", str(e)), self._src(getattr(e, "stack", "") or "")))
        page.on("console", self._console)
        page.on("requestfailed", lambda r: self._add("requestfailed", r.url, self._path(r.url)))
        self.page_t0 = time.monotonic()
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

    def _add(self, cat, key, source, **extra):     # t: evidence rule 4 compares it with the injection's timestamp
        self.items[cat].append({"key": key, "source": source, "t": time.monotonic(), **extra})

    def _console(self, m):
        if m.type == "debug" and m.text.startswith("w2-unk:"):
            self.unk.append(m.text[7:])
        elif m.type in ("error", "warning"):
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
            REDIRECTS_SEEN.append({"test": self.test_id, "source": r.url, "status": r.status, "location": loc, "target": tgt, "listed": listed})
        elif same and r.status >= 400:
            self._add("http", f"{r.status} {r.url}", "")

    def finish(self, required=()):
        """Collect the injected listeners and the missing-asset category; returns the per-category report."""
        try:
            w = self.page.evaluate("window.__w2h || {onerror: [], rejection: []}")
        except Exception as e:     # never silently empty: the collector itself failing is a failing health item
            w = {"onerror": [{"message": f"health collector failed to read onerror/unhandledrejection data: {type(e).__name__}: {e}"[:300], "source": ""}], "rejection": []}
        try:      # page clock -> monotonic, so the in-page timestamps compare with the others (evidence rule 4)
            self.page_off = time.monotonic() - self.page.evaluate("performance.now()") / 1000
        except Exception:
            self.page_off = None
        conv = lambda e: {"t": self.page_off + e["t"] / 1000} if self.page_off is not None and "t" in e else {}
        for e in w["onerror"]: self._add("onerror", e["message"], self._path(e["source"]), **conv(e))
        for it in self.items["pageerror"]:     # a parse error's stack names no file; the same error's window.onerror record does
            if not it["source"]:
                it["source"] = next((o["source"] for o in self.items["onerror"] if o["source"] and o["key"].endswith(": " + it["key"])), "")
        for e in w["rejection"]: self._add("unhandledrejection", e["message"], "", **conv(e))
        need = set(required)
        try:
            need.update(self.page.evaluate("""[...document.querySelectorAll('script[src],link[rel=stylesheet][href]')].map(e => e.src || e.href)""" ))
        except Exception as e:
            self._add("missing_asset", f"required-asset scan failed: {type(e).__name__}: {e}"[:300], "")
        if self.lang == "en":     # the dictionary, under any query (a retry carries i18n-retry, section 5.7), answered 200 at least once
            # dev: assets/i18n/en.js; production (task 21): the hashed file the config block names, /assets/js/en.<hash>.js
            if not any(EN_DICT_RE.match(urllib.parse.urlsplit(u).path) and u.startswith(self.origin) and st == 200 for u, st in self.responses.items()):
                need.add(self.origin + "/assets/i18n/en.js")
        failed = {i["key"] for i in self.items["requestfailed"]}
        need = {u.split("#")[0] for u in need}     # a browser never sends the fragment (R-03, R-04)
        for u in sorted(need):
            if u.startswith(self.origin) and self.responses.get(u) != 200:
                self._add("missing_asset", f"{u} -> {self.responses.get(u, 'request failed' if u in failed else 'not requested')}", self._path(u))
        if self.lang != "en":
            for u in self.responses:
                if EN_DICT_RE.match(urllib.parse.urlsplit(u).path):
                    self._add("missing_asset", f"English dictionary requested in a Persian state: {u}", "")
        for c, pre in (("pageerror", ""), ("onerror", "Uncaught Error: ")):    # S-09: one allowed error per activation, per name
            left = list(self.unk)
            for it in self.items[c]:
                n = it["key"][len(pre + "Unknown handler function: "):] if it["key"].startswith(pre + "Unknown handler function: ") else None
                if n is not None and it["source"] == self.UNK_SRC and n in left:
                    left.remove(n); it["listed"] = f"allowed: actions.js `Unknown handler function: {n}` for one clicked data-on* control (section 12 app.js row)"
            self.unused_allowance = getattr(self, "unused_allowance", {}) | {c: left}    # activations whose allowed error never occurred
        out = {}
        for c in CATEGORIES:
            exp, unexp = [], []
            for it in self.items[c]:
                hit = next((e for e in EXPECTED if e["test"] == self.test_id and e["category"] == c and e["exact"] == it["key"]
                            and e["source"] == it["source"]), None)
                (exp if hit or it.get("listed") else unexp).append(it)
            out[c] = {"unexpected": unexp, "expected": exp}
        if any(getattr(self, "unused_allowance", {}).values()):
            out["unused_allowance"] = self.unused_allowance
        return out


def health_summary(rep):
    return {c: len(rep[c]["unexpected"]) for c in CATEGORIES}


# ----------------------------------------------------------------------------------------------- server
class Site:
    """Read-only, GET-only server on 127.0.0.1:0. `inject` maps a path to a replacement (status, body, content type) and the
    response then carries `x-w2-inject: <test id>`; status 0 sends no response at all (mode `block`). `hits` logs every injected request."""

    def __init__(self, root, csp=None):
        self.root, self.csp, self.inject, self.log, self.hits = Path(root), csp, {}, [], []
        self.dyn = {}      # path -> fn(full request path) -> None (no response) or (status, body, content type, delay s, headers); loader tests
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
                if path in site.dyn:
                    r = site.dyn[path](self.path)
                    if r is None:
                        self.close_connection = True; return
                    status, body, ctype, delay, hdrs = r
                    time.sleep(delay)
                    if status == 0:          # a failure after a delay: no response at all
                        self.close_connection = True; return
                    self.send_response(status); self.send_header("Content-Type", ctype); self.send_header("Cache-Control", "no-store")
                    for k, v in hdrs.items(): self.send_header(k, v)
                    self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body); return
                if path in site.inject:
                    status, body, ctype, test_id = site.inject[path]
                    site.hits.append((path, test_id, time.monotonic()))
                    if status == 0:        # mode `block`: no response at all, so the browser reports one failed request
                        self.close_connection = True; return
                    self.send_response(status); self.send_header("Content-Type", ctype); self.send_header("x-w2-inject", test_id)
                    self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body); return
                if path == FIXTURE_PATH and not (site.root / FIXTURE_PATH.lstrip("/")).exists():   # prod root: the test-only page from the repo
                    b = (ROOT / FIXTURE_PATH.lstrip("/")).read_bytes(); self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b); return
                if path == "/api/presence":      # fixed test data (spec 19); no real request leaves the test server
                    return self._json({"online": 3})
                if path == "/api/services":      # what a new server answers
                    return self._json(json.loads((ROOT / "tools/fixtures/services.json").read_text(encoding="utf-8")))
                if path == "/api/map":           # a server without map keys: no map (group "map" answers it itself)
                    return self._json({"key": None})
                if path == "/api/auth/get-session":
                    return self._json(None)
                if path == "/api/human-check":   # a real SHA-256 puzzle (answer 7, maxNumber 50); the mocked POST routes never verify it
                    salt = "expires=9999999999&smoke"
                    return self._json({"algorithm": "SHA-256", "challenge": hashlib.sha256((salt + "7").encode()).hexdigest(),
                                       "salt": salt, "maxNumber": 50, "signature": "smoke"})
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
        if query.startswith("?lang=en") and (self.root / "en/index.html").exists():   # the built site: English is its own page
            return f"{self.origin}/en/{query[8:].replace('&', '?', 1)}"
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

    def page(self, width, height, lang="fa", theme="light", dpr=1, test_id="t", consent_dismissed=True, touch=False):
        """A fresh page under the spec 19 conditions: DPR as asked, reduced motion, clock frozen at Tehran office hours, API answered by
        fixed data, consent dismissed, theme and language set explicitly. Returns (context, page, health)."""
        ctx = self.browser.new_context(viewport={"width": width, "height": height}, device_scale_factor=dpr, locale="en-US" if lang == "en" else "fa-IR",
                                       timezone_id="Asia/Tehran", color_scheme=theme, reduced_motion="reduce", has_touch=touch)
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
    if (['SCRIPT','STYLE','NOSCRIPT','TEMPLATE'].includes(el.tagName) || el.closest('#langToggleBtn,#aiLangFa,[data-i18n-skip],[lang="fa"]:not(html)')) continue;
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
    return ("fail" if bad else "pass", f"unexpected {n}" + (f" e.g. {bad}" if bad else "")), {"counts": n, "expected": {c: len(rep[c]["expected"]) for c in CATEGORIES},
                                                                                 "allowed": [f"{c}: {i['listed']}" for c in CATEGORIES for i in rep[c]["expected"] if isinstance(i.get("listed"), str)],
                                                                                 "unused_allowance": rep.get("unused_allowance") or {}}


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
    // below 360 px the language control shown is the menu copy #mobileLangBtn (task 4 brief)
    const e = k === 'lang' ? ([...document.querySelectorAll('#langToggleBtn, #mobileLangBtn')].find(vis) || document.querySelector(s)) : document.querySelector(s);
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
  // line count from the text only: an inline SVG arrow (task 19) is centred, so its top differs from the text line's top
  const textRects = el => { const out = [], tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n;
    while (n = tw.nextNode()) { if (!n.nodeValue.trim()) continue; const r = document.createRange(); r.selectNodeContents(n); out.push(...[...r.getClientRects()].filter(q => q.width > 0)); } return out; };
  let longest = null;
  if (drawerOpen) {
    const links = [...drawer.querySelectorAll('a,button')].filter(vis);
    const withText = links.map(l => ({l, t: (l.textContent || '').trim()})).sort((a, b) => b.t.length - a.t.length)[0];
    if (withText) { const r = withText.l.getBoundingClientRect(), rg = document.createRange(); rg.selectNodeContents(withText.l);
      longest = {text: withText.t.slice(0, 40), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), left: Math.round(r.left),
                 clipped: withText.l.scrollWidth > withText.l.clientWidth + 1, lines: new Set(textRects(withText.l).map(q => Math.round(q.top / 6))).size}; }
  }
  const widths = Object.fromEntries(keys.map(k => [k, Math.round(items[k].w * 10) / 10]));
  return {missing, widths, overlaps, off, gap, small, wrapped: keys.filter(k => items[k].lines > 1), clipped: keys.filter(k => items[k].clipped),
          rowClipped: row.scrollWidth > row.clientWidth + 1, pageOverflow: de.scrollWidth > de.clientWidth, drawerOpen, longest,
          langPlace: items.lang ? (items.lang.inDrawer ? 'menu' : items.lang.inBar ? 'bar' : 'elsewhere') : null, vw: de.clientWidth,
          // the presence badge's state and text change its width, so every measurement records them (task 17 review M-4)
          badge: (() => { const b = document.getElementById('liveWorkStatusBadge'); return b && {state: b.dataset.state, text: b.innerText.replace(/\s+/g, ' ').trim(), w: Math.round(b.getBoundingClientRect().width)}; })()};
}"""


def header_checks(m, w, menu_open):
    checks = {}
    want_lang_in_menu = w < 360
    # below 360 px the language button lives in the menu: not required in the bar, required in the open menu's top row
    miss = [x for x in m["missing"] if not (want_lang_in_menu and x.startswith("lang") and not menu_open)
            and not (w >= 1024 and x.startswith("menu"))]     # the menu button exists below the desktop header only (1280 runs: task 18)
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


def measure_header(ctx, w, h, lang, theme, menu_open, dpr, zoom, tid, presence="fixture"):
    c, page, health = ctx.page(w, h, lang, theme, dpr=dpr, test_id=tid)
    try:
        ctx.load(page, lang)
        fonts = settle(page)
        if presence != "fixture":    # task 18: each presence state's badge text (unknown / online / offline), set as the poll would
            page.evaluate("n => setPresenceOnline(n)", {"unknown": None, "online": 3, "offline": 0}[presence]); settle(page)
        if menu_open:
            page.click("#mobileMenuBtn"); page.wait_for_timeout(200); settle(page)
        m = page.evaluate(HEADER_JS, w)
        checks = header_checks(m, w, menu_open)
        checks["fonts"] = ("pass" if fonts else "fail", f"document.fonts.check = {fonts}")
        got = page.evaluate("document.documentElement.lang")
        checks["language_applied"] = ("pass" if got == lang else "fail", f"html lang {got!r}, state asks for {lang!r} (English arrives in task 16)")
        hc, hextra = health_check(health.finish())
        checks["health"] = hc
        return result(tid, checks, conditions={**conditions(page, w, dpr, zoom, theme, lang, fonts), "presence_badge": m.get("badge")}, measured=m)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:300]}
    finally:
        c.close()


def run_header(ctx):
    return (run_t23(ctx) + [measure_header(ctx, w, 800, lang, theme, mo, 1, 100, f"H-{lang}-{theme}-{w}-{'open' if mo else 'closed'}")
             for w in HEADER_WIDTHS for lang in ("fa", "en") for theme in ("light", "dark") for mo in (False, True)]
            + [measure_header(ctx, 1280, 800, lang, "light", False, 1, 100, f"H-{lang}-light-1280-{st}", presence=st)
               for lang in ("fa", "en") for st in ("unknown", "online", "offline")])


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
# Decision 10: in the light theme, controls inside these navy areas carry the dark ring pair.
NAVY_SCOPE = "html:not(.dark) :is(.pp-login-menu, .pp-cta-navy, #aiFloatingLauncherBtn)"   # site.css, same selector
# The other way round: light cards in the dark theme's hero carry the light pair.
LIGHT_SCOPE = "html.dark .pp-hero-v3 :is(.pp-scan, .pp-ask-box)"   # site.css, same selector
RING = {"light": ("#FFFFFF", "#13213C"), "dark": ("#0B1424", "#FFB48F")}   # (inner band B1, outer band B2), spec 3 tokens
CLEAR, MIN_PX, SPREAD_MAX, MIN_SIDE, BAND_MIN = 8, 4, 0.10, 12, 2
# Hidden in the step 3 reference capture (spec 3.1 step 3): the site's overlays and the fixtures' named occluders.
# The first five are the named page-level overlays: one that contains the focused component is its ancestor, not an occluder, and is
# skipped (spec v2.4.11 3.1 step 3); the fixtures' occluders keep the guard.
REF_PAGE = 5
REF_HIDE = ["#mainHeader", "#consentBanner", "#aiChatDrawer", "#toastBox", ".modal-glass-blur:not(.hidden)",
            "#v02-overlay", "#v10-panel", "#v11-panel", "#v12-panel", "#v13-overlay", "[data-w2-occluder]"]
# Elements hidden through their pseudo-elements only (the element itself stays as it is, spec V-03).
REF_PSEUDO = {"#v03-sibling": "#v03-sibling::after",
              "[data-w2-occluder-pseudo]": "[data-w2-occluder-pseudo]::before, [data-w2-occluder-pseudo]::after"}
REVEAL_KEYS = ("Escape", "PageDown", "PageUp", "ArrowDown", "ArrowUp")   # step 5; Space and Enter never (they would activate)

FOCUS_LIB = r"""() => { const NAVY_SCOPE = """ + json.dumps(NAVY_SCOPE) + ", LIGHT_SCOPE = " + json.dumps(LIGHT_SCOPE) + r"""; if (window.__w2f) return true; const F = window.__w2f = {regs: [], saved: {}, ids: new WeakMap(), n: 0};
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
    return {box: [r.left, r.top, r.right, r.bottom].map(r2), scope: [s.getPropertyValue('--ring-in').trim(), s.getPropertyValue('--ring-out').trim()], outline: {style: s.outlineStyle, width: parseFloat(s.outlineWidth) || 0, offset: parseFloat(s.outlineOffset) || 0, color: s.outlineColor},
            border: {top: parseFloat(s.borderTopWidth) || 0, right: parseFloat(s.borderRightWidth) || 0, bottom: parseFloat(s.borderBottomWidth) || 0, left: parseFloat(s.borderLeftWidth) || 0},
            shadows: sh, radius: (() => { const q = {tl: rad('borderTopLeftRadius'), tr: rad('borderTopRightRadius'), br: rad('borderBottomRightRadius'), bl: rad('borderBottomLeftRadius')};
              // clamp as CSS does (overlapping curves): scale all radii by f = min(side / (r1 + r2)) when f < 1
              const f = Math.min(1, r.width / (q.tl + q.tr || 1), r.width / (q.bl + q.br || 1), r.height / (q.tl + q.bl || 1), r.height / (q.tr + q.br || 1));
              for (const k in q) q[k] *= f; return q; })(),
            navy: F.el.matches(NAVY_SCOPE + ', ' + NAVY_SCOPE + ' *'), light: F.el.matches(LIGHT_SCOPE + ', ' + LIGHT_SCOPE + ' *')}; };
  // step 3 reference: hide the named overlays, their pseudo-only entries and every element above the component; guard first
  F.hideRef = (sels, pseudo, idx, nPage) => { const els = new Set(), skipped = [];
    sels.forEach((q, j) => document.querySelectorAll(q).forEach(e => { if (j < nPage && e.contains(F.el)) skipped.push(F.desc(e)); else els.add(e); }));
    const pseudoEls = new Set(); Object.keys(pseudo).forEach(q => document.querySelectorAll(q).forEach(e => pseudoEls.add(e)));
    idx.forEach(i => { const e = F.regs[i]; if (e && !pseudoEls.has(e)) els.add(e); });
    const bad = [...els].filter(e => e === F.el || e.contains(F.el)).map(F.desc);
    if (bad.length) return {invalid: true, guard: bad};
    els.forEach(e => e.setAttribute('data-w2-hide', ''));
    const pq = Object.entries(pseudo).filter(([q]) => document.querySelector(q)).map(([, v]) => v);
    F.css('ref', '[data-w2-hide], [data-w2-hide] * { visibility: hidden !important; }' + (pq.length ? pq.join(', ') + ' { visibility: hidden !important; }' : ''));
    return {invalid: false, hidden: [...els].map(F.desc).concat(pq), skipped}; };
  F.unhideRef = () => { F.uncss('ref'); document.querySelectorAll('[data-w2-hide]').forEach(e => e.removeAttribute('data-w2-hide'));
    return !document.querySelector('[data-w2-hide], style[data-w2-test]'); };
  // 3b cover: elements above the component near each side (interior points) and fixed/sticky layers over the ring band
  F.cover = (inner, band, userSel) => { const U = userSel ? [...document.querySelectorAll(userSel)] : [];
    const tag = e => ({d: F.desc(e), cls: effOp(e) > 0 ? F.classify(e) : 'transparent', user: U.some(u => u === e || u.contains(e))});   // opacity 0 paints nothing: never a cover for 3b
    F.css('pe', '*, *::before, *::after { pointer-events: auto !important; }');
    // task 13: the component isn't hit on the ring band, so every layer there used to count as above it. A layer measured BEHIND the
    // component at an interior point of the same side is behind it everywhere (paint order is one order), e.g. the header under the skip link.
    try { const behind = new Set();
          const a = inner.map(([x, y]) => { const L = document.elementsFromPoint(x, y); let k = L.findIndex(e => e.contains(F.el)); if (k < 0) k = L.length;
            L.slice(k + 1).forEach(e => behind.add(e));
            return L.slice(0, k).filter(e => !F.el.contains(e)).map(tag).filter(t => t.cls !== 'transparent'); });
          const b = band.map(([x, y]) => { const L = document.elementsFromPoint(x, y); let k = L.findIndex(e => e.contains(F.el)); if (k < 0) k = L.length;
            return L.slice(0, k).filter(e => !F.el.contains(e) && layer(e) && !behind.has(e)).map(tag).filter(t => t.cls !== 'transparent'); });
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
    h = page.evaluate("([s, p, i, n]) => __w2f.hideRef(s, p, i, n)", [REF_HIDE, REF_PSEUDO, idx, REF_PAGE])
    if h["invalid"]:
        page.evaluate("() => __w2f.unhideRef()")
        raise Invalid(f"step 3 guard: a hidden element is or contains the focused component: {h['guard']}")
    rec["reference_hidden"] = h["hidden"]
    if h["skipped"]:
        rec["reference_skipped_containers"] = h["skipped"]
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
    """Evidence 1, computed style (C40's conditions). Never a pass on its own. The expected colours are the element's own --ring-in /
    --ring-out scope (decision 10: light-theme navy areas carry the dark pair), which must be one of the two specified pairs; a page
    without the tokens (the fixtures) uses the theme's pair."""
    sc = tuple(c.upper() for c in rs.get("scope") or ())
    navy = theme == "light" and rs.get("navy")
    inner, outer = RING["dark" if navy else "light" if rs.get("light") else theme]
    tok_bad = bool(sc and all(sc) and sc != (inner, outer))
    b1, b2, sh = ring_geometry(rs)
    o = rs["outline"]
    oc, oa = _rgb(o["color"]); ic, ia = _rgb(sh["color"]) if sh else (None, 0)
    fails = [f"ring tokens {sc} differ from the expected {'navy-area (decision 10)' if navy else theme} pair ({inner}, {outer})"] if tok_bad else []
    if o["style"] == "none" or o["width"] < BAND_MIN: fails.append(f"outer band (outline) {o['style']} {o['width']}px")
    if not sh or sh["spread"] < BAND_MIN: fails.append("inner band (non-inset box-shadow spread >= 2px) missing")
    if oc != _hex(outer) or oa < 1: fails.append(f"outer colour {o['color']} != {outer}")
    if sh and (ic != _hex(inner) or ia < 1): fails.append(f"inner colour {sh['color']} != {inner}")
    if oc and ic and contrast(oc, ic) < 9: fails.append(f"band-to-band {contrast(oc, ic):.2f} < 9")
    if o["offset"] < 0 or any(s["inset"] for s in rs["shadows"]): fails.append("ring not drawn outside the component")
    geo = bool(b1 and b2 and b1[1] - b1[0] >= BAND_MIN and b2[1] - b2[0] >= BAND_MIN and o["offset"] <= sh["spread"])
    if not geo: fails.append(f"B1 does not exist geometrically between A and B2 (B1 {b1}, B2 {b2})")
    return {"status": "fail" if fails else "ok (not a pass on its own)", "fails": fails, "B1": b1, "B2": b2, "B1_geometric": geo,
            "expected": [inner, outer], "scope": "navy area (decision 10)" if navy else "theme", "tokens": list(sc)}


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


def _taller_than_view(box, outer, view_h):
    """A component whose ring cannot fit between the fixed header and the bottom edge: its top must show, its bottom cannot."""
    return box[3] - box[1] + 2 * outer > view_h - 67


def ring_pixels(img, rs, comp):
    """Evidence 2, rendered pixels: A, B1, B2, S at 3 points per side placed from the computed geometry; adjacency rule and
    band-to-band. Result pass / fail / inconclusive (spread > 10% luminance along a side, or a control < 12 px). A fully round side
    is judged at its apex only (spec v2.4.11 3.1)."""
    b1, b2, _ = ring_geometry(rs)
    box, rad = rs["box"], rs["radius"]
    w, h = box[2] - box[0], box[3] - box[1]
    outer = b2[1] if b2 else (b1[1] if b1 else 0)
    dist = {"A": None, "B1": (b1[0] + b1[1]) / 2 if b1 else None, "B2": (b2[0] + b2[1]) / 2 if b2 else None, "S": outer + 1}   # S: the first pixel outside the ring (one further can already be the next control)
    sides, out = {}, "pass"
    for side in SIDES:
        # a fully round side (pill or chip end) is sampled at its apex only; the 1 px tangent neighbours judge that sample's reliability
        apex = _side_pts(box, rad, side, 0)[1] < 1
        at = lambda d: (_side_pts(box, rad, side, d)[0] if not apex else
                        [(x + dx, y + dy) for (x, y) in _side_pts(box, rad, side, d, (.5,))[0]
                         for dx, dy in (((0, -1), (0, 0), (0, 1)) if side in ("left", "right") else ((-1, 0), (0, 0), (1, 0)))])
        # A = the component's edge colour that B1 meets: the middle of the border when it is >= 1 px (d = 0 is the outermost
        # inside row/column), else 1 px inside the edge (clear of the anti-aliased edge pixel)
        bw = rs.get("border", {}).get(side, 0)
        dist["A"] = 0.5 - bw / 2 if bw >= 1 else -1
        pts = {k: (at(d) if d is not None else None) for k, d in dist.items()}
        col = {k: ([_pix(img, p) for p in v] if v else None) for k, v in pts.items()}
        s = {"samples": {k: v for k, v in col.items()}, **({"apex_only": True} if apex else {})}
        if any(v is not None and None in v for v in col.values()):
            tall = side == "bottom" and _taller_than_view(box, outer, img.height)
            s.update(status="inconclusive" if tall else "fail", why="taller than the view" if tall else "ring not in view (sample point outside the viewport)")
        elif col["B1"] is None or col["B2"] is None:
            s.update(status="fail", why="a band is missing (B1 or B2 not drawn)")
        else:
            pairs = [{"B1/A": round(contrast(col["B1"][i], col["A"][i]), 2), "B2/S": round(contrast(col["B2"][i], col["S"][i]), 2),
                      "B1/B2": round(contrast(col["B1"][i], col["B2"][i]), 2)} for i in range(3)]
            s["pairs"] = pairs
            spread = {k: round(max(map(lum, v)) - min(map(lum, v)), 3) for k, v in col.items()}
            if any(v > SPREAD_MAX for v in spread.values()):
                s.update(status="inconclusive", why=f"luminance spread along the side {spread}")
            else:
                judged = pairs[1:2] if apex else pairs
                bad = [p for p in judged if not ((p["B1/A"] >= 3 or p["B2/S"] >= 3) and p["B1/B2"] >= 9)]
                s.update(status="fail" if bad else "pass", why=f"{len(bad)} of {len(judged)} points miss the adjacency or band-to-band rule" if bad else "")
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
        if side == "bottom" and outer and box[3] + outer > vp[3] and _taller_than_view(box, outer, vp[3] - vp[1]):
            sides[side] = {"status": "pass", "why": "taller than the view"}
            continue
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
                                     "3b": r["3b"]["status"], "why": (r["computed"]["fails"] + [f"{s}: {v['why']}" for s, v in r["pixels"]["sides"].items() if v["status"] != "pass"]
                                                                      + [f"3b {s}: {v['why']}" for s, v in r["3b"]["sides"].items() if v["status"] != "pass"])})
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


# ----------------------------------------------------------------------------------------------- part 2c: section 12 matrices, encoded once
# Everything the failure, probe, recovery and coverage code uses is read from these tables; nothing below repeats them.
TEL = "tel:+982188972211"

# Every start-up script in load order (section 12 effects table, rows S-01...S-12). file None = the inline boot script.
# `from`: the task that creates a file that does not exist yet; its tests are "not applicable (feature not built yet)" until it exists.
SCRIPTS = {
    "S-01": {"file": None, "name": "inline boot script (designStep4ThemeBoot)"},
    "S-02": {"file": "assets/js/ai/guide-knowledge.js", "lazy": True},   # not with the page: app.js loadGuide() on the first chat or question
    "S-03": {"file": "assets/js/ai/local-guide.js", "lazy": True},
    "S-04": {"file": "assets/js/site/actions.js"},
    "S-05": {"file": "assets/js/site/i18n.js", "from": "task 15"},
    "S-06": {"file": "assets/i18n/fa.js", "from": "task 15"},
    "S-07": {"file": "assets/i18n/en.js", "from": "task 16 (fixture dictionary) / 17", "english": True},
    "S-08": {"file": "assets/js/site/consent.js"},
    "S-09": {"file": "assets/js/site/app.js"},
    "S-10": {"file": "assets/js/site/motion.js", "motion": True},   # motion.js only acts when motion is allowed (boot adds `js`)
    "S-11": {"file": "assets/js/ai/provider-contract.js"},
    "S-12": {"file": "assets/js/ai/mock-provider.js"},
}
MODES = {"block": "block", "syntax": "syntax", "throw-early": "early", "throw-late": "late"}   # whole-file mode -> test-id suffix
# i18n.js P1 (the install assignment, I-13) and P2 (k = 1: its first start-up listener, popstate) are caught by i18n.js itself
I18N_REPORTS = {("S-05", "P1"): "i18n: init failed", ("S-05", "P2"): "i18n: popstate failed"}

# Staged injection points (section 12 P table). P0 = throw-early and P5 = throw-late (whole-file tests); P1-P4 are the partial tests.
P_POINTS = {"S-01": ("theme", "loader"), "S-02": ("P0", "P1", "P5"), "S-03": ("P0", "P1", "P5"), "S-04": ("P0", "P2", "P5"),
            "S-05": ("P0", "P1", "P2", "P5"), "S-06": ("P0", "P4", "P5"), "S-07": ("P0", "P4", "P5"), "S-08": ("P0", "P2", "P5"),
            "S-09": ("P0", "P2", "P3", "P5"), "S-10": ("P0", "P2", "P5"), "S-11": ("P0", "P1", "P5"), "S-12": ("P0", "P5")}
PARTIAL = ("P1", "P2", "P3", "P4")
P_AS_ROW = {"S-02", "S-03"}     # P table: the guide files' P1 is "as S-02": it asserts the S row's unavailable probes
P_HOOK = {("S-02", "P1"): ("global", "PoshtibanGuideKB"), ("S-03", "P1"): ("global", "PoshtibanGuide"), ("S-04", "P2"): ("listener", None),
          ("S-05", "P1"): ("global", "PoshtibanI18n"), ("S-05", "P2"): ("listener", None), ("S-06", "P4"): ("register", None),
          ("S-07", "P4"): ("register", None), ("S-08", "P2"): ("listener", None), ("S-09", "P2"): ("listener", None),
          ("S-09", "P3"): ("query", None), ("S-10", "P2"): ("ctor", "IntersectionObserver"), ("S-11", "P1"): ("global", "PoshtibanAI")}
# k for P2/P3 = max(1, floor(n/2)); n = the file's clean-run count of calls made by its code (attributed from the call stack) during
# start-up, up to window `load` (spec v2.4.11 section 12; counting stops when `load` is dispatched, so async callbacks that land
# after it don't make n vary: 8 of 8 clean runs gave the same counts). n = 0: the point is reported not applicable with the reason.
# Recorded as (k, n), Chromium 141, dev target, 2026-11-05 (task 2f). The partial group re-measures n and fails while one differs,
# until k is re-recorded.
# S-05 P2 recorded 2026-11-11 (task 15): i18n.js adds the popstate listener and one click listener per language button.
# S-09 P2/P3 re-recorded 2026-11-11 for the app.js drift of tasks 9 and 13 (were (19, 38) and (61, 123)); 3 of 3 clean runs agree.
# S-09 P2 n 42 -> 43 (task 16): app.js adds one pp:languagechange listener last in its DOMContentLoaded block, so k stays 21.
# S-08 P2 n 1 -> 2 (task 18): consent.js adds one pp:languagechange listener after its start-up listener, so k stays 1 and still
# hits the start-up listener (the banner is never started, as recorded).
P_K = {("S-04", "P2"): (2, 5), ("S-05", "P2"): (1, 3), ("S-08", "P2"): (1, 2), ("S-09", "P2"): (29, 59), ("S-09", "P3"): (103, 206)}
P_K_PENDING = {}

# The functional probes (section 13), in table order: id -> (widths, active from). None = active now.
# FP-DRAWER: each width's reachable opener (spec v2.4.11 section 13, D3): the menu link at 375, the ask-row button at 1280,
# #aiFloatingLauncherBtn at 1440 (display:none below 1420 px, site.css).
# FP-NAV-MENU (375) and FP-LOGIN (1280) are single-width in the spec; FP-THEME-SWITCH/KEEP need #themeToggleBtn, hidden below 640 px.
PROBES = {
    "FP-NAV-LINK": ((375, 1280), None), "FP-NAV-MENU": ((375,), None), "FP-HDR-STICKY": ((375, 1280), None),
    "FP-LOGIN": ((1280,), None), "FP-LINK": ((375, 1280), None), "FP-HERO": ((375, 1280), None),
    "FP-AI": ((375, 1280), None), "FP-DRAWER": ((375, 1280, 1440), None), "FP-TABS": ((375, 1280), None), "FP-REMOTE": ((375, 1280), None),
    "FP-WIN": ((375, 1280), None), "FP-FAQ": ((375, 1280), None), "FP-OFFICE": ((375, 1280), None), "FP-CALC": ((375, 1280), None),
    "FP-CONSENT-SHOW": ((375, 1280), None), "FP-CONSENT-ACT": ((375, 1280), None), "FP-THEME-SWITCH": ((1280,), None),
    "FP-THEME-KEEP": ((1280,), None), "FP-LANG-BTN": ((375, 1280), None), "FP-LANG-URL": ((375, 1280), None),   # active from task 16 (fixture dictionary)
    "FP-FORM": ((375, 1280), None),   # active from task 18 (section 5.8 messages)
}
FP_STORAGE = {"FP-CONSENT-SHOW": "none", "FP-CONSENT-ACT": "none", "FP-THEME-KEEP": "prefs"}   # default: consent record, prefs off

# Step 10 record: the binding of each probe's first-step control (data-on* = dispatched by actions.js; addEventListener = bound by
# the named file). The probes group re-reads it from the page and fails on a difference. "-" = no script control (CSS or markup).
BINDING = {"FP-NAV-LINK": "- (native anchor)", "FP-NAV-MENU": "data-on* (#mobileMenuBtn toggleMobileMenu)", "FP-HDR-STICKY": "- (CSS)",
           # FP-LOGIN: mixed. app.js initLoginMenu binds mouseenter (opens), focusout, outside click and Esc with addEventListener; the click
           # itself is data-onclick. A pointer click works without actions.js (the hover opens it); Enter/Space on the button doesn't.
           "FP-LOGIN": "data-on* click/Enter (#loginBtn toggleLoginMenu) + addEventListener hover, focusout, Esc (app.js initLoginMenu)", "FP-LINK": "- (markup)", "FP-AI": "data-on* (#aiAnalyzeBtn runAiTextDiagnosis)",
           "FP-DRAWER": "data-on* (#aiFloatingLauncherBtn toggleAiDrawer)", "FP-TABS": "addEventListener (app.js initTabs)",
           "FP-REMOTE": "data-on* (#remoteRequestHeaderCta openRemoteModal)", "FP-FORM": "data-on* (#remoteRequestHeaderCta openRemoteModal)",
           # FP-HERO: #heroAskForm is data-onsubmit (task 5); recorded in task 18 (S-04 "guide unreachable: its buttons use data-on*")
           "FP-HERO": "data-on* (#heroAskForm submitHeroAsk)", "FP-WIN": "data-on* (openBookingModal; the legal window: hashchange in app.js)",
           "FP-FAQ": "data-on* (faqFilter)", "FP-OFFICE": "addEventListener (app.js initTabs on #officeTabs)",
           "FP-CALC": "data-on* (#creditCalcInput data-oninput updateCreditCalc)", "FP-CONSENT-SHOW": "- (consent.js start)",
           "FP-CONSENT-ACT": "data-on* (#consentAccept consentChoose)", "FP-THEME-SWITCH": "data-on* (#themeToggleBtn cycleThemeMode)",
           "FP-THEME-KEEP": "data-on* (#themeToggleBtn cycleThemeMode)"}
BINDING_SEL = {"FP-NAV-MENU": "#mobileMenuBtn", "FP-LOGIN": "#loginBtn", "FP-AI": "#aiAnalyzeBtn", "FP-DRAWER": "#aiFloatingLauncherBtn",
               "FP-TABS": "#helpTab-hard", "FP-REMOTE": "#remoteRequestHeaderCta", "FP-FORM": "#remoteRequestHeaderCta", "FP-HERO": "#heroAskForm", "FP-WIN": '[data-onclick*="openBookingModal"]',
               "FP-FAQ": '#faqFilters [data-cat="remote"]', "FP-OFFICE": "#officeTab-visit", "FP-CALC": "#creditCalcInput",
               "FP-CONSENT-ACT": "#consentAccept", "FP-THEME-SWITCH": "#themeToggleBtn", "FP-THEME-KEEP": "#themeToggleBtn"}
# Recorded spec deviations: a probe that passes only under a deviation reports its own status, never a plain pass.
# D8 (the browser's own validation instead of inline errors) ended in task 18: the remote form has inline errors (spec 9).
PROBE_DEVIATION = {}
DATA_ON = tuple(p for p, b in BINDING.items() if b.startswith("data-on*"))
# Decision 9 (b): probes that interact with the 3 hidden .rise blocks, with the control inside one (HTML lines 681, 888, 953).
MOTION_B = {"FP-AI": "#aiAnalyzeBtn", "FP-CALC": "#benchBtnHdd"}

# FP-CALC expected outputs, recorded in task 2 on the clean site (section 13 "expected values recorded in task 2").
CALC_INPUTS = ("0", "abc", "120", "۱۲۰")
CALC_BASELINE = {"credit 0": "عددی بین ۳۰ و ۳٬۰۰۰ بنویس", "credit abc": "عددی بین ۳۰ و ۳٬۰۰۰ بنویس", "credit 120": "۸۴۰٬۰۰۰ تومان",
                 "credit ۱۲۰": "۸۴۰٬۰۰۰ تومان", "bench Hdd": "۱۵۰ تا ۱۹۰ MB/s | مبنای مقایسه", "bench Sata": "تا ۵۶۰ MB/s | حدود ۳ تا ۴ برابر هارد",
                 "bench Nvme": "تا ۷,۴۵۰ MB/s | حدود ۴۰ تا ۵۰ برابر هارد", "bench Gen5": "۱۴,۷۰۰ تا ۱۴,۹۰۰ MB/s | حدود ۸۰ تا ۱۰۰ برابر هارد",
                 "bottleneck score": "۳۰٪"}   # recorded 2026-11-04, 375 and 1280 identical; bench rows replaced by the phase 5 data (owner approved 2026-11-30)

# Owner decision 8, answered (a) on 2026-11-05 (section 12 "(a) Isolate in W2"): task 20 guards the guide's start-up in app.js. With
# either guide file blocked or throwing, everything except the guide answer works; FP-HERO, FP-AI and FP-DRAWER show the phone and
# remote-support fallback. Allowed: the failed request (or the test throw), plus, for guide-knowledge.js, the one GUIDE_KNOWLEDGE_MISSING
# page error from local-guide.js; any error from app.js fails. Built in task 20 (guideReady() in app.js): these tests are active; the
# (b) tests were never built. "Unavailable" for these probes means: no guide answer (worked False); the fallback itself is asserted in Q-07.
GUIDE_A_FALLBACK = {p: "shows the phone and remote-support fallback instead of a guide answer (decision 8 (a))" for p in ("FP-HERO", "FP-AI", "FP-DRAWER")}
GUIDE_EXTRA = [("pageerror", "GUIDE_KNOWLEDGE_MISSING", "assets/js/ai/local-guide.js"),
               ("onerror", "Uncaught Error: GUIDE_KNOWLEDGE_MISSING", "assets/js/ai/local-guide.js")]
# Owner decision 9 option (b): motion.js leaves these blocks at opacity 0 (count re-checked by the S-10 tests).
RISE_COUNT = (4, 0)     # (.rise, .rise-stagger): the AI text card and the three tools

# Script acceptance matrix (section 12), decision 8 under option (a), decision 9 under option (a) (owner, 2026-11-11; task 16). must: "all" = every active probe not listed as unavailable.
# unavailable: probe -> the documented degradation. extra: items allowed beyond the mode's own event (modes block/syntax/throw-early
# and the P1-P4 points; throw-late allows none). App: the S-09 "must pass" list is explicit; everything else is asserted unavailable.
_APP_MUST = ("FP-NAV-LINK", "FP-HDR-STICKY", "FP-LINK", "FP-LANG-BTN", "FP-LANG-URL", "FP-CONSENT-SHOW", "FP-CONSENT-ACT")
ACCEPT = {
    "S-01-theme": {"unavailable": {"FP-THEME-KEEP": "the saved theme isn't applied for this load; auto is shown"}, "extra": []},
    "S-01-loader": {"unavailable": {"FP-LANG-URL": "?lang=en shows Persian at start"}, "extra": []},
    "S-02": {"unavailable": GUIDE_A_FALLBACK, "extra": GUIDE_EXTRA},
    "S-03": {"unavailable": GUIDE_A_FALLBACK, "extra": []},
    "S-04": {"unavailable": {p: "its control is bound with data-on* (actions.js)" for p in DATA_ON if p != "FP-CONSENT-SHOW"}, "extra": []},
    "S-05": {"unavailable": {"FP-LANG-BTN": "language buttons disabled"}, "extra": []},
    "S-06": {"unavailable": {}, "extra": []},
    "S-07": {"unavailable": {"FP-LANG-URL": "English for this attempt"}, "extra": []},
    "S-08": {"unavailable": {"FP-CONSENT-SHOW": "no banner", "FP-CONSENT-ACT": "no banner", "FP-THEME-KEEP": "nothing stored"}, "extra": []},
    # FP-NAV-MENU's handler toggleMobileMenu is in app.js (task 2 record), so it is asserted unavailable with the rest
    "S-09": {"unavailable": {p: "its handler or start-up is in app.js" for p in PROBES if p not in _APP_MUST}, "extra": []},
    "S-10": {"unavailable": {}, "extra": []},     # decision 9 (a), 2026-11-11: content shown without animation
    "S-11": {"unavailable": {}, "extra": [("pageerror", "AI_CONTRACT_MODULE_MISSING", "assets/js/ai/mock-provider.js"),
                                          ("onerror", "Uncaught Error: AI_CONTRACT_MODULE_MISSING", "assets/js/ai/mock-provider.js")]},
    "S-12": {"unavailable": {}, "extra": []},
}
# P tests whose P-table row says "may degrade" for a probe: pass, or the degradation (reported as unavailable as specified), never an
# unexpected health item. actions.js P2 (k = 2): only the `click` listener is attached, so data-onsubmit / data-oninput controls stop.
# FP-HERO added in task 18: #heroAskForm is data-onsubmit too (task 5), so at this point its submit is the browser's own (P table:
# "data-on* controls of the event types not attached" may degrade); before, the probe crashed on the reloaded page instead.
MAY_DEGRADE = {"S-04-P2": {"FP-REMOTE": "data-onsubmit not attached (P2)", "FP-FORM": "data-onsubmit not attached (P2)", "FP-DRAWER": "data-onsubmit not attached (P2)",
                           "FP-HERO": "data-onsubmit not attached (P2)",
                           "FP-CALC": "data-oninput not attached (P2)"},
               # consent.js P2 (k = n = 1): its only start-up listener is the failing call, so the banner is never started ("banner
               # buttons not yet bound; storage")
               "S-08-P2": {"FP-CONSENT-SHOW": "consent.js start-up listener not attached (P2)", "FP-CONSENT-ACT": "banner not started (P2)",
                           "FP-THEME-KEEP": "storage (P2)"},
               # app.js P2 (k = 19) and P3 (k = 61): the features not yet started at the point, recorded 2026-11-05 (task 2f)
               "S-09-P2": {p: "not yet started at app.js P2 (recorded in task 2f)" for p in ("FP-DRAWER", "FP-WIN", "FP-OFFICE", "FP-THEME-KEEP")},
               "S-09-P3": {p: "not yet started at app.js P3 (recorded in task 2f)" for p in ("FP-DRAWER", "FP-TABS", "FP-WIN", "FP-OFFICE", "FP-THEME-KEEP")},
               # guide-knowledge.js P1 (task 20, decision 8 (a)): its injected error is thrown at a random point of the page load; when it falls
               # inside the English attempt's execution window the loader fails the attempt as "execution-error-ambiguous" (spec 5.7), so
               # ?lang=en may give Persian with the retry notice. Seen at 375 or at 1280 in different runs (race, not the guide guard).
               "S-02-P1": {"FP-LANG-URL": "?lang=en may fail as execution-error-ambiguous when the injected P1 error lands in the attempt's execution window"},
               "S-05-P1": {"FP-LANG-BTN": "engine not installed (P1, as I-13): the stub stays and the buttons stay disabled"},
               }
# Decision 9 (a), task 16: with motion.js not running, its counter formatting (alFmt: ٫ and ٬) doesn't either, so the storage benchmark
# shows app.js's own strings (e.g. «۱۸.۵ ثانیه», app.js setStorageBenchmark; section 12 S-10 "counters stop"). FP-CALC stays required;
# only the benchmark keys leave its baseline diff (they are recorded), the credit calculator and the bottleneck score are still checked.
CALC_SKIP_BENCH = ("S-10-block", "S-10-syntax", "S-10-early")
# Evidence rule 5, global objects: what each file publishes, and the type it has when published. A failing row (block, syntax,
# throw-early, its P1-P4 point) leaves its own globals unpublished; throw-late / P5 leave everything published. A P1 hook keeps the
# hooked global unpublished. Guide files: local-guide.js can't publish without guide-knowledge.js.
GLOBALS = {"PoshtibanGuideKB": "object", "PoshtibanGuide": "object", "PoshtibanAI": "object", "consentChoose": "function", "openRemoteModal": "function"}
GLOBAL_OF = {"S-02": ("PoshtibanGuideKB", "PoshtibanGuide"), "S-03": ("PoshtibanGuide",), "S-08": ("consentChoose",),
             "S-09": ("openRemoteModal",), "S-11": ("PoshtibanAI",)}


def expected_globals(sid, kind, point):
    gone = () if point in ("throw-late", "P5") or kind == "boot" else GLOBAL_OF.get(sid, ())
    if kind == "partial" and P_HOOK.get((sid, point), ("",))[0] != "global":
        gone = ()      # P2/P3 hooks don't stop the file from publishing what it published before the point (none of these rows publish)
    # the guide is published only once something has asked for it (evidence() asks in the guide files' own rows)
    unasked = () if SCRIPTS[sid].get("lazy") else GLOBAL_OF["S-02"]
    return {g: ("undefined" if g in gone or g in unasked else t) for g, t in GLOBALS.items()}


# Post-failure interaction sequences (section 12 Q table): id -> (failure test it follows, needs).
Q_SEQ = {"Q-01": ("S-05-block", "S-05"), "Q-02": ("S-06-block", "S-06"), "Q-03": ("S-07-block", "S-07"), "Q-04": ("S-08-block", "S-08"),
         "Q-05": ("S-04-block", "S-04"), "Q-06": ("S-09-block", "S-09"), "Q-07": ("S-02-block, S-03-block", "S-02"),
         "Q-08": ("S-10-block", "S-10"), "Q-09": ("S-01-loader", "S-01-loader"), "Q-10": ("S-11-block, S-12-block", "S-11")}

# Other test families (section 12 coverage table: "rows of their tables"). The row IDs as the spec tables list them; I, L, R, U and
# N are built in tasks 15-16, EN in tasks 16-18, W is the feature coverage matrix. F and V are the 2b tables above.
FAMILY_ROWS = {
    "I": [f"I-{i:02d}" for i in range(1, 22)], "L": [f"L-{i:02d}" for i in range(1, 46)], "R": [f"R-{i:02d}" for i in range(1, 11)],
    "U": [f"U-{i:02d}" for i in range(1, 27)], "N": [f"N-{i:02d}" for i in range(1, 10)], "FC": ["FC-01", "FC-02"],
}
# W rows with their probe (feature coverage matrix, section 13). W-06's status is the task 2 record (step 10).
W_ROWS = {"W-01": "FP-LOGIN", "W-02": "FP-WIN", "W-03": "FP-REMOTE, FP-FORM", "W-04": "FP-WIN", "W-05": "FP-WIN", "W-06": "FP-WIN",
          "W-07": "-", "W-08": "FP-AI", "W-09": "AI-V1", "W-10": "FP-WIN", "W-11": "FP-DRAWER", "W-12": "FP-TABS", "W-13": "FP-TABS, FP-CALC",
          "W-14": "FP-CALC", "W-15": "FP-FAQ", "W-16": "FP-CONSENT-SHOW, FP-CONSENT-ACT", "W-17": "FP-THEME-SWITCH, FP-THEME-KEEP",
          "W-18": "FP-HDR-STICKY, FP-NAV-MENU", "W-19": "FP-OFFICE, FP-LINK", "W-20": "FP-WIN", "W-21": "FP-HERO", "W-22": "-", "W-23": "FP-LINK"}
# English workflow probes: id -> (light widths, also dark at 375, executions per run).
EN_ROWS = {"EN-01": ((375, 1280), False, 1), "EN-02": ((375, 1280), True, 1), "EN-03": ((375, 1280), False, 1),
           "EN-04": ((375, 1280), False, 1), "EN-05": ((375, 1280), True, 2), "EN-06": ((375, 1280), True, 1),
           "EN-07": ((375, 1280), False, 1), "EN-08": ((375, 1280), False, 1)}
# The specification's coverage table (section 12), the reference the generated counts are compared with.
SPEC_COVERAGE = {"script_rows": 12, "whole_file_tests": 44, "boot_tests": 2, "partial_tests": 12, "failure_tests": 58, "q_sequences": 10,
                 "sub_probes": 21, "sub_probe_results": 1218, "en_runs": 19, "en_executions": 22,
                 "families": {"I": 21, "L": 45, "R": 10, "U": 26, "N": 9, "F": 10, "FC": 2, "W": 23, "EN": 8, "V": 14}, "v_runs": 25}


def failure_tests():
    """The generated failure-test list: (test id, script id, kind, mode or point). 44 whole-file + 2 boot + 12 partial."""
    out = []
    for sid, row in SCRIPTS.items():
        if row["file"] is None:
            out += [(f"{sid}-{p}", sid, "boot", p) for p in P_POINTS[sid]]
            continue
        out += [(f"{sid}-{suffix}", sid, "mode", mode) for mode, suffix in MODES.items()]
        out += [(f"{sid}-{p}", sid, "partial", p) for p in P_POINTS[sid] if p in PARTIAL]
    return out


def coverage():
    """Section 12 coverage table, derived from the tables above; a difference from SPEC_COVERAGE is a specification defect."""
    ft = failure_tests()
    kinds = {k: sum(1 for t in ft if t[2] == k) for k in ("mode", "boot", "partial")}
    en_runs = [(e, w, "light") for e, (ws, dark, _) in EN_ROWS.items() for w in ws] + [(e, 375, "dark") for e, (_, dark, _) in EN_ROWS.items() if dark]
    v_base = sorted({re.match(r"V-\d+", v).group(0) for v in V_RUNS})
    got = {"script_rows": len(SCRIPTS), "whole_file_tests": kinds["mode"], "boot_tests": kinds["boot"], "partial_tests": kinds["partial"],
           "failure_tests": len(ft), "q_sequences": len(Q_SEQ), "sub_probes": len(PROBES), "sub_probe_results": len(ft) * len(PROBES),
           "en_runs": len(en_runs), "en_executions": sum(EN_ROWS[e][2] for e, _, _ in en_runs),
           "families": {**{k: len(v) for k, v in FAMILY_ROWS.items() if k != "FC"}, "F": len([f for f in F_EXPECTED if re.fullmatch(r"F-\d+", f)]), "FC": len(FAMILY_ROWS["FC"]),
                        "W": len(W_ROWS), "EN": len(EN_ROWS), "V": len(v_base)}, "v_runs": len(V_RUNS)}
    got["families"] = {k: got["families"][k] for k in SPEC_COVERAGE["families"]}
    methods = {"script_rows": "len(SCRIPTS): the inline boot script + 11 files",
               "whole_file_tests": "files with a path (11) x len(MODES) (4), generated by failure_tests()",
               "boot_tests": "P_POINTS['S-01'] (S-01-theme, S-01-loader)", "partial_tests": "P_POINTS entries in P1-P4",
               "failure_tests": "len(failure_tests())", "q_sequences": "len(Q_SEQ)", "sub_probes": "len(PROBES)",
               "sub_probe_results": "failure tests x sub-probes", "en_runs": "EN_ROWS light widths + dark-at-375 rows",
               "en_executions": "sum of executions per run (EN-05: 2)", "families": "rows of FAMILY_ROWS, F_EXPECTED, W_ROWS, EN_ROWS, V_RUNS base ids",
               "v_runs": "len(V_RUNS)"}
    defects = []
    for k, ref in SPEC_COVERAGE.items():
        if k == "families":
            defects += [f"family {f}: generated {got['families'].get(f)} vs spec {n}" for f, n in ref.items() if got["families"].get(f) != n]
        elif got[k] != ref:
            defects.append(f"{k}: generated {got[k]} vs spec {ref}")
    spec_ids = spec_table_ids()
    if spec_ids is not None:     # the encoded family rows against the spec's own table rows, when the (git-ignored) spec is present
        enc = {**FAMILY_ROWS, "W": list(W_ROWS), "EN": list(EN_ROWS), "F": [f for f in F_EXPECTED if re.fullmatch(r"F-\d+", f)],
               "V": list(V_RUNS), "Q": list(Q_SEQ)}
        for fam, ids in enc.items():
            if fam in spec_ids and sorted(ids) != spec_ids[fam]:
                defects.append(f"family {fam}: encoded rows differ from the spec table rows ({len(ids)} vs {len(spec_ids[fam])})")
    return {"generated": got, "spec": SPEC_COVERAGE, "method": methods, "match": not defects, "specification_defects": defects,
            "failure_tests": [t[0] for t in ft], "sub_probes": list(PROBES), "q": list(Q_SEQ),
            "spec_rows_checked": spec_ids is not None}


SPEC = ROOT / "docs/superpowers/specs/2026-11-01-w2-website-redesign-design.md"


def spec_table_ids():
    if not SPEC.exists():
        return None
    txt = SPEC.read_text(encoding="utf-8")
    out = {}
    for fam in ("I", "L", "R", "U", "N", "W", "EN", "F", "V", "Q"):
        out[fam] = sorted(set(re.findall(rf"^\| \*{{0,2}}({fam}-\d+[a-z]?)\b", txt, re.M)))
    return out


# ----------------------------------------------------------------------------------------------- injection (spec 12)
class Inj:
    """One failure injection: the server entry (evidence rule 1), the addInitScript hooks (rule 2), and the expected items."""
    def __init__(self, test, sid, kind, point):
        self.test, self.sid, self.kind, self.point = test, sid, kind, point
        self.file = SCRIPTS[sid]["file"]
        self.motion = bool(SCRIPTS[sid].get("motion"))
        self.init, self.server = [], None
        self.label = MODES.get(point, point)    # the message suffix: early / late / P1...
        if kind == "mode":
            body = (ROOT / self.file).read_bytes()
            marker = f"window.__w2Injected={{test:{json.dumps(test)},file:{json.dumps(self.file)},point:{json.dumps(self.label)},n:1,t:performance.now()}};"
            throw = f"throw new Error({json.dumps(f'w2-inject:{test}:{self.label}')});"
            new = {"block": None, "syntax": b"{", "throw-early": (marker + throw).encode(), "throw-late": body + b"\n;" + (marker + throw).encode()}[point]
            self.server = (0, b"", "application/javascript", test) if new is None else (200, new, "application/javascript; charset=utf-8", test)
        elif kind == "partial":    # the original file, served through the injection route so rule 1 holds; the hook does the rest
            self.server = (200, (ROOT / self.file).read_bytes(), "application/javascript; charset=utf-8", test)
            how, name = P_HOOK[(sid, point)]
            k = P_K.get((sid, point), (1, None))[0]
            self.init.append(P_HOOK_JS % (json.dumps(test), json.dumps(self.file), json.dumps(point), k, json.dumps(how), json.dumps(name)))
        elif point == "theme":
            self.init.append(BOOT_THEME_JS)
        elif point == "loader":
            self.init.append(BOOT_LOADER_JS)
        self.extra = [] if point in ("throw-late", "P5") else list(ACCEPT.get(test, ACCEPT.get(sid, {"extra": []}))["extra"])

    def own(self, origin):
        """The mode's own event(s): one failure, seen in each health category it reaches (category, exact, source)."""
        url, f = f"{origin}/{self.file}" if self.file else "", self.file
        if self.point == "block":
            out = [("requestfailed", url, f), ("console_error", "Failed to load resource: net::ERR_EMPTY_RESPONSE", f),
                   ("missing_asset", f"{url} -> request failed", f)]
            return out[:2] if SCRIPTS[self.sid].get("lazy") else out     # loadGuide() removes a script element that failed, so the page lists no missing asset
        if self.point == "syntax":
            return [("pageerror", "Unexpected end of input", f), ("onerror", "Uncaught SyntaxError: Unexpected end of input", f)]
        if self.kind == "boot" or (self.sid, self.point) == ("S-10", "P2"):
            return []     # the boot phases and motion.js P2 catch the error themselves (evidence rule 3: documented recovery)
        if (self.sid, self.point) in I18N_REPORTS:     # i18n.js catches it and reports once (evidence rule 3: the documented report)
            return [("console_error", I18N_REPORTS[(self.sid, self.point)], self.file)]
        m = f"w2-inject:{self.test}:{self.label}"
        return [("pageerror", m, f), ("onerror", f"Uncaught Error: {m}", f)]

    def register(self, origin):
        for cat, exact, src in self.own(origin):
            Health.expect(self.test, cat, exact, src, f"{self.test}: the injected failure itself (section 12 {self.point})")
        for cat, exact, src in self.extra:
            Health.expect(self.test, cat, exact, src, f"{self.test}: named individually by the section 12 acceptance matrix")

    def arm(self, site):
        if self.server:
            site.inject["/" + self.file] = self.server

    def disarm(self, site):
        site.inject.clear()


# P1: a setter on the global the file assigns records the call, removes itself (so the global stays undefined, as when the file
# fails) and throws. P2: the k-th addEventListener call made by the file's code (attributed from the call stack: the first script URL
# on it) during start-up, until window `load` is dispatched; P3: the same for querySelector/getElementById. motion.js P2:
# its first IntersectionObserver construction throws.
W2_AT_JS = r"""const __w2at = () => { const m = String(new Error().stack).match(/(https?:\/\/[^\s)]+?):\d+:\d+/); return m ? new URL(m[1]).pathname.slice(1) : null; };
  let __w2loaded = false; window.addEventListener('load', () => { __w2loaded = true; }, {capture: true, once: true});"""
P_HOOK_JS = r"""(() => { const T = %s, F = %s, P = %s, K = %d, HOW = %s, NAME = %s;
  """ + W2_AT_JS + r"""
  const mine = () => !__w2loaded && __w2at() === F;
  const fire = n => { window.__w2Injected = {test: T, file: F, point: P, n, t: performance.now()}; throw new Error('w2-inject:' + T + ':' + P); };
  // the file's own assignment fires; an earlier writer (the boot stub for PoshtibanI18n) goes through and stays published
  if (HOW === 'global') { let val; Object.defineProperty(window, NAME, {configurable: true, get() { return val; },
    set(v) { if (__w2at() !== F) { val = v; return; } delete window[NAME]; if (val !== undefined) window[NAME] = val; fire(1); }}); }
  if (HOW === 'listener') { const A = EventTarget.prototype.addEventListener; let n = 0;
    EventTarget.prototype.addEventListener = function (...a) { if (mine() && ++n === K) fire(n); return A.apply(this, a); }; }
  if (HOW === 'query') { let n = 0; for (const [o, m] of [[Document.prototype, 'querySelector'], [Document.prototype, 'getElementById'], [Element.prototype, 'querySelector']]) {
    const f = o[m]; o[m] = function (...a) { if (mine() && ++n === K) fire(n); return f.apply(this, a); }; } }
  // P4 (fa.js, en.js): PoshtibanI18n.register is wrapped on every object assigned to the global (the boot stub, then the engine);
  // the first call from the file (document.currentScript, else the call stack) is recorded (the real register runs), then the hook
  // throws once; a later retry (network restored) registers normally
  if (HOW === 'register') { let val; const src = () => { const s = document.currentScript; return s && s.src ? new URL(s.src).pathname.slice(1) : __w2at(); };
    const wrap = o => { if (!o || typeof o.register !== 'function' || o.__w2p4) return o; const r = o.register;
      o.register = function (...a) { const out = r.apply(this, a); if (!window.__w2Injected && src() === F) fire(1); return out; }; o.__w2p4 = true; return o; };
    Object.defineProperty(window, 'PoshtibanI18n', {configurable: true, enumerable: true, get() { return val; }, set(v) { val = wrap(v); }}); }
  if (HOW === 'ctor') { const C = window[NAME]; let n = 0;
    window[NAME] = function (...a) { if (mine() && ++n === 1) fire(n); return new C(...a); }; window[NAME].prototype = C.prototype; }
})();"""
# S-01-theme: localStorage.getItem throws for every key while the boot script runs; restored once it has run.
BOOT_THEME_JS = r"""(() => { const g = Storage.prototype.getItem; let n = 0;
  Storage.prototype.getItem = function (k) { const s = document.currentScript;
    if (s && s.id === 'designStep4ThemeBoot') { window.__w2Injected = {test: 'S-01-theme', file: 'inline boot script', point: 'theme', n: ++n, t: performance.now()};
      throw new Error('w2-inject:S-01-theme:theme'); }
    return g.call(this, k); };
  document.addEventListener('readystatechange', () => { Storage.prototype.getItem = g; }, {once: true}); })();"""
# S-01-loader: document.createElement('script') throws while the boot script runs (its loader phase); restored once it has run.
BOOT_LOADER_JS = r"""(() => { const c = Document.prototype.createElement; let n = 0;
  Document.prototype.createElement = function (t, ...a) { const s = document.currentScript;
    if (s && s.id === 'designStep4ThemeBoot' && String(t).toLowerCase() === 'script') {
      window.__w2Injected = {test: 'S-01-loader', file: 'inline boot script', point: 'loader', n: ++n, t: performance.now()};
      throw new Error('w2-inject:S-01-loader:loader'); }
    return c.call(this, t, ...a); };
  document.addEventListener('readystatechange', () => { Document.prototype.createElement = c; }, {once: true}); })();"""
# Clean-run counts for P2/P3 (step 10: k values), attributed exactly as the P hook attributes them.
COUNT_JS = r"""(() => { const C = window.__w2count = {listener: {}, query: {}};
  """ + W2_AT_JS + r"""
  const key = () => __w2loaded ? null : __w2at();
  const A = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (...a) { const k = key(); if (k) C.listener[k] = (C.listener[k] || 0) + 1; return A.apply(this, a); };
  for (const [o, m] of [[Document.prototype, 'querySelector'], [Document.prototype, 'getElementById'], [Element.prototype, 'querySelector']]) {
    const f = o[m]; o[m] = function (...a) { const k = key(); if (k) C.query[k] = (C.query[k] || 0) + 1; return f.apply(this, a); }; }
})();"""


def applicability(test, sid, kind, point):
    """None when the test can run; otherwise (outcome, reason)."""
    row = SCRIPTS[sid]
    if row["file"] and not (ROOT / row["file"]).exists():
        return "not applicable", f"feature not built yet: {row['file']} doesn't exist (active from {row.get('from')})"
    if kind == "partial" and P_K.get((sid, point), (1, 1))[1] == 0:
        what = "addEventListener" if point == "P2" else "querySelector/getElementById"
        return "not applicable", f"n = 0: the clean run makes no {what} call from {row['file']}'s code during start-up, so there is no call to fail"
    return None


# ----------------------------------------------------------------------------------------------- functional probes (spec 13)
FP_JS = r"""() => { window.__w2fp = {
  vis(e) { if (typeof e === 'string') e = document.querySelector(e); if (!e) return false; const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[hidden]'); },
  inView(id) { const e = document.getElementById(id); if (!e) return false; const r = e.getBoundingClientRect(); return r.top < innerHeight - 10 && r.bottom > 10; },
  shown(id) { const e = document.getElementById(id); return !!e && !e.classList.contains('hidden') && this.vis(e); },
  focusId() { const a = document.activeElement; return a && a !== document.body ? (a.id || a.tagName) : null; },
  tel() { return [...document.querySelectorAll('a[href="tel:+982188972211"]')].some(a => this.vis(a)); },
}; return true; }"""
SEED = {"dismissed": "{v:%s, region:'other', prefs:false, at:'2026-11-07T00:00:00Z'}", "prefs": "{v:%s, region:'other', prefs:true, at:'2026-11-07T00:00:00Z'}"}


def raf2(page):
    page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")


def poll(page, js, ms=2500):
    # the predicate never throws in the page: after a navigation (a degraded native form submit) __w2fp is gone, and a throwing
    # predicate would show up as a page error that the site didn't cause
    try:
        page.wait_for_function(f"() => {{ try {{ return ({js})(); }} catch (_) {{ return false; }} }}", timeout=ms); return True
    except Exception:
        return False


def fp_page(ctx, w, test, inj=None, storage="dismissed", seed_extra="", before_goto=None, query=""):
    """A fresh probe page: Persian, light, width w, API answered by fixed data. The storage seed is written once per context.
    A failure test on en.js (S-07) visits in English (section 12: "en.js (English visit)")."""
    english = bool(inj and SCRIPTS[inj.sid].get("english"))
    if english and not query:
        query = "?lang=en"
    c, page, health = ctx.page(w, VIEWPORT_H.get(w, 900), test_id=test, consent_dismissed=False, **({"lang": "en"} if english else {}))
    page.__tid = test
    page.set_default_timeout(2500)
    seed = "" if storage == "none" else f"localStorage.setItem('poshtiban_consent', JSON.stringify({SEED[storage] % json.dumps(consent_version())}));"
    page.add_init_script("try{if(!sessionStorage.getItem('__w2seed')){sessionStorage.setItem('__w2seed','1');" + seed + seed_extra + "}}catch(_){}")
    for js in (inj.init if inj else []):
        page.add_init_script(js)
    if inj and inj.motion:
        page.emulate_media(reduced_motion="no-preference")
    c.route(f"{ctx.site.origin}/api/requests", lambda r: r.fulfill(status=201, json={"code": "PC-ABC123"}) if r.request.method == "POST" else r.fallback())
    route_fixture(c, ctx.site)      # task 16: the test-only English dictionary (kept after task 17 as the probes' test double)
    page.add_init_script(LANG_KEYED)
    if before_goto: before_goto(page)
    try:
        page.goto(ctx.site.url(query), wait_until="load")
        settle(page); page.evaluate(FP_JS)
    except Exception:
        c.close(); raise
    return c, page, health


def fp_reload(page):
    page.reload(wait_until="load"); settle(page); page.evaluate(FP_JS)


def _ev(page, js, *a):
    return page.evaluate(js, *a)


def fp_nav_link(page, w):
    href = _ev(page, """() => { const a = [...document.querySelectorAll('#mainHeader a[href^="#"]')].filter(e => __w2fp.vis(e)
        && e.getAttribute('href').length > 1 && document.getElementById(e.getAttribute('href').slice(1)));
      return a.length ? a[a.length - 1].getAttribute('href') : null; }""")
    if not href:
        return False, False, "no visible header link to a section"
    _ev(page, "() => scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'})")
    page.locator(f'#mainHeader a[href="{href}"]:visible').first.click()
    ok = poll(page, f"() => location.hash === {json.dumps(href)} && __w2fp.inView({json.dumps(href[1:])})")
    return ok, ok, f"{href}: hash {_ev(page, 'location.hash')!r}, section in view {ok}"


def fp_nav_menu(page, w):
    page.click("#mobileMenuBtn")
    if not poll(page, "() => __w2fp.shown('mobileDrawer') && document.getElementById('mobileMenuBtn').getAttribute('aria-expanded') === 'true'", 1500):
        return False, False, "#mobileMenuBtn click: #mobileDrawer stayed closed"
    page.click("#mobileMenuBtn")
    closed = poll(page, "() => document.getElementById('mobileDrawer').classList.contains('hidden')", 1500)
    f = _ev(page, "__w2fp.focusId()")
    return True, closed and f == "mobileMenuBtn", f"opened; closed by the button {closed}; focus {f}"


def fp_hdr_sticky(page, w):
    top = lambda: _ev(page, "() => { const r = document.getElementById('mainHeader').getBoundingClientRect(); return [Math.round(r.top), __w2fp.vis('#mainHeader')]; }")
    _ev(page, "() => scrollTo({top: 1600, behavior: 'instant'})"); raf2(page); a = top()
    _ev(page, "() => scrollTo({top: 0, behavior: 'instant'})"); raf2(page); b = top()
    ok = abs(a[0]) <= 1 and a[1] and abs(b[0]) <= 1 and b[1]
    return ok, ok, f"header top at scrollY 1600: {a}; at 0: {b}"


def fp_login(page, w):
    """The click/Enter path on its own (hover also opens the menu): 1. Tab to #loginBtn, Enter opens, Esc closes with focus back;
    2. the pointer rests on the button (hover opens it), Esc closes it, then a click at the same spot (no new mouseenter) opens it."""
    is_open = "() => document.getElementById('loginBtn').getAttribute('aria-expanded') === 'true' && __w2fp.vis('#loginMenu')"
    is_closed = "() => document.getElementById('loginBtn').getAttribute('aria-expanded') === 'false' && !__w2fp.vis('#loginMenu')"
    for _ in range(60):
        page.keyboard.press("Tab")
        if _ev(page, "document.activeElement && document.activeElement.id") == "loginBtn":
            break
    else:
        return False, False, "Tab never reached #loginBtn in 60 stops"
    page.keyboard.press("Enter")
    if not poll(page, is_open, 1500):
        return False, False, "Enter on #loginBtn: #loginMenu stayed closed"
    page.keyboard.press("Escape")
    closed = poll(page, is_closed, 1500); f = _ev(page, "__w2fp.focusId()")
    b = page.locator("#loginBtn").bounding_box(); x, y = b["x"] + b["width"] / 2, b["y"] + b["height"] / 2
    page.mouse.move(x, y); page.wait_for_timeout(300)
    hover = _ev(page, is_open)
    page.keyboard.press("Escape"); rest_closed = poll(page, is_closed, 1500)
    page.mouse.click(x, y)
    click = poll(page, is_open, 1500)
    page.keyboard.press("Escape")
    ok = closed and f == "loginBtn" and rest_closed and click
    return True, ok, f"Enter opened; Esc closed {closed}, focus {f}; pointer resting: hover opened {hover}, Esc closed {rest_closed}, click opened {click}"


def fp_link(page, w):
    r = _ev(page, """() => { const chk = h => { const a = [...document.querySelectorAll(`a[href="${h}"]`)];
        return a.length > 0 && a.every(e => e.target === '_blank' && /\\bnoopener\\b/.test(e.rel)); };
      return {tel: !!document.querySelector('a[href="tel:+982188972211"]'), anydesk: chk('https://anydesk.com/en/all-platforms'), dorsandesk: chk('https://dorsandesk.ir/')}; }""")
    ok = all(r.values())
    return ok, ok, str(r)


def fp_ai(page, w):
    page.fill("#aiProblemInput", "لپ‌تاپم خیلی داغ می‌شه و فنش صدای زیادی می‌ده")
    page.click("#aiAnalyzeBtn")
    busy = poll(page, "() => document.getElementById('aiAnalyzeBtn').disabled", 700)
    shown = poll(page, "() => __w2fp.shown('diagReportCard') && !document.getElementById('aiAnalyzeBtn').disabled", 8000)
    if not shown:
        return False, False, f"no answer in #diagReportCard (busy seen {busy})"
    t = _ev(page, "document.getElementById('diagReportCard').innerText")
    guide = "راهنمای داخلی سایت (بدون هوش مصنوعی)" in t and len(t.strip()) > 60
    return guide, guide, f"answer {len(t.strip())} chars, guide source label {guide}, busy seen then cleared {busy}"


# The drawer's reachable opener per width (D3: the launcher is display:none below 1420 px). 375: the phone menu's link; 1280: the FAQ
# ask-row button; 1440: the launcher. Focus must return to the opener where it is still shown (the menu link closes with the menu).
DRAWER_OPENER = {375: '#mobileDrawer [data-onclick*="toggleAiDrawer"]', 1280: '.pp-ask-row [data-onclick="toggleAiDrawer(true)"]',
                 1440: "#aiFloatingLauncherBtn"}


def fp_drawer(page, w):
    op = DRAWER_OPENER[w]
    if w == 375:
        page.click("#mobileMenuBtn")
        if not poll(page, "() => __w2fp.shown('mobileDrawer')", 1500):
            return False, False, "#mobileMenuBtn click: the menu (with the drawer link) stayed closed"
    page.locator(op).first.click()
    if not poll(page, "() => { const d = document.getElementById('aiChatDrawer'); return !d.classList.contains('hidden') && !d.classList.contains('pp-drawer-closed'); }", 2000):
        return False, False, f"{op} click: #aiChatDrawer stayed closed"
    n0 = _ev(page, "document.getElementById('aiChatHistoryContainer').children.length")
    page.fill("#aiChatDrawerInput", "صفحه‌ی کامپیوترم آبی می‌شه")
    page.press("#aiChatDrawerInput", "Enter")
    reply = poll(page, f"() => {{ const l = document.getElementById('aiChatHistoryContainer'); return l.children.length >= {n0} + 2 && (l.lastElementChild.innerText.includes('راهنمای داخلی سایت') || !!l.lastElementChild.querySelector('a[href^=\\'tel:\\']')); }}", 8000)   # the answer, not the thinking bubble
    guide = "راهنمای داخلی سایت (بدون هوش مصنوعی)" in (_ev(page, "document.getElementById('aiChatHistoryContainer').lastElementChild.innerText") or "")   # worked = the guide answered
    page.keyboard.press("Escape")
    closed = poll(page, "() => document.getElementById('aiChatDrawer').classList.contains('pp-drawer-closed') || document.getElementById('aiChatDrawer').classList.contains('hidden')", 2000)
    f = _ev(page, "__w2fp.focusId()")
    back = _ev(page, f"() => document.activeElement === document.querySelector({json.dumps(op)})")
    need_back = w != 375
    return guide, reply and closed and (back or not need_back), f"opened by {op}; reply {reply}; guide label {guide}; Esc closed {closed}; focus {f} (on the opener {back}{'' if need_back else ', recorded only: the menu closed'})"


def fp_tabs(page, w):
    sel = lambda tab, panel, others: f"""() => document.getElementById('{tab}').getAttribute('aria-selected') === 'true' && !document.getElementById('{panel}').hidden
        && {json.dumps(others)}.every(p => document.getElementById(p).hidden)"""
    page.click("#helpTab-hard")
    help_click = poll(page, sel("helpTab-hard", "helpPanel-hard", ["helpPanel-ai", "helpPanel-soft", "helpPanel-track"]), 1500)
    page.click("#slowTab-bottleneck")
    slow_click = poll(page, sel("slowTab-bottleneck", "bottleneck", ["speed-booster"]), 1500)
    page.focus("#slowTab-bottleneck"); page.keyboard.press("ArrowLeft")
    slow_keys = poll(page, sel("slowTab-speed", "speed-booster", ["bottleneck"]) + " && document.activeElement.id === 'slowTab-speed'", 1500)
    page.focus("#helpTab-hard"); page.keyboard.press("ArrowLeft")      # RTL: ArrowLeft = next in reading order (task 7 rules)
    help_keys = poll(page, sel("helpTab-track", "helpPanel-track", ["helpPanel-ai", "helpPanel-soft", "helpPanel-hard"]) + " && document.activeElement.id === 'helpTab-track'", 1500)
    return help_click, help_click and help_keys and slow_click and slow_keys, (f"#helpTabs click {help_click}, ArrowLeft hard -> track {help_keys}; "
                                                                              f"#slowTabs click {slow_click}, arrow keys {slow_keys}")


def fp_remote(page, w):
    page.click("#remoteRequestHeaderCta")
    if not poll(page, "() => __w2fp.shown('remoteModal')", 1500):
        return False, False, "#remoteRequestHeaderCta click: #remoteModal stayed closed"
    page.click("#remoteSubmitBtn")
    # spec 9: inline errors tied with aria-invalid / aria-describedby, focus on the first; the text is the shown language's
    # ('' when fa.js failed: script messages are empty strings, S-06)
    empty = poll(page, """() => { const a = document.activeElement, e = document.getElementById('remoteNameError');
      const want = typeof T === 'function' ? T('rform.error.name') : null;
      return !!a && a.id === 'remoteNameInput' && a.getAttribute('aria-invalid') === 'true'
        && (a.getAttribute('aria-describedby') || '').split(' ').includes('remoteNameError') && !!e && !e.hidden && e.textContent === want
        && document.getElementById('remotePhoneInput').getAttribute('aria-invalid') === 'true'
        && document.getElementById('remoteConsentCheck').getAttribute('aria-invalid') === 'true'; }""", 1500)
    first = _ev(page, "() => { const a = document.activeElement; return (a.id || a.tagName) + ': ' + (document.getElementById('remoteNameError')?.textContent || '').trim(); }")
    page.fill("#remoteNameInput", "آزمون"); page.fill("#remotePhoneInput", "09121234567"); page.fill("#remoteProblemInput", "ویندوز بالا نمی‌آید")
    _ev(page, "() => { const c = document.getElementById('remoteConsentCheck'); c.checked = true; c.dispatchEvent(new Event('change', {bubbles: true})); }")
    page.click("#remoteSubmitBtn")
    ok_view = poll(page, "() => __w2fp.shown('remoteSuccessView') && document.getElementById('remoteSuccessCode').textContent.trim() === 'PC-ABC123'", 5000)
    cleared = _ev(page, "() => ['remoteNameInput', 'remotePhoneInput', 'remoteConsentCheck'].every(id => !document.getElementById(id).hasAttribute('aria-invalid'))")
    closed = False
    if ok_view:
        page.locator('#remoteSuccessView [data-onclick="closeRemoteModal()"]:visible').first.click()
        closed = poll(page, "() => !__w2fp.shown('remoteModal')", 1500)
    f = _ev(page, "__w2fp.focusId()")
    ok = empty and ok_view and cleared and closed and f == "remoteRequestHeaderCta"
    return True, ok, f"opened; empty submit: inline errors, focus on the first {empty} (focus {first}); mocked 201 confirmation {ok_view}; errors cleared {cleared}; closed {closed}; focus {f}"


def fp_form(page, w):
    """FP-FORM (section 13, task 18): a mocked 500 on the remote form shows the section 5.8 message (in the shown language; '' when
    fa.js failed); the fields are kept; the button is enabled again; the server's own text never reaches the page."""
    origin = page.evaluate("location.origin")
    Health.expect(page.__tid, "http", f"500 {origin}/api/requests", "", "FP-FORM: the mocked server error (section 5.8, 5xx row)")
    Health.expect(page.__tid, "console_error", "Failed to load resource: the server responded with a status of 500 (Internal Server Error)", "api/requests",
                  "FP-FORM: the browser's own log line for the mocked 500")
    page.route("**/api/requests", lambda r: r.fulfill(status=500, json={"message": "<b>RAW</b> server text"}) if r.request.method == "POST" else r.fallback())
    page.click("#remoteRequestHeaderCta")
    if not poll(page, "() => __w2fp.shown('remoteModal')", 1500):
        return False, False, "#remoteRequestHeaderCta click: #remoteModal stayed closed"
    vals = ("آزمون فرم", "09121234567", "پرینتر وصل نمی‌شود")
    page.fill("#remoteNameInput", vals[0]); page.fill("#remotePhoneInput", vals[1]); page.fill("#remoteProblemInput", vals[2])
    _ev(page, "() => { const c = document.getElementById('remoteConsentCheck'); c.checked = true; c.dispatchEvent(new Event('change', {bubbles: true})); }")
    page.click("#remoteSubmitBtn")
    shown = poll(page, """() => { const e = document.getElementById('remoteSubmitError'), want = T('api.error.unavailable'), b = document.getElementById('remoteSubmitBtn');
      return !b.disabled && (want ? !e.classList.contains('hidden') && e.textContent.trim() === want : e.textContent === ''); }""", 6000)
    st = _ev(page, """() => ({ msg: document.getElementById('remoteSubmitError').textContent.trim(), btn: document.getElementById('remoteSubmitBtn').disabled,
      kept: ['remoteNameInput', 'remotePhoneInput', 'remoteProblemInput'].map(id => document.getElementById(id).value),
      form: !document.getElementById('remoteFormView').classList.contains('hidden'), raw: document.documentElement.outerHTML.includes('RAW') })""")
    ok = shown and tuple(st["kept"]) == vals and not st["btn"] and st["form"] and not st["raw"]
    return True, ok, f"mocked 500: message {st['msg']!r} shown {shown}; fields kept {tuple(st['kept']) == vals}; button enabled {not st['btn']}; server text in DOM {st['raw']}"



WINDOWS = (("bookingModal", '[data-onclick*="openBookingModal"]', "closeBookingModal()"), ("trackingModal", '[data-onclick*="openTrackingModal"]', "closeTrackingModal()"),
           ("legalModal", 'a[href="#terms"]', "closeLegalModal()"))


def fp_win(page, w):
    rows, first_open = {}, None
    for mid, opener, close in WINDOWS:
        def open_():
            # V3 phase 2: on phones the booking button sits in a closed <details> panel; a person opens the panel first
            _ev(page, f"() => document.querySelectorAll({json.dumps(opener)}).forEach(e => {{ const d = e.closest('details:not([open])'); if (d) d.open = true; }})")
            loc = page.locator(f"{opener}:visible")
            if loc.count():
                loc.first.click(); how = "click"
            else:    # a hidden opener (data-feature) is clicked by script; the click still reaches actions.js
                _ev(page, f"() => document.querySelector({json.dumps(opener)}).click()"); how = "scripted click (opener hidden)"
            return poll(page, f"() => __w2fp.shown({json.dumps(mid)})", 1500), how
        o1, how = open_()
        if first_open is None:
            first_open = o1
        c1 = c2 = o2 = False; f1 = None
        if o1:
            page.locator(f'#{mid} [data-onclick="{close}"]:visible').first.click()
            c1 = poll(page, f"() => !__w2fp.shown({json.dumps(mid)})", 1500); f1 = _ev(page, "__w2fp.focusId()")
            o2, _ = open_()
            if o2:
                page.keyboard.press("Escape"); c2 = poll(page, f"() => !__w2fp.shown({json.dumps(mid)})", 1500)
        rows[mid] = {"open": o1, "opened_by": how, "close_button": c1, "esc": c2, "focus_after_close (recorded; focus stack from task 13)": f1}
    ok = all(r["open"] and r["close_button"] and r["esc"] for r in rows.values())
    return bool(first_open), ok, str(rows)


def fp_faq(page, w):
    n = "() => [...document.querySelectorAll('#faqList .pp-faq-item')].filter(i => !i.hidden).length"
    a = _ev(page, n)
    page.locator('#faqFilters [data-cat="remote"]').click()
    ok = poll(page, f"() => ({n})() !== {a}", 1500)
    return ok, ok, f"visible items {a} -> {_ev(page, n)}"


def fp_office(page, w):
    page.click("#officeTab-visit")
    v = poll(page, "() => document.getElementById('officeMap').dataset.mode === 'visit' && !document.getElementById('officePanel-visit').hidden && document.getElementById('officePanel-office').hidden", 1500)
    page.click("#officeTab-office")
    o = poll(page, "() => document.getElementById('officeMap').dataset.mode === 'office' && !document.getElementById('officePanel-office').hidden && document.getElementById('officePanel-visit').hidden", 1500)
    return v, v and o, f"visit: text and map changed {v}; back to office {o}"


def calc_values(page):
    out, stable = {}, "() => new Promise(r => { let a = null, n = 0; const t = setInterval(() => { const b = %s; if (b === a && ++n >= 3) { clearInterval(t); r(b); } else if (b !== a) { a = b; n = 0; } }, 120); setTimeout(() => { clearInterval(t); r(a); }, 3000); })"
    for v in CALC_INPUTS:
        page.fill("#creditCalcInput", v)
        out[f"credit {v}"] = page.evaluate(stable % "document.getElementById('creditCalcOut').innerText.trim()")
    page.click("#slowTab-speed")   # phase 5: «تحلیل گلوگاه» is the first tab, so the speed comparison is opened first
    for b in ("Hdd", "Sata", "Nvme", "Gen5"):
        page.click(f"#benchBtn{b}")
        out[f"bench {b}"] = page.evaluate(stable % "['benchReadSpeed','benchReadDiff'].map(i => document.getElementById(i).textContent.trim()).join(' | ')")
    page.click("#slowTab-bottleneck")
    out["bottleneck score"] = page.evaluate(stable % "document.getElementById('simScoreVal').textContent.trim()")
    return out


def fp_calc(page, w, skip_bench=False):
    before = _ev(page, "document.getElementById('creditCalcOut').innerText.trim()")
    vals = calc_values(page)
    worked = vals["credit 0"] != before
    if CALC_BASELINE is None:
        return worked, False, f"baseline not recorded; values {vals}"
    base = CALC_BASELINE
    if _no_fa(page):   # S-06: the outputs are script messages, so '' (numbers inside messages too): assert that, never force `worked`
        base = {k: ("— | " if k.startswith("bench ") else "") for k in CALC_BASELINE}   # phase 5 break-ui: a missing read value shows «—»
        worked = all(vals[k] == base[k] for k in vals if k in base and not (skip_bench and k.startswith("bench ")))
    diff = {k: (v, base.get(k)) for k, v in vals.items() if v != base.get(k)}
    rec = {k: d for k, d in diff.items() if skip_bench and k.startswith("bench ")}    # S-10: recorded, not compared (CALC_SKIP_BENCH)
    diff = {k: d for k, d in diff.items() if k not in rec}
    return worked, not diff, f"output changed on input {worked}; differences from the task 2 baseline: {diff or 'none'}" + (f"; benchmark without motion.js counters (recorded): {rec}" if rec else "")


def fp_consent_show(page, w):
    ok = poll(page, "() => __w2fp.vis('#consentBanner')", 1500)
    return ok, ok, f"#consentBanner shown on a first visit: {ok}"


def fp_consent_act(page, w):
    if not poll(page, "() => __w2fp.vis('#consentBanner')", 1500):
        return False, False, "#consentBanner not shown, so #consentAccept can't be pressed; nothing stored: " + str(_ev(page, "localStorage.getItem('poshtiban_consent')"))
    page.click("#consentAccept")
    hid = poll(page, "() => !__w2fp.vis('#consentBanner') && (JSON.parse(localStorage.getItem('poshtiban_consent') || 'null') || {}).prefs === true", 1500)
    if not hid:
        return False, False, f"#consentAccept did nothing: banner visible {_ev(page, '__w2fp.vis(\"#consentBanner\")')}, record {_ev(page, 'localStorage.getItem(\"poshtiban_consent\")')}"
    page.locator('[data-onclick*="openConsentSettings"]:visible').first.click()
    re_ = poll(page, "() => __w2fp.vis('#consentBanner')", 1500)
    _ev(page, "localStorage.setItem('poshtiban_theme', 'dark')")
    page.click("#consentReject")
    ref = poll(page, "() => !__w2fp.vis('#consentBanner') && (JSON.parse(localStorage.getItem('poshtiban_consent') || 'null') || {}).prefs === false && localStorage.getItem('poshtiban_theme') === null", 1500)
    return True, re_ and ref, f"accept hides and stores prefs; settings path reopens {re_}; refusing removes poshtiban_theme {ref}"


def _theme(page):
    return _ev(page, "[document.getElementById('themeToggleBtn').getAttribute('aria-label'), document.documentElement.classList.contains('dark')]")


def fp_theme_switch(page, w):
    seq = [_theme(page)]
    for _ in range(2):
        page.click("#themeToggleBtn"); raf2(page); seq.append(_theme(page))
    want = ["", "", ""] if _no_fa(page) else ["خودکار", "روشن", "تیره"]     # S-06: the label is a script message, ''
    ok = all(want[i] in seq[i][0] for i in range(3)) and seq[2][1] and not seq[1][1]
    return seq[1][0] != seq[0][0] or seq[2][1], ok, f"labels/dark: {seq}"


def fp_theme_keep(page, w):
    nofa = _no_fa(page)     # S-06: labels are '', so the dark class alone says which mode is on
    for _ in range(3):
        if (_theme(page)[1] and _ev(page, "window.__poshtibanThemeMode") == "dark") if nofa else "تیره" in _theme(page)[0]:
            break
        page.click("#themeToggleBtn"); raf2(page)
    chosen = _theme(page)
    fp_reload(page)
    after = _theme(page)
    ok = (nofa or "تیره" in after[0]) and after[1]
    return ok, ok, f"chosen {chosen}; after reload {after}; stored {_ev(page, 'localStorage.getItem(\"poshtiban_theme\")')!r}"


def _no_fa(page):
    """fa.js failed (S-06 P0 modes): every script message is '' by design (section 12 row "script messages are ''; asserted, no raw
    key"), so the probes below assert that degradation in place of the Persian text."""
    return page.evaluate("() => typeof T === 'function' && T('theme.auto') === '' && T('api.error.generic') === ''")


def fp_hero(page, w):
    """FP-HERO (section 13): empty submit shows the hint and makes no request; text submit copies it unchanged, runs the tool once, sets
    then clears the busy state, and focuses #diagReportTitle."""
    page.evaluate(HERO_SPY)
    page.fill("#heroAskInput", " ")
    page.click("#heroAskBtn")
    empty_ok = (poll(page, "() => __w2fp.vis('#heroAskHint')", 800) or (_no_fa(page) and page.evaluate("document.getElementById('heroAskHint').textContent") == "")) \
        and page.evaluate("window.__w2heroCalls") == 0
    page.fill("#heroAskInput", HERO_TEXT)
    page.click("#heroAskBtn")
    busy = poll(page, "() => document.getElementById('heroAskBtn').getAttribute('aria-busy') === 'true'", 700)
    copied = page.input_value("#aiProblemInput") == HERO_TEXT
    done = poll(page, HERO_DONE, 8000)
    n = page.evaluate("window.__w2heroCalls")
    guide = "راهنمای داخلی سایت (بدون هوش مصنوعی)" in (_ev(page, "document.getElementById('diagReportCard').innerText") or "")    # worked = the guide answered (decision 8 (a))
    return guide, empty_ok and copied and n == 1 and done, f"empty blocked {empty_ok}; copied {copied}; calls {n}; busy seen {busy}; answer+focus {done}; guide source label {guide}"


FP_FN = {"FP-HERO": fp_hero, "FP-NAV-LINK": fp_nav_link, "FP-NAV-MENU": fp_nav_menu, "FP-HDR-STICKY": fp_hdr_sticky, "FP-LOGIN": fp_login, "FP-LINK": fp_link,
         "FP-AI": fp_ai, "FP-DRAWER": fp_drawer, "FP-TABS": fp_tabs, "FP-REMOTE": fp_remote, "FP-WIN": fp_win, "FP-FAQ": fp_faq,
         "FP-OFFICE": fp_office, "FP-CALC": fp_calc, "FP-CONSENT-SHOW": fp_consent_show, "FP-CONSENT-ACT": fp_consent_act,
         "FP-THEME-SWITCH": fp_theme_switch, "FP-THEME-KEEP": fp_theme_keep, "FP-LANG-BTN": lambda p, w: fp_lang_btn(p, w), "FP-LANG-URL": lambda p, w: fp_lang_url(p, w),
         "FP-FORM": fp_form}
# section 12 matrix: with i18n.js failing (not installed), FP-LANG-URL passes with its degraded result (Persian within 3.2 s)
LANG_URL_PERSIAN = ("S-05-block", "S-05-syntax", "S-05-early", "S-05-P1")


def fp_lang_btn(page, w):
    """FP-LANG-BTN: #langToggleBtn switches fa <-> en without reload; lang, dir and the URL follow; the hero text and focus are kept."""
    page.fill("#heroAskInput", HERO_TEXT)
    if page.evaluate("document.getElementById('langToggleBtn').disabled"):
        return False, False, "#langToggleBtn is disabled"
    a = _lang_switch(page, "en")
    kept = page.input_value("#heroAskInput") == HERO_TEXT
    b = _lang_switch(page, "fa")
    ok = a[0] == "pass" and b[0] == "pass" and kept and page.input_value("#heroAskInput") == HERO_TEXT
    return a[0] == "pass", ok, f"to en: {a[1][:200]}; to fa: {b[0]}; hero text kept {kept}"


def fp_lang_url(page, w, persian=False):
    """FP-LANG-URL: a fresh load with ?lang=en shows English; persian=True: the row's degraded result, Persian within 3.2 s."""
    t0 = time.monotonic()
    page.goto(page.url.split("?")[0].split("#")[0] + "?lang=en", wait_until="commit")
    fa_ok, ms = _persian_within(page, t0) if persian else (False, 0)
    page.wait_for_load_state("load"); page.evaluate(FP_JS)
    en = _settled_en(page, 3500) if not persian else False
    st = _st(page)
    if persian:
        return not _lang_ok(st, "en", url=False), fa_ok and _lang_ok(st, "fa", url=False), f"Persian within 3.2 s: {fa_ok} ({ms} ms); {st}"
    return en, en and _lang_ok(st, "en", url=False), str(st)
RISE_JS = """() => [...document.querySelectorAll('.rise, .rise-stagger')].map(e => ({id: e.id || e.querySelector('[id]')?.id || e.className.slice(0, 40),
  opacity: getComputedStyle(e).opacity, in: e.classList.contains('in'), rendered: e.getClientRects().length > 0}))"""
HIDDEN_IN_RISE = """(sel) => { const e = document.querySelector(sel); const r = e && e.closest('.rise, .rise-stagger'); return !!r && getComputedStyle(r).opacity === '0'; }"""


def unavailable_set(test, sid):
    u = ACCEPT.get(test, ACCEPT.get(sid, {})).get("unavailable", {})
    if test in ("S-02-P1", "S-03-P1"):     # this error is thrown once: opening the chat meets it, the question then loads the guide again and is answered
        u = {p: why for p, why in u.items() if p != "FP-DRAWER"}
    if u == "MOTION_B":     # decision 9 (b): interaction with the 3 hidden blocks
        return {p: "its control is inside a .rise block left at opacity 0 (decision 9 (b))" for p in MOTION_B}
    return u


def run_probe(ctx, pid, test, inj=None, expect="pass", why=""):
    """One sub-probe: pass / unavailable as specified / failed / not applicable. Unavailable is asserted: the first step runs, it must
    do nothing, no unexpected health item may appear, and the phone fallback must be visible."""
    widths, active = PROBES[pid]
    if active:
        return {"status": "not applicable", "detail": f"feature not built yet (active from {active})"}
    per, bad = {}, []
    for w in widths:
        c = None
        try:
            c, page, health = fp_page(ctx, w, test, inj, FP_STORAGE.get(pid, "dismissed"))
            fn = FP_FN[pid]
            if pid == "FP-LANG-BTN" and inj is not None and inj.file == EN_PATH:   # en.js row: "FP-LANG-BTN after retry" (network restored)
                inj.disarm(ctx.site)
            if pid == "FP-LANG-URL" and test.startswith(LANG_URL_PERSIAN):
                fn = lambda p, w_: fp_lang_url(p, w_, persian=True)
            if pid == "FP-CALC" and test in CALC_SKIP_BENCH:
                fn = lambda p, w_: fp_calc(p, w_, skip_bench=True)
            try:
                worked, ok, detail = fn(page, w)
            except Exception as e:    # a control that can't be operated: a failure, or (asserted unavailable / may degrade) the degradation
                if expect == "pass":
                    raise
                worked, ok, detail = False, False, f"control not operable: {type(e).__name__}: {str(e).splitlines()[0]}"[:300]
            if pid in ("FP-LANG-BTN", "FP-LANG-URL") and any(EN_RE.match(u) for u in health.responses):
                health.lang = "en"     # the probe requested the English dictionary on purpose: it must have answered 200
            hidden_block = pid in MOTION_B and page.evaluate(HIDDEN_IN_RISE, MOTION_B[pid])   # after the probe scrolled to it
            page.evaluate(FP_JS)     # again: a degraded control (native form submit) may have navigated the page
            tel = page.evaluate("__w2fp.tel()")
            hc, hx = health_check(health.finish())
            per[w] = {"worked": worked, "ok": ok, "detail": detail, "health": hc[1], "tel_visible": tel, "expected_items": hx["expected"],
                      **({"allowed_unknown_handler": hx["allowed"]} if hx["allowed"] else {}),
                      **({"unused_allowance": hx["unused_allowance"]} if hx["unused_allowance"] else {})}
            if hc[0] != "pass":
                bad.append(f"{w}: unexpected health items {hc[1]}")
            if expect == "pass" and not ok:
                bad.append(f"{w}: {detail}")
            if expect == "may" and not ok:
                per[w]["degraded"] = True
            if expect == "unavailable":
                if why.startswith("its control is inside a .rise"):
                    per[w]["block_hidden_after_interaction"] = hidden_block
                    if not hidden_block:
                        bad.append(f"{w}: {MOTION_B[pid]}'s block is not at opacity 0 after the interaction")
                elif worked:
                    bad.append(f"{w}: works although specified unavailable ({detail})")
                if not tel:
                    bad.append(f"{w}: phone fallback not visible")
        except Exception as e:
            per[w] = {"error": f"{type(e).__name__}: {e}"[:300]}
            if expect == "may":
                per[w]["degraded"] = True
            else:
                bad.append(f"{w}: {per[w]['error']}")
        finally:
            if c: c.close()
            if pid == "FP-LANG-BTN" and inj is not None and inj.file == EN_PATH:
                inj.arm(ctx.site)
    if expect == "may":
        st = "failed" if bad else ("unavailable as specified" if any(v.get("degraded") for v in per.values()) else "pass")
    else:
        st = "failed" if bad else ("pass" if expect == "pass" else "unavailable as specified")
    if st == "pass" and pid in PROBE_DEVIATION:
        st = "pass with spec deviation " + PROBE_DEVIATION[pid].split(":")[0]
    return {"status": st, "expected": expect, "reason": why or None, "failures": bad, "widths": per}


def run_probe_set(ctx, test, inj=None, unavailable=None, only=None):
    unavailable, may = unavailable or {}, MAY_DEGRADE.get(test, {})
    return {p: run_probe(ctx, p, test, inj, "unavailable" if p in unavailable else "may" if p in may else "pass", unavailable.get(p) or may.get(p, ""))
            for p in PROBES if not only or p in only}


# ----------------------------------------------------------------------------------------------- group: probes (clean site)
def run_probes(ctx):
    out = []
    res = run_probe_set(ctx, "FP-clean")
    c, page, health = fp_page(ctx, 1280, "FP-clean-binding")
    try:
        found = page.evaluate("""(m) => Object.fromEntries(Object.entries(m).map(([p, s]) => { const e = document.querySelector(s);
            const a = e && [...e.attributes].find(x => x.name.startsWith('data-on')); return [p, a ? `${a.name}=${a.value}` : null]; }))""", BINDING_SEL)
    finally:
        c.close()
    for p, r in res.items():
        checks = {"probe": ("pass" if r["status"] == "not applicable" or r["status"].startswith("pass") else "fail", r.get("detail") or "; ".join(r["failures"]) or "pass")}
        if p in BINDING_SEL:
            rec = "data-on*" in BINDING[p]
            checks["binding_recorded"] = ("pass" if rec == bool(found[p]) else "fail", f"recorded {BINDING[p]!r}; page: {found[p] or 'no data-on* attribute'}")
        st = "n/a" if r["status"] == "not applicable" else ("fail" if any(s != "pass" for s, _ in checks.values())
              else "pass with spec deviation" if r["status"].startswith("pass with") else "pass")   # a deviation is never a plain pass
        out.append({"id": p, "status": st, "outcome": r["status"], "failed_checks": [n for n, (s, _) in checks.items() if s == "fail"],
                    "checks": {n: {"status": s, "detail": d} for n, (s, d) in checks.items()}, "widths": r.get("widths"), "binding": BINDING.get(p)})
    return out


# ----------------------------------------------------------------------------------------------- groups: blocked and partial (spec 12)
def evidence(ctx, test, sid, kind, point, inj):
    """Evidence rules 1-5 on one page at 1280. Returns (outcome, checks, record)."""
    w, hdr = 1280, []
    n_hits = len(ctx.site.hits)
    storage, extra = ("prefs", "localStorage.setItem('poshtiban_theme','dark');") if test == "S-01-theme" else ("dismissed", "")
    watch = lambda page: page.on("response", lambda r: hdr.append((r.url, r.headers.get("x-w2-inject")))
                                 if inj.file and urllib.parse.urlsplit(r.url).path == "/" + inj.file else None)
    # S-01-theme and S-01-loader start from ?lang=en (section 12 inline boot script tests, from task 16)
    c, page, health = fp_page(ctx, w, test, inj, storage, extra, watch, query="?lang=en" if inj.kind == "boot" else "")
    if test == "S-01-theme":
        health.lang = "en"      # the dictionary loads normally
    try:
        return _evidence(ctx, test, sid, point, inj, c, page, health, hdr, n_hits)
    finally:
        c.close()


def _evidence(ctx, test, sid, point, inj, c, page, health, hdr, n_hits):
    page.wait_for_timeout(300)
    if test == "S-01-theme":
        _settled_en(page)
    if SCRIPTS[sid].get("lazy"):
        page.evaluate("loadGuide()"); page.wait_for_timeout(100)
    if sid == "S-10":     # reveal-on-scroll needs the blocks to be scrolled into view
        for y in range(0, page.evaluate("document.documentElement.scrollHeight"), 500):
            page.evaluate(f"scrollTo({{top: {y}, behavior: 'instant'}})"); page.wait_for_timeout(40)
        page.wait_for_timeout(1000)
    rep = health.finish()
    st = page.evaluate("""() => ({marker: window.__w2Injected || null, lang: document.documentElement.lang, dir: document.documentElement.dir,
        html: document.documentElement.className, bodyVisible: getComputedStyle(document.body).visibility !== 'hidden' && getComputedStyle(document.body).display !== 'none',
        pending: document.documentElement.classList.contains('i18n-pending'), themeMode: window.__poshtibanThemeMode,
        globals: Object.fromEntries(['PoshtibanGuideKB', 'PoshtibanGuide', 'PoshtibanAI', 'consentChoose', 'openRemoteModal', 'PoshtibanI18n'].map(g => [g, typeof window[g]])),
        tel: !!document.querySelector('a[href="tel:+982188972211"]')})""")
    if sid == "S-10":
        st["rise"] = page.evaluate(RISE_JS)
    hits = [h for h in ctx.site.hits[n_hits:] if h[1] == test]
    # the injection's timestamp: the marker (page clock, set immediately before the throw), else the injected request
    mk = st["marker"] or {}
    t_inj = (health.page_off + mk["t"] / 1000 if "t" in mk and getattr(health, "page_off", None) is not None
             else hits[0][2] if hits else health.page_t0)
    checks, url = {}, f"{ctx.site.origin}/{inj.file}" if inj.file else ""
    # rule 1: the right file
    if inj.file:
        r1 = len(hits) == 1 and (point == "block" or (len(hdr) == 1 and hdr[0][1] == test))
        if point == "block":
            r1 = r1 and sum(1 for i in health.items["requestfailed"] if i["key"] == url) == 1
        checks["rule1_right_file"] = ("pass" if r1 else "fail", f"route hits {len(hits)} for /{inj.file}; responses {hdr}")
    else:
        checks["rule1_right_file"] = ("pass", "inline boot script: no file; the hook is installed by addInitScript")
    # rule 2: the point was reached
    if point in ("block", "syntax"):
        checks["rule2_point_reached"] = ("pass", f"mode {point}: nothing in the file runs, so no marker (marker {st['marker']})")
    else:
        m = st["marker"] or {}
        ok2 = m.get("test") == test and m.get("point") == inj.label
        checks["rule2_point_reached"] = ("pass" if ok2 else "fail", f"window.__w2Injected = {st['marker']}")
    # rule 3: the intended error happened (exactly once, from the injected file), or the file's documented recovery
    own = inj.own(ctx.site.origin)
    counts = {(cat, ex): sum(1 for i in health.items[cat] if i["key"] == ex and i["source"] == src) for cat, ex, src in own}
    if own:
        ok3 = all(n == 1 for n in counts.values())
        checks["rule3_intended_error"] = ("pass" if ok3 else "fail", f"exactly-once counts {[(c, e[:60], n) for (c, e), n in counts.items()]}")
    elif sid == "S-10":
        ok3 = "js" not in st["html"].split() and not health.items["pageerror"]
        checks["rule3_intended_error"] = ("pass" if ok3 else "fail", f"motion.js caught it: `js` removed from <html> {'js' not in st['html'].split()}; page errors {len(health.items['pageerror'])}")
    else:
        ok3 = not health.items["pageerror"] and not health.items["console_error"]
        checks["rule3_intended_error"] = ("pass" if ok3 else "fail", f"caught by the boot phase: page errors {len(health.items['pageerror'])}, console errors {len(health.items['console_error'])}")
    for cat, ex, src in inj.extra:     # each named exception exactly once
        n = sum(1 for i in health.items[cat] if i["key"] == ex and i["source"] == src)
        checks[f"named_once:{cat}:{ex[:40]}"] = ("pass" if n == 1 else "fail", f"{n} x {ex!r} from {src}")
    # rule 4: nothing failed earlier
    early = [f"{c_}: {i['key'][:120]}" for c_ in CATEGORIES for i in rep[c_]["unexpected"] if i["t"] < t_inj]
    # rule 5: the resulting state
    hc, hx = health_check(rep)
    checks["health"] = hc
    want_g = expected_globals(sid, inj.kind, point)
    bad_g = {g: (st["globals"].get(g), w) for g, w in want_g.items() if st["globals"].get(g) != w}
    want_lang = "en" if test == "S-01-theme" else "fa"     # S-01-theme: the language phase treats the stored value as absent, ?lang=en applies
    r5 = st["lang"] == want_lang and st["dir"] == ("ltr" if want_lang == "en" else "rtl") and st["bodyVisible"] and not st["pending"] and st["tel"] and not bad_g
    detail5 = (f"lang {st['lang']} dir {st['dir']} body visible {st['bodyVisible']} i18n-pending {st['pending']}; globals "
               + ("as expected" if not bad_g else f"MISMATCH (got, expected) {bad_g}") + f" {st['globals']}")
    if inj.file == EN_PATH:     # section 12 en.js row: Persian with the retry notice; attempt 1 ended failed (or fallback)
        en_st = _st(page)
        ok_en = en_st["notice"] and en_st["state"] in ("failed", "fallback") and en_st["shown"] == "fa"
        r5 = r5 and ok_en
        detail5 += f"; English attempt: state {en_st['state']}, reason {en_st['reason']}, notice {en_st['notice']}, shown {en_st['shown']}"
    if test == "S-01-loader":
        att = page.evaluate("() => [__poshtibanI18nBoot.loader.state(1), __poshtibanI18nBoot.reason, document.querySelectorAll('script[data-i18n-attempt]').length]")
        r5 = r5 and att == ["failed", "loader-phase", 0]
        detail5 += f"; attempt 1 (state, reason, script elements) {att}"
    if test == "S-01-theme":
        r5 = r5 and st["themeMode"] == "auto" and "dark" not in st["html"].split()
        detail5 += f"; theme mode {st['themeMode']!r} (saved 'dark' must not apply), html class {st['html']!r}"
        c2 = c.new_page(); c2.goto(ctx.site.url(), wait_until="load")     # a reload without the injection: the saved dark theme applies
        again = c2.evaluate("[window.__poshtibanThemeMode, document.documentElement.classList.contains('dark')]")
        checks["reload_without_injection"] = ("pass" if again == ["dark", True] else "fail", f"theme after a reload without the hook: {again}")
    if sid == "S-10":    # decision 9 (a): every block is visible after load (motion.js revealed it, or the boot's load check removed `js`)
        hidden = [r["id"] for r in st["rise"] if r["opacity"] == "0"]
        n_rise = (page.evaluate("document.querySelectorAll('.rise').length"), page.evaluate("document.querySelectorAll('.rise-stagger').length"))
        # a block in a hidden tab panel (the bottleneck card) is never intersecting, so with motion.js working it stays at 0 until shown
        shown_hidden = [r["id"] for r in st["rise"] if r["opacity"] == "0" and r["rendered"]]
        ok_m = n_rise == RISE_COUNT and not shown_hidden and (point not in ("block", "syntax", "throw-early") or not hidden)
        r5 = r5 and ok_m
        detail5 += f"; .rise/.rise-stagger {n_rise} (recorded {RISE_COUNT}); at opacity 0 after scrolling: {hidden}; js on <html> {'js' in st['html'].split()}"
    checks["rule5_state"] = ("pass" if r5 else "fail", detail5)
    if early:
        return "invalid", checks, {"earlier_errors": early, "state": st}
    failed = [n for n, (s, _) in checks.items() if s == "fail"]
    return ("failed" if failed else "pass"), checks, {"state": st, "health": hx}


def run_failure_test(ctx, test, sid, kind, point, with_probes=True):
    na = applicability(test, sid, kind, point)
    if na:
        outcome, why = na
        probes = {p: {"status": "not applicable" if outcome == "not applicable" else "not run", "detail": why} for p in PROBES}
        return {"id": test, "status": "n/a" if outcome == "not applicable" else "fail", "outcome": outcome, "reason": why,
                "failed_checks": [] if outcome == "not applicable" else ["spec_defect"], "checks": {}, "probes": probes}
    inj = Inj(test, sid, kind, point)
    inj.register(ctx.site.origin)
    inj.arm(ctx.site)
    try:
        try:
            outcome, checks, rec = evidence(ctx, test, sid, kind, point, inj)
        except Exception as e:
            outcome, checks, rec = "failed", {"run": ("fail", f"{type(e).__name__}: {e}"[:300])}, {}
        # P1-P4 follow the P table: the guide files' P1 is "as S-02"; the other rows' points keep every probe (MAY_DEGRADE lists the rest)
        # en.js is the exception: under throw-late and P4/P5 it still fails safely (section 12: "except en.js, which fails safely, L-30")
        unavailable = {} if (point in ("throw-late", "P5") or (kind == "partial" and sid not in P_AS_ROW)) and sid != "S-07" else unavailable_set(test, sid)
        probes = run_probe_set(ctx, test, inj, unavailable) if with_probes else {}
    finally:
        inj.disarm(ctx.site)
    for p in PROBES:
        if with_probes and probes[p]["status"] in ("failed", "not run") and outcome == "pass":
            outcome = "failed"
    # disjoint keys: "pass" = plain passes only; the sum of the values is always 21
    sub = {s: sum(1 for r in probes.values() if r["status"] == s) for s in ("pass", "unavailable as specified", "failed", "not run", "not applicable")}
    sub["pass with spec deviation"] = sum(1 for r in probes.values() if r["status"].startswith("pass with spec deviation"))
    failed = [n for n, (s, _) in checks.items() if s == "fail"] + [p for p, r in probes.items() if r["status"] in ("failed", "not run")]
    if outcome == "pass" and sub["pass with spec deviation"]:
        outcome = "pass with spec deviation"     # a sub-probe passed only under a recorded deviation: never a plain pass
    return {"id": test, "status": outcome if outcome.startswith("pass") else "fail", "outcome": outcome, "failed_checks": failed,
            "checks": {n: {"status": s, "detail": d} for n, (s, d) in checks.items()}, "probes": probes, "probe_counts": sub,
            "unavailable_asserted": sorted(unavailable), "record": rec}


def run_blocked(ctx):
    return [run_failure_test(ctx, t, sid, kind, p) for t, sid, kind, p in failure_tests() if kind in ("mode", "boot") and want(t)]


def clean_counts(ctx):
    c, page, health = ctx.page(1280, 800, test_id="P-k-count")
    try:
        page.add_init_script(COUNT_JS); page.goto(ctx.site.url(), wait_until="load")
        return page.evaluate("window.__w2count")
    finally:
        c.close()


def run_partial(ctx):
    out = []
    if want("P-k-record"):
        cnt = clean_counts(ctx)
        rows = {}
        for (sid, p), (k, n) in P_K.items():
            f = SCRIPTS[sid]["file"]
            now = cnt["listener" if p == "P2" else "query"].get(f, 0)
            rows[f"{sid}-{p}"] = ("pass" if now == n and k == max(1, now // 2) else "fail", f"{f}: clean-run count n now {now}, recorded {n}, k recorded {k} (= {max(1, now // 2)} from now)")
        for (sid, p), why in P_K_PENDING.items():
            rows[f"{sid}-{p}"] = ("pass", why) if not (ROOT / SCRIPTS[sid]["file"]).exists() else ("fail", "the file exists now: record k")
        out.append(result("P-k-record", rows, counts=cnt))
    out += [run_failure_test(ctx, t, sid, kind, p) for t, sid, kind, p in failure_tests() if kind == "partial" and want(t)]
    return out


# ----------------------------------------------------------------------------------------------- group: recovery (Q sequences)
def q_remote_window(page):
    """Q-01: open the remote window from #remoteRequestHeaderCta; Tab moves inside it; Esc closes it; focus returns to the button."""
    page.click("#remoteRequestHeaderCta")
    if not poll(page, "() => __w2fp.shown('remoteModal')", 1500):
        return False, "the remote window did not open"
    page.keyboard.press("Tab")
    inside = page.evaluate("document.getElementById('remoteModal').contains(document.activeElement)")
    page.keyboard.press("Escape")
    closed = poll(page, "() => !__w2fp.shown('remoteModal')", 1500)
    f = page.evaluate("__w2fp.focusId()")
    return inside and closed and f == "remoteRequestHeaderCta", f"opened; Tab inside {inside}; Esc closed {closed}; focus {f}"


def q_theme_change(page):
    mode = lambda: _ev(page, "window.__poshtibanThemeMode")
    a, ma = _theme(page), mode(); page.click("#themeToggleBtn"); raf2(page); b, mb = _theme(page), mode()
    # S-06 (fa.js failed): the label is a script message, '', so the mode itself must change
    return (a[0] != b[0]) or (_no_fa(page) and ma != mb), f"{a} {ma} -> {b} {mb}"


def q_guide_fallback(page):
    """Decision 8 (a) / Q-07: with the guide gone, the AI tool and the drawer each show a message with the call link and the remote-support
    button, and no guide answer."""
    page.evaluate("() => { window.LOCAL_THINK_MS = 0; }")
    page.fill("#aiProblemInput", "لپ‌تاپم خیلی داغ می‌شه")
    page.click("#aiAnalyzeBtn")
    tool_shown = poll(page, "() => __w2fp.shown('diagReportCard') && !document.getElementById('aiAnalyzeBtn').disabled", 5000)
    probe = "(el) => ({tel: !!el.querySelector('a[href^=\"tel:\"]'), remote: !!el.querySelector('[data-onclick*=\"openRemoteModal\"]'), guide: el.innerText.includes('راهنمای داخلی سایت (بدون')})"
    tool = page.evaluate(f"() => ({probe})(document.getElementById('diagReportCard'))")
    page.evaluate("() => toggleAiDrawer(true)")
    poll(page, "() => __w2fp.shown('aiChatDrawer')", 2000)
    page.fill("#aiChatDrawerInput", "صفحه‌ی کامپیوترم آبی می‌شه")
    page.press("#aiChatDrawerInput", "Enter")
    poll(page, "() => !!document.getElementById('aiChatHistoryContainer').lastElementChild.querySelector('a[href^=\"tel:\"]')", 5000)
    drawer = page.evaluate(f"() => ({probe})(document.getElementById('aiChatHistoryContainer').lastElementChild)")
    ok = tool_shown and tool["tel"] and tool["remote"] and not tool["guide"] and drawer["tel"] and drawer["remote"] and not drawer["guide"]
    return ok, f"tool {tool}; drawer {drawer}"


def q_consent_keep(page):
    """Accept preferences in the banner; pick dark; reload; the theme is kept."""
    if not poll(page, "() => __w2fp.vis('#consentBanner')", 1500):
        return False, "no banner"
    page.click("#consentAccept")
    if not poll(page, "() => !__w2fp.vis('#consentBanner')", 1500):
        return False, "accept did nothing"
    return fp_theme_keep(page, 1280)[1:]


def q_lang_not_kept(page):
    """Q-04: consent.js blocked: the language switches for the page; nothing is stored, so a reload shows Persian."""
    a = _lang_switch(page, "en")
    page.goto(page.url.split("?")[0], wait_until="load"); page.evaluate(FP_JS)
    st = _st(page)
    return a[0] == "pass" and _lang_ok(st, "fa") and st["stored"] is None, f"switch {a[0]}; after reload {st['shown']}, stored {st['stored']!r}"


def q_lang_attempt2(page):
    """Q-09: after the loader-phase error, the language button starts attempt 2, which applies English."""
    st0 = _st(page)
    a = _lang_switch(page, "en")
    st = _st(page)
    return st0["shown"] == "fa" and a[0] == "pass" and st["attempt"] == 2 and st["state"] == "applied", f"before {st0['shown']} {st0['state']}; after attempt {st['attempt']} {st['state']}"


RAW_KEY_JS = r"""(keys) => { const ks = new Set(keys); const hit = [];
  for (const el of document.body.querySelectorAll('*')) { if (['SCRIPT','STYLE','NOSCRIPT','TEMPLATE'].includes(el.tagName)) continue;
    const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).filter(Boolean);
    for (const t of own.concat(['placeholder', 'aria-label', 'title', 'alt'].map(a => el.getAttribute(a) || '')))
      if (ks.has(t.trim())) hit.push(t.trim()); }
  return hit; }"""


def q_messages_empty(page):
    """Q-02 (task 18): with fa.js failing and English not applied, every script message is '': t() answers '' for script keys, an empty
    hero submit shows an empty hint, the presence badge text and a toast are empty, and nothing throws."""
    r = page.evaluate("""async () => { const keys = ['api.error.generic', 'ai.hint.empty', 'presence.short.unknown', 'theme.toast.dark', 'consent.toast.saved'];
      const t = keys.map(k => T(k)); document.getElementById('heroAskInput').value = ''; submitHeroAsk({ preventDefault() {} });
      await new Promise(r => setTimeout(r, 120)); cycleThemeMode();
      return { t, hint: document.getElementById('heroAskHint').textContent, badge: document.getElementById('shopHoursStatusText').textContent,
               toast: document.getElementById('toastBox').textContent, shown: PoshtibanI18n.shown() }; }""")
    ok = r["shown"] == "fa" and all(x == "" for x in r["t"]) and r["hint"] == "" and r["badge"] == "" and r["toast"] == ""
    return ok, str(r)


def q_no_raw_key(page):
    """Q-02: with fa.js blocked no raw key is shown: no element text or text attribute equals a dictionary key."""
    keys = sorted(_en_keys())
    hit = page.evaluate(RAW_KEY_JS, keys)
    return not hit, f"raw keys shown {hit[:5]} (of {len(keys)} keys checked)"


_EN_KEYS = None
def _en_keys():
    global _EN_KEYS
    if _EN_KEYS is None:
        js = ("const vm=require('vm'),fs=require('fs');const out={};const w={PoshtibanI18n:{register:(l,t)=>{out[l]=Object.assign(out[l]||{},t)}}};"
              "w.window=w;vm.runInNewContext(fs.readFileSync(process.argv[1],'utf8'),w);console.log(JSON.stringify(Object.keys(out.en||{})));")
        _EN_KEYS = set(json.loads(subprocess.run(["node", "-e", js, str(ROOT / EN_PATH)], capture_output=True, text=True, check=True).stdout))
    return _EN_KEYS


def q_en_retry(ctx, tid, inj):
    """Q-03: English visit with en.js failing (network error): Persian with the notice; the network is restored; the notice's retry
    applies English with the R-01 URL; Persian and back with the header button keep the hero text and the focus on the button."""
    c = None
    try:
        c, page, health = fp_page(ctx, 1280, tid, inj)
        reqs = []
        page.on("request", lambda r: reqs.append(r.url) if EN_RE.match(r.url) else None)
        st0 = _st(page)
        persian = st0["shown"] == "fa" and st0["lang"] == "fa" and st0["notice"] and st0["state"] in ("failed", "fallback")
        page.fill("#heroAskInput", HERO_TEXT)
        inj.disarm(ctx.site)          # the network is restored: the fixture answers the retry
        page.click("#i18nNotice button")
        applied = _settled_en(page)
        st1 = _st(page)
        r01 = any(urllib.parse.urlsplit(u).query == "i18n-retry=2" and urllib.parse.urlsplit(u).path == "/" + EN_PATH for u in reqs)
        a = _lang_switch(page, "fa"); kept_a = page.input_value("#heroAskInput") == HERO_TEXT
        b = _lang_switch(page, "en"); kept_b = page.input_value("#heroAskInput") == HERO_TEXT
        hc, _ = health_check(health.finish())
        ok = persian and applied and _lang_ok(st1, "en") and st1["attempt"] == 2 and r01 and a[0] == b[0] == "pass" and kept_a and kept_b and hc[0] == "pass"
        return {"step": "Persian with the notice; retry with the network restored applies English (R-01 URL); fa and back keep the hero text and focus",
                "expected": "works", "status": "pass" if ok else "fail",
                "detail": {"before": {k: st0[k] for k in ("shown", "state", "reason", "notice")}, "applied": applied, "attempt": st1["attempt"],
                           "retry_requests": reqs, "r01_url": r01, "to_fa": a[0], "back_to_en": b[0], "hero_kept": [kept_a, kept_b], "health": hc[1]}}
    except Exception as e:
        return {"step": "Q-03", "status": "fail", "detail": f"{type(e).__name__}: {e}"[:300]}
    finally:
        inj.arm(ctx.site)
        if c: c.close()


def q_step(ctx, test, inj, name, fn, expect, storage="dismissed", w=1280, query="", lang="fa"):
    """One Q step on a fresh page: expect 'works' or 'degraded' (the control does nothing, nothing throws)."""
    c = None
    try:
        c, page, health = fp_page(ctx, w, test, inj, storage, query=query)
        health.lang = lang
        ok, detail = fn(page)
        hc, hx = health_check(health.finish())
        good = (ok if expect == "works" else not ok) and hc[0] == "pass"
        return {"step": name, "expected": expect, "status": "pass" if good else "fail", "detail": detail + ("" if hc[0] == "pass" else f"; {hc[1]}"), "health": hc[1],
                **({"allowed_unknown_handler": hx["allowed"]} if hx["allowed"] else {})}
    except Exception as e:
        return {"step": name, "expected": expect, "status": "fail", "detail": f"{type(e).__name__}: {e}"[:300]}
    finally:
        if c: c.close()


def _na(name, why):
    return {"step": name, "status": "not applicable", "detail": f"feature not built yet ({why})"}


def _probe_step(r, name):
    st = r["status"]
    return {"step": name, "expected": r.get("expected"), "status": "pass with spec deviation" if st.startswith("pass with spec deviation")
            else "pass" if st in ("pass", "unavailable as specified") else ("not applicable" if st == "not applicable" else "fail"),
            "detail": st + ("" if not r.get("failures") else f": {r['failures']}")}


def run_q(ctx, qid):
    follows, need = Q_SEQ[qid]
    first = follows.split(",")[0].strip()
    t = next(x for x in failure_tests() if x[0] == first)
    na = applicability(*t)
    if na:
        return {"id": qid, "status": "n/a", "outcome": na[0], "reason": f"follows {follows}: {na[1]}", "failed_checks": [], "steps": []}
    steps = []
    for test in [s.strip() for s in follows.split(",")]:
        tid, sid, kind, point = next(x for x in failure_tests() if x[0] == test)
        inj = Inj(tid, sid, kind, point); inj.register(ctx.site.origin); inj.arm(ctx.site)
        tag = lambda s: f"{tid}: {s}" if "," in follows else s
        try:
            if qid == "Q-04":
                steps.append(q_step(ctx, tid, inj, "no banner", lambda p: (not poll(p, "() => __w2fp.vis('#consentBanner')", 1200), "banner hidden"), "works", "none"))
                steps.append(q_step(ctx, tid, inj, "theme switches for the page", q_theme_change, "works"))
                steps.append(q_step(ctx, tid, inj, "after a reload the theme is not kept", lambda p: fp_theme_keep(p, 1280)[1:], "degraded", "prefs"))
                steps.append(q_step(ctx, tid, inj, "language switches for the page; not kept after a reload", q_lang_not_kept, "works", "prefs", lang="en"))
                steps.append(q_step(ctx, tid, inj, "remote window: open, Tab inside, Esc, focus returns", q_remote_window, "works"))
                steps.append(_probe_step(run_probe(ctx, "FP-HERO", tid, inj), "hero box submit answered by the guide"))
                steps.append(_probe_step(run_probe(ctx, "FP-FAQ", tid, inj), "FAQ filter"))
            elif qid == "Q-05":
                for p in ("FP-NAV-LINK", "FP-CONSENT-SHOW"):
                    steps.append(_probe_step(run_probe(ctx, p, tid, inj), p))
                steps.append(q_step(ctx, tid, inj, "native fields accept text", lambda p: (p.fill("#aiProblemInput", "متن") or p.input_value("#aiProblemInput") == "متن", "typed into #aiProblemInput"), "works"))
                for p in ("FP-LANG-BTN", "FP-LANG-URL"):
                    steps.append(_probe_step(run_probe(ctx, p, tid, inj), p))
                for p in ("FP-CONSENT-ACT", "FP-REMOTE", "FP-NAV-MENU"):
                    steps.append(_probe_step(run_probe(ctx, p, tid, inj, "unavailable", "data-on*"), f"{p} asserted unavailable"))
                steps.append(q_step(ctx, tid, inj, "the tel: link is present", lambda p: (p.evaluate("__w2fp.tel()"), "visible tel link"), "works"))
            elif qid == "Q-06":
                steps.append(_probe_step(run_probe(ctx, "FP-NAV-LINK", tid, inj), "links and anchors work"))
                steps.append(_probe_step(run_probe(ctx, "FP-LANG-BTN", tid, inj), "static text switches language with the button"))
                steps.append(_probe_step(run_probe(ctx, "FP-CONSENT-ACT", tid, inj), "consent banner buttons work"))
                steps.append(_probe_step(run_probe(ctx, "FP-HERO", tid, inj, "unavailable", "data-on*"), "hero submit does nothing"))
                steps.append(q_step(ctx, tid, inj, "windows do nothing and nothing throws", lambda p: fp_remote(p, 1280)[::2], "degraded"))
            elif qid == "Q-07":     # decision 8 (a): Q-01 passes, except that the AI tool shows the phone and remote-support fallback
                steps.append({"step": tag("only the allowed items; Persian, visible"), **_evidence_step(ctx, tid, sid, kind, point, inj)})
                steps.append(q_step(ctx, tid, inj, tag("remote window: open, Tab inside, Esc, focus returns"), q_remote_window, "works"))
                steps.append(_probe_step(run_probe(ctx, "FP-HERO", tid, inj, "unavailable", GUIDE_A_FALLBACK["FP-HERO"]), tag("hero box submit: fallback, no guide answer")))
                steps.append(_probe_step(run_probe(ctx, "FP-AI", tid, inj, "unavailable", GUIDE_A_FALLBACK["FP-AI"]), tag("AI tool: fallback, no guide answer")))
                steps.append(q_step(ctx, tid, inj, tag("tool and drawer show a message with the call link and the remote-support button"), q_guide_fallback, "works"))
                steps.append(_probe_step(run_probe(ctx, "FP-FAQ", tid, inj), tag("FAQ filter")))
                steps.append(q_step(ctx, tid, inj, tag("theme change"), q_theme_change, "works"))
                steps.append(q_step(ctx, tid, inj, tag("accept preferences; reload; theme kept"), q_consent_keep, "works", "none"))
                steps.append(_probe_step(run_probe(ctx, "FP-LANG-BTN", tid, inj), tag("the language button works (the engine is unaffected)")))
                steps.append(_probe_step(run_probe(ctx, "FP-LANG-URL", tid, inj), tag("?lang=en gives English")))
            elif qid == "Q-01":
                steps.append(q_step(ctx, tid, inj, "remote window: open, Tab inside, Esc, focus returns", q_remote_window, "works"))
                steps.append(_probe_step(run_probe(ctx, "FP-HERO", tid, inj), "hero box submit answered by the guide"))
                steps.append(_probe_step(run_probe(ctx, "FP-FAQ", tid, inj), "FAQ filter"))
                steps.append(q_step(ctx, tid, inj, "theme change", q_theme_change, "works"))
                steps.append(q_step(ctx, tid, inj, "accept preferences; reload; theme kept", q_consent_keep, "works", "none"))
                steps.append(_probe_step(run_probe(ctx, "FP-LANG-BTN", tid, inj, "unavailable", "language buttons disabled"), "the language button is disabled"))
                steps.append(_probe_step(run_probe(ctx, "FP-LANG-URL", tid, inj), "?lang=en gives Persian within 3.2 s"))
            elif qid == "Q-02":     # section 12: as Q-01; flows complete; script messages '' and no raw key; English via the button works
                steps.append({"step": "only the injected failure; Persian, visible", **_evidence_step(ctx, tid, sid, kind, point, inj)})
                steps.append(q_step(ctx, tid, inj, "remote window: open, Tab inside, Esc, focus returns", q_remote_window, "works"))
                steps.append(_probe_step(run_probe(ctx, "FP-HERO", tid, inj), "hero box submit answered by the guide"))
                steps.append(_probe_step(run_probe(ctx, "FP-FAQ", tid, inj), "FAQ filter"))
                steps.append(q_step(ctx, tid, inj, "theme change", q_theme_change, "works"))
                steps.append(q_step(ctx, tid, inj, "accept preferences; reload; theme kept", q_consent_keep, "works", "none"))
                steps.append(q_step(ctx, tid, inj, "script messages are empty strings", q_messages_empty, "works"))
                steps.append(q_step(ctx, tid, inj, "no raw key appears", q_no_raw_key, "works"))
                steps.append(_probe_step(run_probe(ctx, "FP-LANG-BTN", tid, inj), "English via the button works"))
            elif qid == "Q-03":     # section 12: en.js network error on an English visit
                steps.append({"step": "Persian with the notice; only the failed request", **_evidence_step(ctx, tid, sid, kind, point, inj)})
                steps.append(q_en_retry(ctx, tid, inj))
            elif qid == "Q-09":
                steps.append({"step": "Persian, visible; attempt 1 failed (loader-phase); no page or console error", **_evidence_step(ctx, tid, sid, kind, point, inj)})
                steps.append(q_step(ctx, tid, inj, "the language button switches to English through a new attempt", q_lang_attempt2, "works", query="?lang=en", lang="en"))
                steps.append({"step": "every active probe group passes", "status": "pass", "detail": "run by the S-01-loader failure test (blocked group), all 21 sub-probes"})
            elif qid == "Q-08":
                steps.append(q_motion(ctx, tid, inj))
            elif qid == "Q-10":
                res = run_probe_set(ctx, tid, inj, {})
                steps += [_probe_step(r, tag(p)) for p, r in res.items()]
        finally:
            inj.disarm(ctx.site)
    bad = [s["step"] for s in steps if s["status"] == "fail"] or ([] if steps else ["no steps: a Q sequence without steps is never a pass"])
    # a failed step wins; otherwise any step passing only under a recorded deviation makes the row a deviation pass
    ok = "pass with spec deviation" if any(s["status"] == "pass with spec deviation" for s in steps) else "pass"
    return {"id": qid, "status": "fail" if bad else ok, "outcome": "failed" if bad else ok, "follows": follows,
            "failed_checks": bad, "steps": steps}


def _evidence_step(ctx, tid, sid, kind, point, inj):
    outcome, checks, _ = evidence(ctx, tid, sid, kind, point, inj)
    return {"status": "pass" if outcome == "pass" else "fail", "detail": {n: s for n, (s, _) in checks.items()}}


def q_motion(ctx, tid, inj):
    """Q-08 under decision 9 (a): with motion allowed and motion.js failing, after `load` the AI text card is visible, accepts text and
    submits (the boot script removed `js`, so the blocks show without animation)."""
    c = None
    try:
        c, page, health = fp_page(ctx, 1280, tid, inj)
        rise = page.evaluate(RISE_JS)
        card = page.evaluate(HIDDEN_IN_RISE, "#aiAnalyzeBtn")
        page.fill("#aiProblemInput", HERO_TEXT)
        page.click("#aiAnalyzeBtn")
        answered = poll(page, "() => __w2fp.shown('diagReportCard') && !document.getElementById('aiAnalyzeBtn').disabled", 6000)
        hc, _ = health_check(health.finish())
        ok = not card and all(r["opacity"] == "1" for r in rise) and answered and hc[0] == "pass"
        return {"step": "after load the AI text card is visible, accepts text and submits", "status": "pass" if ok else "fail",
                "detail": {"rise": rise, "ai_card_hidden": card, "answered": answered, "js_on_html": page.evaluate("document.documentElement.classList.contains('js')"), "health": hc[1]}}
    except Exception as e:
        return {"step": "Q-08", "status": "fail", "detail": f"{type(e).__name__}: {e}"[:300]}
    finally:
        if c: c.close()


def run_recovery(ctx):
    return [run_q(ctx, q) for q in Q_SEQ if want(q)]


# Recorded in task 2 on the clean site, Chromium 141, dev target (2026-11-04).


# ----------------------------------------------------------------------------------------------- group: hero (spec 4.1, 7.2; task 5)
# Wraps the global runAiTextDiagnosis (a classic-script global, so app.js's own call goes through it) and counts calls.
HERO_SPY = """() => { if (window.__w2heroCalls !== undefined) return; window.__w2heroCalls = 0; const f = window.runAiTextDiagnosis;
  window.runAiTextDiagnosis = function () { window.__w2heroCalls++; return f.apply(this, arguments); }; }"""
HERO_TEXT = "لپ‌تاپم داغ می‌شود"
HERO_DONE = "() => __w2fp.shown('diagReportCard') && !document.getElementById('aiAnalyzeBtn').disabled && document.activeElement && document.activeElement.id === 'diagReportTitle'"
BUSY_JS = """() => ({hero: [document.getElementById('heroAskBtn').disabled, document.getElementById('heroAskBtn').getAttribute('aria-busy')],
  tool: [document.getElementById('aiAnalyzeBtn').disabled, document.getElementById('aiAnalyzeBtn').getAttribute('aria-busy')],
  region: document.getElementById('diagReportCard').getAttribute('aria-busy')})"""


def _hero_case(ctx, tid, fn, w=1280, h=None):
    c = None
    try:
        c, page, health = fp_page(ctx, w, tid)
        if h: page.set_viewport_size({"width": w, "height": h})
        page.evaluate(HERO_SPY)
        checks = fn(page)
        checks["health"] = health_check(health.finish())[0]
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def _ck(ok, detail):
    return ("pass" if ok else "fail", detail)


def hero_enter_submits_once(page):
    page.fill("#heroAskInput", HERO_TEXT)
    page.press("#heroAskInput", "Enter")
    done = poll(page, HERO_DONE, 8000)
    v = page.input_value("#aiProblemInput"); n = page.evaluate("window.__w2heroCalls")
    return {"copied_unchanged": _ck(v == HERO_TEXT, f"#aiProblemInput = «{v}»"), "one_call": _ck(n == 1, f"runAiTextDiagnosis calls {n}"),
            "answer_and_focus": _ck(done, f"answer shown, busy cleared, focus {page.evaluate('__w2fp.focusId()')}"),
            "hero_keeps_text": _ck(page.input_value("#heroAskInput") == HERO_TEXT, "the hero box keeps the last text (4.1 point 5)"),
            "answer_announced": _ck(poll(page, "() => { const l = document.getElementById('diagReportLive'); return l && l.getAttribute('role') === 'status' && !l.closest('[hidden], .hidden') && l.textContent.includes(document.getElementById('diagReportTitle').textContent.trim()); }", 1500),
                                    "#diagReportLive (role=status, outside the hidden card) holds the answer title and text")}


def hero_empty_blocked(page):
    page.fill("#heroAskInput", "   ")
    page.press("#heroAskInput", "Enter")
    page.wait_for_timeout(300)
    n = page.evaluate("window.__w2heroCalls"); f = page.evaluate("__w2fp.focusId()")
    d = page.get_attribute("#heroAskInput", "aria-describedby") or ""
    return {"no_call": _ck(n == 0, f"calls {n}"), "hint_visible": _ck(page.evaluate("__w2fp.vis('#heroAskHint')"), "#heroAskHint shown"),
            "hint_linked": _ck("heroAskHint" in d.split(), f"aria-describedby «{d}»"), "focus_stays": _ck(f == "heroAskInput", f"focus {f}")}


def hero_double_submit_blocked(page):
    page.fill("#heroAskInput", HERO_TEXT)
    t = page.evaluate("""() => { const b = document.getElementById('heroAskInput'); const t0 = performance.now();
      for (let i = 0; i < 2; i++) b.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));
      return performance.now() - t0; }""")
    page.keyboard.press("Enter")     # and a real third press while busy
    during = page.evaluate(BUSY_JS)
    done = poll(page, HERO_DONE, 8000)
    after = page.evaluate(BUSY_JS); n = page.evaluate("window.__w2heroCalls")
    busy = during["hero"] == [True, "true"] and during["tool"] == [True, "true"] and during["region"] == "true"
    clear = after["hero"][0] is False and after["tool"][0] is False and "true" not in (after["hero"][1], after["tool"][1], after["region"])
    return {"two_presses_within_50ms": _ck(t < 50, f"{t:.1f} ms"), "one_call": _ck(n == 1, f"calls {n}"),
            "busy_together": _ck(busy, f"during {during}"), "cleared_together": _ck(done and clear, f"after {after}")}


def hero_chip_no_submit(page):
    y0 = page.evaluate("scrollY")
    page.evaluate("document.querySelector('.pp-chip[data-problem=\"fan\"]').click()")
    page.wait_for_timeout(300)
    s = page.evaluate("""() => ({box: document.getElementById('heroAskInput').value, scr: document.getElementById('heroScreen').dataset.problem,
      head: document.getElementById('heroScanHead').textContent, tool: document.getElementById('aiProblemInput').value, y: scrollY,
      calls: window.__w2heroCalls, label: document.querySelector('.pp-chip[data-problem="fan"]').textContent.trim()})""")
    return {"box_holds_chip": _ck(s["box"] == s["label"], f"box «{s['box']}»"), "laptop_and_scan": _ck(s["scr"] == "fan" and s["label"] in s["head"], f"screen {s['scr']}, head «{s['head']}»"),
            "no_submit": _ck(s["calls"] == 0 and s["tool"] == "", f"calls {s['calls']}, tool input «{s['tool']}»"), "no_scroll": _ck(s["y"] == y0, f"scrollY {y0} -> {s['y']}")}


def hero_reduced_motion_jump(page):
    page.emulate_media(reduced_motion="reduce")
    page.fill("#heroAskInput", HERO_TEXT)
    page.evaluate("""() => { const ys = window.__w2ys = [scrollY]; (function f() { if (ys[ys.length - 1] !== scrollY) ys.push(scrollY);
      if (ys.length < 50) requestAnimationFrame(f); })(); }""")
    page.press("#heroAskInput", "Enter")
    done = poll(page, HERO_DONE, 8000); page.wait_for_timeout(200)
    ys = page.evaluate("window.__w2ys")
    # a jump: scrollY takes one new value per scroll call (at most two: to the tool, then to the answer), never a run of in-between frames
    return {"answer": _ck(done, "answer shown and focused"), "instant": _ck(len(ys) >= 2 and len(ys) <= 3, f"distinct scrollY values per frame {ys}")}


def hero_phone_ask_in_first_screen(page):
    # owner 2026-12-06: phone order is title, description, laptop, chips, ask box, then the rest; the ask box no longer has to fit the first screen
    order = page.evaluate("""() => [document.getElementById('heroTitle'), document.getElementById('heroLead'), document.querySelector('#overview .pp-stage-art'),
        ...['heroChips', 'heroAskForm', 'heroTrust', 'heroScan'].map(id => document.getElementById(id))].map(e => e.getBoundingClientRect().top)""")
    return {"phone_order": _ck(order == sorted(order), f"tops h1, paragraph, laptop, chips, ask box, trust line, scan card {[round(x) for x in order]}")}


HERO_TESTS = {"hero_enter_submits_once": hero_enter_submits_once, "hero_empty_blocked": hero_empty_blocked,
              "hero_double_submit_blocked": hero_double_submit_blocked, "hero_chip_no_submit": hero_chip_no_submit,
              "hero_reduced_motion_jump": hero_reduced_motion_jump}


def run_hero(ctx):
    out = [_hero_case(ctx, tid, fn) for tid, fn in HERO_TESTS.items()]
    out.append(_hero_case(ctx, "hero_phone_ask_in_first_screen", hero_phone_ask_in_first_screen, 375))
    return out


# ----------------------------------------------------------------------------------------------- status tiles (task 6)
TILES_JS = r"""(theme) => {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  const out = {}, vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const glyph = el => [...el.querySelectorAll('.pp-st-ic > svg')].filter(vis).map(s => s.dataset.g);
  const snap = (id) => { const t = document.getElementById(id), cs = getComputedStyle(t);
    return {text: t.innerText.replace(/\s+/g, ' ').trim(), bg: cs.backgroundColor, glyph: glyph(t), shadow: cs.boxShadow}; };
  setPresenceOnline(2);  out.online = snap('stripPresence');
  const d = document.getElementById('stripPresenceDot'); out.dot = getComputedStyle(d).backgroundColor; out.dotBox = d.getBoundingClientRect().toJSON();
  setPresenceOnline(0);  out.offline = snap('stripPresence');
  setPresenceOnline(null); out.unknown = snap('stripPresence');
  out.office = snap('stripOffice'); out.officeOpen = document.getElementById('stripOfficeIc').dataset.open;
  out.place = (() => { const a = document.querySelector('#stripOffice ~ a.pp-tile'); const cs = getComputedStyle(a); return {text: a.innerText.trim(), bg: cs.backgroundColor, radius: cs.borderRadius}; })();
  out.radius = getComputedStyle(document.getElementById('stripPresence')).borderRadius;
  return out; }"""


def tiles_status_not_colour_only(page):
    checks = {}
    for theme, want_dot, want_tile in (("light", (21, 128, 76), (227, 244, 234)), ("dark", (61, 220, 151), (16, 52, 42))):
        r = page.evaluate(TILES_JS, theme)
        dot, _ = _rgb(r["dot"]); tile, _ = _rgb(r["online"]["bg"])
        ratio = contrast(dot, tile)
        checks[f"{theme}_online_dot"] = _ck(dot == want_dot and tile == want_tile and ratio >= (4.3 if theme == "light" else 7.5),
                                           f"dot {r['dot']} on tile {r['online']['bg']} = {ratio:.2f}:1")
        # text and an icon carry every state; the three presence states differ in both
        sts = [r["online"], r["offline"], r["unknown"]]
        checks[f"{theme}_text_per_state"] = _ck(all(s["text"] for s in sts) and len({s["text"] for s in sts}) == 3,
                                               "; ".join(s["text"][:30] for s in sts))
        checks[f"{theme}_icon_per_state"] = _ck(all(len(s["glyph"]) == 1 for s in sts) and len({s["glyph"][0] for s in sts}) == 3,
                                               f"glyphs {[s['glyph'] for s in sts]}")
        checks[f"{theme}_tint_per_state"] = _ck(len({s["bg"] for s in sts}) == 3, f"tile fills {[s['bg'] for s in sts]}")
        checks[f"{theme}_office_text_icon"] = _ck(bool(r["office"]["text"]) and len(r["office"]["glyph"]) == 1, f"«{r['office']['text'][:30]}» {r['office']['glyph']}")
        checks[f"{theme}_shape"] = _ck(r["radius"] == "24px" and r["online"]["shadow"] == "none" and r["place"]["radius"] == "24px",
                                      f"radius {r['radius']}, shadow {r['online']['shadow']}")
    return checks


TILES_TESTS = {"tiles_status_not_colour_only": tiles_status_not_colour_only}


def run_tiles(ctx):
    return [_hero_case(ctx, tid, fn) for tid, fn in TILES_TESTS.items()] + \
           [_hero_case(ctx, tid + "_375", fn, 375) for tid, fn in TILES_TESTS.items()]


# ----------------------------------------------------------------------------------------------- help tabs (task 7, spec 7.1, C6)
TABS_STATE_JS = r"""() => { const tabs = [...document.querySelectorAll('#helpTabs [role="tab"]')];
  const on = tabs.filter(t => t.getAttribute('aria-selected') === 'true');
  return {on: on.map(t => t.id), tabindex: tabs.map(t => t.tabIndex), focus: document.activeElement.id,
          shown: tabs.filter(t => !document.getElementById(t.getAttribute('aria-controls')).hidden).map(t => t.id),
          dots: [...document.querySelectorAll('#get-help .pp-tab-dot')].map(d => d.classList.contains('is-on'))}; }"""
HELP_IDS = ["helpTab-ai", "helpTab-soft", "helpTab-hard", "helpTab-track"]


def _tabs_sync(st, want, focus=True):
    i = HELP_IDS.index(want)
    ok = st["on"] == [want] and st["shown"] == [want] and st["tabindex"] == [0 if k == i else -1 for k in range(4)] \
        and (not focus or st["focus"] == want) and (not st["dots"] or st["dots"] == [k == i for k in range(4)])
    return _ck(ok, f"want {want}: {st}")


def tabs_state_sync(page):
    out = {}
    page.click("#helpTab-soft"); out["click"] = _tabs_sync(page.evaluate(TABS_STATE_JS), "helpTab-soft")
    for key, want in (("ArrowLeft", "helpTab-hard"), ("ArrowRight", "helpTab-soft"), ("End", "helpTab-track"), ("Home", "helpTab-ai"),
                      ("ArrowRight", "helpTab-track"), ("ArrowLeft", "helpTab-ai"), ("ArrowDown", "helpTab-soft"), ("ArrowUp", "helpTab-ai")):
        page.keyboard.press(key); out[f"{key}_{want}"] = _tabs_sync(page.evaluate(TABS_STATE_JS), want)
    page.focus("#helpTab-hard"); page.keyboard.press("Enter"); out["enter"] = _tabs_sync(page.evaluate(TABS_STATE_JS), "helpTab-hard")
    page.focus("#helpTab-track"); page.keyboard.press(" "); out["space"] = _tabs_sync(page.evaluate(TABS_STATE_JS), "helpTab-track")
    return out


def tabs_arrows_follow_direction(page):
    page.focus("#helpTab-ai"); page.keyboard.press("ArrowRight")
    rtl = page.evaluate(TABS_STATE_JS)
    page.evaluate("document.documentElement.dir = 'ltr'")
    page.focus("#helpTab-ai"); page.click("#helpTab-ai"); page.keyboard.press("ArrowRight")
    ltr = page.evaluate(TABS_STATE_JS)
    page.keyboard.press("ArrowLeft"); ltr_back = page.evaluate(TABS_STATE_JS)
    page.evaluate("document.documentElement.dir = 'rtl'")
    return {"rtl_right_is_previous": _tabs_sync(rtl, "helpTab-track"), "ltr_right_is_next": _tabs_sync(ltr, "helpTab-soft"),
            "ltr_left_is_previous": _tabs_sync(ltr_back, "helpTab-ai")}


HELP_LAYOUT_JS = r"""() => { const l = document.getElementById('helpTabs'), de = document.documentElement;
  const cards = [...l.querySelectorAll('[role="tab"]')].map(t => t.getBoundingClientRect());
  const panel = [...document.querySelectorAll('#get-help [role="tabpanel"]')].find(p => !p.hidden).getBoundingClientRect(), r = l.getBoundingClientRect();
  return {sw: l.scrollWidth, cw: l.clientWidth, page: [de.scrollWidth, de.clientWidth], guard: [getComputedStyle(de).overflowX, getComputedStyle(document.body).overflowX],
          tops: cards.map(c => Math.round(c.top)), rights: cards.map(c => Math.round(c.right)), list: [Math.round(r.left), Math.round(r.right), Math.round(r.bottom)],
          panel: [Math.round(panel.left), Math.round(panel.right), Math.round(panel.top)],
          nav: document.querySelectorAll('#get-help .pp-tabs-nav, #get-help .pp-tabs-dots').length}; }"""


def tabs_phone_layout(page):
    """phase 3 split: on a phone the four cards stand 2 × 2 and the panel sits under them; no row scrolls, the page never scrolls sideways."""
    r0 = page.evaluate(HELP_LAYOUT_JS)
    page.focus("#helpTab-ai"); page.keyboard.press("End")
    r1 = page.evaluate(HELP_LAYOUT_JS)
    return {"two_by_two": _ck(len(set(r0["tops"])) == 2 and r0["sw"] <= r0["cw"] + 1, f"card tops {r0['tops']}, list {r0['sw']} <= {r0['cw']}"),
            "starts_inline_start": _ck(r0["rights"][0] >= r0["list"][1] - 24, f"first card right {r0['rights'][0]} vs list right {r0['list'][1]} (RTL)"),
            "panel_below": _ck(r0["panel"][2] >= r0["list"][2], f"panel top {r0['panel'][2]} >= list bottom {r0['list'][2]}"),
            "page_no_hscroll": _ck(r1["page"][0] <= r1["page"][1] and "clip" in r1["guard"], f"scrollWidth/clientWidth {r1['page']}, overflow-x html/body {r1['guard']}"),
            "end_selects_last": _ck(page.evaluate(TABS_STATE_JS)["on"] == ["helpTab-track"], "after End: helpTab-track")}


def tabs_layout_by_width(page):
    """phase 3 split: ≤ 860 px 2 × 2 cards with the panel below; wider, one column of cards on the inline start with the panel beside it.
    The old prev/next buttons and dots are gone at every width."""
    out = {}
    for w in (375, 768, 1024, 1280):
        page.set_viewport_size({"width": w, "height": VIEWPORT_H[w]}); page.wait_for_timeout(250)
        r = page.evaluate(HELP_LAYOUT_JS)
        if w <= 768:
            out[f"stacked_{w}"] = _ck(len(set(r["tops"])) == 2 and r["panel"][2] >= r["list"][2], f"tops {r['tops']}, panel top {r['panel'][2]}, list bottom {r['list'][2]}")
        else:
            out[f"split_{w}"] = _ck(len(set(r["tops"])) == 4 and len(set(r["rights"])) == 1 and r["panel"][1] <= r["list"][0],
                                   f"tops {r['tops']}, rights {r['rights']}, panel right {r['panel'][1]} <= list left {r['list'][0]} (RTL)")
        out[f"no_old_nav_{w}"] = _ck(r["nav"] == 0, f"{r['nav']} prev/next or dots elements")
        out[f"page_no_hscroll_{w}"] = _ck(r["page"][0] <= r["page"][1], f"scrollWidth/clientWidth {r['page']}")
    return out


def tabs_drawings(page):
    d = page.evaluate("""() => [...document.querySelectorAll('#helpTabs [role="tab"]')].map(t => { const s = t.querySelector('.pp-help-ic svg'), b = t.querySelector('.pp-help-ic');
      return s ? {bytes: new Blob([s.outerHTML]).size, hidden: b.getAttribute('aria-hidden'), text: s.querySelectorAll('text').length + (s.textContent.trim() ? 1 : 0),
                  box: [b.getBoundingClientRect().width, b.getBoundingClientRect().height]} : null; })""")
    ok = all(x and x["bytes"] <= 6144 and x["hidden"] == "true" and x["text"] == 0 for x in d)
    return {"svg_le_6kb_decorative": _ck(ok, f"{d}"), "fixed_boxes": _ck(all(x and x["box"] == d[0]["box"] for x in d), f"boxes {[x and x['box'] for x in d]}")}


def run_tabs(ctx):
    return [_hero_case(ctx, "tabs_state_sync", tabs_state_sync), _hero_case(ctx, "tabs_state_sync_375", tabs_state_sync, 375),
            _hero_case(ctx, "tabs_arrows_follow_direction", tabs_arrows_follow_direction),
            _hero_case(ctx, "tabs_phone_layout", tabs_phone_layout, 375),
            _hero_case(ctx, "tabs_layout_by_width", tabs_layout_by_width, 375),
            _hero_case(ctx, "tabs_drawings", tabs_drawings)]


# ----------------------------------------------------------------------------------------------- remote support (task 8, spec C8, 7.2, 8)
REMOTE_STEPS = [("درخواست بده", "اسم، شماره و مشکلت را بنویس؛ یک کد پیگیری می‌گیری."),
                ("اتصال با اجازهٔ تو", "کارشناس از راهی که خودت انتخاب کردی (تماس یا پیام‌رسان) با تو در ارتباط است؛ AnyDesk یا درسان‌دسک را باز می‌کنی و شناسه و کد یک‌بارمصرف را فقط به همان کارشناس می‌گویی."),
                ("حل مشکل یا ارجاع", "اگر از راه دور حل نشد، آوردن دستگاه به دفتر یا آمدن کارشناس پیش تو را هماهنگ می‌کنیم.")]
REMOTE_JS = r"""() => { const S = document.getElementById('remote-support'), V = e => __w2fp.vis(e);
  const has = t => [...S.querySelectorAll('*')].some(e => V(e) && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.includes(t)));
  const link = h => [...S.querySelectorAll(`a[href="${h}"]`)].map(a => { const r = a.getBoundingClientRect();
    return {vis: V(a), blank: a.target === '_blank', noopener: /\bnoopener\b/.test(a.rel), w: Math.round(r.width), h: Math.round(r.height)}; });
  const list = h => { const c = [...S.querySelectorAll('h3')].find(e => e.textContent.trim().endsWith(h)), d = c && c.closest('details'); if (d) d.open = true; const li = c ? [...c.closest('.pp-card').querySelectorAll('li')] : [];   // the 7 cases sit in 3 grouped lists
    return {head: !!c && V(c), items: li.filter(V).length}; };
  return {steps: [...S.querySelectorAll('#remoteSteps .pp-step')].map(b => [V(b), b.querySelector('b').textContent.trim(), b.querySelector('.pp-step-body > span:not(.pp-step-bar)').textContent.trim()]),
          permission: has('اتصال فقط با اجازهٔ تو'), code: has('کد یک‌بارمصرف'),
          anydesk: link('https://anydesk.com/en/all-platforms'), dorsandesk: link('https://dorsandesk.ir/'),
          notPossible: list('کی اتصال از راه دور ممکن نیست؟'), safety: list('برای امنیت خودت:')}; }"""


def remote_content_intact(page):
    r = page.evaluate(REMOTE_JS)
    link_ok = lambda ls: len(ls) >= 1 and all(l["vis"] and l["blank"] and l["noopener"] and l["w"] >= 44 and l["h"] >= 44 for l in ls)
    return {"three_steps": _ck(r["steps"] == [[True, b, s] for b, s in REMOTE_STEPS], f"{r['steps']}"),
            "permission": _ck(r["permission"], "«اتصال فقط با اجازهٔ تو» visible"), "one_time_code": _ck(r["code"], "«کد یک‌بارمصرف» visible"),
            "anydesk": _ck(link_ok(r["anydesk"]), f"{r['anydesk']}"), "dorsandesk": _ck(link_ok(r["dorsandesk"]), f"{r['dorsandesk']}"),
            "not_possible_7": _ck(r["notPossible"] == {"head": True, "items": 7}, f"{r['notPossible']}"),
            "safety_5": _ck(r["safety"] == {"head": True, "items": 5}, f"{r['safety']}")}


INTRO_JS = r"""() => { const p = document.querySelector('#remote-support .pp-remote-intro'); if (!p) return null;
  const q = s => p.querySelector(s), R = e => e ? e.getBoundingClientRect() : null, h2 = q('h2'), cs = getComputedStyle(p);
  const btn = q('.pp-btn[data-onclick="openRemoteModal()"]'), more = q('a.pp-btn-line[href="#remoteSteps"]'), art = q('.pp-remote-art');
  const box = e => e && [Math.round(R(e).width), Math.round(R(e).height)];
  return {radius: cs.borderTopLeftRadius, bg: cs.backgroundColor, h2: h2 && h2.id, centred: h2 && getComputedStyle(h2).textAlign,
          btn: btn && btn.textContent.trim(), more: more && more.textContent.trim(), btnBox: box(btn), moreBox: box(more),
          art: art && {vis: __w2fp.vis(art), hidden: art.getAttribute('aria-hidden'), top: R(art).top, h: R(art).height,
                       btnBottom: Math.max(R(btn).bottom, R(more).bottom), ih: innerHeight}}; }"""


def remote_intro_panel(page):
    r = page.evaluate(INTRO_JS)
    if not r:
        return {"panel": _ck(False, "no #remote-support .pp-remote-intro")}
    out = {"panel": _ck(r["radius"] == "32px" and r["h2"] == "remoteTitle" and r["centred"] == "center", f"radius {r['radius']}, bg {r['bg']}, h2 {r['h2']} {r['centred']}"),
           "buttons": _ck(r["btn"] == "ثبت درخواست ریموت" and r["more"] == "قدم‌ها را ببین" and all(min(b) >= 44 for b in (r["btnBox"], r["moreBox"])),
                          f"«{r['btn']}» {r['btnBox']}, «{r['more']}» {r['moreBox']}")}
    page.click("#remote-support .pp-remote-intro a.pp-btn-line")
    page.wait_for_timeout(900)
    s = page.evaluate("""() => { const t = document.getElementById('remoteSteps').getBoundingClientRect().top, h = document.getElementById('mainHeader').getBoundingClientRect().bottom;
                          return [Math.round(t), Math.round(h), innerHeight]; }""")
    out["see_steps_scrolls"] = _ck(s[1] <= s[0] < s[2] - 100, f"#remoteSteps top {s[0]}, header bottom {s[1]}, viewport {s[2]}")
    page.click("#remote-support .pp-remote-intro .pp-btn[data-onclick='openRemoteModal()']")
    out["request_opens_modal"] = _ck(poll(page, "() => __w2fp.shown('remoteModal')", 1500), "#remoteModal shown")
    return out


def remote_drawing_phone_cap(page):
    r = page.evaluate(INTRO_JS)
    a = r and r["art"]
    return {"drawing": _ck(bool(a) and a["vis"] and a["hidden"] == "true", f"{a}"),
            "cap_30pct": _ck(bool(a) and a["h"] <= 0.30 * a["ih"] + 0.5, a and f"height {a['h']:.1f} vs 30% of {a['ih']} = {0.3 * a['ih']:.1f}"),
            "below_button": _ck(bool(a) and a["top"] >= a["btnBottom"] - 0.5, a and f"drawing top {a['top']:.1f}, buttons bottom {a['btnBottom']:.1f}")}


DROPS_JS = """() => { const out = []; let seen = 0;
  const lines = el => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].filter(b => b.width > 1).map(b => Math.round(b.top / 4))).size; };
  for (const t of document.querySelectorAll('[aria-haspopup="listbox"][id$="-trigger"]')) { const key = t.id.slice(0, -8), box = document.getElementById(key + '-menu');
    if (!t.offsetWidth) continue;
    const label = document.getElementById(key + '-label'), arrow = document.getElementById(key + '-arrow');
    for (const o of box.querySelectorAll('[role=option]')) { const text = o.querySelector('span').textContent.trim(); label.textContent = text; seen++;
      const a = arrow.getBoundingClientRect(), l = label.getBoundingClientRect(), h = t.getBoundingClientRect().height;
      if (lines(label) !== 1 || h > 52 || a.width < 14 || Math.min(a.right, l.right) - Math.max(a.left, l.left) > 0.5) out.push([key, text, 'field', lines(label), Math.round(h)]);
      if (innerWidth >= 375 && label.scrollWidth > label.clientWidth + 1) out.push([key, text, 'cut']);
      box.classList.remove('hidden'); const s = o.querySelector('span'); if (lines(s) !== 1 || innerWidth >= 375 && s.scrollWidth > s.clientWidth + 1) out.push([key, text, 'option', lines(s)]); box.classList.add('hidden'); } }
  return { seen, out }; }"""


def remote_dropdowns_one_line(page):
    """Owner, 2026-12-24: no dropdown shows its text on more than one line. Every option of every dropdown, in the field and in the list; from 375 px nothing is cut either."""
    out = {}
    for w in (1280, 640, 375, 320):
        page.set_viewport_size({"width": w, "height": 900}); page.evaluate("openRemoteModal()"); page.wait_for_timeout(250)
        r = page.evaluate(DROPS_JS); page.evaluate("closeRemoteModal(); openAiSettingsModal()"); page.wait_for_timeout(150)
        a = page.evaluate(DROPS_JS); page.evaluate("closeAiSettingsModal()")
        out[f"w{w}"] = _ck(r["seen"] >= 8 and a["seen"] >= 3 and not r["out"] and not a["out"], f"{r['seen']}+{a['seen']} options; {(r['out'] + a['out'])[:4]}")
    return out


def booking_steps(page):
    """The booking window by real clicks: what, where, when, contact and back again; one progress mark, 44 px targets, nothing cut or scrolled inside the window; the address goes out with plate and unit."""
    STEP = """() => { const v = ['bookingStep1', 'bookingStepWhere', 'bookingStep2', 'bookingStep3', 'bookingStep4'].filter(i => __w2fp.shown(i)), win = document.querySelector('#bookingModal > div'),
      p = document.getElementById('bookProg'), cur = [...p.children].findIndex(l => l.getAttribute('aria-current') === 'step'), el = document.getElementById(v[0]);
      const small = [...win.querySelectorAll('button, a[href], input, textarea')].filter(e => e.offsetWidth && !e.closest('#calDaysGrid') && !e.matches('[type=checkbox]') && !e.closest('p')).filter(e => { const b = e.getBoundingClientRect(); return b.width < 43.5 || b.height < 43.5; }).map(e => e.id || e.textContent.trim().slice(0, 20));
      const inner = [...win.querySelectorAll('*')].filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1 && e.tagName !== 'TEXTAREA').length;
      const wide = [...win.querySelectorAll('.pp-win-ft button, .pp-prog li')].filter(e => e.offsetWidth && e.scrollWidth > e.clientWidth + 1).length;
      return { v, cur, small, inner, wide, side: document.documentElement.scrollWidth - innerWidth, under: !p.hidden && p.previousElementSibling?.tagName === 'H3' && el.contains(p) }; }"""
    out, sent = {}, []
    page.route("**/api/requests", lambda r: (sent.append(json.loads(r.request.post_data)), r.fulfill(status=201, json={"code": "PC-ABC123"}))[1] if r.request.method == "POST" else r.fallback())
    good = lambda s, name, i: s["v"] == [name] and s["cur"] == i and s["under"] and not s["small"] and not s["inner"] and not s["wide"] and s["side"] <= 0
    page.evaluate("() => openBookingModal()"); poll(page, "() => document.querySelector('#bookServices details[data-group=hardware]')", 3000)
    page.click("#bookServices details[data-group=hardware] summary"); page.locator("#bookServices details[data-group=hardware] li input").nth(1).check(); s = page.evaluate(STEP)
    out["what"] = _ck(good(s, "bookingStep1", 0) and page.evaluate("() => svcPicked('onsite').map(x => x.name).join()") == "ارتقای رم", str(s))
    page.click('[data-onclick="bookingStep1Next()"]'); s = page.evaluate(STEP)
    out["where"] = _ck(good(s, "bookingStepWhere", 1) and not page.is_visible("#bookAddressInput"), str(s))
    page.check('input[name="bookVisitChoice"][value="visit"]'); page.click('[data-onclick="bookingWhereNext()"]')
    out["address_needed"] = _ck(page.is_visible("#bookingStepWhere") and page.is_visible("#bookAddressError") and page.is_visible("#bookHoodError") and page.evaluate("document.activeElement.id") == "bookHoodInput", "the errors are next to the fields and the first one has focus")
    page.fill("#bookHoodInput", "محلهٔ نمونه"); page.fill("#bookAddressInput", "خیابان نمونه"); s = page.evaluate(STEP)
    out["visit"] = _ck(good(s, "bookingStepWhere", 1) and not page.is_visible("#bookAddressError"), str(s))
    page.fill("#bookPlateInput", "۱۲"); page.fill("#bookUnitInput", "۳")
    page.click('[data-onclick="bookingWhereNext()"]'); s = page.evaluate(STEP); out["when"] = _ck(good(s, "bookingStep2", 2), str(s))
    page.click("#bookingStep2 .pp-win-ft button:first-child"); out["back_keeps"] = _ck(page.is_visible("#bookingStepWhere") and page.input_value("#bookPlateInput") == "۱۲", "back shows the address again")
    page.click('[data-onclick="bookingWhereNext()"]'); page.click("#bookingStep2 .pp-win-ft button:last-child"); s = page.evaluate(STEP); out["contact"] = _ck(good(s, "bookingStep3", 3), str(s))
    page.fill("#bookNameInput", "Sara Test"); page.fill("#bookPhoneInput", "09121234567")
    for i in ("Charger", "Backup", "Password"): page.check(f"#checkIntake{i}")
    page.click("#bookSubmitBtn"); done = poll(page, "() => __w2fp.shown('bookingStep4')", 3000)
    a = sent and sent[0].get("address")
    out["sent"] = _ck(done and a == "خیابان نمونه، پلاک ۱۲، واحد ۳" and not page.is_visible("#bookProg"), f"done {done} address «{a}»")
    page.evaluate("() => { closeBookingModal(); document.querySelector('input[name=bookVisitChoice][value=office]').click(); }"); page.unroute("**/api/requests")
    return out


def service_pick(page):
    """Choosing services: the keyboard stays inside when the list is drawn again, one window's choices don't reach the other window's next request, ten at most, and a problem chosen elsewhere goes along in words when there is no list."""
    e, out = page.evaluate, {}
    n = lambda t: e(f"svcBody('{t}').length")
    e("openBookingModal('ssd')"); poll(page, "() => svcBody('onsite').length === 1", 3000)
    i = e("(svcCount(svcBody('onsite')[0].id, 1), svcBody('onsite')[0].id)"); page.focus(f"#bookServices-{i}-minus"); page.keyboard.press("Enter"); at = e("document.activeElement.id")
    out["focus_after_the_last_minus"] = _ck(at == f"bookServices-{i}" and e("svcBody('onsite')[0].count") == 1, at)
    page.focus("#bookServices-g-network"); e("renderServicePicks()"); out["focus_on_a_group"] = _ck(e("document.activeElement.id") == "bookServices-g-network", e("document.activeElement.id"))
    e("closeBookingModal(); openRemoteModal()"); out["booking_choice_stays_there"] = _ck(n("remote") == 0, str(n("remote")))
    e("svcToggle(SERVICES.find(s => s.place === 'any').id); closeRemoteModal(); openRemoteModal()"); out["opened_again_keeps"] = _ck(n("remote") == 1, str(n("remote")))
    e("(svcNone(), SERVICES.filter(s => s.place === 'any').slice(0, 10).forEach(s => svcToggle(s.id)))"); e("document.querySelector('#remoteServices .pp-svc-go').click()"); out["ten_at_most"] = _ck(n("onsite") == 10 and page.is_visible("#bookServices"), str(n("onsite")))
    e("closeBookingModal(); SERVICES = null; listState = 'fail'; openBookingModal('ssd')"); first = page.input_value("#bookOtherServiceInput"); e("closeBookingModal(); openBookingModal('thermal')"); then = page.input_value("#bookOtherServiceInput")
    out["no_list_says_it_in_words"] = _ck(first and then and first != then and e("document.querySelectorAll('#bookServices input').length") == 1, f"{first} | {then}")
    return out


def run_booking(ctx):
    return [_hero_case(ctx, "service_pick", service_pick)] + [_hero_case(ctx, f"booking_steps_{w}", booking_steps, w) for w in (1280, 375, 320)] + [_en_run(ctx, f"booking_steps_en_{w}", booking_steps, w) for w in (1280, 320)]


FAKE_FRAME = """<!doctype html><script>window.log = []; let at; const tell = m => parent.postMessage(m, '*');
addEventListener('message', e => { log.push(e.data); const d = e.data; if (d.type === 'init') { at = d; tell({ type: 'READY' }); } if (d.type === 'go') tell({ type: 'moved', lat: d.lat, lng: d.lng, byUser: false }); if (d.type === 'zoom') tell({ type: 'moved', lat: at.lat, lng: at.lng, byUser: true }); });
tell({ type: 'loaded' });</script>"""


def map_case(ctx, tid, mode, lang="fa", w=1280):
    """The map of a home visit with a fake map service and a fake frame that speaks the real frame's protocol (the real one is tested in test_production_build.py).
    ok: search, move, «جای من», what is sent. nokey / failed: no map, the form works. The page never waits for the map."""
    c = None
    try:
        c, page, health = ctx.page(w, 900, lang=lang, test_id=tid)
        page.__tid = tid; page.set_default_timeout(4000)
        en, calls, sent = lang == "en", [], []
        def api(r):
            u = r.request.url.split("/api/map")[1]; calls.append(u)
            if u == "": return r.fulfill(status=200, json={"key": None if mode == "nokey" else "web.test"})
            if u.startswith("/address"): return r.fulfill(status=200, json={"address": None if "35.66" in u else "تهران، محلهٔ نمونه، خیابان " + ("دوم" if "35.75" in u else "اول"), "neighbourhood": None if "35.66" in u else "ونک" if "35.75" in u else "یوسف‌آباد"})
            return r.fulfill(status=200, json={"items": [] if "zzz" in u else [{"title": "میدان نمونه", "address": "تهران، محلهٔ نمونه", "lat": 35.7, "lng": 51.4}, {"title": "خیابان نمونه", "address": "تهران، محلهٔ دور", "lat": 35.71, "lng": 51.41}]})
        c.route(re.compile(re.escape(ctx.site.origin) + r"/api/map"), api)
        c.route(f"{ctx.site.origin}/map.html", lambda r: r.fulfill(status=200, content_type="text/html", body=FAKE_FRAME.replace("READY", "failed" if mode == "failed" else "ready").replace("tell({ type: 'ready' })", f"setTimeout(() => tell({{ type: 'ready' }}), {16000 if mode == 'slow' else 0})")))
        c.route(f"{ctx.site.origin}/api/requests", lambda r: (sent.append(json.loads(r.request.post_data)), r.fulfill(status=201, json={"code": "PC-ABC123"}))[1] if r.request.method == "POST" else r.fallback())
        c.grant_permissions(["geolocation"], origin=ctx.site.origin); c.set_geolocation({"latitude": 35.75, "longitude": 51.35})
        page.goto(ctx.site.url("?lang=en" if en else ""), wait_until="load"); settle(page); page.evaluate(FP_JS)
        note, addr = (lambda: page.inner_text("#bookMapNote") if page.is_visible("#bookMapNote") else ""), (lambda: page.input_value("#bookAddressInput")); hood = lambda: page.input_value("#bookHoodInput")
        moved = lambda lat, lng: page.frames[-1].evaluate("([lat, lng]) => tell({ type: 'moved', lat, lng, byUser: true })", [lat, lng])
        point = lambda: page.evaluate("bookMap.point()")
        page.evaluate("() => openBookingModal('ram')"); page.click('[data-onclick="bookingStep1Next()"]'); page.wait_for_timeout(200)
        out = {"nothing_before_the_choice": _ck(calls == [], str(calls))}
        page.check('input[name="bookVisitChoice"][value="visit"]')
        if mode == "slow":   # a slow connection: the first tile comes after 16 s, and the map is still there
            out["map_waits"] = _ck(poll(page, "() => 'ready' in document.getElementById('bookMapBox').dataset", 19000) and page.is_visible("#bookMapWrap iframe"), "still shown after 16 s")
            return result(tid, out)
        if mode != "ok":
            page.wait_for_timeout(700)
            out["no_map"] = _ck(not page.is_visible("#bookMapWrap") and page.evaluate("!document.querySelector('#bookMapWrap iframe')"), "map hidden")
            page.check('input[name="bookVisitChoice"][value="office"]'); page.check('input[name="bookVisitChoice"][value="visit"]'); page.wait_for_timeout(500)
            out["asked_again_only_after_a_failure"] = _ck(calls.count("") == (2 if mode == "failed" else 1), str(calls))
            page.fill("#bookHoodInput", "محلهٔ نمونه"); page.fill("#bookAddressInput", "تهران، خیابان نمونه")
        else:
            out["map"] = _ck(poll(page, "() => 'ready' in document.getElementById('bookMapBox').dataset", 3000), "frame ready")
            f = page.evaluate("(() => { const i = document.querySelector('#bookMapWrap iframe'); return [i.getAttribute('sandbox'), i.title]; })()")
            out["sealed_frame"] = _ck(f[0] == "allow-scripts" and len(f[1]) > 5, str(f))
            init = page.frames[-1].evaluate("log[0]"); out["frame_gets_only"] = _ck(sorted(init) == ["dark", "key", "lat", "lng", "type"], str(init))
            page.click("#bookMapIn"); page.wait_for_timeout(200); out["untouched_or_zoomed_is_no_choice"] = _ck(point() is None, str(point()))
            page.evaluate("() => { window.postMessage({ type: 'moved', lat: 35.7, lng: 51.4, byUser: true }, '*'); }"); page.frames[-1].evaluate("() => { tell({ type: 'moved', lat: 'x', lng: 51.4, byUser: true }); tell(null); }"); page.wait_for_timeout(150)
            out["strangers_ignored"] = _ck(point() is None, str(point()))
            page.fill("#bookMapSearch", "نمونه"); page.press("#bookMapSearch", "Enter"); poll(page, "() => document.querySelectorAll('#bookMapList li').length === 2", 2000)
            page.press("#bookMapSearch", "Escape"); esc = page.is_visible("#bookingStepWhere") and not page.is_visible("#bookMapList")
            page.press("#bookMapSearch", "Enter"); poll(page, "() => document.querySelectorAll('#bookMapList li').length === 2", 2000)
            if ctx.shots: page.locator("#bookMapBox").screenshot(path=f"{ctx.shots}/map-{lang}-{w}.png")
            hits = page.evaluate("() => [...document.querySelectorAll('#bookMapList li')].map(l => { const b = l.getBoundingClientRect(), e = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return b.height >= 43.5 && l.contains(e); })")
            page.press("#bookMapSearch", "ArrowDown"); page.press("#bookMapSearch", "ArrowDown"); a = page.get_attribute("#bookMapSearch", "aria-activedescendant"); page.press("#bookMapSearch", "Enter")
            filled = poll(page, "() => document.getElementById('bookAddressInput').value.endsWith('اول')", 3000)
            out["search_by_keyboard"] = _ck(esc and all(hits) and a == "bookMapItem1" and point() == {"lat": 35.71, "lng": 51.41} and filled and hood() == "یوسف‌آباد" and note() != "", f"{esc} {hits} {a} {point()} {addr()} {note()}")
            page.click("#bookMapMe"); ok = poll(page, "() => document.getElementById('bookAddressInput').value.endsWith('دوم')", 3000)
            out["my_location"] = _ck(ok and hood() == "ونک" and point() == {"lat": 35.75, "lng": 51.35}, f"{point()} {addr()}")
            moved(35.66, 51.4); page.wait_for_timeout(900)
            out["old_address_never_with_new_pin"] = _ck(addr() == "" and hood() == "" and ("find the address" if en else "نشانی این نقطه پیدا نشد") in note(), f"{addr()} {note()}")
            page.evaluate("() => { const g = navigator.geolocation; g.real = g.getCurrentPosition; g.getCurrentPosition = ok => { window.lateMe = () => ok({ coords: { latitude: 35.8, longitude: 51.5 } }); }; }")
            page.click("#bookMapMe"); moved(35.74, 51.44); page.evaluate("lateMe()"); page.wait_for_timeout(100)
            out["late_location_ignored"] = _ck(point() == {"lat": 35.74, "lng": 51.44}, str(point())); page.evaluate("() => { delete navigator.geolocation.getCurrentPosition; }")
            page.fill("#bookHoodInput", "محلهٔ خودم"); page.fill("#bookAddressInput", "نشانی خودم در تهران"); n = len(calls); moved(35.7, 51.4); moved(35.701, 51.401); page.wait_for_timeout(1000)
            out["typed_address_kept_and_said"] = _ck(addr() == "نشانی خودم در تهران" and hood() == "محلهٔ خودم" and len(calls) == n and ("is kept" if en else "خودت نوشتی ماند") in note(), f"{addr()} {calls[n:]} {note()}")
            page.fill("#bookHoodInput", ""); moved(35.75, 51.36)
            out["saved_address_and_empty_neighbourhood"] = _ck(poll(page, "() => document.getElementById('bookHoodInput').value === 'ونک'", 3000) and addr() == "نشانی خودم در تهران", f"{addr()} {hood()}")
            page.fill("#bookHoodInput", "محلهٔ خودم")
            moved(35.2, 51.4); page.wait_for_timeout(100); page.click('[data-onclick="bookingWhereNext()"]')
            out["outside_tehran_stops"] = _ck(page.is_visible("#bookingStepWhere") and ("outside" if en else "بیرون از تهران") in note(), note())
            c.set_geolocation({"latitude": 32.6, "longitude": 51.6}); before = point(); page.click("#bookMapMe"); page.wait_for_timeout(500); far = point() == before and note()
            page.evaluate("() => { navigator.geolocation.getCurrentPosition = (a, b) => b({ code: 1 }); }"); page.click("#bookMapMe"); page.wait_for_timeout(100)
            out["location_refused_changes_nothing"] = _ck(bool(far) and note() != far and point() == before, f"{far} / {note()}")
            page.fill("#bookMapSearch", "zzz"); page.press("#bookMapSearch", "Enter"); page.wait_for_timeout(300); out["nothing_found_said"] = _ck(("Nothing" if en else "چیزی پیدا نشد") in note(), note())
            moved(35.72, 51.42); page.wait_for_timeout(800)
        box = page.evaluate("document.documentElement.scrollWidth - innerWidth"); out["fits"] = _ck(box <= 0, str(box))
        page.click('[data-onclick="bookingWhereNext()"]'); page.click("#bookingStep2 .pp-win-ft button:last-child")
        page.fill("#bookNameInput", "Sara Test"); page.fill("#bookPhoneInput", "09121234567")
        for i in ("Charger", "Backup", "Password"): page.check(f"#checkIntake{i}")
        page.click("#bookSubmitBtn"); done = poll(page, "() => __w2fp.shown('bookingStep4')", 3000); loc = sent[0].get("location") if sent else "nothing"
        out["sent"] = _ck(done and sent[0].get("neighbourhood") == ("محلهٔ خودم" if mode == "ok" else "محلهٔ نمونه") and loc == ({"lat": 35.72, "lng": 51.42} if mode == "ok" else None), f"{done} {loc}")
        page.evaluate("() => { closeBookingModal(); openBookingModal('ram'); goToBookingStep('where'); }")
        out["next_request_starts_clean"] = _ck(addr() == "" and hood() == "" and page.evaluate("bookMap.point()") is None, f"{addr()} {page.evaluate('bookMap.point()')}")
        page.check('input[name="bookVisitChoice"][value="office"]')
        page.evaluate("() => { goToBookingStep(2); goToBookingStep(3); }"); page.wait_for_timeout(100)
        for i in ("Charger", "Backup", "Password"): page.check(f"#checkIntake{i}")
        page.click("#bookSubmitBtn"); page.wait_for_timeout(300); poll(page, "() => __w2fp.shown('bookingStep4')", 3000)
        out["office_sends_no_point"] = _ck(len(sent) == 2 and not {"location", "address", "neighbourhood"} & set(sent[1]), str(sent[1:])[:200])
        out["health"] = health_check(health.finish())[0]
        return result(tid, out)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def run_map(ctx):
    return [map_case(ctx, "map_fa_1280", "ok"), map_case(ctx, "map_fa_320", "ok", w=320), map_case(ctx, "map_en_375", "ok", "en", 375), map_case(ctx, "map_nokey", "nokey"), map_case(ctx, "map_failed", "failed", w=375), map_case(ctx, "map_slow", "slow")]

# ----------------------------------------------------------------------------------------------- credit check before a paid option
def credit_case(ctx, tid, mode, lang="fa", w=1280):
    """Home visit and urgent request: sign in, hear whether the credit is enough, buy or take the free choice, go on; the server still decides at sending."""
    c = None
    for a in _allow(ctx, _http_allow(tid, 401, "api/customer/credit-check", "Unauthorized") + _http_allow(tid, 403, "api/customer/credit-check", "Forbidden")
                    + _http_allow(tid, 500, "api/customer/credit-check", "Internal Server Error") + _http_allow(tid, 401, "api/requests", "Unauthorized")
                    + _http_allow(tid, 409, "api/requests", "Conflict") + _http_allow(tid, 403, "api/requests", "Forbidden")
                    + [("requestfailed", "ORIGIN/api/customer/credit-check", "api/customer/credit-check", f"{tid}: no answer in 5 s, so the page stops waiting")]):
        Health.expect(tid, *a)
    try:
        c, page, health = ctx.page(w, 900, lang=lang, test_id=tid)
        page.__tid = tid; page.set_default_timeout(4000)
        en, st = lang == "en", {"fee": 50, "in": True, "have": 0, "free": False, "paying": False, "status": 200, "post": None, "role": "customer"}
        asked, posts, codes = [], [], []
        user = lambda: {"role": st["role"], "phoneNumber": "09121234567", "name": "Sara Test"}
        def check(r):
            asked.append(1)
            if not st["in"]: return r.fulfill(status=401, json={"message": "Unauthorized"})
            if st["role"] != "customer": return r.fulfill(status=403, json={"message": "CUSTOMERS_ONLY"})
            if st["status"] == 0: return None   # no answer at all
            r.fulfill(status=st["status"], json={"available": st["have"], "freeUrgent": st["free"], "paying": st["paying"]} if st["status"] == 200 else {})
        def req(r):
            if r.request.method != "POST": return r.fallback()
            posts.append(json.loads(r.request.post_data))
            if not st["in"]: return r.fulfill(status=401, json={"message": "PHONE_CODE_REQUIRED"})
            if st["role"] != "customer": return r.fulfill(status=403, json={"message": "CUSTOMERS_ONLY"})
            if st["post"]: return r.fulfill(status=409, json={"message": st["post"]})
            r.fulfill(status=201, json={"code": "PC-ABC123"})
        o = ctx.site.origin
        c.route(f"{o}/api/customer/credit-check", check); c.route(f"{o}/api/requests", req)
        c.route(f"{o}/api/presence", lambda r: r.fulfill(status=200, json={"online": 3, "freeNow": 1, "urgentFeeCredits": 30, "urgentMinutes": 15, "visitFeeCredits": 0 if mode == "visit_free" else st["fee"]}))
        c.route(f"{o}/api/auth/get-session", lambda r: r.fulfill(status=200, json={"session": {"id": "s"}, "user": user()} if st["in"] else None))
        c.route(f"{o}/api/auth/sign-out", lambda r: (st.update({"in": False}), r.fulfill(status=200, json={"success": True}))[1])
        c.route(f"{o}/api/auth/phone-number/send-otp", lambda r: (codes.append(json.loads(r.request.post_data)["phoneNumber"]), r.fulfill(status=200, json={}))[1])
        c.route(f"{o}/api/auth/phone-number/verify", lambda r: (st.update({"in": True}), r.fulfill(status=200, json={"status": True, "user": user()}))[1])
        signed_out = "signed_out" in mode or "code_closed" in mode
        st["in"] = not signed_out
        page.goto(ctx.site.url("?lang=en" if en else ""), wait_until="load"); settle(page); page.evaluate(FP_JS); page.evaluate("() => refreshPresence()")
        digits = lambda t: t.translate(str.maketrans("۰۱۲۳۴۵۶۷۸۹", "0123456789"))
        visit = mode.startswith("visit"); box = "#bookCredit" if visit else "#remoteCredit"
        text = lambda: digits(page.inner_text(box)) if page.is_visible(box) else ""
        step = lambda v: poll(page, f"() => document.querySelector('{box}').dataset.step === '{v}' && !document.querySelector('{box}').hidden", 3000)
        cal = lambda ms=3000: poll(page, "() => __w2fp.shown('bookingStep2')", ms)
        where, nxt = (lambda: page.is_visible("#bookingStepWhere")), (lambda: page.click('[data-onclick="bookingWhereNext()"]'))
        back = lambda: page.evaluate("() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); }")
        def to_where(choice="visit"):
            page.evaluate("() => openBookingModal('ram')"); page.click('[data-onclick="bookingStep1Next()"]')
            page.check(f'input[name="bookVisitChoice"][value="{choice}"]')
            if choice == "visit": page.fill("#bookHoodInput", "محلهٔ نمونه"); page.fill("#bookAddressInput", "تهران، خیابان نمونه"); page.fill("#bookPlateInput", "12"); page.fill("#bookUnitInput", "3")
            page.wait_for_timeout(150); asked.clear()   # the chosen service asked once what the customer has; from here on it is the visit cost
        def send_visit():
            page.click("#bookingStep2 .pp-win-ft button:last-child"); page.fill("#bookNameInput", "Sara Test")
            if not page.evaluate("() => document.getElementById('bookPhoneInput').readOnly"): page.fill("#bookPhoneInput", "09121234567")
            for i in ("Charger", "Backup", "Password"): page.check(f"#checkIntake{i}")
            page.click("#bookSubmitBtn")
        kept = lambda: page.evaluate("() => ['bookAddressInput', 'bookPlateInput', 'bookUnitInput'].map(i => document.getElementById(i).value)") == ["تهران، خیابان نمونه", "12", "3"]
        def shot(n):
            if ctx.shots: page.locator(box).scroll_into_view_if_needed(); page.screenshot(path=f"{ctx.shots}/credit-{n}-{lang}-{w}.png")
        def shape():   # nothing wider than the screen; everything to press at least 44 px high
            return page.evaluate("b => [document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll(b + ' :is(a, button, input)')].map(e => e.getBoundingClientRect().height)]", box)
        def code_window():
            ok = poll(page, "() => __w2fp.shown('phoneCodeModal')", 3000); t = page.inner_text("#phoneCodeText") + " " + page.inner_text("#phoneCodeSubmit")
            return ok, t
        def fill():
            if st["in"]: page.evaluate("() => loadCustomerSession()")   # the session's own number is in the form, read-only
            page.evaluate("() => openRemoteModal()"); poll(page, "() => __w2fp.shown('remoteModal')", 1500); page.fill("#remoteNameInput", "Sara Test"); page.fill("#remoteProblemInput", "Printer not found")
            if not st["in"]: page.fill("#remotePhoneInput", "09121234567")
            page.check("#remoteConsentCheck")
        out = {}
        if mode in ("visit_signed_out", "visit_code_closed"):
            st["have"] = 80; to_where(); before = len(asked); nxt()
            out["asks_to_sign_in"] = _ck(before == 0 and step("signin") and where() and "50" in text(), f"{before} {text()}"); shot("signin")
            sh = shape(); out["shape"] = _ck(sh[0] <= 0 and min(sh[1:]) >= 43.5, str(sh))
            out["focus_in_the_field"] = _ck(page.evaluate("() => document.activeElement.id") == "bookCreditPhone", page.evaluate("() => document.activeElement.id"))
            page.fill(box + " input", "0912"); page.click(box + " button")
            out["wrong_number_said"] = _ck(page.is_visible("#bookCreditPhoneError") and not codes, str(codes))
            page.evaluate("() => refreshPresence()"); page.wait_for_timeout(200)
            out["poll_keeps_typing"] = _ck(page.input_value(box + " input") == "0912", page.input_value(box + " input"))
            page.fill(box + " input", "۰۹۱۲۱۲۳۴۵۶۷"); page.press(box + " input", "Enter"); ok, t = code_window(); page.wait_for_timeout(700)
            out["code_window"] = _ck(ok and codes == ["09121234567"] and ("credit" if en else "اعتبار") in t and ("request" if en else "درخواست") not in t, f"{codes} {t}")
            if mode == "visit_code_closed":
                page.press("#phoneCodeInput", "Escape"); page.wait_for_timeout(200)
                out["stays"] = _ck(where() and step("signin") and kept() and page.evaluate("() => document.activeElement.id") == "bookCreditPhone", page.evaluate("() => document.activeElement.id"))
                page.click(box + " button"); code_window(); page.click("#phoneCodeEdit"); page.wait_for_timeout(100)
                out["wrong_number_goes_back"] = _ck(page.evaluate("() => document.activeElement.id") == "bookCreditPhone", page.evaluate("() => document.activeElement.id"))
            else:
                page.fill("#phoneCodeInput", "123456"); page.click("#phoneCodeSubmit")
                out["goes_on_by_itself"] = _ck(cal() and kept(), str(where()))
                send_visit(); done = poll(page, "() => __w2fp.shown('bookingStep4')", 4000)
                out["sent_once_without_a_second_code"] = _ck(done and len(posts) == 1 and len(codes) == 1 and page.is_visible("#bookSuccessPanel"), f"{done} {len(posts)} {codes}")
        elif mode == "visit_short":
            st["have"] = 20; to_where(); nxt(); ok = step("short"); t = text(); shot("short")
            out["numbers"] = _ck(ok and where() and all(x in t for x in ("50", "20", "30")), t)
            href = page.get_attribute(box + " a", "href"); out["buy_link"] = _ck("/dashboard/my/credits?" in href and "need=30" in href and f"lang={lang}" in href and page.get_attribute(box + " a", "target") == "_blank", href)
            tops = page.evaluate("b => [...document.querySelectorAll(b + ' .pp-credit-acts > *')].map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height), getComputedStyle(e).textDecorationLine]; })", box)
            out["buttons_alike"] = _ck(tops[0][1:] == tops[1][1:] == [48, "none"] and (w < 700 or tops[0][0] == tops[1][0]), str(tops))
            out["one_buy_link"] = _ck(not page.is_visible("#bookVisitBuy"), "the note's own link steps back")
            sh = shape(); out["shape"] = _ck(sh[0] <= 0 and min(sh[1:]) >= 43.5, str(sh))
            n = len(asked); back(); back(); back(); page.wait_for_timeout(300); out["no_flood"] = _ck(len(asked) == n, f"{len(asked) - n} within 3 s")
            page.wait_for_timeout(3000); back(); page.wait_for_timeout(300); out["asks_once_on_return"] = _ck(len(asked) == n + 1 and step("short") and where(), str(len(asked) - n))
            c.route("http://127.0.0.1:5173/**", lambda r: r.fulfill(status=200, content_type="text/html", body="<title>portal</title>"))
            went = []
            for how in ("left", "middle", "Enter"):
                with c.expect_page() as pop: page.press(box + " a", "Enter") if how == "Enter" else page.click(box + " a", button=how)
                pop.value.wait_for_load_state(); went.append(pop.value.url); pop.value.close(); page.wait_for_timeout(50)
            out["opens_the_portal_signed_in"] = _ck(went == [href + "#from-site"] * 3 and page.get_attribute(box + " a", "href") == href, str(went))
            st["paying"] = True; page.wait_for_timeout(3000); back(); page.wait_for_timeout(300); out["payment_still_checked_said"] = _ck(len(text()) > len(t) + 20, text()); shot("paying")
            st["status"] = 500; page.wait_for_timeout(3000); back(); page.wait_for_timeout(300); out["failed_return_changes_nothing"] = _ck(step("short") and where(), text())
            st.update(status=200, have=60, paying=False); page.wait_for_timeout(3000); back(); out["bought"] = _ck(step("ok") and "60" in text() and where() and kept(), text()); shot("ok")
            out["focus_kept"] = _ck(page.evaluate("() => document.activeElement.id") == "bookCredit", page.evaluate("() => document.activeElement.id || document.activeElement.tagName"))
            nxt(); out["goes_on"] = _ck(cal(), "calendar")
            page.evaluate("() => closeBookingModal()"); to_where(); st["fee"] = 100; page.evaluate("() => refreshPresence()")
            out["a_new_fee_asks_again"] = _ck(step("short") and "100" in text() and "40" in text(), text())
        elif mode == "visit_sent_then_again":   # the old balance is never shown for the next request
            st["have"] = 80; to_where(); nxt(); cal(); send_visit(); poll(page, "() => __w2fp.shown('bookingStep4')", 4000); page.evaluate("() => closeBookingModal()"); to_where()
            out["no_old_balance"] = _ck(not page.is_visible(box), text())
        elif mode == "visit_fee_unknown":   # the fee's own answer failed: the refusal still ends in the box with a buy link
            to_where(); page.evaluate("() => { VISIT_FEE = 0; renderPresence(); }"); nxt(); cal(); st.update(have=10, post="NOT_ENOUGH_CREDITS"); send_visit()
            out["box_with_buy_link"] = _ck(step("short") and page.is_visible(box + " a"), text())
        elif mode == "visit_language":
            st["have"] = 20; to_where(); nxt(); step("short"); page.evaluate("() => document.getElementById('langToggleBtn').click()"); page.wait_for_timeout(1500); health.lang = "en"
            out["box_in_english"] = _ck("This needs 50 credits" in text(), text())
        elif mode == "urgent_typing":   # a late answer never takes the cursor away from someone who types
            st["have"] = 10; fill(); page.evaluate("() => { const f = window.fetch; window.fetch = (u, o) => String(u).includes('credit-check') ? new Promise(r => setTimeout(r, 900)).then(() => f(u, o)) : f(u, o); }"); page.check("#remoteUrgentCheck"); page.fill("#remoteProblemInput", ""); page.click("#remoteProblemInput"); page.keyboard.type("abc"); step("short"); page.keyboard.type("def")
            out["typing_goes_on"] = _ck(page.input_value("#remoteProblemInput") == "abcdef", page.input_value("#remoteProblemInput"))
        elif mode == "visit_office":
            st["have"] = 20; to_where(); nxt(); step("short"); page.click(box + " button")
            out["free_choice"] = _ck(cal() and page.is_checked('input[name="bookVisitChoice"][value="office"]'), "calendar with the office choice")
            n = len(asked); page.click('#bookingStep2 [data-onclick="goToBookingStep(\'where\')"]'); nxt()
            out["office_never_asks"] = _ck(cal() and len(asked) == n and not page.is_visible(box), str(len(asked) - n))
        elif mode == "visit_free":
            to_where(); nxt(); out["no_fee_no_question"] = _ck(cal() and not asked, str(asked))
        elif mode in ("visit_fails", "visit_slow"):
            st["status"] = 500 if mode == "visit_fails" else 0; to_where(); nxt(); out["goes_on"] = _ck(cal(7000) and len(asked) == 1, str(asked))
        elif mode == "visit_changed_mind":   # the answer of an old question never moves the window
            st["status"] = 0; to_where(); nxt(); step("wait"); page.check('input[name="bookVisitChoice"][value="office"]')
            page.wait_for_timeout(5600); out["stays"] = _ck(where() and not page.is_visible(box), text())
        elif mode == "visit_staff":
            st["role"] = "technician"; to_where(); nxt(); out["goes_on"] = _ck(cal(), "calendar")
            send_visit(); out["refused_at_sending"] = _ck(poll(page, "() => __w2fp.shown('bookSubmitError')", 4000) and len(posts) == 1, str(len(posts)))
        elif mode == "visit_refused_at_sending":
            st["have"] = 80; to_where(); nxt(); cal(); st.update(have=10, post="NOT_ENOUGH_CREDITS"); send_visit()
            ok = step("short"); out["back_with_fresh_numbers"] = _ck(ok and where() and "10" in text() and "40" in text() and kept(), text())
            st.update(have=70, post=None); nxt(); ok = cal(); send_visit(); out["then_sent"] = _ck(ok and poll(page, "() => __w2fp.shown('bookingStep4')", 4000) and len(posts) == 2, str(len(posts)))
        elif mode == "visit_session_ended":
            st["have"] = 80; to_where(); nxt(); cal(); st["in"] = False; send_visit(); ok, t = code_window()
            page.fill("#phoneCodeInput", "123456"); page.click("#phoneCodeSubmit")
            out["code_then_sent_once"] = _ck(ok and ("request" if en else "درخواست") in t and poll(page, "() => __w2fp.shown('bookingStep4')", 4000) and len(posts) == 2 and posts[0]["clientKey"] == posts[1]["clientKey"], f"{len(posts)} {t}")
        elif mode == "urgent_signed_out":
            st["have"] = 40; fill(); page.check("#remoteUrgentCheck"); ok = step("signin"); shot("urgent-signin")
            out["asks_with_the_form_number"] = _ck(ok and page.input_value(box + " input") == "09121234567" and "30" in text(), text())
            page.click("#remoteSubmitBtn"); page.wait_for_timeout(500); out["sending_waits_for_it"] = _ck(not posts and step("signin"), str(len(posts)))
            page.press(box + " input", "Enter"); ok, _ = code_window(); page.fill("#phoneCodeInput", "123456"); page.click("#phoneCodeSubmit")
            out["enough"] = _ck(ok and step("ok") and "40" in text() and not posts, text()); shot("urgent-ok")
            page.click("#remoteSubmitBtn"); out["sent"] = _ck(poll(page, "() => __w2fp.shown('remoteSuccessView')", 4000) and len(posts) == 1 and posts[0].get("urgent") is True and len(codes) == 1, f"{len(posts)} {codes}")
        elif mode == "urgent_short":
            st["have"] = 10; fill(); page.check("#remoteUrgentCheck"); ok = step("short"); t = text(); shot("urgent-short")
            out["numbers"] = _ck(ok and all(x in t for x in ("30", "10", "20")), t); sh = shape(); out["shape"] = _ck(sh[0] <= 0 and min(sh[1:]) >= 43.5, str(sh))
            page.click("#remoteSubmitBtn"); page.wait_for_timeout(600); out["not_sent_while_short"] = _ck(not posts and step("short"), str(len(posts)))
            page.click(box + " button"); page.wait_for_timeout(100)
            out["without_urgent"] = _ck(not page.is_checked("#remoteUrgentCheck") and not page.is_visible(box) and page.input_value("#remoteProblemInput") == "Printer not found" and not posts, text())
            page.click("#remoteSubmitBtn"); out["sent_plain"] = _ck(poll(page, "() => __w2fp.shown('remoteSuccessView')", 4000) and len(posts) == 1 and "urgent" not in posts[0], str(posts)[:200])
        elif mode == "urgent_free":
            st["free"] = True; fill(); page.check("#remoteUrgentCheck"); ok = step("free"); t = text(); shot("urgent-free")
            page.click("#remoteSubmitBtn"); out["free"] = _ck(ok and len(t) > 10 and poll(page, "() => __w2fp.shown('remoteSuccessView')", 4000) and posts[0].get("urgent") is True, t)
        elif mode == "urgent_refused_at_sending":
            st["have"] = 40; fill(); page.check("#remoteUrgentCheck"); step("ok"); st.update(have=5, post="NOT_ENOUGH_CREDITS"); page.click("#remoteSubmitBtn")
            out["same_box"] = _ck(step("short") and "25" in text() and not page.is_visible("#remoteSubmitError"), text())
            st.update(post="CONFLICT", have=40); page.click("#remoteSubmitBtn"); out["other_refusals_still_said"] = _ck(poll(page, "() => __w2fp.shown('remoteSubmitError')", 4000), text())
        elif mode == "urgent_plain":
            fill(); page.click("#remoteSubmitBtn"); out["no_question"] = _ck(poll(page, "() => __w2fp.shown('remoteSuccessView')", 4000) and not asked, str(asked))
        elif mode == "urgent_signed_off":   # a shared computer: the next person never sees the last one's credit
            st["have"] = 10; fill(); page.check("#remoteUrgentCheck"); step("short"); page.evaluate("() => signOutCustomer()"); page.wait_for_timeout(300)
            out["number_gone"] = _ck("10" not in text(), text())
        out["health"] = health_check(health.finish())[0]
        return result(tid, out)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


CREDIT_MODES = ("visit_signed_out", "visit_code_closed", "visit_short", "visit_office", "visit_free", "visit_fails", "visit_slow", "visit_changed_mind", "visit_staff", "visit_sent_then_again", "visit_fee_unknown", "visit_language", "urgent_typing",
                "visit_refused_at_sending", "visit_session_ended", "urgent_signed_out", "urgent_short", "urgent_free", "urgent_refused_at_sending", "urgent_plain", "urgent_signed_off")


def run_credit(ctx):
    return ([credit_case(ctx, f"credit_{m}", m) for m in CREDIT_MODES]
            + [credit_case(ctx, f"credit_{m}_{l}_{w}", m, l, w) for l, w in (("fa", 320), ("en", 375)) for m in ("visit_signed_out", "visit_short", "urgent_signed_out", "urgent_short")])


def remote_form_parts(page):
    """The remote window: three headed parts in order; the contact is a radio group that works with the arrow keys and reaches the request as the same Persian word; a two-line problem box."""
    sent = []
    page.route("**/api/requests", lambda r: (sent.append(json.loads(r.request.post_data)), r.fulfill(status=201, json={"code": "PC-ABC123"}))[1] if r.request.method == "POST" else r.fallback())
    page.evaluate("() => openRemoteModal()"); page.wait_for_timeout(250)
    p = page.evaluate("""() => { const f = document.getElementById('remoteFormView'), order = ['remoteServices', 'remoteProblemInput', 'remoteOsSelect-trigger', 'remoteToolSelect-trigger', 'remoteNameInput', 'remotePhoneInput', 'remoteConsentCheck', 'remoteSubmitBtn'].map(i => document.getElementById(i));
      return { heads: [...f.querySelectorAll('section.pp-part')].filter(s => document.getElementById(s.getAttribute('aria-labelledby'))?.textContent.trim()).length, inOrder: order.every((e, i) => !i || order[i - 1].compareDocumentPosition(e) & 4),
        area: [document.getElementById('remoteProblemInput').tagName, document.getElementById('remoteProblemInput').maxLength], group: document.querySelector('.pp-ways').getAttribute('role'), side: document.documentElement.scrollWidth - innerWidth,
        cut: [...f.querySelectorAll('.pp-way, .pp-win-ft button')].filter(e => e.scrollWidth > e.clientWidth + 3 || e.getBoundingClientRect().height < 43.5).length }; }""")
    page.focus('input[name="remoteChannel"][value="تماس تلفنی"]'); page.keyboard.press("ArrowDown"); page.keyboard.press("ArrowDown")
    value = page.input_value("#remoteChannelSelect")
    page.fill("#remoteNameInput", "Sara Test"); page.fill("#remotePhoneInput", "09121234567"); page.fill("#remoteProblemInput", "خط اول\nخط دوم"); page.check("#remoteConsentCheck"); page.click("#remoteSubmitBtn")
    done = poll(page, "() => __w2fp.shown('remoteSuccessView')", 3000); page.unroute("**/api/requests"); body = json.dumps(sent, ensure_ascii=False)
    return {"three_parts": _ck(p["heads"] == 3 and p["inOrder"] and p["area"] == ["TEXTAREA", 1000] and p["group"] == "radiogroup" and p["side"] <= 0 and not p["cut"], str(p)),
            "contact_by_arrows_and_sent": _ck(value == "تلگرام" and done and len(sent) == 1 and sent[0]["contactMethod"] == "telegram" and sent[0]["description"] == "خط اول\nخط دوم", f"{value} {done} {body[:300]}")}


def run_remote(ctx):
    return [_hero_case(ctx, "remote_content_intact", remote_content_intact), _hero_case(ctx, "remote_content_intact_375", remote_content_intact, 375),
            _hero_case(ctx, "remote_intro_panel", remote_intro_panel), _hero_case(ctx, "remote_intro_panel_375", remote_intro_panel, 375),
            _hero_case(ctx, "remote_drawing_phone_cap", remote_drawing_phone_cap, 375),
            _hero_case(ctx, "remote_dropdowns_one_line", remote_dropdowns_one_line), _en_run(ctx, "remote_dropdowns_one_line_en", remote_dropdowns_one_line),
            _hero_case(ctx, "remote_form_parts", remote_form_parts), _hero_case(ctx, "remote_form_parts_320", remote_form_parts, 320), _en_run(ctx, "remote_form_parts_en_320", remote_form_parts, 320),
            remote_no_server_text(ctx, "fa"), remote_no_server_text(ctx, "en")]


# ----------------------------------------------------------------------------------------------- plans and pricing (task 11)
# The service table (#priceJobs) has its own test: tools/test_site_services.mjs. Every other price, pack and plan text equals the baseline (own text of each element, as the audit extracts it); the calculator answers as before.
PLANS_TEXT_JS = r"""() => { const out = [];
  document.querySelectorAll('#plans, #plans *:not(#creditCalcOut)').forEach(e => { if (e.closest('#priceJobs, #priceNote')) return; const t = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').replace(/\s+/g, ' ').trim(); if (t) out.push(t); });
  return out; }"""
CALC_JS = "() => { const o = document.getElementById('creditCalcOut'); return [o.textContent, o.dataset.state]; }"
# reference outputs of the calculator at BASE 16fcee1 (inputs ۱۲۰, 120, 0, abc)
CALC_REF = {"۱۲۰": ["۸۴۰٬۰۰۰ تومان", "ok"], "120": ["۸۴۰٬۰۰۰ تومان", "ok"], "0": ["عددی بین ۳۰ و ۳٬۰۰۰ بنویس", "error"], "abc": ["عددی بین ۳۰ و ۳٬۰۰۰ بنویس", "error"]}


def plans_prices_unchanged(page):
    from collections import Counter
    base = json.loads((ROOT / "tools/fixtures/w2_fa_baseline.json").read_text(encoding="utf-8"))["html"]
    want = Counter(re.sub(r"\s+", " ", e["text"]).strip() for e in base if e["selector"].split(" ")[0] in ("#plans", "#plansTitle", "#pricePacks", "#pricePlans") and "table" not in e["selector"])
    have = Counter(page.evaluate(PLANS_TEXT_JS))
    # re-segmented runs listed in fa_changes (task 17: words unchanged, the runs around a number were wrapped in keyed spans) count as
    # the same text, as in audit.py w2_fa_unchanged
    ch = [c for k, c in json.loads((ROOT / "tools/i18n_copy_status.json").read_text(encoding="utf-8")).get("fa_changes", {}).items() if k.startswith("plans.")]
    allow_from, allow_to = {c["from"] for c in ch if c.get("from")}, {c["to"] for c in ch if c.get("to")} | {"پرطرفدار", "خرید اعتبار در داشبورد"}  # V3 phase 2: the approved plan tag; PR #64: the link to the portal
    miss = [t for t in (want - have).elements() if t not in allow_from]
    extra = [t for t in (have - want).elements() if t not in allow_to]
    got = {}
    for v in CALC_REF:
        page.fill("#creditCalcInput", v); got[v] = page.evaluate(CALC_JS)
    page.fill("#creditCalcInput", "۱۲۰")
    return {"texts_equal_baseline": _ck(not miss and not extra and sum(want.values()) == 47, f"{sum(want.values())} baseline texts; missing {miss[:3]}, extra {extra[:3]}"),
            "calculator_outputs": _ck(got == CALC_REF, f"{got}")}


def run_plans(ctx):
    return [_hero_case(ctx, "prices_unchanged", plans_prices_unchanged), _hero_case(ctx, "prices_unchanged_375", plans_prices_unchanged, 375)]


# ----------------------------------------------------------------------------------------------- office and FAQ (task 12)
# Office: the tablist switches text and map through selectTab; the one tel link and the fax text stay. FAQ: question count and
# order equal the baseline; each filter shows its subset, renumbered; items open and close.
OFFICE_JS = r"""() => { const V = e => __w2fp.vis(e), S = document.getElementById('office'), R = e => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
  const tabs = [...S.querySelectorAll('[role="tab"]')], tel = [...S.querySelectorAll('a[href^="tel:"]')];
  return {tabs: tabs.map(t => [t.id, t.getAttribute('aria-selected'), t.tabIndex, V(document.getElementById(t.getAttribute('aria-controls'))), R(t)]),
          mode: document.getElementById('officeMap').dataset.mode, tel: tel.map(a => [a.getAttribute('href'), V(a), R(a)]),
          fax: [...S.querySelectorAll('.pp-fax')].map(e => [V(e), e.textContent.replace(/\s+/g, ' ').trim()]),
          route: getComputedStyle(S.querySelector('.pp-map-route')).display}; }"""


def office_switch_and_call(page):
    a = page.evaluate(OFFICE_JS)
    page.click("#officeTab-visit")
    b = page.evaluate(OFFICE_JS)
    page.focus("#officeTab-visit"); page.keyboard.press("ArrowLeft" if page.evaluate("document.documentElement.dir") != "ltr" else "ArrowRight")
    c = page.evaluate(OFFICE_JS)
    sel = lambda r: [(t[0], t[1], t[2], t[3]) for t in r["tabs"]]
    O, Vt = ("officeTab-office", "officeTab-visit")
    return {"starts_office": _ck(sel(a) == [(O, "true", 0, True), (Vt, "false", -1, False)] and a["mode"] == "office" and a["route"] == "none", f"{sel(a)} {a['mode']} route {a['route']}"),
            "click_switches_text_and_map": _ck(sel(b) == [(O, "false", -1, False), (Vt, "true", 0, True)] and b["mode"] == "visit" and b["route"] != "none", f"{sel(b)} {b['mode']} route {b['route']}"),
            "arrow_switches_back": _ck(sel(c) == sel(a) and c["mode"] == "office", f"{sel(c)} {c['mode']}"),
            "tab_targets_44": _ck(all(min(t[4]) >= 44 for t in a["tabs"]), f"{[t[4] for t in a['tabs']]}"),
            "one_tel_link": _ck(len(a["tel"]) == 1 and a["tel"][0][0] == "tel:+982188972211" and a["tel"][0][1] and min(a["tel"][0][2]) >= 44, f"{a['tel']}"),
            "fax_text": _ck(a["fax"] == [[True, "فکس: ۰۲۱-۸۸۹۸۵۹۵۰"]], f"{a['fax']}")}


FAQ_JS = r"""() => { const L = document.getElementById('faqList'), V = e => __w2fp.vis(e), R = e => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
  return {items: [...L.querySelectorAll('.pp-faq-item')].filter(i => V(i)).map(i => [i.dataset.cat, i.querySelector('.pp-faq-num').textContent, i.querySelector('.pp-faq-q > span:nth-child(2)').textContent.trim()]),
          filters: [...document.querySelectorAll('#faqFilters .pp-filter')].map(b => [b.textContent.replace(/\s+/g, ' ').trim(), b.getAttribute('aria-pressed'), R(b)]),
          qs: [...L.querySelectorAll('.pp-faq-q')].map(b => [b.getAttribute('aria-expanded'), V(document.getElementById(b.getAttribute('aria-controls'))), R(b)])}; }"""
FAQ_FA = "۱۲۳۴۵۶۷"
FAQ_SUBSETS = {"all": [0, 1, 2, 3, 4, 5, 6], "ai": [0], "remote": [1, 2, 3], "repair": [4, 5, 6]}


def faq_items_filters(page):
    base = json.loads((ROOT / "tools/fixtures/w2_fa_baseline.json").read_text(encoding="utf-8"))["html"]
    qs = [re.sub(r"\s+", " ", e["text"]).strip() for e in base if re.fullmatch(r"#faqList > div:nth-of-type\(\d+\) > button > span:nth-of-type\(2\)", e["selector"])]
    out = {"baseline_questions": _ck(len(qs) == 7, f"{len(qs)} questions in the baseline")}
    r = page.evaluate(FAQ_JS)
    out["same_questions_in_order"] = _ck([i[2] for i in r["items"]] == qs, f"{[i[2] for i in r['items']]}")
    out["numbered_1_to_7"] = _ck("".join(i[1] for i in r["items"]) == FAQ_FA, f"{[i[1] for i in r['items']]}")
    out["filter_labels"] = _ck([f[0] for f in r["filters"]] == ["همه ۷", "ریموت ۳", "عیب‌یاب هوشمند ۱", "تعمیر و قطعه ۳"] and all(min(f[2]) >= 44 for f in r["filters"]), f"{r['filters']}")
    for cat, idx in FAQ_SUBSETS.items():
        page.click(f"#faqFilters [data-cat='{cat}']")
        r = page.evaluate(FAQ_JS)
        out[f"filter_{cat}"] = _ck([i[2] for i in r["items"]] == [qs[k] for k in idx] and "".join(i[1] for i in r["items"]) == FAQ_FA[:len(idx)]
                                   and [f[1] for f in r["filters"]].count("true") == 1, f"{[(i[0], i[1]) for i in r['items']]}")
    page.click("#faqFilters [data-cat='all']")
    page.click("#faqList .pp-faq-q"); r = page.evaluate(FAQ_JS)
    out["open"] = _ck(r["qs"][0][:2] == ["true", True] and all(q[1] is False for q in r["qs"][1:]) and min(r["qs"][0][2]) >= 44, f"{r['qs']}")
    page.click("#faqList .pp-faq-q"); r = page.evaluate(FAQ_JS)
    out["close"] = _ck(all(q[:2] == ["false", False] for q in r["qs"]), f"{r['qs']}")
    return out


def run_office(ctx):
    return [_hero_case(ctx, "office_switch_and_call", office_switch_and_call), _hero_case(ctx, "office_switch_and_call_375", office_switch_and_call, 375)]


def run_faq(ctx):
    return [_hero_case(ctx, "faq_items_filters", faq_items_filters), _hero_case(ctx, "faq_items_filters_375", faq_items_filters, 375)]


# ----------------------------------------------------------------------------------------------- layers: windows, drawer, focus stack (task 13, spec 9)
# One test per spec 9 row, N-01...N-09 in order, at 1280 and 375. A layer is open when its root has neither `hidden` nor `pp-drawer-closed`.
# The stack itself is read through layerTop() (app.js); every other assertion is on the DOM: inert, focus, visibility.
LAYER_IDS = ["remoteModal", "bookingModal", "trackingModal", "aiSettingsModal", "aiChatDrawer", "phoneCodeModal", "legalModal", "langLeaveModal"]
LAYER_JS = r"""() => { const IDS = """ + json.dumps(LAYER_IDS) + r""", a = document.activeElement, el = id => document.getElementById(id);
  const open = id => !!el(id) && !el(id).classList.contains('hidden') && !el(id).classList.contains('pp-drawer-closed');
  const top = typeof layerTop === 'function' ? (layerTop() ? layerTop().id : null) : 'no layerTop()';
  const kids = [...document.body.children].filter(e => e.tagName !== 'SCRIPT' && e.id !== 'aiDrawerScrim');   // drawer B: the scrim is deliberately never inert (it takes its own click to close the drawer); a modal above it (z-50 over z-49) covers it
  const topEl = typeof layerTop === 'function' ? layerTop() : null;
  const desc = e => !e ? null : e === document.body ? 'BODY' : (e.id || e.tagName) + (e.getAttribute('aria-label') ? '[' + e.getAttribute('aria-label') + ']' : '');
  const hidden = !!a && a !== document.body && (!a.getClientRects().length || !!a.closest('.hidden, .pp-drawer-closed, [hidden]'));
  return {open: IDS.filter(open), top, focus: desc(a), focus_in: IDS.find(id => el(id) && el(id).contains(a)) || null, focus_hidden: hidden,
          focus_body: a === document.body || !a,
          inert_ok: topEl ? kids.every(e => e.inert === (e !== topEl)) : !IDS.some(open) && kids.every(e => !e.inert),
          inert: kids.filter(e => e.inert).map(e => e.id || e.tagName)}; }"""
WAIT_SHUT = "() => { const d = document.getElementById(%s); return d.classList.contains('hidden'); }"


def _ls(page):
    return page.evaluate(LAYER_JS)


# no drawer mid-slide (open: 320 ms with pp-drawer-closed still set; close: 300 ms before `hidden`), then two frames for the focus move
QUIET = "() => { const d = document.getElementById('aiChatDrawer'); return !(d.classList.contains('pp-drawer-closed') && !d.classList.contains('hidden')); }"


def _quiet(page):
    poll(page, QUIET, 2000); raf2(page)


def _drawer_open(page, w):
    """Open the drawer from its real opener at this width (DRAWER_OPENER); returns the opener selector."""
    op = DRAWER_OPENER[w]
    if w == 375:
        page.click("#mobileMenuBtn"); poll(page, "() => __w2fp.shown('mobileDrawer')", 1500)
    page.locator(op).first.click()
    poll(page, "() => { const d = document.getElementById('aiChatDrawer'); return !d.classList.contains('hidden') && !d.classList.contains('pp-drawer-closed'); }", 2000)
    _quiet(page)      # the 320 ms open timer puts focus in the message field
    return op


def _drawer_reply(page, text="صفحه‌ی کامپیوترم آبی می‌شه"):
    n0 = page.evaluate("document.getElementById('aiChatHistoryContainer').children.length")
    page.fill("#aiChatDrawerInput", text); page.press("#aiChatDrawerInput", "Enter")
    got = poll(page, f"() => document.getElementById('aiChatHistoryContainer').children.length >= {n0} + 2", 8000)
    # drawer B: one message at a time; the next send is ignored until the answer has finished (log aria-busy back to false)
    return got and poll(page, "() => document.getElementById('aiChatHistoryContainer').getAttribute('aria-busy') !== 'true'", 8000)


def _back_ok(page, s, op, w):
    """Focus return after the last layer closed: on the opener where it is shown, else on <main>; never in a hidden element or on body.
    An opener in the phone menu (closed before the layer opens) is recorded as the menu button."""
    if "#mobileDrawer" in op:
        op = "#mobileMenuBtn"
    on_op = page.evaluate(f"() => document.activeElement === document.querySelector({json.dumps(op)})")
    vis_op = page.evaluate(f"() => __w2fp.vis(document.querySelector({json.dumps(op)}))")
    on_main = s["focus"] == "main"
    return (on_op if vis_op else on_main) and not s["focus_hidden"] and not s["focus_body"], f"opener {op} shown {vis_op}, on it {on_op}; {s}"


def _remote_filled(page):
    page.click("#remoteRequestHeaderCta"); poll(page, "() => __w2fp.shown('remoteModal')", 1500)
    page.fill("#remoteNameInput", "آزمون"); page.fill("#remotePhoneInput", "09121234567"); page.fill("#remoteProblemInput", "ویندوز بالا نمی‌آید")
    page.evaluate("() => { const c = document.getElementById('remoteConsentCheck'); c.checked = true; c.dispatchEvent(new Event('change', {bubbles: true})); }")


def _legal_from_remote(page):
    """The privacy link in the remote form's legal line opens the legal window over the form (a real click, no scripted call)."""
    page.locator("#remoteModal .pp-legal-line a[href='#privacy']").first.click()
    return poll(page, "() => __w2fp.shown('legalModal')", 1500)


def _settings_from_drawer(page):
    page.focus("#aiDrawerOptionsBtn"); page.keyboard.press("Enter")   # drawer B: the AI settings entry lives in the «⋯» menu
    page.focus('#aiDrawerMenu [data-onclick="aiDrawerMenuSettings()"]'); page.keyboard.press("Enter")
    return poll(page, "() => __w2fp.shown('aiSettingsModal')", 1500)


def layer_window_from_window(page):
    """N-01: remote -> phone code (the form's real submit; the server asks for a code). Focus goes into the code window; the form is inert."""
    Health.expect(page.__tid, "http", f"401 {page.evaluate('location.origin')}/api/requests", "", "N-01: the mocked server asks for a phone code")
    Health.expect(page.__tid, "console_error", "Failed to load resource: the server responded with a status of 401 (Unauthorized)", "api/requests",
                  "N-01: the mocked server asks for a phone code (401 PHONE_CODE_REQUIRED)")
    page.route("**/api/requests", lambda r: r.fulfill(status=401, json={"message": "PHONE_CODE_REQUIRED"}) if r.request.method == "POST" else r.fallback())
    page.route("**/api/auth/phone-number/send-otp", lambda r: r.fulfill(status=200, json={}))
    _remote_filled(page)
    page.click("#remoteSubmitBtn")
    up = poll(page, "() => __w2fp.shown('phoneCodeModal')", 3000); _quiet(page)
    s = _ls(page)
    return {"code_window_open": _ck(up and s["open"] == ["remoteModal", "phoneCodeModal"], f"{s['open']}"),
            "top_is_code_window": _ck(s["top"] == "phoneCodeModal", f"top {s['top']}"),
            "focus_in_code_window": _ck(s["focus_in"] == "phoneCodeModal", f"focus {s['focus']} in {s['focus_in']}"),
            "form_window_inert": _ck(s["inert_ok"] and "remoteModal" in s["inert"], f"inert {s['inert']}")}


def layer_drawer_over_layer(page):
    """N-02: is there a path that opens the drawer while another layer is open? Every drawer opener inside a layer root would be one."""
    found = page.evaluate("""ids => ids.flatMap(id => [...document.getElementById(id).querySelectorAll('[data-onclick*="toggleAiDrawer(true)"], [data-onclick*="toggleAiDrawer()"]')]
        .map(b => id + ': ' + b.getAttribute('data-onclick')))""", LAYER_IDS)
    return {"no_drawer_opener_inside_a_layer": _ck(not found, f"{found or 'none: the drawer opens only from the page (launcher, FAQ ask row, phone menu), which is inert while a layer is open'}")}


def layer_close_top_only(page):
    """N-03: close only the top layer, by its button and by Esc. remote -> legal (button); drawer -> AI key window (Esc)."""
    w = page.viewport_size["width"]
    _remote_filled(page); _legal_from_remote(page)
    page.click("#legalModal .pp-legal-close"); _quiet(page)
    a = _ls(page)
    page.click("#remoteModal button[aria-label='بستن']"); _quiet(page)
    _drawer_open(page, w); _settings_from_drawer(page)
    page.keyboard.press("Escape"); _quiet(page)
    b = _ls(page)
    return {"button_closes_top_only": _ck(a["open"] == ["remoteModal"] and a["top"] == "remoteModal" and a["inert_ok"], f"{a}"),
            "esc_closes_top_only": _ck(b["open"] == ["aiChatDrawer"] and b["top"] == "aiChatDrawer" and b["inert_ok"], f"{b}")}


def layer_focus_return(page):
    """N-04: focus goes back to the opener inside the parent layer, then to the page opener (or <main> where it is no longer shown)."""
    w = page.viewport_size["width"]
    op = _drawer_open(page, w); _settings_from_drawer(page)
    page.keyboard.press("Escape"); _quiet(page)
    a = _ls(page)
    page.keyboard.press("Escape"); _quiet(page)
    b = _ls(page); ok_b, d_b = _back_ok(page, b, op, w)
    _remote_filled(page); _legal_from_remote(page)
    page.keyboard.press("Escape"); _quiet(page)
    c = _ls(page)
    return {"to_opener_in_drawer": _ck(a["focus"] == "aiDrawerOptionsBtn[گزینه‌ها]" and a["focus_in"] == "aiChatDrawer", f"{a}"),
            "drawer_to_page_opener_or_main": _ck(ok_b and b["open"] == [], d_b),
            "to_link_in_form": _ck(c["focus_in"] == "remoteModal" and page.evaluate("() => document.activeElement.matches('.pp-legal-line a[href=\"#privacy\"]')"), f"{c}")}


def layer_parent_state_kept(page):
    """N-05: the form underneath keeps its values, its scroll position and its menu choice while the legal window opens and closes."""
    _remote_filled(page)
    page.click("#remoteOsSelect-trigger"); page.locator("#remoteOsSelect-menu button").nth(2).click()
    link = page.locator("#remoteModal .pp-legal-line a[href='#privacy']").first
    link.scroll_into_view_if_needed()
    ST = """() => ({vals: ['remoteNameInput', 'remotePhoneInput', 'remoteProblemInput'].map(i => document.getElementById(i).value),
        consent: document.getElementById('remoteConsentCheck').checked, os: document.getElementById('remoteOsSelect-trigger').textContent.replace(/\\s+/g, ' ').trim(),
        scroll: document.getElementById('remoteModal').scrollTop, win: scrollY})"""
    s0 = page.evaluate(ST)
    link.click(); poll(page, "() => __w2fp.shown('legalModal')", 1500)
    page.click("#legalTab-terms")
    page.keyboard.press("Escape"); _quiet(page)
    s1 = page.evaluate(ST); st = _ls(page)
    return {"values_scroll_choice_kept": _ck(s0 == s1, f"before {s0}; after {s1}"),
            "parent_active_again": _ck(st["open"] == ["remoteModal"] and st["top"] == "remoteModal" and st["inert_ok"], f"{st}"),
            "selected_tab": ("n/a", "not applicable: no window that has tabs opens a child window (the legal window's tabs are in the child, not the parent)")}


def layer_background_inert(page):
    """N-06: with remote -> legal open, Tab and script focus can't reach the form underneath or the page; the top layer isn't inert."""
    _remote_filled(page); _legal_from_remote(page)
    s = _ls(page)
    out = []
    for k in ["Tab"] * 30 + ["Shift+Tab"] * 10:
        page.keyboard.press(k)
        out.append(page.evaluate("document.getElementById('legalModal').contains(document.activeElement)"))
    tried = page.evaluate("""() => { const was = document.activeElement; const r = [];
        for (const sel of ['#remoteRequestHeaderCta', '#remoteNameInput', '#heroAskInput']) { document.querySelector(sel).focus(); r.push(document.activeElement === document.querySelector(sel)); }
        was.focus(); return r; }""")
    hit = page.evaluate("""() => { const b = document.getElementById('remoteRequestHeaderCta').getBoundingClientRect(), e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        return e && e.closest('#legalModal') ? 'legalModal' : e ? (e.id || e.tagName) : null; }""")
    return {"inert_siblings": _ck(s["top"] == "legalModal" and s["inert_ok"] and {"remoteModal", "main", "mainHeader"} <= set(s["inert"]), f"{s}"),
            "tab_stays_in_top": _ck(all(out), f"{out.count(False)} of {len(out)} Tab presses left the legal window"),
            "script_focus_blocked": _ck(not any(tried), f"header CTA, form field, hero field focused: {tried}"),
            "click_hits_top_layer": _ck(hit == "legalModal", f"a click on the header CTA lands on {hit}")}


def layer_escape_sequence(page):
    """N-07: each Esc closes one layer, in order, until none is open; one more Esc does nothing harmful."""
    w = page.viewport_size["width"]
    op = _drawer_open(page, w); _settings_from_drawer(page)
    seq = [_ls(page)["open"]]
    for _ in range(3):
        page.keyboard.press("Escape"); _quiet(page)
        seq.append(_ls(page)["open"])
    s = _ls(page); ok, d = _back_ok(page, s, op, w)
    return {"one_layer_per_esc": _ck(seq == [["aiSettingsModal", "aiChatDrawer"], ["aiChatDrawer"], [], []], f"{seq}"),
            "stack_empty": _ck(s["top"] is None and s["inert_ok"], f"{s}"),
            "focus_back_visible": _ck(ok, d)}


def layer_drawer_handoff(page):
    """N-08: the drawer's remote button closes the drawer, opens the remote window; closing that returns focus to the drawer's opener."""
    w = page.viewport_size["width"]
    op = _drawer_open(page, w)
    page.locator('#aiChatDrawer [data-onclick^="toggleAiDrawer(false); openRemoteModal"]').click()
    _quiet(page)
    a = _ls(page)
    page.click("#remoteModal button[aria-label='بستن']"); _quiet(page)
    b = _ls(page); ok, d = _back_ok(page, b, op, w)
    # the reply's own hand-off (handoffAiCase('drawer'): closes the drawer first, fills the form with the case summary)
    page.evaluate("scrollTo(0, 0)"); _drawer_open(page, w); replied = _drawer_reply(page) and _drawer_reply(page, "لپ‌تاپم خیلی داغ می‌شه و فنش صدای زیادی می‌ده")   # the second is an answer with the hand-off
    poll(page, "() => !!document.querySelector('#aiChatHistoryContainer [data-ai-handoff]')", 8000)   # the reply replaces a loading bubble
    btn = page.locator("#aiChatHistoryContainer [data-ai-handoff]")
    n = btn.count()
    if n: btn.last.click(); _quiet(page)
    c = _ls(page); summary = page.evaluate("document.getElementById('remoteProblemInput').value.trim().length")
    if c["top"] == "remoteModal":
        page.click("#remoteModal button[aria-label='بستن']"); _quiet(page)
    e = _ls(page); ok2, d2 = _back_ok(page, e, op, w)
    return {"drawer_closed_remote_top": _ck(a["open"] == ["remoteModal"] and a["top"] == "remoteModal" and a["focus_in"] == "remoteModal" and a["inert_ok"], f"{a}"),
            "back_to_drawer_opener": _ck(ok and b["top"] is None, d),
            "reply_handoff": _ck(replied and n and c["open"] == ["remoteModal"] and c["top"] == "remoteModal" and c["inert_ok"] and summary > 0,
                                 f"reply {replied}, hand-off buttons {n}, summary {summary} chars; {c}"),
            "reply_handoff_back": _ck(ok2 and e["top"] is None, d2)}


def layer_parent_closed_with_child(page):
    """N-09: a reply's «رزرو نوبت حضوری ←» opens the booking window, then closes the drawer under it (openBookingModal(); toggleAiDrawer(false)).
    Booking stays the only layer; closing it sends focus to the nearest visible opener (the drawer's) or <main>; Esc afterwards is harmless."""
    w = page.viewport_size["width"]
    op = _drawer_open(page, w)
    replied = _drawer_reply(page)
    page.locator('#aiChatHistoryContainer [data-onclick="openBookingModal(); toggleAiDrawer(false);"]').last.click()
    _quiet(page)
    a = _ls(page)
    page.keyboard.press("Escape"); _quiet(page)
    b = _ls(page); ok, d = _back_ok(page, b, op, w)
    page.keyboard.press("Escape"); _quiet(page)
    c = _ls(page)
    return {"reply": _ck(replied, f"drawer reply {replied}"),
            "booking_only_layer": _ck(a["open"] == ["bookingModal"] and a["top"] == "bookingModal" and a["inert_ok"] and a["focus_in"] == "bookingModal" and not a["focus_hidden"], f"{a}"),
            "focus_visible_opener_or_main": _ck(ok and b["open"] == [] and b["top"] is None and b["inert_ok"], d),
            "esc_after_is_harmless": _ck(c["open"] == [] and c["focus"] == b["focus"] and c["inert_ok"], f"{c}")}


def layer_drawer_rapid_toggle(page):
    """Review I-1: close then reopen within the 300 ms slide (and open then close) leaves one consistent state: the drawer shown and
    on top, or hidden with the stack empty; never hidden on top of an inert page, never focus in a hidden drawer."""
    _drawer_open(page, page.viewport_size["width"])
    page.evaluate("() => { toggleAiDrawer(false); setTimeout(() => toggleAiDrawer(true), 100); }")
    page.wait_for_timeout(700); _quiet(page)       # past both slide timers on purpose: the bug was the stale 300 ms timer
    a = _ls(page)
    page.evaluate("() => { toggleAiDrawer(false); setTimeout(() => { toggleAiDrawer(true); setTimeout(() => toggleAiDrawer(false), 100); }, 100); }")
    page.wait_for_timeout(900); _quiet(page)
    b = _ls(page)
    return {"reopen_stays_open": _ck(a["open"] == ["aiChatDrawer"] and a["top"] == "aiChatDrawer" and a["inert_ok"] and a["focus_in"] == "aiChatDrawer", f"{a}"),
            "reclose_stays_closed": _ck(b["open"] == [] and b["top"] is None and b["inert_ok"] and not b["focus_hidden"] and page.evaluate(
                "document.getElementById('aiChatDrawer').classList.contains('hidden')"), f"{b}")}


def layer_toast_announced(page):
    """Review I-3: a toast raised inside a window (booking step 1 with nothing chosen) is in a live region outside inert content."""
    page.evaluate("document.getElementById('remoteNotPossible').open = true")   # V3 phase 2: the panel with the booking button starts closed on phones
    page.locator('[data-onclick*="openBookingModal"]:visible').first.click(); _quiet(page)
    page.locator('#bookingModal [data-onclick="bookingStep1Next()"]').click()
    poll(page, "() => !document.getElementById('toastBox').classList.contains('opacity-0')", 1500)
    r = page.evaluate("""() => { const msg = document.getElementById('toastBox').textContent.trim();
        const live = [...document.querySelectorAll('[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])')]
          .filter(e => !e.closest('[inert]') && e.textContent.trim() === msg).map(e => e.id || e.closest('[id]').id + ' ' + e.tagName);
        return {msg, live, top: layerTop() && layerTop().id}; }""")
    return {"toast_in_live_region": _ck(bool(r["msg"]) and r["top"] == "bookingModal" and any(x.startswith("bookingModal") for x in r["live"]), f"{r}")}


def focus_ring_scroll_into_view(page):
    """Review I-4: a control whose box is in view but whose ring is cut off (box 1.5 px from the bottom edge, or 1 px under the sticky
    header) and that is reached by Tab / Shift+Tab ends with the whole ring (box + 4 px) in view and below the header."""
    RING = """id => { const r = document.getElementById(id).getBoundingClientRect(), h = document.getElementById('mainHeader').getBoundingClientRect().bottom;
        return {id: document.activeElement.id, top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, hdr: h, vh: document.documentElement.clientHeight,
                ok: r.top - 4 >= h && r.bottom + 4 <= document.documentElement.clientHeight}; }"""
    lib(page)
    # phase 5: the drive list is a radio group (one Tab stop), so the pair is the checked CPU chip and the checked RAM chip, one Tab apart
    # below 768 px the chips are hidden and the part cards show: there the pair is the CPU card's "stronger" step and the RAM card's "weaker" step
    page.evaluate("""() => { const chips = document.querySelector('.pp-bn-fields').offsetParent !== null;
        document.querySelector(chips ? '[data-part="cpu"] .pp-bn-chip[aria-checked="true"]' : '.pp-bn-part[data-part="cpu"] [data-step="1"]').id = 'ringA';
        document.querySelector(chips ? '[data-part="ram"] .pp-bn-chip[aria-checked="true"]' : '.pp-bn-part[data-part="ram"] [data-step="-1"]').id = 'ringB'; }""")
    page.focus("#ringA")
    page.evaluate("""() => { const r = document.getElementById('ringB').getBoundingClientRect();
        scrollTo({top: scrollY + r.bottom - document.documentElement.clientHeight + 1.5, behavior: 'instant'}); }""")
    before = page.evaluate("() => document.getElementById('ringB').getBoundingClientRect().bottom")
    page.keyboard.press("Tab"); _scroll_settle(page)
    a = page.evaluate(RING, "ringB")
    page.evaluate("""() => { const r = document.getElementById('ringA').getBoundingClientRect(), h = document.getElementById('mainHeader').getBoundingClientRect().bottom;
        scrollTo({top: scrollY + r.top - h - 1, behavior: 'instant'}); }""")
    before_top = page.evaluate("() => document.getElementById('ringA').getBoundingClientRect().top - document.getElementById('mainHeader').getBoundingClientRect().bottom")
    page.keyboard.press("Shift+Tab"); _scroll_settle(page)
    b = page.evaluate(RING, "ringA")
    return {"bottom_edge": _ck(a["id"] == "ringB" and a["ok"], f"box bottom before Tab {before:.1f}; after {a}"),
            "under_header": _ck(b["id"] == "ringA" and b["ok"], f"box top {before_top:.1f} px below the header before Shift+Tab; after {b}")}


def layer_main_click_then_tab(page):
    """Review I-2: <main> takes focus only as the layers' last fallback. A click on section text leaves focus on body (as at d076a61),
    and the next Tab moves on from the click point, not back to the hero."""
    lib(page)
    h = page.locator("#faq h2").first
    h.scroll_into_view_if_needed(); h.click()
    a = page.evaluate("() => ({focus: document.activeElement.id || document.activeElement.tagName, tab: document.getElementById('main').getAttribute('tabindex')})")
    page.keyboard.press("Tab"); _scroll_settle(page)
    b = page.evaluate("""() => { const a = document.activeElement, h = document.querySelector('#faq h2');
        return {focus: a.id || a.tagName, after: !!(h.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)}; }""")
    return {"click_leaves_body": _ck(a["focus"] == "BODY" and a["tab"] is None, f"{a}"), "tab_moves_on": _ck(b["after"] and b["focus"] != "heroAskInput", f"{b}")}


WINDOW_OPEN = {"remoteModal": "openRemoteModal()", "bookingModal": "openBookingModal()"}


def window_focus_ring(ctx, wid, theme, w):
    """Review M-5: the two-tone ring (computed, pixels, 3b) on every control Tab reaches inside an open window (surface, raised, pills)."""
    tid = f"window_focus_ring-{wid}-{theme}-{w}"
    c, page, health = ctx.page(w, VIEWPORT_H[w], "fa", theme, test_id=tid)
    try:
        ctx.load(page, "fa"); settle(page); lib(page)
        page.evaluate(WINDOW_OPEN[wid]); raf2(page); page.wait_for_timeout(100)
        rows, bad = [], []
        for n, g in enumerate(tab_walk(page, 60)):
            inside = page.evaluate(f"() => document.getElementById('{wid}').contains(document.activeElement)")
            r = check_ring(page, theme, shot_path=_shot_dir(ctx) / f"{tid}-{n:03d}.png")
            rows.append([g["d"], r["ring"], r["3b"]["status"]])
            if not inside or r["ring"] == "fail" or r["3b"]["status"] == "fail":
                why = r["computed"]["fails"] + [f"{k}: {v['why']}" for k, v in r["pixels"]["sides"].items() if v["status"] != "pass"] + \
                      [f"3b {k}: {v['why']}" for k, v in r["3b"]["sides"].items() if v["status"] != "pass"]
                bad.append(f"{g['d']}: inside {inside}, ring {r['ring']}, 3b {r['3b']['status']} {why}"[:400])
        checks = {"controls_reached": _ck(len(rows) >= 5, f"{len(rows)} focus stops"), "ring_and_3b": _ck(not bad, "; ".join(bad) or f"{rows}"),
                  "health": health_check(health.finish())[0]}
        out = result(tid, checks, controls=rows)
        inc = [x[0] for x in rows if x[1] == "inconclusive"]
        if inc:
            out["manual"] = [{"id": f"{tid} {d}", "why": "ring pixels inconclusive"} for d in inc]
        return out
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        c.close()


LAYER_TESTS = (("N-01", layer_window_from_window), ("N-02", layer_drawer_over_layer), ("N-03", layer_close_top_only), ("N-04", layer_focus_return),
               ("N-05", layer_parent_state_kept), ("N-06", layer_background_inert), ("N-07", layer_escape_sequence), ("N-08", layer_drawer_handoff),
               ("N-09", layer_parent_closed_with_child))


def _layer_case(ctx, row, fn, w):
    tid = fn.__name__ + ("" if w == 1280 else f"_{w}")
    def run(page):
        page.__tid = tid      # N-01 registers its expected 401 under this id
        return fn(page)
    r = _hero_case(ctx, tid, run, w)
    r["row"] = row
    if row == "N-02" and r["status"] == "pass":     # spec 9: no path -> recorded as not applicable, with the reason
        r["status"], r["reason"] = "n/a", r["checks"]["no_drawer_opener_inside_a_layer"]["detail"]
    return r


def run_layers(ctx):
    extra = [(None, fn) for fn in (layer_drawer_rapid_toggle, layer_toast_announced, layer_main_click_then_tab, focus_ring_scroll_into_view)]   # review fixes, not spec rows
    out = [_layer_case(ctx, row, fn, w) for row, fn in LAYER_TESTS + tuple(extra) for w in ((1280,) if row == "N-02" else (1280, 375))]
    out += [_layer_case(ctx, None, focus_ring_scroll_into_view, 1440)]
    return out + [window_focus_ring(ctx, wid, t, w) for wid in WINDOW_OPEN for t in ("light", "dark") for w in (375, 1440)]


# ----------------------------------------------------------------------------------------------- cookie banner (task 14)
# The banner is shown (the harness normally dismisses it). Every button Tab reaches in it has the two-tone ring (computed, pixels, 3b) and is
# at least 44 x 44; the checkbox labels are too. The banner stays a light surface, so the ring is the default one, not the navy one.
BANNER_BOXES_JS = r"""() => [...document.querySelectorAll('#consentBanner button:not([hidden]), #consentBanner label')].filter(e => e.getClientRects().length)
  .map(e => { const r = e.getBoundingClientRect(); return [e.id || e.tagName, Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10]; })"""


def _ring_why(r):
    return r["computed"]["fails"] + [f"{k}: {v['why']}" for k, v in r["pixels"]["sides"].items() if v["status"] != "pass"] + \
           [f"3b {k}: {v['why']}" for k, v in r["3b"]["sides"].items() if v["status"] != "pass"]


def consent_banner_focus_and_targets(ctx, theme, w, h=None):
    tid = f"consent_banner_focus_and_targets-fa-{theme}-{w}" + (f"x{h}" if h else "")
    c, page, health = ctx.page(w, h or VIEWPORT_H[w], "fa", theme, test_id=tid, consent_dismissed=False)
    try:
        ctx.load(page, "fa"); settle(page); lib(page)
        shown = poll(page, "() => !document.getElementById('consentBanner').hidden", 3000)
        page.screenshot(path=str(_shot_dir(ctx) / f"{tid}-banner.png"))
        small = [b for b in page.evaluate(BANNER_BOXES_JS) if b[1] < 44 or b[2] < 44]
        sq = page.evaluate("""() => [...document.querySelectorAll('#consentBanner .pp-consent-actions button:not([hidden])')]
            .map(e => [e.id, e.getBoundingClientRect().height, parseFloat(getComputedStyle(e).borderTopLeftRadius)]).filter(x => x[2] < x[1] / 2).map(x => x[0])""")
        page.focus("#consentAccept"); page.keyboard.press("Shift+Tab"); page.keyboard.press("Tab")    # reached by keyboard: :focus-visible
        rows, bad = [], []
        for n, cid in enumerate(("consentAccept", "consentReject", "consentMore")):
            if n: page.keyboard.press("Tab")
            _scroll_settle(page); page.evaluate("() => { __w2f.grab(); __w2f.settle(); }")
            at = page.evaluate("() => document.activeElement.id")
            r = check_ring(page, theme, shot_path=_shot_dir(ctx) / f"{tid}-{cid}.png")
            rows.append([at, r["ring"], r["3b"]["status"]])
            if at != cid or r["ring"] == "fail" or r["3b"]["status"] == "fail":
                bad.append(f"{cid}: focus on {at}, ring {r['ring']}, 3b {r['3b']['status']} {_ring_why(r)}"[:400])
        page.keyboard.press("Enter"); page.wait_for_timeout(150)      # the settings button opens the details: save button, checkbox labels
        small += [b for b in page.evaluate(BANNER_BOXES_JS) if (b[1] < 44 or b[2] < 44) and b not in small]
        fit = page.evaluate("() => { const r = document.getElementById('consentBanner').getBoundingClientRect(); return [r.top, r.bottom, innerHeight]; }")
        misfit = []
        for cid in [i for i in ("consentAccept", "consentReject", "consentMore", "consentSave") if page.evaluate("i => !document.getElementById(i).hidden", i)]:       # details open; the settings button hides itself: every button reachable, in view, ringed
            page.focus(f"#{cid}"); page.keyboard.press("Shift+Tab"); page.keyboard.press("Tab"); _scroll_settle(page); page.evaluate("() => { __w2f.grab(); __w2f.settle(); }")
            r = check_ring(page, theme, shot_path=_shot_dir(ctx) / f"{tid}-{cid}-open.png")
            box = page.evaluate("id => { const e = document.getElementById(id).getBoundingClientRect(), b = document.getElementById('consentBanner').getBoundingClientRect(); return [e.top - 4 >= b.top && e.bottom + 4 <= b.bottom && e.top >= 0 && e.bottom <= innerHeight, e.width, e.height]; }", cid)
            rows.append([cid + "+open", r["ring"], r["3b"]["status"]])
            if not box[0] or box[1] < 44 or box[2] < 44: misfit.append(f"{cid} {box}")
            if r["ring"] == "fail" or r["3b"]["status"] == "fail":
                bad.append(f"{cid} (details open): ring {r['ring']}, 3b {r['3b']['status']} {_ring_why(r)}"[:400])
        page.screenshot(path=str(_shot_dir(ctx) / f"{tid}-details.png"))
        checks = {"banner_shown": _ck(shown, "banner visible on a first visit"), "targets_44": _ck(not small, f"under 44 x 44: {small}"),
                  "fits_viewport": _ck(fit[0] >= 0 and fit[1] <= fit[2] + 0.5 and not misfit, f"banner top/bottom/viewport {fit}; controls out of view or under 44 (with a 4px ring margin): {misfit}"),
                  "pill_buttons": _ck(not sq, f"buttons with a radius under half their height: {sq}"),
                  "ring_and_3b": _ck(not bad, "; ".join(bad) or f"{rows}"), "health": health_check(health.finish())[0]}
        return result(tid, checks, controls=rows)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        c.close()


def run_consent(ctx):
    return [consent_banner_focus_and_targets(ctx, t, w, h) for t in ("light", "dark") for w, h in ((375, None), (1440, None), (320, 568))]


# ----------------------------------------------------------------------------------------------- AI tool and drawer (task 9, spec 4, 5.5)
# The drawer sits on the inline-start side: right in Persian, left in English. Open, its start edge touches the viewport edge; closed,
# it is fully off-screen on that side. The English case forces dir="ltr" on <html> until task 16 ships the English interface.
DRAWER_GEOM_JS = r"""() => { const d = document.getElementById('aiChatDrawer'), r = d.getBoundingClientRect(), cs = getComputedStyle(d);
  return {l: r.left, r: r.right, w: r.width, vw: document.documentElement.clientWidth, bl: parseFloat(cs.borderLeftWidth), br: parseFloat(cs.borderRightWidth)}; }"""
DRAWER_OPEN_JS = "() => { const d = document.getElementById('aiChatDrawer'); return !d.classList.contains('hidden') && !d.classList.contains('pp-drawer-closed') && getComputedStyle(d).transform === 'none'; }"


def _drawer_side(page, ltr):
    if ltr:
        page.evaluate("document.documentElement.setAttribute('dir', 'ltr')")
    page.evaluate("toggleAiDrawer(true)")
    opened = poll(page, DRAWER_OPEN_JS, 2500)
    page.wait_for_timeout(350)   # the 300 ms slide
    o = page.evaluate(DRAWER_GEOM_JS)
    page.evaluate("toggleAiDrawer(false)")
    page.wait_for_timeout(400)
    # the closed drawer is display:none; show it without its slide to measure where the closed state puts it
    page.evaluate("() => { const d = document.getElementById('aiChatDrawer'); d.style.transition = 'none'; d.classList.remove('hidden'); }")
    c = page.evaluate(DRAWER_GEOM_JS)
    closed_cls = page.evaluate("document.getElementById('aiChatDrawer').classList.contains('pp-drawer-closed')")
    page.evaluate("() => { const d = document.getElementById('aiChatDrawer'); d.classList.add('hidden'); d.style.transition = ''; }")
    side = "left" if ltr else "right"
    start_ok = abs(o["l"]) <= 1 if ltr else abs(o["r"] - o["vw"]) <= 1
    off_ok = c["r"] <= 0.5 if ltr else c["l"] >= c["vw"] - 0.5
    edge = o["br"] if ltr else o["bl"]   # the border faces the page: inline-end
    return {f"open_{side}": _ck(opened and start_ok and o["w"] > 0, f"opened {opened}; box {o['l']:.1f}..{o['r']:.1f} in viewport {o['vw']}"),
            f"closed_off_{side}": _ck(closed_cls and off_ok, f"pp-drawer-closed {closed_cls}; box {c['l']:.1f}..{c['r']:.1f} in viewport {c['vw']}"),
            "border_inline_end": _ck(edge > 0, f"border-left {o['bl']}, border-right {o['br']}")}


def drawer_side_rtl(page):
    return _drawer_side(page, False)


def drawer_side_ltr(page):
    return _drawer_side(page, True)


def ai_tool_functions_unchanged(page):
    # tabs still switch their panels; FP-AI (guide answer) and FP-DRAWER (reply, Esc, focus) still pass
    tabs = {}
    for tab, panel in (("aiTabVisionBtn", "aiVisionDiagnosticCard"), ("aiTabStandardBtn", "standardSymptomsCard"), ("aiTabPromptBtn", "aiTextDiagnosticCard")):
        page.click(f"#{tab}")
        tabs[tab] = page.evaluate(f"() => document.getElementById('{tab}').getAttribute('aria-selected') === 'true' && __w2fp.shown('{panel}')")
    w = page.viewport_size["width"]
    ran_ai, ok_ai, d_ai = fp_ai(page, w)
    page.evaluate("scrollTo(0, 0)")
    ran_dr, ok_dr, d_dr = fp_drawer(page, w)
    return {"tabs_switch": _ck(all(tabs.values()), f"{tabs}"), "fp_ai": _ck(ran_ai and ok_ai, d_ai), "fp_drawer": _ck(ran_dr and ok_dr, d_dr)}


def drawer_focus_ring(ctx, theme, w):
    """The two-tone ring (computed, pixels, 3b) on every control Tab reaches inside the open drawer (the focus group walks the page with it closed)."""
    tid = f"drawer_focus_ring-{theme}-{w}"
    c, page, health = ctx.page(w, VIEWPORT_H[w], "fa", theme, test_id=tid)
    try:
        ctx.load(page, "fa"); settle(page); lib(page)
        page.evaluate("toggleAiDrawer(true)"); poll(page, DRAWER_OPEN_JS, 2500); page.wait_for_timeout(400)
        rows, bad = [], []
        for n, g in enumerate(tab_walk(page, 40)):
            inside = page.evaluate("() => document.getElementById('aiChatDrawer').contains(document.activeElement)")
            r = check_ring(page, theme, shot_path=_shot_dir(ctx) / f"{tid}-{n:03d}.png")
            rows.append([g["d"], r["ring"], r["3b"]["status"]])
            if not inside or r["ring"] != "pass" or r["3b"]["status"] == "fail":
                why = r["computed"]["fails"] + [f"{k}: {v['why']}" for k, v in r["pixels"]["sides"].items() if v["status"] != "pass"] + \
                      [f"3b {k}: {v['why']}" for k, v in r["3b"]["sides"].items() if v["status"] != "pass"]
                bad.append(f"{g['d']}: inside {inside}, ring {r['ring']}, 3b {r['3b']['status']} {why}"[:400])
        checks = {"controls_reached": _ck(len(rows) >= 8, f"{len(rows)} drawer focus stops"), "ring_and_3b": _ck(not bad, "; ".join(bad) or f"{rows}"),
                  "health": health_check(health.finish())[0]}
        return result(tid, checks, controls=rows)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        c.close()


OCR_FIXTURE = ROOT / "tools/ai_eval/fixtures/bsod-memory-management.png"
OCR_RUN = """async (b64) => { window.LOCAL_THINK_MS = 0; selectedVisionBase64 = b64; selectedVisionMimeType = 'image/png'; await runAiVisionDiagnosis();
  const btn = document.getElementById('aiVisionSubmitBtn');
  return { scripts: [...document.querySelectorAll('script[src*="tesseract"]')].map(s => s.src), report: document.getElementById('diagReportDesc').innerText,
           title: document.getElementById('diagReportTitle').textContent, enabled: !btn.disabled,
           spinnerHidden: document.getElementById('aiVisionSpinner').classList.contains('hidden') }; }"""


def _ocr_b64():
    return base64.b64encode(OCR_FIXTURE.read_bytes()).decode()


def _outside(ctx, page, bucket, allow=()):
    if ctx.target == "dev": allow += ("https://cdn.tailwindcss.com/", "https://fonts.googleapis.com/")   # the dev page's own links, answered by the test's stubs
    page.on("request", lambda r: bucket.append(r.url) if not r.url.startswith((ctx.site.origin, "data:", "blob:") + tuple(allow)) else None)


def ai_v1(ctx):
    """AI-V1 (spec 14, task 20, --target prod): with a key and a provider failure (HTTP 400, no safety signal) the vision fallback runs OCR
    from our own origin (assets/vendor/tesseract-7.0.0/), reads the test photo, shows the OCR result and never the safety message, and no
    request goes to any other site (the provider call, answered by the test, aside)."""
    tid = "AI-V1"
    if ctx.target != "prod":
        return {"id": tid, "status": "n/a", "outcome": "not applicable", "failed_checks": [], "detail": "production target only (--target prod)"}
    c, page, health = ctx.page(1280, 800, "fa", "light", test_id=tid)
    try:
        out = []
        _outside(ctx, page, out, ("https://api.openai.com/",))
        page.route("https://api.openai.com/**", lambda r: r.fulfill(status=400, json={"error": {"message": "x", "type": "invalid_request_error"}}))
        ctx.load(page, "fa"); settle(page); lib(page)
        page.evaluate("() => { aiConfig.provider = 'openai'; aiSessionKey.set('TEST-ONLY-NOT-A-REAL-KEY'); }")
        r = page.evaluate(OCR_RUN, _ocr_b64())
        checks = {"ocr_loads_from_origin": _ck(len(r["scripts"]) == 1 and r["scripts"][0].startswith(ctx.site.origin + "/assets/vendor/tesseract-7.0.0/"), f"{r['scripts']}"),
                  "ocr_result_shown": _ck("MEMORY_MANAGEMENT" in r["report"] and "نتیجهٔ جایگزین مبتنی بر OCR" in r["title"], r["title"] + " | " + r["report"][:160]),
                  "no_request_outside_origin": _ck(not out, f"{out}"),
                  "never_safety": _ck("به دلایل ایمنی" not in r["report"] and "به دلایل ایمنی" not in r["title"], r["title"])}   # no health check: the test's own HTTP 400 is a console error by design
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        c.close()


def ai_ocr_entry(ctx):
    """AI-01 (site-public-1): the photo tab shows without an AI key on the development and the production page, fa and en, and no request
    goes to another site (the photo text is read by Tesseract from our own folder)."""
    tid = "AI-OCR-ENTRY"
    c, page, health = ctx.page(1280, 800, "fa", "light", test_id=tid)
    try:
        out, checks = [], {}
        _outside(ctx, page, out)
        vis = "() => { const b = document.getElementById('aiTabVisionBtn'); return !!b && b.offsetParent !== null; }"
        for lang in ("fa", "en"):
            ctx.load(page, lang); settle(page); lib(page)
            checks[f"tab_{lang}_no_key"] = _ck(page.evaluate(vis), f"{ctx.target}: tab visible {page.evaluate(vis)}")
        checks["no_request_outside_origin"] = _ck(not out, f"{out}")
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        c.close()


def ai_ocr_read(ctx):
    """AI-OCR-READ (both targets, 1280 px, fa, no key): the test photo is read on the page: the report holds MEMORY_MANAGEMENT under the OCR
    title, the button is enabled again and the spinner hidden. A second check in the same page still has one tesseract script tag.
    The folder blocked (404/abort): the visitor gets the new no-key wording, the button is enabled and the spinner hidden (Review Focus 3)."""
    tid = "AI-OCR-READ"
    c, page, health = ctx.page(1280, 800, "fa", "light", test_id=tid)
    c2 = None
    try:
        out = []
        _outside(ctx, page, out)
        ctx.load(page, "fa"); settle(page); lib(page)
        page.evaluate("() => { aiSessionKey.set(''); }")
        b64 = _ocr_b64()
        r1 = page.evaluate(OCR_RUN, b64)
        r2 = page.evaluate(OCR_RUN, b64)
        ok = lambda r: "MEMORY_MANAGEMENT" in r["report"] and "نتیجهٔ جایگزین مبتنی بر OCR" in r["title"] and r["enabled"] and r["spinnerHidden"]
        checks = {"first_read": _ck(ok(r1), r1["title"] + " | " + r1["report"][:160]),
                  "second_read_one_script": _ck(ok(r2) and len(r2["scripts"]) == 1, f"{r2['scripts']}"),
                  "no_request_outside_origin": _ck(not out, f"{out}"),
                  "health": health_check(health.finish())[0]}
        c2, page2, _ = ctx.page(1280, 800, "fa", "light", test_id=tid + "-blocked")
        page2.route("**/assets/vendor/**", lambda r: r.abort())
        ctx.load(page2, "fa"); settle(page2); lib(page2)
        r3 = page2.evaluate(OCR_RUN, b64)
        checks["blocked_folder_nokey_text"] = _ck("بدون کلید هوش مصنوعی، سایت فقط متن انگلیسی عکس را می‌خواند" in r3["report"] and r3["enabled"] and r3["spinnerHidden"],
                                                  r3["title"] + " | " + r3["report"][:200])
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        c.close()
        if c2: c2.close()


def run_ai(ctx):
    return [ai_v1(ctx), ai_ocr_entry(ctx), ai_ocr_read(ctx)] + [drawer_focus_ring(ctx, t, w) for t in ("light", "dark") for w in (375, 1440)] + [_hero_case(ctx, "drawer_side_follows_direction_rtl", drawer_side_rtl), _hero_case(ctx, "drawer_side_follows_direction_rtl_375", drawer_side_rtl, 375),
            _hero_case(ctx, "drawer_side_follows_direction_ltr", drawer_side_ltr), _hero_case(ctx, "drawer_side_follows_direction_ltr_375", drawer_side_ltr, 375),
            _hero_case(ctx, "ai_tool_functions_unchanged", ai_tool_functions_unchanged), _hero_case(ctx, "ai_tool_functions_unchanged_375", ai_tool_functions_unchanged, 375)]


# ----------------------------------------------------------------------------------------------- faster AI failure (AI drawer B, task 1)
# Group `aifail` (design 5, 11a): the trying state after 3 s, the skip button, the remembered failure, the 20 s deadline. The provider is
# answered by page.route (never the real service); the key is a test value. LOCAL_THINK_MS is left unset so "answers at once" is measurable
# against the guide's normal pause. No health check: the provider failures are console errors by design (as in AI-V1).
AIFAIL_ANSWER = "ابتدا کابل برق را بررسی کنید و سپس سیستم را دوباره روشن کنید. اگر مشکل ادامه داشت، با پشتیبانی تماس بگیرید."
AIFAIL_CORS = {"access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS"}
AIFAIL_SPY = "() => { window.__toasts = []; const f = window.showToast; window.showToast = m => { window.__toasts.push(String(m)); return f(m); }; }"
AIFAIL_KEY = "() => { aiConfig.provider = 'openai'; aiConfig.model = 'test-model'; aiSessionKey.set('TEST-ONLY-NOT-A-REAL-KEY'); }"
AIFAIL_BADGE = "() => document.getElementById('aiGeneratedBadge').textContent.trim()"
AIFAIL_REPORT = "() => document.getElementById('diagReportDesc').textContent.replace(/\\s+/g, ' ').trim()"
AIFAIL_NOTE = "هوش مصنوعی در دسترس نبود؛ راهنمای سایت جواب داد."
AIFAIL_RETRY = '#diagReportDesc [data-onclick="aiRetryLive()"]'


def _aifail_case(ctx, tid, fn, key=True):
    c = None
    st = {"n": 0, "mode": "ok", "held": []}
    try:
        c, page, _ = ctx.page(1280, 800, "fa", "light", test_id=tid)

        def handle(r):
            if r.request.method == "OPTIONS":
                return r.fulfill(status=204, headers=AIFAIL_CORS)
            st["n"] += 1
            m = st["mode"]
            if m == "hang": st["held"].append(r)
            elif m == "abort": r.abort()
            elif m == "401": r.fulfill(status=401, headers=AIFAIL_CORS, json={"error": {"message": "bad key"}})
            elif m == "503": r.fulfill(status=503, headers=AIFAIL_CORS, json={"error": {"message": "busy"}})
            else: r.fulfill(status=200, headers=AIFAIL_CORS, json={"choices": [{"message": {"role": "assistant", "content": AIFAIL_ANSWER}, "finish_reason": "stop"}]})
        page.route("https://api.openai.com/**", handle)
        ctx.load(page, "fa"); settle(page); lib(page)
        page.evaluate(AIFAIL_SPY)
        if key: page.evaluate(AIFAIL_KEY)
        return result(tid, fn(page, st))
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        for r in st["held"] if c else []:      # a held request left open would end in a noisy cancelled route at close
            try: r.abort()
            except Exception: pass
        if c: c.close()


def _aifail_ask(page, text="لپ‌تاپم روشن نمی‌شود"):
    page.fill("#aiProblemInput", text)
    t0 = time.monotonic(); page.click("#aiAnalyzeBtn")
    return t0


def _aifail_done(page, t0, ms=4000):
    ok = poll(page, "() => !document.getElementById('aiAnalyzeBtn').disabled", ms)
    return ok, time.monotonic() - t0


def _aifail_late(route, body=None):
    try: route.fulfill(status=200, headers=AIFAIL_CORS, json=body or {"choices": [{"message": {"role": "assistant", "content": AIFAIL_ANSWER}, "finish_reason": "stop"}]})
    except Exception: pass     # the call was abandoned; the browser may already have dropped the request


def aifail_hang_trying_at_3s(page, st):
    st["mode"] = "hang"; _aifail_ask(page)
    page.wait_for_timeout(2400)
    early = page.is_visible("#aiTryingLine")
    empty_early = page.evaluate("() => document.getElementById('aiTryingText').textContent === ''")
    page.wait_for_timeout(800)
    late = page.is_visible("#aiTryingLine")
    txt, btn = page.evaluate("() => [document.getElementById('aiTryingLine').textContent, (document.getElementById('aiTryingSkip') || {}).textContent]")
    box = page.evaluate("() => { const r = document.getElementById('aiTryingSkip').getBoundingClientRect(); return [r.width, r.height]; }")
    live = page.evaluate("() => { const r = document.getElementById('aiTryingLine').closest('[role=status]'); return !!r && getComputedStyle(r).display !== 'none'; }")
    return {"live_region_always_present": _ck(live and empty_early, f"region shown {live}, text empty before 3 s {empty_early}"), "skip_button_44": _ck(box[0] >= 44 and box[1] >= 44, f"{box}"),
            "hidden_before_3s": _ck(not early, f"visible at 2.4 s: {early}"), "visible_after_3s": _ck(late, f"visible at 3.2 s: {late}"),
            "text": _ck("در حال تلاش با هوش مصنوعی…" in txt, txt.strip()), "button": _ck((btn or "").strip() == "جواب راهنمای سایت را بده", btn)}


def _aifail_skip(page, st):
    st["mode"] = "hang"; _aifail_ask(page)
    page.wait_for_selector("#aiTryingSkip", state="visible", timeout=5000)
    t0 = time.monotonic(); page.click("#aiTryingSkip")
    return _aifail_done(page, t0, 3000)


def aifail_skip_answers_now(page, st):
    ok, dt = _aifail_skip(page, st)
    badge = page.evaluate(AIFAIL_BADGE)
    return {"answered_under_500ms": _ck(ok and dt < 0.5, f"{dt:.2f} s"), "local_label": _ck("راهنمای داخلی سایت" in badge, badge),
            "line_hidden": _ck(not page.is_visible("#aiTryingLine"), "trying line hidden after the answer")}


def aifail_skip_ignores_late_answer(page, st):
    _aifail_skip(page, st)
    before = page.evaluate(AIFAIL_REPORT)
    for r in st["held"]: _aifail_late(r)
    page.wait_for_timeout(700)
    s = page.evaluate("() => ({toasts: __toasts, skip: aiTextSkip, badge: document.getElementById('aiGeneratedBadge').textContent.trim(), report: " + AIFAIL_REPORT[6:] + "})")
    return {"no_live_report": _ck("راهنمای داخلی سایت" in s["badge"] and s["report"] == before and "کابل برق را بررسی" not in s["report"], s["badge"]),
            "no_toast": _ck(s["toasts"] == [], f"{s['toasts']}"), "memory_empty": _ck(s["skip"] == "", f"aiTextSkip {s['skip']!r}")}


def aifail_skip_next_tries_ai(page, st):
    _aifail_skip(page, st)
    n0, st["mode"] = st["n"], "ok"
    _aifail_ask(page); ok, _ = _aifail_done(page, time.monotonic())
    return {"request_made": _ck(st["n"] == n0 + 1, f"requests {n0} -> {st['n']}"), "live_answer": _ck(ok and "کابل برق را بررسی" in page.evaluate(AIFAIL_REPORT), "live answer shown")}


def aifail_abort_note_and_memory(page, st):
    st["mode"] = "abort"
    t0 = _aifail_ask(page); ok1, _ = _aifail_done(page, t0)
    rep = page.evaluate(AIFAIL_REPORT)
    out = {"note_and_link": _ck(ok1 and AIFAIL_NOTE in rep and page.is_visible(AIFAIL_RETRY) and "دوباره امتحان کن" in page.inner_text(AIFAIL_RETRY), rep[-120:])}
    box = page.evaluate("(s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.width, r.height]; }", AIFAIL_RETRY)
    out["retry_link_44"] = _ck(box[0] >= 44 and box[1] >= 44, f"{box}")
    page.focus(AIFAIL_RETRY); page.keyboard.press("Shift+Tab"); page.keyboard.press("Tab")      # reached by keyboard: :focus-visible
    ring = page.evaluate("(s) => { const c = getComputedStyle(document.querySelector(s)); return [document.activeElement === document.querySelector(s), c.outlineStyle, c.outlineWidth, c.boxShadow]; }", AIFAIL_RETRY)
    out["retry_link_focus_ring"] = _ck(ring[0] and ((ring[1] != "none" and ring[2] != "0px") or ring[3] != "none"), f"{ring}")
    n1 = st["n"]; st["mode"] = "ok"
    t0 = _aifail_ask(page); ok2, dt = _aifail_done(page, t0, 3000)
    out["next_no_request_fast"] = _ck(ok2 and st["n"] == n1 and dt < 0.5, f"requests {n1} -> {st['n']}, {dt:.2f} s")
    page.click(AIFAIL_RETRY)
    out["link_gone_memory_cleared"] = _ck(page.evaluate("() => aiTextSkip") == "" and page.locator(AIFAIL_RETRY).count() == 0, "retry clears the memory and removes the link")
    n2 = st["n"]; t0 = _aifail_ask(page); _aifail_done(page, t0)
    out["after_retry_one_request"] = _ck(st["n"] == n2 + 1, f"requests {n2} -> {st['n']}")
    return out


def aifail_rejected_once(page, st):
    st["mode"] = "401"
    t0 = _aifail_ask(page); _aifail_done(page, t0)
    toasts1 = page.evaluate("() => __toasts.length"); n1 = st["n"]
    t0 = _aifail_ask(page); ok, dt = _aifail_done(page, t0, 3000)
    rep = page.evaluate(AIFAIL_REPORT)
    out = {"one_toast": _ck(toasts1 == 1, f"toasts {toasts1}"),
           "next_silent_fast": _ck(ok and st["n"] == n1 and dt < 0.5 and page.evaluate("() => __toasts.length") == 1, f"requests {n1} -> {st['n']}, {dt:.2f} s, toasts {page.evaluate('() => __toasts.length')}"),
           "no_note": _ck(AIFAIL_NOTE not in rep and page.locator(AIFAIL_RETRY).count() == 0, "no note, no link")}
    page.evaluate("""() => { document.getElementById('aiProviderSelect').value = 'openai'; document.getElementById('userCustomApiKeyInput').value = 'TEST-ONLY-NOT-A-REAL-KEY';
      document.getElementById('aiModelInput').value = 'test-model'; saveCustomApiKey(); }""")
    st["mode"] = "ok"; n2 = st["n"]
    t0 = _aifail_ask(page); _aifail_done(page, t0)
    out["settings_save_clears"] = _ck(st["n"] == n2 + 1, f"requests {n2} -> {st['n']}")
    return out


def aifail_slow_valid_kept(page, st):
    st["mode"] = "hang"; t0 = _aifail_ask(page)
    page.wait_for_timeout(15000)
    for r in st["held"]: _aifail_late(r)
    ok, dt = _aifail_done(page, t0, 3000)
    badge, rep = page.evaluate(AIFAIL_BADGE), page.evaluate(AIFAIL_REPORT)
    return {"live_answer": _ck(ok and "کابل برق را بررسی" in rep and "راهنمای داخلی سایت" not in badge, f"{dt:.1f} s; {badge}")}


def aifail_deadline_20s_with_retry(page, st):
    seen = []
    def second_hangs(r):
        if r.request.method == "OPTIONS": return r.fulfill(status=204, headers=AIFAIL_CORS)
        seen.append(1)
        if len(seen) == 1: r.fulfill(status=503, headers=AIFAIL_CORS, json={"error": {"message": "busy"}})
        else: st["held"].append(r)
    page.unroute("https://api.openai.com/**"); page.route("https://api.openai.com/**", second_hangs)
    t0 = _aifail_ask(page)
    ok, dt = _aifail_done(page, t0, 24000)
    badge = page.evaluate(AIFAIL_BADGE)
    return {"guide_at_20s": _ck(ok and 19.5 <= dt <= 21.5 and "راهنمای داخلی سایت" in badge, f"{dt:.2f} s; {badge}"), "two_requests": _ck(len(seen) == 2, f"{len(seen)}")}


def aifail_vision_ignores_memory(page, st):
    page.evaluate("() => { aiTextSkip = 'unreachable'; }")
    st["mode"] = "401"
    r = page.evaluate("""async () => { let e = ''; try { await callAiApi({ system: 's', messages: [{ role: 'user', text: 'x' }] }, 0); } catch (x) { e = x.message; noteAiFailure(x, true); }
      return { e, skip: aiTextSkip }; }""")
    return {"provider_called": _ck(st["n"] == 1 and r["e"] == "AI_KEY_REJECTED", f"requests {st['n']}, error {r['e']}"),
            "memory_now_rejected": _ck(r["skip"] == "rejected", f"aiTextSkip {r['skip']!r}")}   # the photo call ignored 'unreachable'; its 401 stops text calls too


def aifail_vision_blocked_after_reject(page, st):
    st["mode"] = "401"
    t0 = _aifail_ask(page); _aifail_done(page, t0)
    r = page.evaluate("""async () => { const t = __toasts.length; let e = ''; try { await callAiApi({ system: 's', messages: [{ role: 'user', text: 'x' }] }, 0); } catch (x) { e = x.message; noteAiFailure(x, true); }
      return { e, skip: aiTextSkip, toasts: __toasts.length - t }; }""")
    return {"no_request_sent": _ck(st["n"] == 1 and r["e"] == "AI_KEY_REJECTED", f"requests {st['n']}, error {r['e']}"),
            "rejected_toast": _ck(r["toasts"] == 1, f"new toasts {r['toasts']}"), "memory_kept": _ck(r["skip"] == "rejected", f"aiTextSkip {r['skip']!r}")}


def aifail_vision_401_then_text_no_call(page, st):
    st["mode"] = "401"
    page.evaluate("""async () => { try { await callAiApi({ system: 's', messages: [{ role: 'user', text: 'x' }] }, 0); } catch (x) { noteAiFailure(x, true); } }""")
    t0 = _aifail_ask(page); ok, dt = _aifail_done(page, t0, 4000)
    return {"no_text_call": _ck(st["n"] == 1, f"provider calls {st['n']} (the photo call only)"), "answered": _ck(ok and "راهنمای داخلی سایت" in page.evaluate(AIFAIL_BADGE), page.evaluate(AIFAIL_BADGE))}


def aifail_stale_retry_after_reject(page, st):
    st["mode"] = "abort"
    t0 = _aifail_ask(page); _aifail_done(page, t0, 4000)
    has_link = page.locator(AIFAIL_RETRY).count() == 1
    page.evaluate("() => { aiTextSkip = ''; }")      # as the settings save does; the links on screen stay
    st["mode"] = "401"; n0 = st["n"]
    t0 = _aifail_ask(page); _aifail_done(page, t0, 4000)
    n1 = st["n"]
    page.evaluate("() => aiRetryLive()")             # the old link
    t0 = _aifail_ask(page); _aifail_done(page, t0, 4000)
    return {"had_retry_link": _ck(has_link, ""), "new_key_rejected": _ck(n1 > n0 and page.evaluate("() => aiTextSkip") == "rejected", f"{n0} -> {n1}"),
            "old_link_no_resend": _ck(st["n"] == n1, f"requests {n1} -> {st['n']}")}


def aifail_skip_during_retry_sleep(page, st):
    seen = []
    def first_503_then_hang(r):
        if r.request.method == "OPTIONS": return r.fulfill(status=204, headers=AIFAIL_CORS)
        seen.append(1)
        if len(seen) == 1: r.fulfill(status=503, headers=AIFAIL_CORS, json={"error": {"message": "busy"}})
        else: st["held"].append(r)
    page.unroute("https://api.openai.com/**"); page.route("https://api.openai.com/**", first_503_then_hang)
    _aifail_ask(page); page.wait_for_timeout(350)      # inside the 1 s wait before the retry
    t0 = time.monotonic(); page.evaluate("() => aiSkipLive()")
    ok, dt = _aifail_done(page, t0, 3000)
    page.wait_for_timeout(1200)
    return {"answered_at_once": _ck(ok and dt < 0.5, f"{dt:.2f} s"), "no_retry_sent": _ck(len(seen) == 1, f"requests {len(seen)}"),
            "silent": _ck(page.evaluate("() => __toasts.length === 0 && aiTextSkip === ''"), "no toast, no memory")}


def aifail_no_key_unchanged(page, st):
    t0 = _aifail_ask(page); ok, dt = _aifail_done(page, t0, 4000)
    return {"normal_pause": _ck(ok and dt >= 1.0, f"{dt:.2f} s"), "no_request": _ck(st["n"] == 0, f"requests {st['n']}"),
            "no_trying_line": _ck(not page.is_visible("#aiTryingLine"), "hidden")}


def run_aifail(ctx):
    cases = [("hang_trying_at_3s", aifail_hang_trying_at_3s), ("skip_answers_now", aifail_skip_answers_now), ("skip_ignores_late_answer", aifail_skip_ignores_late_answer),
             ("skip_next_tries_ai", aifail_skip_next_tries_ai), ("abort_note_and_memory", aifail_abort_note_and_memory), ("rejected_once", aifail_rejected_once),
             ("slow_valid_kept", aifail_slow_valid_kept), ("deadline_20s_with_retry", aifail_deadline_20s_with_retry), ("vision_ignores_memory", aifail_vision_ignores_memory),
             ("vision_blocked_after_reject", aifail_vision_blocked_after_reject), ("vision_401_then_text_no_call", aifail_vision_401_then_text_no_call), ("stale_retry_after_reject", aifail_stale_retry_after_reject), ("skip_during_retry_sleep", aifail_skip_during_retry_sleep)]
    return [_aifail_case(ctx, "aifail-" + n, f) for n, f in cases] + [_aifail_case(ctx, "aifail-no_key_unchanged", aifail_no_key_unchanged, key=False)]


# ----------------------------------------------------------------------------------------------- AI drawer B shell (task 2)
# Group `drawer`: one-line header, the options menu, scrim, short screens, the header entry. No provider is called; no health check
# (these cases measure layout and focus only).
DRW_OPEN = "() => { const d = document.getElementById('aiChatDrawer'); return !d.classList.contains('hidden') && !d.classList.contains('pp-drawer-closed') && getComputedStyle(d).transform === 'none'; }"
DRW_CLOSED = "() => document.getElementById('aiChatDrawer').classList.contains('hidden')"
DRW_CTRLS = """() => { const out = [];
  document.querySelectorAll('#aiChatDrawer :is(button, a[href], input, select, textarea)').forEach(e => { const r = e.getBoundingClientRect();
    if (r.width && r.height && getComputedStyle(e).visibility !== 'hidden') out.push([(e.id || e.getAttribute('data-onclick') || e.tagName).slice(0, 40), Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10]); });
  return out; }"""
DRW_SMALL = """() => { const bad = [], w = document.createTreeWalker(document.getElementById('aiChatDrawer'), NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) { if (!n.textContent.trim()) continue; const e = n.parentElement, cs = getComputedStyle(e);
    if (!e.getClientRects().length || cs.visibility === 'hidden' || e.closest('[hidden], .hidden')) continue;
    if (parseFloat(cs.fontSize) < 12) bad.push(n.textContent.trim().slice(0, 20) + ' ' + cs.fontSize); }
  return bad; }"""
DRW_HEAD = """() => { const h = document.querySelector('#aiChatDrawer .pp-aid-head'), t = document.getElementById('aiChatDrawerTitle'), tile = h && h.querySelector('.pp-ai-tile'),
  lh = parseFloat(getComputedStyle(t).lineHeight), tl = tile && tile.getBoundingClientRect();
  return { head: !!h, lines: Math.round(t.getBoundingClientRect().height / lh * 10) / 10, tile: tl ? [tl.width, tl.height] : null,
    sub: !!document.querySelector('#aiChatDrawer [data-i18n="drawer.sub"]'), settings: !!(h && h.querySelector('[data-onclick^="openAiSettingsModal"]')),
    input: getComputedStyle(document.getElementById('aiChatDrawerInput')).fontSize }; }"""
DRW_OVF = "() => { const d = document.getElementById('aiChatDrawer'), e = document.documentElement; return [e.scrollWidth, e.clientWidth, d.scrollWidth, d.clientWidth]; }"
DRW_INPUT_IN = """() => { const r = document.getElementById('aiChatDrawerInput').getBoundingClientRect(), b = document.getElementById('aiChatDrawerSendBtn').getBoundingClientRect();
  const vw = document.documentElement.clientWidth, vh = innerHeight;
  return { in: r.top >= -0.5 && r.bottom <= vh + 0.5 && r.left >= -0.5 && r.right <= vw + 0.5 && b.bottom <= vh + 0.5 && b.top >= -0.5, r: [r.top, r.bottom, r.left, r.right], vh, vw }; }"""


DRW_CONTRAST = """() => { const rgb = s => s.match(/[\\d.]+/g).map(Number), lin = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; },
  L = c => .2126 * lin(c[0]) + .7152 * lin(c[1]) + .0722 * lin(c[2]);
  const bg = e => { for (; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length < 4 || c[3] > .99) { if (c.length < 4 || c[3] > .99) { if (getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)') return c; } } } return [255, 255, 255]; };
  return ['#aiDrawerMenu .pp-ai-mi:not(.pp-ai-mi-small)', '#aiDrawerMenu .pp-ai-mi-small', '#aiDrawerMenu .pp-ai-mlabel', '.pp-ai-src'].map(q => { const e = document.querySelector(q), f = rgb(getComputedStyle(e).color), b = bg(e);
    const a = L(f), c = L(b); return [q.slice(-18), (Math.max(a, c) + .05) / (Math.min(a, c) + .05)]; }); }"""


def _drw_case(ctx, tid, w, h, lang, theme, fn, open_drawer=True):
    c = None
    try:
        c, page, _ = ctx.page(w, h, lang, theme, test_id=tid)
        ctx.load(page, lang); settle(page); lib(page)
        if open_drawer:
            page.evaluate("toggleAiDrawer(true)"); poll(page, DRW_OPEN, 2500); page.wait_for_timeout(300)
        return result(tid, fn(page))
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def drw_layout(page):
    g = page.evaluate(DRW_HEAD)
    out = {"header_one_line": _ck(g["head"] and g["lines"] <= 1.05 and g["tile"] and abs(g["tile"][0] - g["tile"][1]) < 0.5 and not g["sub"] and not g["settings"], f"{g}")}
    off = page.evaluate("""() => [...document.querySelectorAll('.pp-aid-head .pp-ic')].map(s => { const a = s.getBoundingClientRect(), b = s.parentElement.getBoundingClientRect();
      return [a.x + a.width / 2 - b.x - b.width / 2, a.y + a.height / 2 - b.y - b.height / 2]; })""")
    out["icons_centred"] = _ck(len(off) == 3 and all(abs(v) < 0.6 for o in off for v in o), f"{off}")
    page.click("#aiDrawerOptionsBtn"); page.wait_for_timeout(100)      # measured with the menu open too
    vis = page.evaluate(DRW_CTRLS); small = [v for v in vis if v[1] < 44 or v[2] < 44]
    out["targets_44"] = _ck(len(vis) >= 8 and not small, f"{len(vis)} controls; small {small[:4]}")
    bad = page.evaluate(DRW_SMALL)
    out["no_small_text"] = _ck(not bad and g["input"] == "16px", f"{bad[:4]}; input {g['input']}")
    ct = page.evaluate(DRW_CONTRAST)
    out["contrast_4_5"] = _ck(all(r >= 4.5 for _, r in ct) and len(ct) >= 4, f"{[(n, round(r, 2)) for n, r in ct]}")
    o = page.evaluate(DRW_OVF)
    out["no_overflow"] = _ck(o[0] <= o[1] and o[2] <= o[3], f"{o}")
    return out


def drw_menu(page):
    out = {}
    page.click("#aiDrawerOptionsBtn"); page.wait_for_timeout(100)
    got = page.evaluate("""() => { const m = document.getElementById('aiDrawerMenu'); return { role: m.getAttribute('role'), vis: !m.hidden && m.getBoundingClientRect().width > 0,
      items: [...m.querySelectorAll('[role^="menuitem"]')].map(b => [b.textContent.trim(), b.getAttribute('aria-checked')]), exp: document.getElementById('aiDrawerOptionsBtn').getAttribute('aria-expanded') }; }""")
    en = page.evaluate("document.documentElement.lang") == "en"
    want = [["New conversation", None], ["فا", "false"], ["EN", "false"], ["Auto", "true"], ["AI settings (optional)", None]] if en else \
           [["گفتگوی تازه", None], ["فا", "false"], ["EN", "false"], ["خودکار", "true"], ["تنظیمات هوش مصنوعی (اختیاری)", None]]
    out["menu_items"] = _ck(got["role"] == "menu" and got["vis"] and got["exp"] == "true" and got["items"] == want, f"{got}")
    at = lambda: page.evaluate("() => [...document.querySelectorAll('#aiDrawerMenu [role^=\"menuitem\"]')].indexOf(document.activeElement)")
    seq = [at()]
    for k in ("ArrowDown", "ArrowDown", "ArrowUp", "End", "Home"):
        page.keyboard.press(k); seq.append(at())
    out["menu_keyboard"] = _ck(seq == [0, 1, 2, 1, 4, 0], f"{seq}")
    page.keyboard.press("Escape"); page.wait_for_timeout(100)
    s1 = page.evaluate("() => [document.getElementById('aiDrawerMenu').hidden, document.activeElement.id, !document.getElementById('aiChatDrawer').classList.contains('hidden')]")
    page.keyboard.press("Escape"); page.wait_for_timeout(500)
    s2 = page.evaluate(DRW_CLOSED)
    out["menu_esc_order"] = _ck(s1 == [True, "aiDrawerOptionsBtn", True] and s2, f"after 1st Esc {s1}; drawer hidden after 2nd {s2}")
    page.evaluate("toggleAiDrawer(true)"); poll(page, DRW_OPEN, 2500)
    page.click("#aiDrawerOptionsBtn"); page.click("#aiDrawerMenu [role=menuitem]:last-child"); page.wait_for_timeout(200)
    out["menu_settings_opens"] = _ck(page.evaluate("() => !document.getElementById('aiSettingsModal').classList.contains('hidden') && document.getElementById('aiDrawerMenu').hidden"), "settings dialog open, menu closed")
    return out


def drw_scrim(page):
    w = page.viewport_size["width"]
    r = page.evaluate("() => { const s = document.getElementById('aiDrawerScrim'), sr = s.getBoundingClientRect(), d = document.getElementById('aiChatDrawer').getBoundingClientRect();"
                      " return { shown: !s.classList.contains('hidden') && sr.width > 0 && getComputedStyle(s).display !== 'none', dw: d.width, left: d.left, vw: innerWidth }; }")
    if w < 768:
        return {"no_scrim_when_full_width": _ck(r["dw"] >= r["vw"] - 1 and not r["shown"], f"{r}")}
    px = 20 if r["left"] > 100 else w - 20      # a point on the page side of the drawer
    t = page.evaluate("() => { const e = document.querySelector('#aiChatHistoryContainer .pp-ai-bub p'), b = e.getBoundingClientRect(); return [b.left + 20, b.top + 8]; }")
    page.mouse.move(t[0], t[1]); page.mouse.down(); page.mouse.move(px, t[1], steps=6); page.mouse.up(); page.wait_for_timeout(500)
    kept = not page.evaluate(DRW_CLOSED)
    page.mouse.click(px, 300); page.wait_for_timeout(500)
    return {"scrim_shown": _ck(r["shown"], f"{r}"), "drag_selection_over_scrim_keeps_drawer": _ck(kept, "drawer still open after a drag that ends on the scrim"),
            "scrim_click_closes": _ck(page.evaluate(DRW_CLOSED), f"clicked x={px}")}


def drw_focus(page):
    page.evaluate("toggleAiDrawer(false)"); page.wait_for_timeout(500)
    page.evaluate("() => { window.__f = []; document.addEventListener('focusin', e => window.__f.push(e.target.id || e.target.tagName), true); }")
    page.focus("#aiHeaderGuideBtn") if page.is_visible("#aiHeaderGuideBtn") else None
    page.evaluate("toggleAiDrawer(true)"); page.wait_for_timeout(400)
    f = page.evaluate("() => [window.__f.filter(x => x !== 'aiHeaderGuideBtn'), document.activeElement.id]")
    out = {"open_focus_once": _ck(f[1] == "aiChatDrawerInput" and f[0] == ["aiChatDrawerInput"], f"{f}")}
    page.keyboard.press("Escape"); page.wait_for_timeout(500)
    back = page.evaluate("() => document.activeElement.id")
    out["close_returns_focus"] = _ck(back == "aiHeaderGuideBtn", f"focus {back!r}")
    return out


def drw_short(page):
    g0 = page.evaluate(DRW_INPUT_IN)
    out = {"input_visible_open": _ck(g0["in"], f"{g0}")}
    n0 = page.evaluate("document.getElementById('aiChatHistoryContainer').children.length")
    page.fill("#aiChatDrawerInput", "لپ‌تاپم روشن نمی‌شود"); page.keyboard.press("Enter")
    poll(page, f"() => document.getElementById('aiChatHistoryContainer').children.length >= {n0 + 2}", 6000); page.wait_for_timeout(1500)
    g = page.evaluate(DRW_INPUT_IN)
    out["input_visible_after_answer"] = _ck(g["in"], f"{g}")
    return out


def drw_forced(page):
    page.emulate_media(forced_colors="active"); page.wait_for_timeout(100)
    page.click("#aiDrawerOptionsBtn")
    got = page.evaluate("""() => ['#aiDrawerOptionsBtn', '#aiChatDrawer [data-onclick^="toggleAiDrawer(false)"].pp-ai-hbtn', '#aiDrawerStart .pp-chip', '#aiChatDrawerSendBtn', '#aiDrawerMenu .pp-ai-mi']
      .map(s => { const e = document.querySelector(s); return [s.slice(0, 34), e ? parseFloat(getComputedStyle(e).borderTopWidth) : -1]; })""")
    return {"forced_colors_borders": _ck(all(b > 0 for _, b in got), f"{got}")}


DRW_BASE_CLIP = {"fa|None|1181": 19, "fa|None|1220": 2, "fa|None|1261": 12, "fa|None|1280": 12, "fa|None|1366": 12, "fa|None|1440": 12, "en|None|1181": 10, "en|3|1181": 3, "en|0|1181": 3}


def drw_entry(page):
    w = page.viewport_size["width"]
    g = page.evaluate("""() => { const b = document.getElementById('aiHeaderGuideBtn'), r = b.getBoundingClientRect(), h = document.getElementById('mainHeader').getBoundingClientRect(),
      e = document.documentElement; return { vis: r.width > 0 && getComputedStyle(b).display !== 'none', w: r.width, h: r.height, hh: h.height, ovf: e.scrollWidth - e.clientWidth, label: b.getAttribute('aria-label') }; }""")
    if w < 1024:
        return {"entry_hidden_below_1024": _ck(not g["vis"], f"{g}")}
    out = {"entry_visible_no_wrap": _ck(g["vis"] and g["w"] >= 44 and g["h"] >= 44 and g["hh"] <= 72 and g["ovf"] <= 0 and g["label"], f"{g}")}
    page.click("#aiHeaderGuideBtn"); out["entry_opens_drawer"] = _ck(poll(page, DRW_OPEN, 2500), "drawer open")
    if w == 1024:       # the bar itself (not only the page) fits at every width the entry is shown
        page.evaluate("toggleAiDrawer(false)"); page.wait_for_timeout(400)
        bad = []
        lang = page.evaluate("document.documentElement.lang") or "fa"
        for sw, pres in [(sw, pres) for sw in (1024, 1060, 1100, 1140, 1180, 1181, 1220, 1260, 1261, 1280, 1366, 1440) for pres in (None, 3, 0)]:      # presence state changes the badge text
            page.evaluate("n => setPresenceOnline(n)", pres)
            page.set_viewport_size({"width": sw, "height": 800}); page.wait_for_timeout(150)
            q = page.evaluate("() => { const b = document.querySelector('#mainHeader .pp-hdr-bar'), h = document.getElementById('mainHeader').getBoundingClientRect();"
                              " const l = document.querySelector('#loginBtn .pp-hdr-label'); return { bar: b.scrollWidth - b.clientWidth, doc: document.documentElement.scrollWidth - innerWidth, hh: Math.round(h.height),"
                              " login: l && l.getClientRects().length ? l.scrollWidth - l.clientWidth : 0 }; }")
            base = DRW_BASE_CLIP.get(f"{lang}|{pres}|{sw}", 0)      # «ورود» clipping measured on ba48c0c (before the entry): never worse than that
            if q["bar"] > 1 or q["doc"] > 0 or q["hh"] > 72 or q["login"] > base: bad.append((sw, pres, q, base))
        out["header_bar_fits_1024_to_1440"] = _ck(not bad, f"bad {bad}")
    return out


def drw_launcher(page):
    page.evaluate("() => window.scrollTo(0, document.documentElement.scrollHeight)"); page.wait_for_timeout(300)
    g = page.evaluate("""() => { const a = document.getElementById('aiFloatingLauncher').getBoundingClientRect(), s = document.querySelector('[data-i18n="footer.copyright"]'), c = s.getBoundingClientRect();
      return { vis: a.width > 0, a: [a.left, a.top, a.right, a.bottom], c: [c.left, c.top, c.right, c.bottom], hit: !(a.right <= c.left || a.left >= c.right || a.bottom <= c.top || a.top >= c.bottom) }; }""")
    return {"launcher_not_over_copyright": _ck(g["vis"] and not g["hit"], f"{g}")}


def drw_welcome(page):
    en = page.evaluate("document.documentElement.lang") == "en"
    g = page.evaluate("""() => { const p = document.querySelector('#aiChatHistoryContainer p[lang="en"][dir="ltr"]'); if (!p) return null; const cs = getComputedStyle(p);
      return { shown: p.getClientRects().length > 0, display: cs.display, text: p.textContent.trim(), prev: p.previousElementSibling && p.previousElementSibling.tagName }; }""")
    if en:
        return {"welcome_english_line_hidden": _ck(g is not None and not g["shown"], f"{g}")}
    return {"welcome_english_line": _ck(g is not None and g["shown"] and g["display"] == "block" and g["text"] == "You can also write in English." and g["prev"] == "P", f"{g}")}


# ---- task 3: the conversation (bubbles, action row, answer-start scroll, busy, English chips, trying state, bidi)
DC_LIVE = "برای باز کردن Task Manager کلیدهای Ctrl+Shift+Esc را بزن.\n\n1. ابتدا کابل برق را بررسی کن.\n2. سپس سیستم را دوباره روشن کن."
DC_LIVE_EN = "Check the power cable first.\n\n1. Unplug it for 30 seconds.\n2. Plug it back in and restart."
DC_ANS = "() => [...document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep]):not(.pp-ai-think)')]"
DC_UB = "document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-me').length"
DC_AN = "document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep]):not(.pp-ai-think)').length"
DC_IDLE = "() => document.getElementById('aiChatHistoryContainer').getAttribute('aria-busy') === 'false' && !document.getElementById('aiChatDrawerSendBtn').disabled"


def _dc_case(ctx, tid, fn, w=390, h=844, lang="fa", key=False):
    c = None
    st = {"n": 0, "mode": "ok", "held": [], "body": DC_LIVE}
    try:
        c, page, _ = ctx.page(w, h, lang, "light", test_id=tid)

        def handle(r):
            if r.request.method == "OPTIONS": return r.fulfill(status=204, headers=AIFAIL_CORS)
            st["n"] += 1
            m = st["mode"]
            if m == "hang": st["held"].append(r)
            elif m == "abort": r.abort()
            elif m == "401": r.fulfill(status=401, headers=AIFAIL_CORS, json={"error": {"message": "bad key"}})
            else: r.fulfill(status=200, headers=AIFAIL_CORS, json={"choices": [{"message": {"role": "assistant", "content": st["body"]}, "finish_reason": "stop"}]})
        page.route("https://api.openai.com/**", handle)
        ctx.load(page, lang); settle(page); lib(page)
        page.evaluate(AIFAIL_SPY)
        if key: page.evaluate(AIFAIL_KEY)
        page.evaluate("() => { window.LOCAL_THINK_MS = 0; }")
        page.evaluate("toggleAiDrawer(true)"); poll(page, DRW_OPEN, 2500); page.wait_for_timeout(300)
        return result(tid, fn(page, st))
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        for r in st["held"] if c else []:
            try: r.abort()
            except Exception: pass
        if c: c.close()


def _dc_ask(page, text="صفحه‌ی کامپیوترم آبی می‌شه", ms=8000):
    page.fill("#aiChatDrawerInput", text); page.press("#aiChatDrawerInput", "Enter")
    page.wait_for_timeout(50)
    return poll(page, DC_IDLE, ms)


def dc_start_hides(page, st):
    vis = "() => { const e = document.getElementById('aiDrawerStart'); return !e.hidden && getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0; }"
    a = page.evaluate(vis); _dc_ask(page); b = page.evaluate(vis)
    page.evaluate("aiDrawerMenuReset()"); c = page.evaluate(vis)
    return {"visible_empty": _ck(a, ""), "hidden_after_answer": _ck(not b, ""), "visible_after_reset": _ck(c, "")}


DC_ACTS = """() => { const b = [...document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep])')].pop(), rows = b.querySelectorAll('.pp-ai-acts'),
  btns = [...b.querySelectorAll('.pp-ai-acts button')].map(x => { const r = x.getBoundingClientRect(), svg = x.querySelector('svg'); let same = true;
    if (svg) { const s = svg.getBoundingClientRect(), tn = [...x.childNodes].find(n => n.nodeType === 3 && n.textContent.trim()), q = document.createRange(); q.selectNodeContents(tn);
      const L = [...q.getClientRects()], last = L[L.length - 1]; same = !!last && Math.abs((s.top + s.bottom) / 2 - (last.top + last.bottom) / 2) < last.height; }
    return { t: x.textContent.trim(), h: Math.round(r.height * 10) / 10, arrow: !!svg, same }; });
  return { rows: rows.length, btns }; }"""


def _dc_acts_checks(page, copy):
    g = page.evaluate(DC_ACTS); t = [b["t"] for b in g["btns"]]
    return {"one_row": _ck(g["rows"] == 1, f"{g['rows']}"),
            "labels": _ck(("کپی مراحل" in t) == copy and "درخواست ریموت با همین خلاصه" in t and "رزرو نوبت حضوری" in t, f"{t}"),
            "targets_44": _ck(all(b["h"] >= 44 for b in g["btns"]), f"{[b['h'] for b in g['btns']]}"),
            "arrow_on_label_line": _ck(all(b["same"] for b in g["btns"] if b["arrow"]) and any(b["arrow"] for b in g["btns"]), f"{g['btns']}")}


def dc_actions_guide(page, st):
    _dc_ask(page, "لپ‌تاپم روشن نمی‌شود"); return _dc_acts_checks(page, True)


def dc_actions_live(page, st):
    _dc_ask(page, "لپ‌تاپم روشن نمی‌شود", 12000)
    out = _dc_acts_checks(page, True)
    out["live_label"] = _ck(page.evaluate("() => /هوش مصنوعی/.test(document.querySelector('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep]) .pp-ai-src').textContent)"), "live source")
    out["copy_has_numbered_lines"] = _ck(page.evaluate("() => (document.querySelector('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep])').dataset.aiSteps || '').split('\\n').length === 2"), "2 steps")
    return out


DC_ARROW = "() => { const b = [...document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep])')].pop(), a = b.querySelector('.pp-ai-acts [data-arrow]'); return [b.dir, getComputedStyle(a).transform]; }"


def dc_arrow_follows_bubble(page, st):
    lang = page.evaluate("document.documentElement.lang")
    page.evaluate("setAiLang('en')" if lang != "en" else "setAiLang('fa')")
    _dc_ask(page, "My computer shows a blue screen" if lang != "en" else "صفحه‌ی کامپیوترم آبی می‌شه")
    d, t = page.evaluate(DC_ARROW)
    want_ltr = lang != "en"
    return {"dir": _ck(d == ("ltr" if want_ltr else "rtl"), d), "arrow": _ck((t != "none") == want_ltr, f"{d} {t}")}   # LTR answer: flipped to point right; RTL answer: left, as drawn


DC_SCROLL = "() => { const h = document.getElementById('aiChatHistoryContainer'), b = [...h.querySelectorAll(':scope > .pp-ai-bub:not([data-keep])')].pop(); return [b.getBoundingClientRect().top - h.getBoundingClientRect().top, h.scrollTop + h.clientHeight >= h.scrollHeight - 1]; }"


def dc_scroll_to_answer_start(page, st):
    _dc_ask(page); page.wait_for_timeout(150)
    top, atend = page.evaluate(DC_SCROLL)
    return {"answer_top": _ck(0 <= top <= 24 or (atend and 0 <= top), f"top {top:.1f} (history cannot scroll further: {atend})")}


def dc_scroll_long_answer(page, st):
    """A guide answer taller than the history must start at the top (0-24 px): no 'cannot scroll further' escape."""
    _dc_ask(page, "لپ‌تاپم روشن نمی‌شود"); page.wait_for_timeout(150)
    top, _ = page.evaluate(DC_SCROLL)
    tall = page.evaluate("() => { const h = document.getElementById('aiChatHistoryContainer'), b = [...h.querySelectorAll(':scope > .pp-ai-bub:not([data-keep])')].pop(); return [b.offsetHeight, h.clientHeight]; }")
    return {"answer_taller_than_history": _ck(tall[0] > tall[1], f"{tall}"), "answer_top": _ck(0 <= top <= 24, f"top {top:.1f}")}


DC_FRESH = "() => [document.querySelectorAll('#aiChatHistoryContainer > :not([data-keep])').length, !document.getElementById('aiDrawerStart').hidden, document.getElementById('aiChatHistoryContainer').getAttribute('aria-busy'), JSON.stringify(aiDrawerCase) === JSON.stringify(PoshtibanGuide.createCase())]"


def _dc_reset_mid(page, st, hang):
    if hang:
        st["mode"] = "hang"; page.fill("#aiChatDrawerInput", "لپ‌تاپم روشن نمی‌شود"); page.press("#aiChatDrawerInput", "Enter"); page.wait_for_timeout(3400)
    else:
        page.evaluate("() => { window.LOCAL_THINK_MS = 1500; }")
        page.fill("#aiChatDrawerInput", "لپ‌تاپم روشن نمی‌شود"); page.press("#aiChatDrawerInput", "Enter"); page.wait_for_timeout(300)
    page.evaluate("aiDrawerMenuReset()")
    g0 = page.evaluate(DC_FRESH)
    for r in st["held"]: _aifail_late(r)
    page.wait_for_timeout(2000)
    g1 = page.evaluate(DC_FRESH)
    st["mode"] = "ok"; page.evaluate("() => { window.LOCAL_THINK_MS = 0; }")
    ok = _dc_ask(page, "لپ‌تاپم روشن نمی‌شود", 6000)
    return {"fresh_after_reset": _ck(g0[0] == 0 and g0[1] and g0[2] == "false", f"{g0}"), "no_late_answer_case_untouched": _ck(g1 == g0 and g1[3], f"{g1}"),
            "next_question_answered": _ck(ok and page.evaluate(DC_UB) == 1 and page.evaluate(DC_AN) == 1, f"{page.evaluate(DC_UB)} {page.evaluate(DC_AN)}")}


def dc_reset_mid_guide(page, st): return _dc_reset_mid(page, st, False)
def dc_reset_mid_hung(page, st): return _dc_reset_mid(page, st, True)


def _dc_handoff(page, text):
    page.evaluate("() => { document.getElementById('remoteProblemInput').value = 'قبلی'; }")
    page.click("#aiChatHistoryContainer > .pp-ai-bub:not([data-keep]) [data-ai-handoff] >> nth=-1"); page.wait_for_timeout(300)
    return page.evaluate("() => [document.getElementById('remoteProblemInput').value, PoshtibanGuide.caseSummary(aiDrawerCase, 'fa')]")


def dc_handoff_live_question(page, st):
    q = "لپ‌تاپم روشن نمی‌شود"; _dc_ask(page, q, 12000); v = _dc_handoff(page, q)
    return {"field_gets_question": _ck(v[0] == q, f"{v[0]!r}")}


def dc_handoff_guide_summary(page, st):
    _dc_ask(page, "لپ‌تاپم روشن نمی‌شود"); v = _dc_handoff(page, "")
    return {"summary_when_card": _ck(bool(v[1]) and v[0] == v[1][:1000], f"{v[0][:60]!r} / {v[1][:60]!r}")}


def dc_busy_blocks_second_send(page, st):
    page.evaluate("() => { window.LOCAL_THINK_MS = 1200; }")
    page.fill("#aiChatDrawerInput", "اول"); page.press("#aiChatDrawerInput", "Enter")
    page.fill("#aiChatDrawerInput", "دوم"); page.press("#aiChatDrawerInput", "Enter")
    page.evaluate("() => sendQuickAiQuery('سوم')")
    busy = page.evaluate("() => [document.getElementById('aiChatDrawerSendBtn').disabled, document.getElementById('aiChatHistoryContainer').getAttribute('aria-busy')]")
    said = page.evaluate("() => [document.getElementById('aiDrawerStatus').textContent, T('chat.think.1')]")
    ok = poll(page, DC_IDLE, 6000)
    return {"thinking_announced": _ck(bool(said[1]) and said[0] == said[1], f"{said}"), "busy_state": _ck(busy == [True, "true"], f"{busy}"), "one_user_bubble": _ck(page.evaluate(DC_UB) == 1, f"{page.evaluate(DC_UB)}"),
            "one_answer": _ck(ok and page.evaluate(DC_AN) == 1, f"{page.evaluate(DC_AN)}"), "idle_after": _ck(ok, "send enabled, aria-busy false")}


def dc_focus_after_chip(page, st):
    page.click("#aiQuickChips .pp-chip >> nth=0"); poll(page, DC_IDLE, 8000)
    foc = page.evaluate("() => document.activeElement.id")
    return {"focus_after_chip": _ck(foc == "aiChatDrawerInput", f"focus {foc!r}")}


def dc_en_chips_send_english(page, st):
    ask = page.evaluate("() => T('drawer.chip.games.ask')")
    page.click("#aiQuickChips .pp-chip >> nth=0"); poll(page, DC_IDLE, 8000)
    g = page.evaluate("() => [document.querySelector('#aiChatHistoryContainer > .pp-ai-me').textContent, [...document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep])')].pop().dir]")
    return {"english_bubble": _ck(g[0] == ask and bool(ask) and not re.search(r"[\u0600-\u06FF]", g[0]), f"{g[0]!r}"), "answer_ltr": _ck(g[1] == "ltr", g[1])}


def dc_en_switch_mid_conversation(page, st):
    _dc_ask(page)
    d0, d0_arrow = page.evaluate(DC_ARROW)
    page.evaluate("toggleAiDrawer(false)"); poll(page, DRW_CLOSED, 2000)
    page.focus("#langToggleBtn"); page.keyboard.press("Enter"); poll(page, "() => PoshtibanI18n.shown() === 'en'", 3500)
    page.evaluate("toggleAiDrawer(true)"); poll(page, DRW_OPEN, 2500)
    old = page.evaluate("() => { const b = [...document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep])')].pop(); return [b.dir, b.lang, getComputedStyle(b.querySelector('.pp-ai-acts [data-arrow]')).transform, b.querySelector('.pp-ai-acts').textContent.trim()]; }")
    page.evaluate("() => { document.getElementById('aiDrawerStart').hidden = false; }")      # the chips come back without a reset, so the Persian answer stays
    page.click("#aiQuickChips .pp-chip >> nth=1"); poll(page, DC_IDLE, 8000)
    g = page.evaluate("() => [[...document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-me')].pop().textContent, [...document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep])')].pop().dir]")
    new = page.evaluate(DC_ARROW)
    return {"old_answer_kept_rtl": _ck(d0 == "rtl" and old[:2] == ["rtl", "fa"] and old[2] == d0_arrow and bool(re.search(r"[\u0600-\u06FF]", old[3])), f"{old}"),
            "new_arrow_flipped": _ck(new[0] == "ltr" and new[1] != d0_arrow, f"{new} vs {d0_arrow}"), "english_bubble": _ck(not re.search(r"[\u0600-\u06FF]", g[0]) and len(g[0]) > 10, f"{g[0]!r}"), "answer_ltr": _ck(g[1] == "ltr", g[1])}


def dc_user_bubble_same_side(page, st):
    out = {}
    for w in (390, 1440):
        page.set_viewport_size({"width": w, "height": 900 if w > 600 else 844}); page.wait_for_timeout(250)
        if w == 390: _dc_ask(page, "سلام")
        g = page.evaluate("() => { const h = document.getElementById('aiChatHistoryContainer').getBoundingClientRect(), b = document.querySelector('#aiChatHistoryContainer > .pp-ai-me').getBoundingClientRect();"
                          " const rtl = getComputedStyle(document.getElementById('aiChatHistoryContainer')).direction === 'rtl'; return rtl ? b.left - h.left : h.right - b.right; }")      # inline-end: the left edge in Persian, the right edge in English
        out[f"inline_end_{w}"] = _ck(0 <= g <= 30, f"gap to the inline-end edge {g:.1f}")
    return out


def dc_long_text_wraps(page, st):
    page.evaluate("() => { const i = document.getElementById('aiChatDrawerInput'); i.value = 'A'.repeat(2000); handleAiChatSubmit(new Event('submit')); }")
    poll(page, DC_IDLE, 8000)
    g = page.evaluate("() => { const h = document.getElementById('aiChatHistoryContainer'), b = document.querySelector('#aiChatHistoryContainer > .pp-ai-me').getBoundingClientRect(), r = h.getBoundingClientRect();"
                      " return [h.scrollWidth, h.clientWidth, b.left >= r.left - 0.5 && b.right <= r.right + 0.5, document.getElementById('aiChatDrawerInput').maxLength, document.getElementById('aiChatDrawerInput').getAttribute('enterkeyhint')]; }")
    return {"no_horizontal_scroll": _ck(g[0] <= g[1] and g[2], f"{g}"), "maxlength_2000": _ck(g[3] == 2000 and g[4] == "send", f"{g[3:]}")}


def dc_answer_lang_attr(page, st):
    _dc_ask(page); fa = page.evaluate("() => { const b = [...document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep])')].pop(); return [b.lang, b.dir]; }")
    page.evaluate("setAiLang('en')"); _dc_ask(page, "My computer shows a blue screen")
    en = page.evaluate("() => { const b = [...document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep])')].pop(); return [b.lang, b.dir, /[۰-۹]/.test(b.innerText), getComputedStyle(b.querySelector('ol') || b).listStyleType]; }")
    return {"fa_answer": _ck(fa == ["fa", "rtl"], f"{fa}"), "en_answer": _ck(en[:2] == ["en", "ltr"], f"{en}"), "latin_digits": _ck(not en[2] and en[3] in ("decimal", "disc", "none"), f"{en}")}


def dc_latin_run_isolated(page, st):
    page.evaluate("() => { const d = document.createElement('div'); d.id = 'dcFmt'; d.dir = 'rtl'; d.innerHTML = formatMarkdownToHtml('برای باز کردن Task Manager کلیدهای Ctrl+Shift+Esc را بزن.\\n\\nاز `cmd /c dir` استفاده کن.'); document.body.appendChild(d); }")
    g = page.evaluate("""() => { const d = document.getElementById('dcFmt'), out = [], w = document.createTreeWalker(d, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) { const m = n.textContent.match(/[A-Za-z][A-Za-z+ ]*[A-Za-z]/); if (m && !n.parentElement.closest('code')) out.push([m[0], !!n.parentElement.closest('bdi, [dir=ltr]') && n.parentElement !== d]); }
      return { runs: out, code: d.querySelector('code').dir }; }""")
    return {"latin_runs_isolated": _ck(len(g["runs"]) >= 2 and all(r[1] for r in g["runs"]), f"{g['runs']}"), "code_ltr": _ck(g["code"] == "ltr", g["code"])}


DC_THINK = "() => { const t = document.querySelector('#aiChatHistoryContainer > .pp-ai-think'); return t ? t.textContent.replace(/\\s+/g, ' ').trim() : ''; }"


def dc_trying_and_skip(page, st):
    page.evaluate("() => { window.LOCAL_THINK_MS = undefined; }")
    st["mode"] = "hang"; page.fill("#aiChatDrawerInput", "لپ‌تاپم روشن نمی‌شود"); page.press("#aiChatDrawerInput", "Enter")
    page.wait_for_timeout(2400); early = page.evaluate(DC_THINK)
    page.wait_for_timeout(1000); late = page.evaluate(DC_THINK)
    box = page.evaluate("() => { const b = document.querySelector('#aiChatHistoryContainer > .pp-ai-think .pp-ai-skipbtn'); if (!b) return null; const r = b.getBoundingClientRect(); return [b.textContent.trim(), r.width, r.height]; }")
    out = {"not_before_3s": _ck("در حال تلاش با هوش مصنوعی…" not in early, early), "trying_text": _ck("در حال تلاش با هوش مصنوعی…" in late, late),
           "skip_button": _ck(bool(box) and box[0] == "جواب راهنمای سایت را بده" and box[1] >= 44 and box[2] >= 44, f"{box}")}
    t0 = time.monotonic(); page.click("#aiChatHistoryContainer > .pp-ai-think .pp-ai-skipbtn")
    ok = poll(page, DC_IDLE, 3000); dt = time.monotonic() - t0
    foc = page.evaluate("() => document.activeElement.id")
    for r in st["held"]: _aifail_late(r)
    page.wait_for_timeout(600)
    g = page.evaluate("() => [document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep]):not(.pp-ai-think)').length, !!document.querySelector('#aiChatHistoryContainer [data-ai-note]'), __toasts.length, aiTextSkip, document.querySelector('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep]) .pp-ai-src').textContent]")
    out["focus_after_skip"] = _ck(foc == "aiChatDrawerInput", f"focus {foc!r}")
    out["skip_answers_now"] = _ck(ok and dt < 0.6 and g[0] == 1, f"{dt:.2f} s, {g[0]} answers")
    out["skip_silent"] = _ck(not g[1] and g[2] == 0 and g[3] == "" and "راهنمای داخلی" in g[4], f"note {g[1]}, toasts {g[2]}, memory {g[3]!r}")
    st["mode"] = "abort"; _dc_ask(page, "لپ‌تاپم روشن نمی‌شود", 6000)
    n = page.evaluate("() => { const b = [...document.querySelectorAll('#aiChatHistoryContainer > .pp-ai-bub:not([data-keep])')].pop(), n = b.querySelector('[data-ai-note]'), l = n && n.querySelector('[data-onclick=\"aiRetryLive()\"]'); return [n ? n.textContent : '', l ? l.getBoundingClientRect().height : 0, l ? l.textContent.trim() : '']; }")
    out["failure_note_and_retry"] = _ck(AIFAIL_NOTE in n[0] and n[2] == "دوباره امتحان کن" and n[1] >= 44, f"{n}")
    n1 = st["n"]; t0 = time.monotonic(); _dc_ask(page, "لپ‌تاپم روشن نمی‌شود", 3000)
    out["remembered_instant"] = _ck(st["n"] == n1 and time.monotonic() - t0 < 0.8, f"requests {n1} -> {st['n']}")
    return out


def dc_rejected_silent(page, st):
    st["mode"] = "401"; _dc_ask(page, "لپ‌تاپم روشن نمی‌شود", 6000)
    n1, t1 = st["n"], page.evaluate("() => __toasts.length")
    t0 = time.monotonic(); _dc_ask(page, "لپ‌تاپم روشن نمی‌شود", 3000)
    g = page.evaluate("() => [__toasts.length, !!document.querySelector('#aiChatHistoryContainer [data-ai-note]')]")
    return {"first_toast": _ck(t1 == 1, f"{t1}"), "next_silent_instant": _ck(st["n"] == n1 and g[0] == 1 and not g[1] and time.monotonic() - t0 < 0.8, f"requests {n1} -> {st['n']}, toasts {g[0]}, note {g[1]}")}


def dc_no_infinite_animation(page, st):
    st["mode"] = "hang"; page.fill("#aiChatDrawerInput", "لپ‌تاپم روشن نمی‌شود"); page.press("#aiChatDrawerInput", "Enter"); page.wait_for_timeout(3300)
    g = page.evaluate("() => [[...document.querySelectorAll('#aiChatDrawer, #aiChatDrawer *')].filter(e => { const c = getComputedStyle(e); return c.animationName !== 'none' && c.animationIterationCount.includes('infinite'); }).map(e => String(e.className)), !!document.querySelector('#aiChatDrawer .animate-pulse')]")
    return {"none_infinite": _ck(not g[0], f"{g[0]}"), "no_animate_pulse": _ck(not g[1], "")}


def run_drawer_conv(ctx):
    C = _dc_case
    return [C(ctx, "drawer-start_hides_after_question", dc_start_hides),
            C(ctx, "drawer-actions_row_guide-390", dc_actions_guide), C(ctx, "drawer-actions_row_guide-320", dc_actions_guide, 320, 640),
            C(ctx, "drawer-actions_row_live-390", dc_actions_live, key=True), C(ctx, "drawer-actions_row_live-320", dc_actions_live, 320, 640, key=True),
            C(ctx, "drawer-arrow_follows_bubble-fa", dc_arrow_follows_bubble), C(ctx, "drawer-arrow_follows_bubble-en", dc_arrow_follows_bubble, lang="en"),
            C(ctx, "drawer-scroll_to_answer_start-320", dc_scroll_to_answer_start, 320, 640), C(ctx, "drawer-scroll_to_answer_start-390", dc_scroll_to_answer_start),
            C(ctx, "drawer-scroll_to_answer_start-1440", dc_scroll_to_answer_start, 1440, 900),
            C(ctx, "drawer-scroll_long_answer-390", dc_scroll_long_answer), C(ctx, "drawer-scroll_long_answer-320", dc_scroll_long_answer, 320, 640),
            C(ctx, "drawer-reset_mid_answer-guide", dc_reset_mid_guide), C(ctx, "drawer-reset_mid_answer-hung", dc_reset_mid_hung, key=True),
            C(ctx, "drawer-handoff_live_question", dc_handoff_live_question, key=True), C(ctx, "drawer-handoff_guide_summary", dc_handoff_guide_summary),
            C(ctx, "drawer-busy_blocks_second_send", dc_busy_blocks_second_send),
            C(ctx, "drawer-focus_after_chip", dc_focus_after_chip), C(ctx, "drawer-en_chips_send_english", dc_en_chips_send_english, lang="en"), C(ctx, "drawer-en_switch_mid_conversation", dc_en_switch_mid_conversation, 1280, 800),
            C(ctx, "drawer-user_bubble_same_side-fa", dc_user_bubble_same_side), C(ctx, "drawer-user_bubble_same_side-en", dc_user_bubble_same_side, lang="en"),
            C(ctx, "drawer-long_text_wraps", dc_long_text_wraps), C(ctx, "drawer-answer_lang_attr", dc_answer_lang_attr),
            C(ctx, "drawer-latin_run_isolated", dc_latin_run_isolated),
            C(ctx, "drawer-trying_and_skip", dc_trying_and_skip, key=True), C(ctx, "drawer-rejected_silent", dc_rejected_silent, key=True),
            C(ctx, "drawer-no_infinite_animation", dc_no_infinite_animation, key=True)]


def run_drawer(ctx):
    out = []
    for lang in ("fa", "en"):
        for theme in ("light", "dark"):
            for w in MATRIX_WIDTHS[:1] + (390,) + MATRIX_WIDTHS[2:]:
                out.append(_drw_case(ctx, f"drawer-layout-{lang}-{theme}-{w}", w, VIEWPORT_H.get(w, 800), lang, theme, drw_layout))
    for lang in ("fa", "en"):
        for w in (320, 1280):
            out.append(_drw_case(ctx, f"drawer-menu-{lang}-{w}", w, VIEWPORT_H.get(w, 800), lang, "light", drw_menu))
        out.append(_drw_case(ctx, f"drawer-focus-{lang}-1280", 1280, 800, lang, "light", drw_focus))
        out.append(_drw_case(ctx, f"drawer-welcome-{lang}", 390, 800, lang, "light", drw_welcome))
        out.append(_drw_case(ctx, f"drawer-forced-{lang}", 390, 800, lang, "light", drw_forced))
        for w in (390, 768, 1024, 1280, 1440):
            out.append(_drw_case(ctx, f"drawer-entry-{lang}-{w}", w, VIEWPORT_H.get(w, 800), lang, "light", drw_entry, open_drawer=False))
    for w in (390, 768, 1440):
        out.append(_drw_case(ctx, f"drawer-scrim-{w}", w, VIEWPORT_H.get(w, 800), "fa", "light", drw_scrim))
    for w in (1420, 1440):
        out.append(_drw_case(ctx, f"drawer-launcher-{w}", w, 900, "fa", "light", drw_launcher, open_drawer=False))
    for w, h in ((750, 342), (568, 320), (844, 390), (320, 256)):
        for lang in ("fa", "en"):
            out.append(_drw_case(ctx, f"drawer-short-{w}x{h}-{lang}", w, h, lang, "light", drw_short))
    return out + run_drawer_conv(ctx)


# ----------------------------------------------------------------------------------------------- language engine (task 15, spec 5.4, 5.7)
# Task 16: the boot stub, the loader and the retry are real. English comes from the test-only fixture tools/fixtures/i18n_en_fixture.js,
# served by page.route for the dictionary URL (any query) until assets/i18n/en.js exists (task 17), plus one keyed test element
# (#w2LangFixture) added by an init script at DOMContentLoaded (before the loader can apply). The loader group (L, R) serves its
# variants from the test server (Site.dyn) so delays, failures and redirects are real network behaviour.
I18N_SRC = "assets/js/site/i18n.js"
EN_PATH = "assets/i18n/en.js"
EN_FIXTURE = ROOT / "tools/fixtures/i18n_en_fixture.js"
HTML_SRC = urllib.parse.quote(SOURCE_HTML.name)      # the console source of the inline boot script (page path)
LANG_EN = {"w2.fixture": "FIXTURE TITLE", "meta.title": "FIXTURE PAGE TITLE", "meta.description": "FIXTURE DESCRIPTION"}   # = the fixture's table
FA_TITLE = re.search(r"<title>(.*?)</title>", SOURCE_HTML.read_text(encoding="utf-8")).group(1)
FA_DESC = re.search(r'<meta name="description" content="([^"]*)"', SOURCE_HTML.read_text(encoding="utf-8")).group(1)
EN_RE = re.compile(r"^[^?#]*/assets/(?:i18n/en|js/en\.[0-9a-f]{10})\.js(\?[^#]*)?$")     # task 21: production names the hashed file


def route_fixture(target, site=None):
    """Serve the English fixture for the dictionary URL on a page or context. Task 17: the real assets/i18n/en.js exists now, but the
    language, loader and probe tests keep the fixture as their test double, so their checks don't depend on draft copy. The matrix
    (ctx.page) loads the real dictionary. While a failure test has armed a server injection for en.js (S-07, Q-03), the request goes
    through to the test server, so the fixture never masks the injected file (evidence rule 1)."""
    def handle(r):
        if site is not None and "/" + EN_PATH in site.inject:
            return r.fallback()
        r.fulfill(status=200, content_type="application/javascript; charset=utf-8", body=EN_FIXTURE.read_text(encoding="utf-8"))
    target.route(EN_RE, handle)


# task 24: i18n.js now applies English as soon as it runs (end of <body>), before DOMContentLoaded, so the keyed test element is added
# as soon as <body> exists (a MutationObserver), never at DOMContentLoaded.
LANG_KEYED = ("(() => { const add = () => { if (!document.body || document.getElementById('w2LangFixture')) return !!document.body; const p = document.createElement('p'); p.id = 'w2LangFixture';"
              " p.hidden = true; p.setAttribute('data-i18n', 'w2.fixture'); p.textContent = 'متن آزمون'; document.body.insertBefore(p, document.body.firstChild); return true; };"
              " if (!add()) { const o = new MutationObserver(() => { if (add()) o.disconnect(); }); o.observe(document, {childList: true, subtree: true}); } })();")
FROM_I18N = "(() => String(new Error().stack).includes('/" + I18N_SRC + "'))()"
# The boot stub is real now: a test hook on window.PoshtibanI18n lets the boot's assignment through and acts on later ones.
STUB_HOOK = "(() => { let s; Object.defineProperty(window, 'PoshtibanI18n', {configurable: true, get() { return s; }, set(v) { %s } }); })();"
LANG_STUB_BROKEN = STUB_HOOK % ("if (!s) { const r = v.register; window.__w2got = []; v.register = function (l, t) { window.__w2got.push(l); return r.call(this, l, t); };"
                                " Object.defineProperty(v, '_q', {get() { throw new Error('w2-inject:_q'); }}); } s = v;")
I13_INIT = STUB_HOOK % "if (s) { window.__w2rec = v; throw new Error('w2-inject:I-13'); } s = v;"
I17_INIT = ("(() => { let v; Object.defineProperty(window, '__poshtibanI18nTimer', {configurable: true, set(x) { v = x; },"
            " get() { if (" + FROM_I18N + ") throw new Error('w2-inject:takeover'); return v; }}); })();")
LANG_INJECT = {   # stage-3 failures (I-14, I-18...I-21); each throws only for i18n.js's own call
    "replaceState": "(() => { const f = History.prototype.replaceState; History.prototype.replaceState = function (...a) {"
                    " if (" + FROM_I18N + ") throw new Error('w2-inject:replaceState'); return f.apply(this, a); }; })();",
    "popstate": "(() => { const f = EventTarget.prototype.addEventListener; EventTarget.prototype.addEventListener = function (t, ...a) {"
                " if (t === 'popstate' && " + FROM_I18N + ") throw new Error('w2-inject:popstate'); return f.call(this, t, ...a); }; })();",
    "bind": "(() => { const f = EventTarget.prototype.addEventListener; EventTarget.prototype.addEventListener = function (t, ...a) {"
            " if (t === 'click' && this.id === 'langToggleBtn' && " + FROM_I18N + ") throw new Error('w2-inject:bind'); return f.call(this, t, ...a); }; })();",
    "enable": "(() => { const f = Element.prototype.removeAttribute; Element.prototype.removeAttribute = function (n) {"
              " if (n === 'disabled' && /^(langToggleBtn|mobileLangBtn)$/.test(this.id)) throw new Error('w2-inject:enable'); return f.call(this, n); }; })();",
}
LANG_COUNT = ("(() => { const C = window.__w2lc = {}; const f = EventTarget.prototype.addEventListener;"
              " EventTarget.prototype.addEventListener = function (t, ...a) { if (" + FROM_I18N + ") { const k = (this === window ? 'window' : this.id || this.nodeName) + ':' + t;"
              " C[k] = (C[k] || 0) + 1; } return f.call(this, t, ...a); }; })();")
LANG_STATE = """() => { const B = window.__poshtibanI18nBoot, L = B && B.loader, id = L ? L.current() : 0, n = document.getElementById('i18nNotice');
  return {lang: document.documentElement.lang, dir: document.documentElement.dir, shown: window.PoshtibanI18n && PoshtibanI18n.shown(),
  url: location.search + location.hash, fixture: (document.getElementById('w2LangFixture') || {}).textContent, focus: window.__w2fp && __w2fp.focusId(),
  og: document.querySelector('meta[property="og:locale"]').content, title: document.title, desc: document.querySelector('meta[name="description"]').content,
  engine: !!(window.PoshtibanI18n && PoshtibanI18n._engine), stub: !!(window.PoshtibanI18n && PoshtibanI18n._stub),
  disabled: ['langToggleBtn', 'mobileLangBtn'].map(i => document.getElementById(i).disabled), pending: document.documentElement.classList.contains('i18n-pending'),
  attempt: id, state: L && id ? L.state(id) : null, reason: (B && B.reason) || null, scripts: document.querySelectorAll('script[data-i18n-attempt]').length,
  notice: !!n && !n.hidden, retryDisabled: !!n && n.querySelector('button').disabled, ran: document.documentElement.getAttribute('data-w2-en-fixture'),
  stored: (() => { try { return localStorage.getItem('poshtiban_lang'); } catch (_) { return 'throws'; } })(),
  visible: getComputedStyle(document.querySelector('main') || document.body).visibility !== 'hidden'}; }"""
CONSENT_SEED = "{v:%s, region:'other', prefs:%s, at:'2026-11-07T00:00:00Z'}"


def _lang_page(ctx, tid, init=(), query="", route=None, w=1280, lang="en", seed=None, fixture=True):
    """A fresh language page. seed: None = consent record with prefs false (the usual dismissed banner); 'none' = no record;
    a dict = {"prefs": bool, "lang": value} written once per context. lang: the Health language ('en' when the dictionary is requested)."""
    c, page, health = ctx.page(w, VIEWPORT_H.get(w, 900), test_id=tid, consent_dismissed=seed is None, lang=lang)
    page.set_default_timeout(2500)
    msgs = []
    page.on("console", lambda m: msgs.append((m.type, m.text)))
    if isinstance(seed, dict):
        js = f"localStorage.setItem('poshtiban_consent', JSON.stringify({CONSENT_SEED % (json.dumps(consent_version()), 'true' if seed.get('prefs') else 'false')}));"
        if "lang" in seed: js += f"localStorage.setItem('poshtiban_lang', {json.dumps(seed['lang'])});"
        page.add_init_script("try{if(!sessionStorage.getItem('__w2seed')){sessionStorage.setItem('__w2seed','1');" + js + "}}catch(_){}")
    page.add_init_script(LANG_KEYED)
    for js in init:
        page.add_init_script(js)
    if fixture: route_fixture(page)
    if route: route(page)
    page.goto(ctx.site.url(query), wait_until="load")
    settle(page); page.evaluate(FP_JS)
    return c, page, health, msgs


def _st(page):
    return page.evaluate(LANG_STATE)


def _settled_en(page, ms=3500):
    return poll(page, "() => window.PoshtibanI18n && PoshtibanI18n.shown() === 'en' && !document.documentElement.classList.contains('i18n-pending')", ms)


def _lang_ok(st, want, url=True, real=False):
    """real: the page runs with the real en.js (task 18 EN probes), not the test fixture: its title, no fixture element."""
    en = want == "en"
    if real:
        return (st["shown"] == want and st["lang"] == want and st["dir"] == ("ltr" if en else "rtl") and st["og"] == ("en_US" if en else "fa_IR")
                and st["fixture"] is None and st["title"] == (_en_title() if en else FA_TITLE) and not st["pending"] and (not url or ("lang=en" in st["url"]) == en))
    return (st["shown"] == want and st["lang"] == want and st["dir"] == ("ltr" if en else "rtl") and st["og"] == ("en_US" if en else "fa_IR")
            and st["fixture"] in (("FIXTURE TITLE",) if en else ("متن آزمون", None))
            and (st["title"], st["desc"]) == (("FIXTURE PAGE TITLE", "FIXTURE DESCRIPTION") if en else (FA_TITLE, FA_DESC))
            and not st["pending"] and (not url or ("lang=en" in st["url"]) == en))


def _en_title():
    return re.search(r'"meta\.title": "([^"]+)"', (ROOT / EN_PATH).read_text(encoding="utf-8")).group(1)


def _lang_switch(page, want, url=True, btn="#langToggleBtn", real=False):
    """Press the header language button with the keyboard (focus stays on it); `want` is the language expected after (the dictionary
    loads through the loader, so the state is polled). url=False: the test made history.replaceState throw."""
    page.focus(btn); page.keyboard.press("Enter")
    poll(page, f"() => PoshtibanI18n.shown() === '{want}' && !(window.__poshtibanI18nBoot.loader.state(window.__poshtibanI18nBoot.loader.current()) === 'loading')", 3000)
    st = _st(page)
    return _ck(_lang_ok(st, want, url, real) and st["focus"] == btn[1:], str(st))


def _lang_case(ctx, tid, fn, w=1280):
    c = None
    try:
        c, page, health, _ = _lang_page(ctx, tid, w=w)
        page.evaluate(HERO_SPY)
        checks = fn(page)
        checks["health"] = health_check(health.finish())[0]
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def lang_hero_text_survives(page):
    out = {"buttons_enabled": _ck(_st(page)["disabled"] == [False, False], "enabled by i18n.js after a working bind")}
    page.fill("#heroAskInput", HERO_TEXT)
    out["hero_in_view_before"] = _ck(page.evaluate("() => __w2fp.inView('overview')"), "hero in view")
    out["to_en"] = _lang_switch(page, "en")
    out["text_kept_en"] = _ck(page.input_value("#heroAskInput") == HERO_TEXT, page.input_value("#heroAskInput"))
    out["hero_in_view_after"] = _ck(page.evaluate("() => __w2fp.inView('overview')"), "scroll anchor: hero still in view")
    out["to_fa"] = _lang_switch(page, "fa")
    out["text_kept_fa"] = _ck(page.input_value("#heroAskInput") == HERO_TEXT, page.input_value("#heroAskInput"))
    page.focus("#heroAskInput"); page.keyboard.press("Enter")
    poll(page, HERO_DONE, 6000)
    out["enter_submits_once"] = _ck(page.evaluate("() => window.__w2heroCalls") == 1, f"calls {page.evaluate('() => window.__w2heroCalls')}")
    return out


ANSWER_JS = "() => document.getElementById('diagReportCard').textContent.replace(/\\s+/g, ' ').trim()"


def lang_answer_not_retranslated(page):
    out = {"to_en": _lang_switch(page, "en")}
    page.fill("#heroAskInput", HERO_TEXT); page.focus("#heroAskInput"); page.keyboard.press("Enter")
    out["answer_arrived"] = _ck(poll(page, HERO_DONE, 6000), "answer shown while English is on")
    page.evaluate("""() => { const s = document.createElement('div'); s.setAttribute('data-i18n-skip', ''); const k = document.createElement('span');
      k.id = 'w2SkipProbe'; k.setAttribute('data-i18n', 'w2.fixture'); k.textContent = 'پاسخ'; s.appendChild(k); document.getElementById('diagReportCard').appendChild(s); }""")
    a = page.evaluate(ANSWER_JS)
    out["to_fa"] = _lang_switch(page, "fa")
    out["answer_unchanged_fa"] = _ck(page.evaluate(ANSWER_JS) == a and bool(a), "answer text identical after the switch")
    out["to_en_again"] = _lang_switch(page, "en")
    out["answer_unchanged_en"] = _ck(page.evaluate(ANSWER_JS) == a, "answer text identical after the second switch")
    out["skip_probe"] = _ck(page.text_content("#w2SkipProbe") == "پاسخ", page.text_content("#w2SkipProbe"))
    return out


def lang_open_window_survives(page):
    out = {"load_en": _lang_switch(page, "en"), "back_fa": _lang_switch(page, "fa")}    # the dictionary is in memory now
    _remote_filled(page)
    page.focus("#remoteProblemInput")
    before = page.evaluate(LAYER_JS)
    # the background is inert while the window is open, so the switch comes from the engine (as a loader or popstate would apply it)
    page.evaluate("() => PoshtibanI18n.apply('en')")
    after = page.evaluate(LAYER_JS); st = _st(page)
    vals = page.evaluate("() => ['remoteNameInput', 'remotePhoneInput', 'remoteProblemInput'].map(i => document.getElementById(i).value).concat(document.getElementById('remoteConsentCheck').checked)")
    out.update({"applied": _ck(st["shown"] == "en" and st["dir"] == "ltr" and st["fixture"] == "FIXTURE TITLE", str(st)),
                "window_open_same_layer": _ck(after == before and after["top"] == "remoteModal" and after["inert_ok"], f"before {before} after {after}"),
                "values_kept": _ck(vals == ["آزمون", "09121234567", "ویندوز بالا نمی‌آید", True], str(vals))})
    page.evaluate("() => PoshtibanI18n.apply('fa')")
    out["back_to_fa_window_open"] = _ck(page.evaluate(LAYER_JS) == before, "unchanged after switching back")
    return out


def lang_selected_tab_survives(page):
    page.click("#helpTab-soft")
    out = {"selected": _tabs_sync(page.evaluate(TABS_STATE_JS), "helpTab-soft")}
    out["to_en"] = _lang_switch(page, "en")
    out["kept_en"] = _tabs_sync(page.evaluate(TABS_STATE_JS), "helpTab-soft", focus=False)
    out["to_fa"] = _lang_switch(page, "fa")
    out["kept_fa"] = _tabs_sync(page.evaluate(TABS_STATE_JS), "helpTab-soft", focus=False)
    return out


LANG_SMOKE = (("smoke: hero text survives switch", lang_hero_text_survives), ("smoke: answer not re-translated", lang_answer_not_retranslated),
              ("smoke: open window survives switch", lang_open_window_survives), ("smoke: selected tab survives switch", lang_selected_tab_survives))


def _i_case(ctx, tid, fn, init=(), query="", route=None, allowed=(), lang="en", arm=None):
    """One browser I test: `allowed` = (category, exact message, why[, source]) items listed for this test only (spec 5.7 last column).
    arm: a Site.inject entry {path: (status, body, ctype, test id)} for the duration of the test."""
    for a in allowed:
        Health.expect(tid, a[0], a[1], a[3] if len(a) > 3 else I18N_SRC, a[2])
    c = None
    if arm: ctx.site.inject.update(arm)
    try:
        c, page, health, msgs = _lang_page(ctx, tid, init, query, route, lang=lang)
        checks = fn(page, msgs)
        rep = health.finish()
        checks["health"] = health_check(rep)[0]
        got = sorted({(cat, i["key"]) for cat in CATEGORIES for i in rep[cat]["expected"]})
        checks["allowed_items_exactly"] = _ck(got == sorted({(a[0], a[1]) for a in allowed}), f"observed {got}")
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if arm: ctx.site.inject.clear()
        if c: c.close()


def _infos(msgs):
    return [t for k, t in msgs if k == "info" and t.startswith("i18n:")]


def _engine_ok(page, msgs, en=True, url=True):
    st = _st(page)
    out = {"engine_installed": _ck(st["engine"] and not st["stub"] and st["shown"] == "fa" and st["lang"] == "fa", str(st)),
           "tables_once": _ck(_infos(msgs) == [], f"replacement infos {_infos(msgs)}")}
    if en:
        out["buttons_enabled"] = _ck(st["disabled"] == [False, False], str(st["disabled"]))
        out["switch_works"] = _lang_switch(page, "en", url)
    return out


def _run_again(page):
    page.add_script_tag(url=I18N_SRC); raf2(page)


def i05(page, msgs):
    t = _ck(page.evaluate("() => PoshtibanI18n.t('w2.none')") == "", "the fa table is empty until task 18: t() gives '' (with the expected warning), never the key")
    return {**_engine_ok(page, msgs), "t_persian": t}


def i05_default(page, msgs):     # the Persian default path: buttons enabled, no dictionary request, nothing logged
    st = _st(page)
    return {"engine_installed": _ck(st["engine"] and st["lang"] == "fa" and st["dir"] == "rtl" and st["og"] == "fa_IR" and st["url"] == "" and st["scripts"] == 0, str(st)),
            "buttons_enabled": _ck(st["disabled"] == [False, False], str(st["disabled"])), "no_i18n_messages": _ck(not [m for m in msgs if m[1].startswith("i18n:")], str(msgs[:5]))}


def _fa_route(body):
    return lambda page: page.route("**/assets/i18n/fa.js", lambda r: r.fulfill(status=200, content_type="application/javascript", body=body))


def _fa_with(key, value):
    """The real fa.js with one test key added to its table (task 18: app.js reads its messages from it, so a stand-in table without
    them would only add missing-key warnings that the I test isn't about)."""
    src = (ROOT / "assets/i18n/fa.js").read_text(encoding="utf-8")
    assert src.count("I.register('fa', {") == 1
    return src.replace("I.register('fa', {", "I.register('fa', {" + json.dumps(key) + ": " + json.dumps(value, ensure_ascii=False) + ",")


def i06_route(page):
    def html(route):
        r = route.fetch(); b = r.text()
        a, f = '  <script src="assets/js/site/i18n.js"></script>\n', '  <script src="assets/i18n/fa.js"></script>\n'
        assert b.count(a + f) == 1, "script order changed"
        route.fulfill(response=r, body=b.replace(a + f, f + a))
    page.route("**/" + urllib.parse.quote(SOURCE_HTML.name), html)
    _fa_route(_fa_with("w2.i06", "ششم"))(page)


def i06(page, msgs):
    out = _engine_ok(page, msgs)
    out["queued_fa_served"] = _ck(page.evaluate("() => PoshtibanI18n.t('w2.i06')") == "ششم", "the engine serves the fa table queued before it ran")
    return out


def _stub_kept(page, msgs, n_fa=1):
    st = _st(page)
    got = page.evaluate("() => window.__w2got || PoshtibanI18n._q.map(e => e.lang)")
    return {"stub_stays": _ck(st["stub"] and not st["engine"] and st["lang"] == "fa", str(st)),
            "fa_reaches_stub": _ck(got == ["fa"] * n_fa, f"registrations reaching the stub {got}"),
            "buttons_disabled": _ck(st["disabled"] == [True, True], str(st["disabled"]))}


def i07(page, msgs):
    out = _stub_kept(page, msgs)
    out["stub_t"] = _ck(page.evaluate("() => PoshtibanI18n.t('w2.i07')") == "هفتم", "the stub's t() answers from the fa table registered after the failed init")
    return out


def i13(page, msgs):
    out = _stub_kept(page, msgs)
    out["engine_built_then_refused"] = _ck(page.evaluate("() => !!(window.__w2rec && window.__w2rec._engine)"), "the setter saw the complete engine")
    out["stub_answers_fa"] = _ck(page.evaluate("() => PoshtibanI18n.shown() === 'fa' && PoshtibanI18n.t('x') === ''"), "t() and shown() answer Persian")
    return out


def i11(page, msgs):
    _run_again(page)
    return _engine_ok(page, msgs)


def i15(page, msgs):
    _run_again(page)
    out = _engine_ok(page, msgs, en=False)
    lc = page.evaluate("() => window.__w2lc")
    out["listeners_once"] = _ck(lc == {"window:popstate": 1, "langToggleBtn:click": 1, "mobileLangBtn:click": 1}, str(lc))
    return out


def i16(page, msgs):
    _run_again(page)
    return _stub_kept(page, msgs)


def i14(page, msgs):
    out = _engine_ok(page, msgs, url=False)
    out["url_not_normalised"] = _ck(page.evaluate("() => location.search") == "?lang=de", page.evaluate("() => location.search"))
    return out


def i18(page, msgs):
    out = _engine_ok(page, msgs)
    out["no_popstate_listener"] = _ck(page.evaluate("() => window.__w2lc['window:popstate'] === undefined"), str(page.evaluate("() => window.__w2lc")))
    return out


def i19(page, msgs):    # ?lang=en works through the loader; the buttons stay disabled
    ok = _settled_en(page)
    st = _st(page)
    return {"engine_installed": _ck(st["engine"] and not st["stub"], str(st)), "buttons_disabled": _ck(st["disabled"] == [True, True], str(st["disabled"])),
            "lang_url_works": _ck(ok and _lang_ok(st, "en"), str(st))}


def _persian_within(page, t0, ms=3200):
    ok = poll(page, "() => !document.documentElement.classList.contains('i18n-pending') && document.documentElement.lang === 'fa'", ms)
    return ok, round((time.monotonic() - t0) * 1000)


def i01(page, msgs):
    st = _st(page)
    out = {"stub_installed": _ck(st["stub"] and not st["engine"] and st["shown"] == "fa", str(st)),
           "fa_in_stub_queue": _ck(page.evaluate("() => PoshtibanI18n._q.map(e => e.lang)") == ["fa"], str(page.evaluate("() => PoshtibanI18n._q.map(e => e.lang)"))),
           "stub_t_safe": _ck(page.evaluate("() => PoshtibanI18n.t('w2.none') === '' && PoshtibanI18n.t(undefined) === ''"), "t() answers '' from the stub, never throws"),
           "buttons_disabled": _ck(st["disabled"] == [True, True], str(st["disabled"]))}
    t0 = time.monotonic()
    page.goto(page.url.split("?")[0] + "?lang=en", wait_until="commit")
    ok, ms = _persian_within(page, t0)
    page.wait_for_load_state("load"); page.evaluate(FP_JS)
    st = _st(page)
    out["lang_en_persian_within_3_2s"] = _ck(ok and st["shown"] == "fa" and st["dir"] == "rtl" and not st["notice"] and st["fixture"] == "متن آزمون", f"{ms} ms; {st}")
    return out


def i12(page, msgs):
    poll(page, "() => !document.documentElement.classList.contains('i18n-pending')", 4000)
    seen = page.evaluate("() => window.__w2seenEn")
    st = _st(page)
    q = page.evaluate("() => PoshtibanI18n._q.map(e => e.lang)")
    return {"persian_after_timer": _ck(st["shown"] == "fa" and st["lang"] == "fa" and not st["pending"] and st["state"] == "fallback" and st["reason"] == "timeout", str(st)),
            "never_english": _ck(not seen and st["fixture"] == "متن آزمون" and st["title"] == FA_TITLE, f"English text ever seen: {seen}"),
            "en_queued_only": _ck("en" in q and st["ran"] == "1", f"queue {q}")}


I12_WATCH = ("window.__w2seenEn = false; new MutationObserver(() => { const f = document.getElementById('w2LangFixture');"
             " if (f && f.textContent === 'FIXTURE TITLE') window.__w2seenEn = true; }).observe(document, {subtree: true, childList: true, characterData: true});")


def i17(page, msgs):
    poll(page, "() => window.__poshtibanI18nBoot.loader.state(1) !== 'loading'", 3500)
    st1 = _st(page)
    n0 = page.evaluate("() => performance.getEntriesByType('resource').filter(e => /assets\\/i18n\\/en\\.js/.test(e.name)).length")
    out = {"attempt1_fallback_by_boot_timer": _ck(st1["state"] == "fallback" and st1["reason"] == "timeout" and st1["shown"] == "fa" and st1["engine"], str(st1))}
    out["attempt2_applies"] = _lang_switch(page, "en")
    st2 = _st(page)
    out["attempt2"] = _ck(st2["attempt"] == 2 and st2["state"] == "applied", f"attempt {st2['attempt']} {st2['state']}; dictionary requests {n0}")
    return out


def _err(step):
    return ("console_error", f"i18n: {step} failed", f"spec 5.7 I table: the injected {step} failure is reported once")


INIT_FAILED = ("console_error", "i18n: init failed", "spec 5.7 I table: the takeover is refused and reported once")
I_FA07 = _fa_route(_fa_with("w2.i07", "هفتم"))
I_URL = lambda ctx: f"{ctx.site.origin}/{I18N_SRC}"
STUB_KEYS = [("console_warning", f"i18n: missing key {k}", "the test's own deliberate unknown key, answered '' by the boot stub", HTML_SRC) for k in ("w2.none", "undefined")]


def _i_browser(ctx):
    """id -> (fn, init scripts, query, route, allowed items, health lang, server injection); spec 5.7 I table."""
    early = lambda tid: {"/" + I18N_SRC: (200, f"throw new Error('w2-inject:{tid}:early');".encode(), "application/javascript", tid)}
    return {
        "I-01": (i01, [], "", None, [(c_, x, "spec 5.7 I-01: i18n.js blocked") for c_, x in (("requestfailed", I_URL(ctx)),
                 ("console_error", "Failed to load resource: net::ERR_EMPTY_RESPONSE"), ("missing_asset", I_URL(ctx) + " -> request failed"))] + STUB_KEYS,
                 "en", {"/" + I18N_SRC: (0, b"", "application/javascript", "I-01")}),
        "I-02": (i01, [], "", None, [("pageerror", "w2-inject:I-02:early", "spec 5.7 I-02 (the test message)"),
                                     ("onerror", "Uncaught Error: w2-inject:I-02:early", "spec 5.7 I-02 (the test message)")] + STUB_KEYS, "en", early("I-02")),
        "I-05": (i05, [], "", None, [("console_warning", "i18n: missing key w2.none", "the test's own deliberate unknown key (t() never returns it)")], "en", None),
        "I-05-default": (i05_default, [], "", None, [], "fa", None),
        "I-06": (i06, [], "", i06_route, [], "en", None),
        "I-07": (i07, [LANG_STUB_BROKEN], "", I_FA07, [INIT_FAILED], "fa", None),
        "I-11": (i11, [], "", None, [("console_warning", "i18n: already initialised", "spec 5.7 I-11")], "en", None),
        "I-12": (i12, [I12_WATCH], "?lang=en", None, [("pageerror", "w2-inject:I-12:early", "spec 5.7 I-12 (the test message)"),
                 ("onerror", "Uncaught Error: w2-inject:I-12:early", "spec 5.7 I-12 (the test message)")], "en", early("I-12")),
        "I-13": (i13, [I13_INIT], "", None, [INIT_FAILED, ("console_warning", "i18n: missing key x", "the test's own deliberate unknown key (stub t())", HTML_SRC)], "fa", None),
        "I-14": (i14, [LANG_INJECT["replaceState"]], "?lang=de", None, [_err("normalise")], "en", None),
        "I-15": (i15, [LANG_COUNT], "", None, [("console_warning", "i18n: already initialised", "spec 5.7 I-15 (as I-11)")], "fa", None),
        "I-16": (i16, [LANG_STUB_BROKEN], "", None, [INIT_FAILED, ("console_warning", "i18n: not retried", "spec 5.7 I-16")], "fa", None),
        "I-17": (i17, [I17_INIT], "?lang=en", None, [_err("takeover")], "en", None),
        "I-18": (i18, [LANG_COUNT, LANG_INJECT["popstate"]], "", None, [_err("popstate")], "en", None),
        "I-19": (i19, [LANG_INJECT["bind"]], "?lang=en", None, [_err("bind")], "en", None),
        "I-20": (i19, [LANG_INJECT["enable"]], "?lang=en", None, [_err("enable")], "en", None),
        "I-21": (i14, [LANG_INJECT["replaceState"], LANG_INJECT["popstate"]], "?lang=de", None, [_err("normalise"), _err("popstate")], "en", None),
    }


# ----------------------------------------------------------------------------------------------- U table, popstate, consent (spec 5.6)
U_ROWS = {   # id -> (query + hash, seed, expected shown language, expected final search + hash); seed: None (no consented choice) or stored value
    "U-01": ("?lang=en&lang=fa", "en", "en", ""), "U-02": ("?lang=fa&lang=en", None, "fa", ""), "U-03": ("?lang=en&lang=en", "fa", "en", "?lang=en"),
    "U-04": ("?lang=fa&lang=fa", "en", "fa", "?lang=fa"), "U-05": ("?lang=de", "en", "en", ""), "U-06": ("?lang=", None, "fa", ""),
    "U-07": ("?lang=EN", None, "fa", ""), "U-08": ("?q=1&lang=en#faq", None, "en", "?q=1&lang=en#faq"), "U-09": ("?lang=de&q=1#faq", None, "fa", "?q=1#faq"),
    "U-10": ("?lang=de&q=1#faq", "en", "en", "?q=1#faq"), "U-11": ("?lang=EN", "en", "en", ""), "U-12": ("?lang=en&lang=fa", "fa", "fa", ""),
    "U-13": ("?a=1&lang=en&b=2&lang=en", None, "en", "?a=1&lang=en&b=2"), "U-14": ("?lang=fa", "en", "fa", "?lang=fa"),
    "U-15": ("?lang=en", None, "en", "?lang=en"), "U-16": ("?lang=invalid&lang=en", None, "fa", ""), "U-17": ("?lang=invalid&lang=en", "en", "en", ""),
    "U-18": ("", None, "fa", ""), "U-26": ("?lang=fa", "en", "fa", "?lang=fa"), "U-19": ("", "en", "en", ""),
}
STORAGE_THROW = {"get": "(() => { Storage.prototype.getItem = function () { throw new Error('w2-inject:getItem'); }; })();",
                 "set": "(() => { Storage.prototype.setItem = function () { throw new Error('w2-inject:setItem'); }; })();"}


def _u_case(ctx, uid, query, stored, want, url, w=1280):
    seed = {"prefs": True, "lang": stored} if stored else "none"
    c = None
    try:
        c, page, health, _ = _lang_page(ctx, uid, query=query, seed=seed, lang="en" if want == "en" else "fa", w=w)
        if want == "en": _settled_en(page)
        st = _st(page)
        checks = {"language": _ck(_lang_ok(st, want, url=False), str(st)), "final_url": _ck(st["url"] == url, f"{st['url']!r} (want {url!r})"),
                  "stored_untouched": _ck(st["stored"] == stored, f"poshtiban_lang {st['stored']!r}")}
        checks["health"] = health_check(health.finish())[0]
        return result(uid, checks)
    except Exception as e:
        return {"id": uid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def _u_run(ctx, uid, fn, init=(), seed=None, query="", lang="fa", allowed=()):
    for a in allowed:
        Health.expect(uid, *a)
    c = None
    try:
        c, page, health, _ = _lang_page(ctx, uid, init=init, query=query, seed=seed, lang=lang)
        checks = fn(page)
        checks["health"] = health_check(health.finish())[0]
        return result(uid, checks)
    except Exception as e:
        return {"id": uid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def u20_21(page):
    out = {}
    for v in ("EN", "", "  ", "de", '{"lang":"en"}'):
        page.evaluate("(v) => localStorage.setItem('poshtiban_lang', v)", v)
        page.reload(wait_until="load"); page.evaluate(FP_JS)
        st = _st(page)
        out[f"value {v!r}"] = _ck(_lang_ok(st, "fa") and st["stored"] == v, f"shown {st['shown']}; stored {st['stored']!r} (left as it is)")
    return out


def u22(page):
    out = {}
    for name, rec in (("prefs false", "{\"v\":\"x\",\"prefs\":false}"), ("record missing", None), ("record not JSON", "{bad")):
        page.evaluate("(r) => { if (r === null) localStorage.removeItem('poshtiban_consent'); else localStorage.setItem('poshtiban_consent', r); localStorage.setItem('poshtiban_lang', 'en'); }", rec)
        page.reload(wait_until="load"); page.evaluate(FP_JS)
        st = _st(page)
        out[name] = _ck(_lang_ok(st, "fa") and st["scripts"] == 0, str(st))
    return out


def u23(page):
    st = _st(page)
    return {"persian_no_error": _ck(_lang_ok(st, "fa"), str(st))}


def u24(page):
    out = {"to_en": _lang_switch(page, "en")}
    st = _st(page)
    out["nothing_stored_url_kept"] = _ck(st["url"] == "?lang=en" and page.evaluate("() => Object.keys(localStorage).includes('poshtiban_lang')") is False, str(st))
    out["no_notice_or_error_shown"] = _ck(not st["notice"], "no notice")
    return out


def _withdraw(page):
    page.evaluate("() => openConsentSettings()")
    page.uncheck("#consentPrefs"); page.click("#consentSave")


def u25(page):
    ok = _settled_en(page)
    out = {"stored_en_shown": _ck(ok and _lang_ok(_st(page), "en", url=False), str(_st(page)))}
    _withdraw(page)
    out["key_removed"] = _ck(page.evaluate("() => localStorage.getItem('poshtiban_lang')") is None, "removed through PREF_KEYS")
    page.reload(wait_until="load"); page.evaluate(FP_JS)
    out["reload_fa"] = _ck(_lang_ok(_st(page), "fa"), str(_st(page)))
    return out


def lang_consent_withdrawn_plain_link(page):
    """Review Focus 1: English stored with consent; the visitor withdraws; a plain link (no ?lang) then opens in Persian."""
    ok = _settled_en(page)
    out = {"stored_en_shown": _ck(ok, str(_st(page)))}
    _withdraw(page)
    page.goto(page.url.split("?")[0], wait_until="load"); page.evaluate(FP_JS)
    st = _st(page)
    out["plain_link_fa"] = _ck(_lang_ok(st, "fa") and st["stored"] is None and st["scripts"] == 0, str(st))
    return out


def lang_popstate(page):
    page.evaluate("() => history.pushState({}, '', location.pathname + '?lang=en#faq')")
    page.evaluate("() => history.back()")
    poll(page, "() => location.search === ''", 2000)
    out = {"back_fa": _ck(_lang_ok(_st(page), "fa"), str(_st(page)))}
    page.evaluate("() => history.forward()")
    _settled_en(page)
    st = _st(page)
    out["forward_en"] = _ck(_lang_ok(st, "en") and st["url"] == "?lang=en#faq", str(st))
    page.evaluate("() => history.back()")
    poll(page, "() => PoshtibanI18n.shown() === 'fa'", 2000)
    out["back_fa_again"] = _ck(_lang_ok(_st(page), "fa"), str(_st(page)))
    out["nothing_stored"] = _ck(_st(page)["stored"] is None, "popstate changes nothing in storage")
    return out


def run_u(ctx):
    out = [_u_case(ctx, uid, *row) for uid, row in U_ROWS.items()]
    out.append(_u_run(ctx, "U-20/U-21", u20_21, seed={"prefs": True, "lang": "EN"}))
    out.append(_u_run(ctx, "U-22", u22, seed={"prefs": False, "lang": "en"}))
    out.append(_u_run(ctx, "U-23", u23, init=[STORAGE_THROW["get"]], seed={"prefs": True, "lang": "en"}))
    out.append(_u_run(ctx, "U-24", u24, init=[STORAGE_THROW["set"]], seed="none", lang="en"))
    out.append(_u_run(ctx, "U-25", u25, seed={"prefs": True, "lang": "en"}, lang="en"))
    out.append(_u_run(ctx, "popstate", lang_popstate, lang="en"))
    out.append(_u_run(ctx, "test_lang_consent_withdrawn_plain_link", lang_consent_withdrawn_plain_link, seed={"prefs": True, "lang": "en"}, lang="en"))
    return out


# ----------------------------------------------------------------------------------------------- EN probes (spec 13, task 18)
# Persian text outside the section 5.2 allow-list, in the whole page or inside one container (the matrix rule, PAGE_CHECKS_JS)
LEAKS_JS = r"""(scope) => { const AR = /[؀-ۿ]/, out = []; const root = scope ? document.querySelector(scope) : document.body;
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (['SCRIPT','STYLE','NOSCRIPT','TEMPLATE'].includes(el.tagName) || el.closest('#langToggleBtn,#aiLangFa,[data-i18n-skip],[lang="fa"]:not(html)')) continue;
    if (['INPUT','TEXTAREA'].includes(el.tagName) && el.value && AR.test(el.value)) continue;   // the visitor's own typing is never translated
    const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('');
    if (AR.test(own) || ['placeholder','aria-label','title','alt'].some(a => AR.test(el.getAttribute(a) || ''))) out.push((own.trim() || el.id || el.tagName).slice(0, 40)); }
  return out; }"""
# owner decision 11 (2026-11-12): "12 Dey 1406 (2 Jan 2028)", optionally after the weekday
EN_DATE_RE = re.compile(r"^(?:(?:Saturday|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday), )?\d{1,2} (?:Farvardin|Ordibehesht|Khordad|Tir|Mordad|Shahrivar|Mehr|Aban|Azar|Dey|Bahman|Esfand) \d{4} \(\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4}\)")


def _en_run(ctx, tid, fn, w=1280, theme="light", query="?lang=en", allowed=(), seed="dismissed"):
    """A fresh page with the real English dictionary (no fixture), the mocked API, consent seeded; English settled before fn."""
    for a in allowed:
        Health.expect(tid, *a)
    c = None
    try:
        c, page, health = ctx.page(w, VIEWPORT_H.get(w, 900), lang="en", theme=theme, test_id=tid, consent_dismissed=seed == "dismissed")
        page.__tid = tid
        page.set_default_timeout(3000)
        c.route(f"{ctx.site.origin}/api/requests", lambda r: r.fulfill(status=201, json={"code": "PC-ABC123"}) if r.request.method == "POST" else r.fallback())
        page.goto(ctx.site.url(query), wait_until="load"); settle(page); page.evaluate(FP_JS)
        checks = {"english_applied": _ck(_settled_en(page), str(_st(page)))}
        checks.update(fn(page))
        checks["health"] = health_check(health.finish())[0]
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def _http_allow(tid, status, path, phrase):
    return [("http", f"{status} ORIGIN/{path}", "", f"{tid}: the mocked {status}"),
            ("console_error", f"Failed to load resource: the server responded with a status of {status} ({phrase})", path, f"{tid}: the browser's own log line for the mocked {status}")]


def _allow(ctx, items):
    return [(c, e.replace("ORIGIN", ctx.site.origin), src, why) for c, e, src, why in items]


def _fill_remote(page, name="Sara Test", phone="09121234567", problem="Printer not found"):
    page.evaluate("() => openRemoteModal()"); poll(page, "() => __w2fp.shown('remoteModal')", 1500)
    page.fill("#remoteNameInput", name); page.fill("#remotePhoneInput", phone); page.fill("#remoteProblemInput", problem)
    page.evaluate("() => { const c = document.getElementById('remoteConsentCheck'); c.checked = true; c.dispatchEvent(new Event('change', {bubbles: true})); }")


def en01(page):
    """EN-01 (W-02): a submit that needs a code opens the code window with an English title; a wrong code shows the English message;
    Persian digits are sent as Latin; focus stays inside."""
    bodies = []
    page.route("**/api/requests", lambda r: r.fulfill(status=401, json={"message": "PHONE_CODE_REQUIRED"}) if r.request.method == "POST" else r.fallback())
    page.route("**/api/auth/phone-number/send-otp", lambda r: r.fulfill(status=200, json={}))
    page.route("**/api/auth/phone-number/verify", lambda r: (bodies.append(r.request.post_data_json), r.fulfill(status=400, json={"message": "<b>RAW</b>"}))[1])
    _fill_remote(page)
    page.click("#remoteSubmitBtn")
    opened = poll(page, "() => __w2fp.shown('phoneCodeModal')", 3000)
    title = page.evaluate("() => document.getElementById('phoneCodeTitle').textContent.trim()")
    text = page.evaluate("() => document.getElementById('phoneCodeText').textContent.trim()")
    page.fill("#phoneCodeInput", "۱۲۳۴۵۶"); page.click("#phoneCodeSubmit")
    msg_ok = poll(page, "() => { const e = document.getElementById('phoneCodeError'); return !e.classList.contains('hidden') && e.textContent.trim() === T('phonecode.wrong'); }", 3000)
    st = page.evaluate("() => ({ msg: document.getElementById('phoneCodeError').textContent.trim(), inside: document.getElementById('phoneCodeModal').contains(document.activeElement) })")
    leaks = page.evaluate(LEAKS_JS, "#phoneCodeModal")
    return {"code_window_english_title": _ck(opened and title == page.evaluate("() => PoshtibanI18n.t('phonecode.title')") and not re.search("[؀-ۿ]", title + text), f"{title!r} / {text!r}"),
            "wrong_code_english_message": _ck(msg_ok and st["msg"] == "The code is wrong or has expired; try again.", st["msg"]),
            "persian_digits_sent_latin": _ck(bool(bodies) and bodies[-1].get("code") == "123456", str(bodies[-1:] )),
            "focus_inside": _ck(st["inside"], str(st)),
            "no_persian_in_window": _ck(not leaks, str(leaks[:5]))}


def en02(page):
    """EN-02 (W-03): English inline errors with focus on the first; a mocked 500 shows the English 5.8 message with the fields kept;
    a mocked success shows the English confirmation and the tracking code."""
    page.evaluate("() => openRemoteModal()"); poll(page, "() => __w2fp.shown('remoteModal')", 1500)
    page.click("#remoteSubmitBtn")
    inline = page.evaluate("""() => ({ focus: document.activeElement.id, name: document.getElementById('remoteNameError').textContent,
      phone: document.getElementById('remotePhoneError').textContent, consent: document.getElementById('remoteConsentError').textContent,
      described: document.getElementById('remoteNameInput').getAttribute('aria-describedby') })""")
    ok_inline = (inline["focus"] == "remoteNameInput" and inline["name"] == "Write your full name (at least 2 letters)."
                 and inline["phone"].startswith("Enter your mobile number") and inline["consent"].startswith("To send the request") and "remoteNameError" in (inline["described"] or ""))
    page.route("**/api/requests", lambda r: r.fulfill(status=500, json={"message": "<b>RAW</b>"}) if r.request.method == "POST" else r.fallback())
    page.fill("#remoteNameInput", "Sara Test"); page.fill("#remotePhoneInput", "09121234567"); page.fill("#remoteProblemInput", "Printer not found")
    page.evaluate("() => { const c = document.getElementById('remoteConsentCheck'); c.checked = true; }")
    page.click("#remoteSubmitBtn")
    err = poll(page, "() => document.getElementById('remoteSubmitError').textContent.trim() === \"The service isn't available right now. Try again or call.\"", 5000)
    kept = page.evaluate("() => ['remoteNameInput', 'remotePhoneInput', 'remoteProblemInput'].map(id => document.getElementById(id).value)")
    page.unroute("**/api/requests")
    page.click("#remoteSubmitBtn")
    done = poll(page, "() => __w2fp.shown('remoteSuccessView') && document.getElementById('remoteSuccessCode').textContent.trim() === 'PC-ABC123'", 5000)
    leaks = page.evaluate(LEAKS_JS, "#remoteSuccessView")
    raw = page.evaluate("() => document.documentElement.outerHTML.includes('RAW')")
    return {"inline_errors_english_focus_first": _ck(ok_inline, str(inline)),
            "mocked_500_english_message_fields_kept": _ck(err and kept == ["Sara Test", "09121234567", "Printer not found"], f"{err} {kept}"),
            "mocked_success_english_with_code": _ck(done and not leaks, f"success {done}; Persian {leaks[:5]}"),
            "no_server_text": _ck(not raw, f"RAW in DOM {raw}")}


def en03(page):
    """EN-03 (W-04): the booking flow completes with fixed data; every label and message is English; dates are the Jalali date in English
    with the Gregorian date beside it (owner decision 11)."""
    page.evaluate("() => openBookingModal('ssd')"); poll(page, "() => __w2fp.shown('bookingModal')", 1500)
    l1 = page.evaluate(LEAKS_JS, "#bookingStep1")
    page.evaluate("() => goToBookingStep(2)")
    badge = page.evaluate("() => document.getElementById('calSelectedDateBadge').textContent.trim()")
    month = page.evaluate("() => document.getElementById('calCurrentMonthYear').textContent.trim()")
    day_label = page.evaluate("() => (document.querySelector('#calDaysGrid button') || {getAttribute: () => ''}).getAttribute('aria-label')")
    l2 = page.evaluate(LEAKS_JS, "#bookingStep2")
    page.evaluate("() => goToBookingStep(3)")
    page.fill("#bookNameInput", "Sara Test"); page.fill("#bookPhoneInput", "09121234567")
    for cid in ("checkIntakeCharger", "checkIntakeBackup", "checkIntakePassword"):
        page.check(f"#{cid}")
    summary = page.evaluate("() => document.getElementById('bookSummaryTime').textContent.trim()")
    l3 = page.evaluate(LEAKS_JS, "#bookingStep3")
    page.click("#bookSubmitBtn")
    done = poll(page, "() => !document.getElementById('bookingStep4').classList.contains('hidden')", 5000)
    success = page.evaluate("() => document.getElementById('bookSuccessTime').textContent.trim()")
    l4 = page.evaluate(LEAKS_JS, "#bookingStep4")
    leaks = l1 + l2 + l3 + l4
    return {"date_badge_jalali_and_gregorian": _ck(bool(EN_DATE_RE.match(badge)), badge),
            "day_label_jalali_and_gregorian": _ck(bool(EN_DATE_RE.match(day_label or "")), day_label),
            "month_title_english": _ck(bool(re.match(r"^(Farvardin|Ordibehesht|Khordad|Tir|Mordad|Shahrivar|Mehr|Aban|Azar|Dey|Bahman|Esfand) \d{4}$", month)), month),
            "summary_and_success_dates": _ck(bool(EN_DATE_RE.match(summary)) and bool(EN_DATE_RE.match(success)), f"{summary!r} / {success!r}"),
            "flow_completes": _ck(done, f"step 4 shown {done}"),
            "every_label_english": _ck(not leaks, str(leaks[:6]))}


TRACK_STATUSES = {"new": "Received; waiting for a technician", "assigned": "A technician has taken your request", "in_progress": "In progress",
                  "waiting_customer": "Waiting for you", "escalated": "Passed to a senior technician", "appointment_scheduled": "In-person appointment arranged", "awaiting_choice": "Waiting for your choice",
                  "resolved": "Done", "cancelled": "Cancelled"}


APPT = {"kind": "onsite", "at": "2026-11-10T07:30:00.000Z"}


def en04(page):
    """EN-04 (W-05): a fixed code shows its status, the steps and "not found" in English, for each of the 8 statuses."""
    cur = {"status": "new"}
    page.route("**/api/requests/track", lambda r: r.fulfill(status=404, json={"message": "NOT_FOUND"}) if cur["status"] == "missing"
               else r.fulfill(status=200, json={"code": "PC-ABC123", "type": "remote", "status": "appointment_scheduled" if cur["status"] == "no_time" else cur["status"], "publicNote": "",
                                                 "appointment": APPT if cur["status"] == "appointment_scheduled" else None}))
    page.evaluate("() => openTrackingModal()"); poll(page, "() => __w2fp.shown('trackingModal')", 1500)
    page.fill("#trackingSearchInput", "PC-ABC123"); page.fill("#trackingLast4Input", "4567")
    got, leaks = {}, []
    for st in list(TRACK_STATUSES) + ["no_time", "missing"]:   # no_time: the arranged time was cancelled, a new one is still to come
        cur["status"] = st
        page.evaluate("() => { document.getElementById('trackStatusBadge').textContent = ''; return searchTrackingTicket(); }")
        poll(page, "() => document.getElementById('trackStatusBadge').textContent.trim() !== ''", 3000)
        got[st] = page.evaluate("() => document.getElementById('trackStatusBadge').textContent.trim()")
        leaks += page.evaluate(LEAKS_JS, "#trackingModal")
    want = {**TRACK_STATUSES, "no_time": "Waiting for a time", "missing": "No request found"}
    return {"eight_statuses_and_not_found_english": _ck(got == want, str({k: v for k, v in got.items() if want[k] != v} or "all match")),
            "steps_and_labels_english": _ck(not leaks, str(sorted(set(leaks))[:6]))}


def en06(page):
    """EN-06 (W-08, W-11): the tool and drawer chrome are English; an English question gets an English answer with its source label in
    English. No quality claim about the guide's content (section 6.1)."""
    page.evaluate("() => { window.LOCAL_THINK_MS = 0; toggleAiDrawer(true); }"); poll(page, "() => __w2fp.shown('aiChatDrawer')", 1500)
    chrome = page.evaluate(LEAKS_JS, "#aiChatDrawer")
    page.fill("#aiChatDrawerInput", "my laptop gets very hot")
    page.press("#aiChatDrawerInput", "Enter")
    ok = poll(page, "() => { const b = [...document.querySelectorAll('#aiChatHistoryContainer > [data-i18n-skip][dir]')].pop(); return !!b && b.dir === 'ltr' && b.textContent.includes('Site guide (no AI)'); }", 5000)
    tool = page.evaluate(LEAKS_JS, "#aiTextDiagnosticCard")
    return {"drawer_chrome_english": _ck(not chrome, str(chrome[:5])), "english_answer_with_english_source": _ck(ok, f"answer bubble ltr with 'Site guide (no AI)' {ok}"),
            "tool_chrome_english": _ck(not tool, str(tool[:5]))}


def en08(page):
    """EN-08 (5.2): an empty hero submit, an invalid phone and a mocked 429 each show an English message; then no Persian outside the
    section 5.2 allow-list on the rendered page."""
    page.fill("#heroAskInput", ""); page.click("#heroAskBtn")
    hint = poll(page, "() => document.getElementById('heroAskHint').textContent === 'Describe your problem first.'", 2000)
    _fill_remote(page, phone="0912")
    page.click("#remoteSubmitBtn")
    phone = page.evaluate("() => document.getElementById('remotePhoneError').textContent")
    page.route("**/api/requests", lambda r: r.fulfill(status=429, json={"message": "<b>RAW</b>"}) if r.request.method == "POST" else r.fallback())
    page.fill("#remotePhoneInput", "09121234567"); page.click("#remoteSubmitBtn")
    busy = poll(page, "() => document.getElementById('remoteSubmitError').textContent.trim() === 'Too many tries. Wait a moment.'", 5000)
    page.keyboard.press("Escape"); poll(page, "() => !__w2fp.shown('remoteModal')", 1500)
    leaks = page.evaluate(LEAKS_JS, None)
    return {"empty_hero_english_hint": _ck(hint, "hint"), "invalid_phone_english": _ck(phone.startswith("Enter your mobile number correctly"), phone),
            "mocked_429_english": _ck(busy, f"busy {busy}"), "rendered_allow_list": _ck(not leaks, f"{len(leaks)} Persian nodes {leaks[:5]}")}


EN_FN = {"EN-01": en01, "EN-02": en02, "EN-03": en03, "EN-04": en04, "EN-06": en06, "EN-08": en08}
EN_ALLOW = {"EN-01": _http_allow("EN-01", 401, "api/requests", "Unauthorized") + _http_allow("EN-01", 400, "api/auth/phone-number/verify", "Bad Request"),
            "EN-02": _http_allow("EN-02", 500, "api/requests", "Internal Server Error"), "EN-08": _http_allow("EN-08", 429, "api/requests", "Too Many Requests"),
            "EN-04": _http_allow("EN-04", 404, "api/requests/track", "Not Found")}


def remote_no_server_text(ctx, lang):
    """Task 18 Step 1: the mocked API answers 400 with {message: '<b>RAW</b>'} (remote form, tracking, booking) and 500 with the same body
    (one-time code); "RAW" never appears on the page; the message is the 5.8 row's, in the shown language."""
    tid = f"remote_no_server_text_{lang}"
    allow = (_http_allow(tid, 400, "api/requests", "Bad Request") + _http_allow(tid, 400, "api/requests/track", "Bad Request"))
    def fn(page):
        page.route("**/api/requests", lambda r: r.fulfill(status=400, json={"message": "<b>RAW</b>"}) if r.request.method == "POST" else r.fallback())
        page.route("**/api/requests/track", lambda r: r.fulfill(status=400, json={"message": "<b>RAW</b>"}))
        _fill_remote(page, name="Sara Test" if lang == "en" else "سارا محمدی")
        page.click("#remoteSubmitBtn")
        shown = poll(page, "() => { const e = document.getElementById('remoteSubmitError'); return !e.classList.contains('hidden') && e.textContent.trim() === T('api.error.invalid') && !!T('api.error.invalid'); }", 5000)
        page.keyboard.press("Escape"); poll(page, "() => !__w2fp.shown('remoteModal')", 1500)
        page.evaluate("() => openTrackingModal()"); poll(page, "() => __w2fp.shown('trackingModal')", 1500)
        page.fill("#trackingSearchInput", "PC-ABC123"); page.fill("#trackingLast4Input", "4567")
        page.evaluate("() => searchTrackingTicket()")
        toast = poll(page, "() => document.getElementById('toastBox').textContent.trim() === T('api.error.invalid')", 3000)
        raw = page.evaluate("() => document.documentElement.outerHTML.includes('RAW') || document.body.innerText.includes('RAW')")
        return {"remote_400_row_message": _ck(shown, "remote form"), "tracking_400_row_message": _ck(toast, "toast"), "raw_never_in_dom": _ck(not raw, f"RAW found {raw}")}
    if lang == "en":
        return _en_run(ctx, tid, fn, allowed=_allow(ctx, allow))
    for a in _allow(ctx, allow):
        Health.expect(tid, *a)
    return _hero_case(ctx, tid, fn)


def run_en_probes(ctx):
    """EN-01...EN-08 except EN-05 and EN-07 (run in the lang group): 375 and 1280 light; EN-02 and EN-06 also dark at 375 (section 13)."""
    out = []
    for eid, fn in EN_FN.items():
        widths, dark, _ = EN_ROWS[eid]
        for w, theme in [(w, "light") for w in widths] + ([(375, "dark")] if dark else []):
            tid = f"{eid}-{w}-{theme}"
            out.append(_en_run(ctx, tid, fn, w, theme, allowed=_allow(ctx, [(c, e, s_, why.replace(eid, tid)) for c, e, s_, why in EN_ALLOW.get(eid, [])])))
    return out


# ----------------------------------------------------------------------------------------------- EN-05 / EN-07 (spec 13 setup table)
def en05(ctx, tid, accept, w, theme):
    c = None
    try:
        c, page, health = ctx.page(w, VIEWPORT_H.get(w, 900), theme=theme, test_id=tid, consent_dismissed=False, lang="en")
        page.set_default_timeout(2500)     # task 18: the real en.js (the banner copy is in it now), so no fixture element
        page.goto(ctx.site.url("?lang=en"), wait_until="load"); page.evaluate(FP_JS)
        checks = {"step1_english": _ck(_settled_en(page) and _lang_ok(_st(page), "en", real=True), str(_st(page))),
                  "step1_banner_shown": _ck(poll(page, "() => __w2fp.vis('#consentBanner')", 1500), "banner on a first visit")}
        banner = page.evaluate("() => ['consentText', 'consentAccept', 'consentReject'].map(id => document.getElementById(id).textContent.trim())")
        leaks = page.evaluate(LEAKS_JS, "#consentBanner")
        checks["step1_banner_text_english"] = _ck(all(banner) and banner[0].startswith("This site keeps") and not leaks, f"{banner}; Persian {leaks[:3]}")
        page.click("#consentAccept" if accept else "#consentReject")
        checks["step3_to_fa"] = _lang_switch(page, "fa", real=True)
        checks["step3_to_en"] = _lang_switch(page, "en", real=True)
        stored = page.evaluate("() => localStorage.getItem('poshtiban_lang')")
        checks["step4_storage"] = _ck(stored == ("en" if accept else None), f"poshtiban_lang {stored!r}")
        page.goto(ctx.site.url(), wait_until="load"); page.evaluate(FP_JS)
        if accept: _settled_en(page)
        st = _st(page)
        rec = page.evaluate("() => JSON.parse(localStorage.getItem('poshtiban_consent') || 'null')")
        checks["step5_plain_reload"] = _ck(_lang_ok(st, "en" if accept else "fa", url=False, real=True) and st["url"] == "" and (rec or {}).get("prefs") is accept, f"{st}; consent {rec}")
        checks["health"] = health_check(health.finish())[0]
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def en07(page):
    """EN-07 (owner ruling 2026-11-12, option 1): with the window closed, type into the hero box and fill the remote form; switch with the
    header language button by keyboard (focus stays on it); reopen the window: the typed values are kept. fa -> en -> fa."""
    page.fill("#heroAskInput", HERO_TEXT)
    page.evaluate("() => openRemoteModal()"); poll(page, "() => __w2fp.shown('remoteModal')", 1500)
    page.fill("#remoteNameInput", "آزمون"); page.fill("#remoteProblemInput", "ویندوز بالا نمی‌آید")
    page.keyboard.press("Escape"); poll(page, "() => !__w2fp.shown('remoteModal')", 1500)
    sec = lambda: page.evaluate("() => [...document.querySelectorAll('section[id]')].find(s => s.getBoundingClientRect().bottom > 0).id")
    s0 = sec()
    out = {"fa_before": _ck(_lang_ok(_st(page), "fa"), str(_st(page)))}

    def kept():
        hero = page.input_value("#heroAskInput")
        page.evaluate("() => openRemoteModal()"); poll(page, "() => __w2fp.shown('remoteModal')", 1500)
        vals = (hero, page.input_value("#remoteNameInput"), page.input_value("#remoteProblemInput"))
        page.keyboard.press("Escape"); poll(page, "() => !__w2fp.shown('remoteModal')", 1500)
        return vals
    want = (HERO_TEXT, "آزمون", "ویندوز بالا نمی‌آید")
    out["to_en_keyboard_focus_kept"] = _lang_switch(page, "en")
    out["section_in_view_en"] = _ck(sec() == s0, f"{sec()} (was {s0})")
    k = kept()
    out["values_kept_en"] = _ck(k == want, str(k))
    out["to_fa_keyboard_focus_kept"] = _lang_switch(page, "fa")
    k = kept()
    out["values_kept_fa"] = _ck(k == want, str(k))
    return out


def run_en(ctx):
    out = run_en_probes(ctx)
    if ctx.target == "prod":   # EN-05 and EN-07 switch in place; the built site's own switch is tested by tools/test_production_build.py two_addresses
        return out
    for w, theme in ((375, "light"), (1280, "light"), (375, "dark")):
        out.append(en05(ctx, f"EN-05a-{w}-{theme}", True, w, theme))
        out.append(en05(ctx, f"EN-05b-{w}-{theme}", False, w, theme))
    for w in (375, 1280):
        out.append(_u_run(ctx, f"EN-07-{w}-light", en07, lang="en"))
    return out


def run_lang(ctx):
    if ctx.target == "prod":
        return [{"id": "lang-in-place", "status": "n/a", "outcome": "not applicable", "failed_checks": [], "detail": "dev target only: the built site has two addresses instead of a switch in place (tools/test_production_build.py two_addresses)"}] + run_en(ctx)
    out = [_lang_case(ctx, tid, fn) for tid, fn in LANG_SMOKE]
    for tid, (fn, init, query, route, allowed, lang, arm) in _i_browser(ctx).items():
        out.append(_i_case(ctx, tid, fn, init, query, route, allowed, lang, arm))
    return out + run_u(ctx) + run_en(ctx)


# ----------------------------------------------------------------------------------------------- group: loader (L, R; spec 5.7)
JS_T = "application/javascript; charset=utf-8"
EN_URL = lambda ctx, q="": f"{ctx.site.origin}/{EN_PATH}{q}"


def BODY(kind, tid=""):
    fx = EN_FIXTURE.read_bytes()
    return {"clean": fx, "late": fx + f"\n;throw new Error('w2-inject:{tid}:late');".encode(), "early": f"throw new Error('w2-inject:{tid}:early');".encode(),
            "empty": b"", "twice": fx + b"\n" + fx, "syntax": b"{",
            "bad": b"PoshtibanI18n.register('en', null); PoshtibanI18n.register('en', []); PoshtibanI18n.register('en', {a: 1});",
            "obsolete": b"PoshtibanI18n.register('en', {'w2.fixture': 'OBSOLETE'});" + f"\n;throw new Error('w2-inject:{tid}:late');".encode()}[kind]


def per_attempt(*plan):
    """A Site.dyn handler: plan[i] = (body or None for no response, delay s) for attempt i + 1 (read from i18n-retry); the last repeats."""
    def fn(full):
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(full).query)
        n = int(q.get("i18n-retry", ["1"])[-1]) if "i18n-retry" in q else 1
        body, delay = plan[min(n, len(plan)) - 1]
        return (0, b"", JS_T, delay, {}) if body is None else (200, body, JS_T, delay, {})
    return fn


def _cfg_route(cfg):
    """Serve the page with a poshtiban-config block (cfg: the exact JSON text) placed before the boot script, as the production build does."""
    def go(page):
        def html(route):
            r = route.fetch(); b = r.text()
            route.fulfill(response=r, body=b.replace("<head>\n", f'<head>\n  <script type="application/json" id="poshtiban-config">{cfg}</script>\n', 1))
        page.route("**/" + urllib.parse.quote(SOURCE_HTML.name) + "*", html)
    return go


def _wait(page, id_, states, ms=4000):
    return poll(page, f"() => {json.dumps(list(states))}.includes(window.__poshtibanI18nBoot.loader.state({id_}))", ms)


def _dict_reqs(reqs, path=EN_PATH):
    return [u for u in reqs if urllib.parse.urlsplit(u).path.lstrip("/") == path]


def _l_case(ctx, tid, steps, dyn=None, query="?lang=en", lang="en", allowed=(), route=None, init=(), redirects=()):
    """One loader test on a real page load: `dyn` = {path: Site.dyn handler}; `allowed` = (category, exact, source, why) items listed for
    this test only; `steps(page, reqs)` returns its checks (reqs = every request URL, in order, from the network log)."""
    for a in allowed:
        Health.expect(tid, *a)
    REDIRECTS_F.extend(redirects)
    ctx.site.dyn.update(dyn or {})
    c = None
    try:
        c, page, health = ctx.page(1280, 800, test_id=tid, lang=lang)
        page.set_default_timeout(4000)
        reqs = []
        page.on("request", lambda r: reqs.append(r.url))
        page.add_init_script(LANG_KEYED)
        for js in init: page.add_init_script(js)
        if route: route(page)
        page.goto(ctx.site.url(query), wait_until="domcontentloaded")
        page.evaluate(FP_JS)
        checks = steps(page, reqs)
        page.wait_for_load_state("load")
        poll(page, "() => window.__poshtibanI18nBoot.records.every(r => !r.open)", 6000)    # every dictionary request answered before health
        rep = health.finish()
        checks["health"] = health_check(rep)[0]
        return result(tid, checks, requests=[u for u in reqs if "/assets/" in u and ".js" in u and ("en" in u.rsplit("/", 1)[-1])])
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        ctx.site.dyn.clear()
        if c: c.close()


def _blk(url, why, path=None):
    path = path or urllib.parse.urlsplit(url).path.lstrip("/")
    return [("requestfailed", url, path, why), ("console_error", "Failed to load resource: net::ERR_EMPTY_RESPONSE", path, why), ("missing_asset", f"{url} -> request failed", path, why)]


def _thr(tid, mode, src=EN_PATH, why="the test's injected dictionary error"):
    m = f"w2-inject:{tid}:{mode}"
    return [("pageerror", m, src, why), ("onerror", "Uncaught Error: " + m, src, why)]


def _warn(msg, why):     # i18n warnings come from the boot script (inline: the page) or from i18n.js, depending on which ran first
    return [("console_warning", msg, HTML_SRC, why), ("console_warning", msg, I18N_SRC, why)]


def _ended(page, want, reason=None, notice=None):
    st = _st(page)
    ok = st["state"] == want and (reason is None or st["reason"] in ((reason,) if isinstance(reason, str) else reason))
    if want in ("failed", "fallback"):
        ok = ok and _lang_ok(st, "fa", url=False) and st["fixture"] == "متن آزمون" and st["visible"] and (notice is None or st["notice"] == notice)
    if want == "applied":
        ok = ok and _lang_ok(st, "en", url=False)
    return _ck(ok, str(st))


def _press_retry(page):
    page.evaluate("() => document.getElementById('i18nRetryBtn').click()")


def _press_lang(page):
    page.evaluate("() => document.getElementById('langToggleBtn').click()")


def l01(page, reqs):
    _wait(page, 1, ("applied", "failed", "fallback"))
    return {"applied": _ended(page, "applied"), "one_request": _ck(_dict_reqs(reqs) == [EN_URL_CUR[0]], str(_dict_reqs(reqs)))}


def _fails_fast(want_reason, ms=1500):
    def f(page, reqs):
        t0 = time.monotonic()
        _wait(page, 1, ("applied", "failed", "fallback"), 3500)
        dt = round((time.monotonic() - t0) * 1000)
        return {"failed_at_once": _ck(dt < ms, f"{dt} ms"), "state": _ended(page, "failed", want_reason, notice=True)}
    return f


def l02_hash(page, reqs):
    """Review I-1: after `failed`, in-page #links and back (popstate on the same ?lang=en) start no attempt and send no request."""
    out = _fails_fast("network")(page, reqs)
    n = len(_dict_reqs(reqs))
    hrefs = page.evaluate("""() => [...document.querySelectorAll('a[href^="#"]')].map(a => a.getAttribute('href'))
      .filter(h => h.length > 1 && document.getElementById(h.slice(1)) && !/^#(terms|privacy)/.test(h)).slice(0, 3)""")
    for h in hrefs:
        page.evaluate("(h) => document.querySelector(`a[href=\"${h}\"]`).click()", h); page.wait_for_timeout(150)
    page.evaluate("() => history.back()"); page.wait_for_timeout(400)
    st = _st(page)
    out["no_new_attempt_or_request"] = _ck(len(hrefs) == 3 and st["attempt"] == 1 and len(_dict_reqs(reqs)) == n == 1 and st["notice"],
                                          f"links {hrefs}; attempt {st['attempt']}; requests {_dict_reqs(reqs)}; notice {st['notice']}")
    return out


def l03(page, reqs):
    t0 = time.monotonic()
    _wait(page, 1, ("applied", "failed", "fallback"), 4500)
    dt = round((time.monotonic() - t0) * 1000)
    return {"fallback_at_3s": _ck(2500 < dt < 3600, f"{dt} ms after DOMContentLoaded"), "state": _ended(page, "fallback", "timeout", notice=True)}


def l04(page, reqs):
    out = l03(page, reqs)
    poll(page, "() => document.documentElement.getAttribute('data-w2-en-fixture') === '1'", 3000)
    page.wait_for_timeout(200)
    out["late_response_ran"] = _ck(_st(page)["ran"] == "1", "the dictionary executed after the time-out")
    out["stays_persian"] = _ended(page, "fallback", "timeout")
    return out


def _retry_applies(n_fail, how="retry"):
    def f(page, reqs):
        out = {}
        for i in range(1, n_fail + 1):
            _wait(page, i, ("failed", "fallback"), 4500)
            out[f"attempt{i}_ended"] = _ck(_st(page)["state"] in ("failed", "fallback"), str(_st(page)))
            out[f"one_notice_{i}"] = _ck(page.evaluate("() => document.querySelectorAll('#i18nNotice').length") == 1, "one notice at a time")
            (_press_retry if how == "retry" else _press_lang)(page)
        _wait(page, n_fail + 1, ("applied", "failed", "fallback"))
        out["last_applied"] = _ended(page, "applied")
        out["attempt"] = _ck(_st(page)["attempt"] == n_fail + 1 and not _st(page)["notice"], str(_st(page)))
        out["retry_urls"] = _ck(_dict_reqs(reqs) == [EN_URL_CUR[0]] + [EN_URL_CUR[0] + f"?i18n-retry={i}" for i in range(2, n_fail + 2)], str(_dict_reqs(reqs)))
        return out
    return f


def _three_presses(page):
    _press_lang(page); _press_lang(page); _press_lang(page)     # en (attempt 1), fa (attempt 1 obsolete), en (attempt 2)


def l08(page, reqs):
    _three_presses(page)
    out = {"attempt1_obsolete": _ck(page.evaluate("() => __poshtibanI18nBoot.loader.state(1)") == "obsolete", "")}
    _wait(page, 2, ("applied", "failed", "fallback"))
    out["attempt2_applied"] = _ended(page, "applied")
    return out


def l09(page, reqs):
    _three_presses(page)
    t0 = time.monotonic()
    _wait(page, 2, ("applied", "failed", "fallback"))
    dt = round((time.monotonic() - t0) * 1000)
    return {"completed_by_attempt1": _ck(dt < 1800 and _st(page)["attempt"] == 2, f"attempt 2 applied after {dt} ms; its own response is delayed 3 s"),
            "applied": _ended(page, "applied")}


def l10(page, reqs):
    _three_presses(page)
    page.wait_for_timeout(900)
    out = {"still_waiting": _ck(page.evaluate("() => [__poshtibanI18nBoot.records[0].open, __poshtibanI18nBoot.loader.state(2)]") == [False, "loading"],
                                "attempt 1's error ignored; attempt 2 keeps waiting")}
    _wait(page, 2, ("applied", "failed", "fallback"))
    out["applied"] = _ended(page, "applied")
    return out


def l11(page, reqs):
    out = l08(page, reqs)
    poll(page, "() => __poshtibanI18nBoot.records.every(r => !r.open)", 4000)
    page.wait_for_timeout(200)
    out["late_ignored"] = _ended(page, "applied")
    return out


def l13(page, reqs):
    _wait(page, 1, ("applied", "failed", "fallback"), 4500)
    return {"applied": _ended(page, "applied")}


def _cfg_failed(reason):
    def f(page, reqs):
        _wait(page, 1, ("applied", "failed", "fallback"), 1500)
        st = _st(page)
        return {"failed": _ended(page, "failed", reason, notice=True), "no_script_element": _ck(st["scripts"] == 0, str(st["scripts"])),
                "no_request": _ck(not [u for u in reqs if "en.js" in u], str(reqs[-3:]))}
    return f


def _cfg_applied(path):
    def f(page, reqs):
        _wait(page, 1, ("applied", "failed", "fallback"))
        return {"applied": _ended(page, "applied"), "requested": _ck(_dict_reqs(reqs, path) == [f"{_ORIGIN[0]}/{path}"], str(_dict_reqs(reqs, path)))}
    return f


def l27(page, reqs):
    page.wait_for_load_state("load"); page.wait_for_timeout(300)
    st = _st(page)
    txt = page.evaluate("() => document.body.innerText")
    return {"persian_unaffected": _ck(_lang_ok(st, "fa") and st["scripts"] == 0 and st["attempt"] == 0, str(st)),
            "page_identical": _ck(txt == _DEFAULT_TEXT[0], "body text equals the default Persian page")}


def l30(page, reqs):
    out = _fails_fast("execution-error")(page, reqs)
    out["never_english"] = _ck(not page.evaluate("() => window.__w2seenEn"), "the fixture text never appeared")
    _press_retry(page)
    page.wait_for_timeout(300)
    out["table_not_stored"] = _ck(len(_dict_reqs(reqs)) == 2, f"the retry requests the file again: {_dict_reqs(reqs)}")
    return out


def l32(page, reqs):
    return _fails_fast("no-registration", 1500)(page, reqs)


def l33(page, reqs):
    out = l01(page, reqs)
    return out


def l36(page, reqs):
    _three_presses(page)
    page.wait_for_timeout(1200)
    out = {"obsolete_errored_attempt2_waits": _ck(page.evaluate("() => [__poshtibanI18nBoot.records[0].errored, __poshtibanI18nBoot.loader.state(2)]") == [True, "loading"], "")}
    _wait(page, 2, ("applied", "failed", "fallback"))
    out["applied_own_table"] = _ended(page, "applied")
    return out


def l37(page, reqs):
    page.add_script_tag(content="PoshtibanI18n.register('en', {'w2.fixture': 'INLINE TEST'});")
    out = {"ignored": _ck(page.evaluate("() => [__poshtibanI18nBoot.loader.state(1), __poshtibanI18nBoot.records[0].table]") == ["loading", None], "state unchanged, no table")}
    _wait(page, 1, ("applied", "failed", "fallback"))
    out["applied_later"] = _ended(page, "applied")
    return out


def l39(page, reqs):
    out = l03(page, reqs)
    poll(page, "() => document.documentElement.getAttribute('data-w2-en-fixture') === '1'", 3000)
    page.wait_for_timeout(300)
    out["stays_persian"] = _ended(page, "fallback", "timeout")
    n = len(_dict_reqs(reqs))
    _press_lang(page)
    _wait(page, 2, ("applied", "failed", "fallback"), 1000)
    out["applied_at_once"] = _ended(page, "applied")
    out["zero_new_requests"] = _ck(len(_dict_reqs(reqs)) == n == 1, f"{_dict_reqs(reqs)}")
    return out


def l40(page, reqs):
    _wait(page, 1, ("applied", "failed", "fallback"), 6000)
    page.wait_for_load_state("load")
    out = {"fallback_not_applied": _ended(page, "fallback", "timeout"),
           "record_accepted_before": _ck(page.evaluate("() => { const r = __poshtibanI18nBoot.records[0]; return r.loaded && !r.errored && !!r.table; }"), "")}
    _press_lang(page)
    _wait(page, 2, ("applied", "failed", "fallback"), 1000)
    out["later_attempt_uses_table"] = _ck(_st(page)["state"] == "applied" and len(_dict_reqs(reqs)) == 1, str(_dict_reqs(reqs)))
    return out


# L-46 (task 24): English is applied while the page is still loading (app.js, the last big script, is held back 2.5 s), the page is
# never shown in Persian first, and the dictionary was requested once, before any page script.
L46_INIT = ("(() => { window.__w2flash = []; window.__w2when = null; new MutationObserver(() => { const root = document.documentElement; if (!root || root.classList.contains('i18n-pending')) return;"
            " if (root.lang !== 'en') window.__w2flash.push([root.lang, document.readyState]); else if (!window.__w2when) window.__w2when = document.readyState; })"
            ".observe(document, {attributes: true, subtree: true, attributeFilter: ['class', 'lang']}); })();")


def l46(page, reqs):
    _wait(page, 1, ("applied", "failed", "fallback"), 2300)
    at = page.evaluate("() => [window.__w2when, document.documentElement.classList.contains('i18n-pending'), document.documentElement.lang, document.title]")
    return {"applied": _ended(page, "applied"),
            "applied_before_dom_ready": _ck(at[0] == "loading" and not at[1] and at[2] == "en" and at[3] == "FIXTURE PAGE TITLE", f"readyState when English was shown: {at}"),
            "no_persian_first": _ck(page.evaluate("() => window.__w2flash") == [], str(page.evaluate("() => window.__w2flash"))),
            "one_dictionary_request": _ck(_dict_reqs(reqs) == [EN_URL_CUR[0]], str(_dict_reqs(reqs)))}


def _attributed(want_reason):
    def f(page, reqs):
        _wait(page, 1, ("applied", "failed", "fallback"))
        rec = page.evaluate("() => { const r = __poshtibanI18nBoot.records[0]; return {reason: r.reason || null, by: r.by || null}; }")
        return {"failed": _ended(page, "failed", want_reason, notice=True), "attribution": ("pass", f"attributed by {rec['by']} ({rec['reason']})")}
    return f


def l42(page, reqs):
    page.evaluate("() => window.dispatchEvent(new ErrorEvent('error', {message: 'w2-inject:L-42', filename: ''}))")
    return _attributed("execution-error-ambiguous")(page, reqs)


def l43(page, reqs):
    page.add_script_tag(url="/w2-other.js")
    _wait(page, 1, ("applied", "failed", "fallback"))
    return {"applied": _ended(page, "applied"), "not_attributed": _ck(page.evaluate("() => __poshtibanI18nBoot.records[0].errored") is False, "")}


EN_URL_CUR = [None]     # the dictionary URL of the running test server (set by run_loader)
_ORIGIN = [None]
_DEFAULT_TEXT = [None]


def _r_case(ctx, rid, cfg, path, plan, want):
    """R-01...R-06: attempt n after n - 1 blocked attempts; the request URL comes from the network log, the fragment from the element's src."""
    origin = ctx.site.origin
    def steps(page, reqs):
        for i in range(1, len(plan)):
            _wait(page, i, ("failed",), 3000); _press_retry(page)
        n = len(plan)
        _wait(page, n, ("applied", "failed", "fallback"))
        got = [u for u in reqs if urllib.parse.urlsplit(u).path.lstrip("/") == path]
        src = page.evaluate(f"() => document.querySelector('script[data-i18n-attempt=\"{n}\"]').src")
        req_want = want.split("#")[0]
        return {"request_url": _ck(got[-1:] == [origin + req_want], f"requests {got}"), "element_src": _ck(src == origin + want, src),
                "R-09_origin_path": _ck(all(urllib.parse.urlsplit(u)[:3] == urllib.parse.urlsplit(origin + "/" + path)[:3] for u in got), str(got)),
                "applied": _ended(page, "applied"), "requests_equal_attempts": _ck(len(got) == n, f"{len(got)} requests for {n} attempts")}
    allowed = []
    first = urllib.parse.urlsplit(cfg).query if cfg else ""
    for i in range(1, len(plan)):
        u = urllib.parse.urlsplit(origin + "/" + path)._replace(query="").geturl()
        url_i = u + ("?" + first if first and i == 1 else "")
        if i > 1:
            uu = urllib.parse.urlsplit(origin + "/" + path + ("?" + first if first else ""))
            qs = urllib.parse.parse_qsl(uu.query, keep_blank_values=True)
            out, seen = [], False
            for k, v in qs:
                if k == "i18n-retry":
                    if not seen: out.append((k, str(i))); seen = True
                else: out.append((k, v))
            if not seen: out.append(("i18n-retry", str(i)))
            url_i = u + "?" + urllib.parse.urlencode(out)
        allowed += _blk(url_i, f"{rid}: attempt {i} blocked on purpose")
    route = _cfg_route(json.dumps({"i18n": {"en": cfg}})) if cfg else None
    return _l_case(ctx, rid, steps, {"/" + path: per_attempt(*plan)}, lang="en" if path == EN_PATH else "fa", allowed=allowed, route=route)


def run_l_file(ctx, tid, inline):
    """L-12 (inline dictionary, offline build) and L-28 (file: page): a copy of the page opened from a file, assets linked."""
    import shutil
    c = None
    with tempfile.TemporaryDirectory() as d:
        html = SOURCE_HTML.read_text(encoding="utf-8")
        if inline:
            tag = '  <script src="assets/i18n/fa.js"></script>\n'
            html = html.replace(tag, tag + "  <script data-i18n-inline>" + EN_FIXTURE.read_text(encoding="utf-8") + "</script>\n", 1)
        (Path(d) / "index.html").write_text(html, encoding="utf-8")
        os.symlink(ROOT / "assets", Path(d) / "assets")
        try:
            # ctx.page() aborts every non-site URL, file: included, so the file: page gets its own context (dev stubs only)
            c = ctx.browser.new_context(viewport={"width": 1280, "height": 800}, locale="fa-IR", timezone_id="Asia/Tehran", reduced_motion="reduce")
            c.route(lambda u: u.startswith("http"), lambda r: r.abort())     # registered first: the later stub route wins for the CDN
            c.route("https://cdn.tailwindcss.com/**", lambda r: r.fulfill(status=200, content_type="application/javascript", body=TAILWIND_STUB))
            page = c.new_page(); page.clock.set_fixed_time(FROZEN_TIME)
            health = Health(page, tid, ctx.site.origin)
            reqs = []
            page.on("request", lambda r: reqs.append(r.url))
            page.add_init_script(LANG_KEYED)
            page.goto(Path(d, "index.html").as_uri() + "?lang=en", wait_until="load")
            _wait(page, 1, ("applied", "failed", "fallback"), 4500)
            st = _st(page)
            en_reqs = [u for u in reqs if "en.js" in u or "i18n-retry" in u]
            checks = {"no_dictionary_request": _ck(not en_reqs and st["scripts"] == 0, str(en_reqs)),
                      "outcome": _ck((_lang_ok(st, "en", url=False) and st["state"] == "applied") if inline else (st["state"] == "fallback" and _lang_ok(st, "fa", url=False)), str(st)),
                      "page_errors": _ck(not health.items["pageerror"], str(health.items["pageerror"][:2]))}
            return result(tid, checks)
        except Exception as e:
            return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
        finally:
            if c: c.close()


# Fix round 2 (owner decision 2026-11-12): the English-retry notice is a bar in the page flow under the header. It must not intersect
# any control (the consent banner, the footer), close hides it for this attempt with focus on the language button, a later failure
# shows it again, and retry still applies English.
NOTICE_GEOM_JS = r"""() => { const n = document.getElementById('i18nNotice'); if (!n || n.hidden) return null;
  const nr = n.getBoundingClientRect(), top = r => ({x: r.left, y: r.top + scrollY, r: r.right, b: r.bottom + scrollY});
  const hit = (a, b) => a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b;
  const fixed = e => { for (let x = e; x && x !== document.body; x = x.parentElement) if (['fixed', 'sticky'].includes(getComputedStyle(x).position)) return true; return false; };
  // in-flow controls: no overlap in page coordinates. Fixed/sticky controls (the consent banner, the sticky header) are painted above a
  // static bar, so the bar can only hide them if it is on top at their centre: checked with elementFromPoint at the top of the page
  scrollTo({top: 0, behavior: 'instant'});
  const N = top(n.getBoundingClientRect()), out = [];
  for (const e of document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab]')) {
    if (n.contains(e) || !e.getClientRects().length || getComputedStyle(e).visibility === 'hidden') continue;
    const r = e.getBoundingClientRect(); if (!r.width || !r.height) continue;
    if (fixed(e)) { const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (t && n.contains(t)) out.push((e.id || e.tagName) + ' (fixed, covered)');
    } else if (hit(N, top(r))) out.push(e.id || e.tagName + ':' + (e.textContent || '').trim().slice(0, 20)); }
  const ca = document.getElementById('consentAccept');
  return {position: getComputedStyle(n).position, afterHeader: n.previousElementSibling && n.previousElementSibling.id, height: Math.round(nr.height),
    overlaps: out, consentShown: !!ca && !!ca.getClientRects().length, footerControls: document.querySelectorAll('footer a[href], footer button').length,
    targets: [...n.querySelectorAll('button')].map(b => { const r = b.getBoundingClientRect(); return [b.id, Math.round(r.width), Math.round(r.height)]; }),
    sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth}; }"""


def notice_bar(ctx, tid, w):
    E, C, A = "/" + EN_PATH, BODY("clean"), None
    for a in _blk(EN_URL(ctx), f"{tid}: attempt 1 fails on purpose") + _blk(EN_URL(ctx, "?i18n-retry=2"), f"{tid}: attempt 2 fails on purpose"):
        Health.expect(tid, *a)
    ctx.site.dyn.update({E: per_attempt((A, 0), (A, 0), (C, 0))})
    c = None
    try:
        c, page, health = ctx.page(w, VIEWPORT_H.get(w, 900), test_id=tid, lang="en", consent_dismissed=False)
        page.set_default_timeout(4000); page.add_init_script(LANG_KEYED)
        page.goto(ctx.site.url("?lang=en"), wait_until="load"); page.evaluate(FP_JS)
        _wait(page, 1, ("failed", "fallback")); settle(page)
        g = page.evaluate(NOTICE_GEOM_JS) or {}
        checks = {
            "in_flow_under_header": _ck(g.get("position") in ("static", "relative") and g.get("afterHeader") == "mainHeader", str({k: g.get(k) for k in ("position", "afterHeader", "height")})),
            "no_control_intersects": _ck(g.get("consentShown") and g.get("footerControls", 0) > 0 and not g.get("overlaps"), f"consent banner shown {g.get('consentShown')}; footer controls {g.get('footerControls')}; overlaps {g.get('overlaps')}"),
            "targets_44": _ck(len(g.get("targets", [])) == 2 and all(t[1] >= 44 and t[2] >= 44 for t in g["targets"]), str(g.get("targets"))),
            "no_sideways_scroll": _ck(g.get("sideways") is False, str(g.get("sideways"))),
        }
        page.focus("#i18nNoticeClose"); page.keyboard.press("Enter")
        closed = page.evaluate("() => [document.getElementById('i18nNotice').hidden, document.activeElement && document.activeElement.id]")
        want_focus = "langToggleBtn" if page.evaluate("() => !!document.getElementById('langToggleBtn').getClientRects().length") else "mobileMenuBtn"
        checks["close_hides_and_focus"] = _ck(closed == [True, want_focus], f"(hidden, focus) {closed}, expected focus {want_focus}")
        _press_lang(page)                                  # the language button retries: attempt 2 fails, the bar shows again
        _wait(page, 2, ("failed", "fallback"))
        st = _st(page)
        checks["new_failure_shows_again"] = _ck(st["notice"] and page.evaluate("() => document.querySelectorAll('#i18nNotice').length") == 1, str(st))
        _press_retry(page)                                 # attempt 3 is clean
        _wait(page, 3, ("applied", "failed", "fallback"))
        checks["retry_applies"] = _ended(page, "applied")
        poll(page, "() => window.__poshtibanI18nBoot.records.every(r => !r.open)", 6000)
        checks["health"] = health_check(health.finish())[0]
        return result(tid, checks, geometry=g)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        ctx.site.dyn.clear()
        if c: c.close()


def run_loader(ctx):
    o = ctx.site.origin
    EN_URL_CUR[0] = EN_URL(ctx); _ORIGIN[0] = o
    if _DEFAULT_TEXT[0] is None:
        c, page, _h = ctx.page(1280, 800, test_id="L-27-ref"); page.goto(ctx.site.url(), wait_until="load"); page.wait_for_timeout(300)
        _DEFAULT_TEXT[0] = page.evaluate("() => document.body.innerText"); c.close()
    E = "/" + EN_PATH
    C, A = BODY("clean"), None
    out = []
    L = lambda tid, steps, dyn=None, **k: out.append(_l_case(ctx, tid, steps, dyn, **k))
    blk1 = lambda tid: _blk(EN_URL(ctx), f"{tid}: attempt 1 fails on purpose")
    L("L-01", l01, {E: per_attempt((C, 0))})
    L("L-02", _fails_fast("network"), {E: per_attempt((A, 0))}, allowed=blk1("L-02"))
    L("L-02 hash links", l02_hash, {E: per_attempt((A, 0))}, allowed=blk1("L-02 hash links"))
    L("L-03", l03, {E: per_attempt((C, 3.6))})
    L("L-04", l04, {E: per_attempt((C, 3.6))})
    L("L-05", _retry_applies(1), {E: per_attempt((C, 4.2), (C, 0))})
    L("L-06", _retry_applies(1), {E: per_attempt((A, 0), (C, 0))}, allowed=blk1("L-06"))
    L("L-07", _retry_applies(3), {E: per_attempt((A, 0), (A, 0), (A, 0), (C, 0))},
      allowed=blk1("L-07") + sum((_blk(EN_URL(ctx, f"?i18n-retry={i}"), "L-07: attempts 2-3 fail on purpose") for i in (2, 3)), []))
    L("L-08", l08, {E: per_attempt((C, 2.0), (C, 0.3))}, query="")
    L("L-09", l09, {E: per_attempt((C, 0.5), (C, 3.0))}, query="")
    L("L-10", l10, {E: per_attempt((A, 0.5), (C, 1.8))}, query="", allowed=blk1("L-10"))
    L("L-11", l11, {E: per_attempt((C, 2.0), (C, 0.3))}, query="")
    out.append(run_l_file(ctx, "L-12", True))
    L("L-13a (en.js first)", l13, {E: per_attempt((C, 0)), "/" + I18N_SRC: lambda f: (200, (ROOT / I18N_SRC).read_bytes(), JS_T, 1.0, {})})
    L("L-13b (i18n.js first)", l13, {E: per_attempt((C, 1.0))})
    cfgs = [("L-14", '{"i18n": {"en": "http://other.example/en.js"}}', "origin"), ("L-15", '{"i18n": {"en": "//other.example/en.js"}}', "protocol-relative"),
            ("L-16", '{"i18n": {"en": "/\\\\other.example/en.js"}}', "backslash"), ("L-17 javascript:", '{"i18n": {"en": "javascript:alert(1)"}}', "protocol"),
            ("L-17 data:", '{"i18n": {"en": "data:text/javascript,1"}}', "protocol"),
            ("L-18", json.dumps({"i18n": {"en": o.replace("http://", "http://user:pass@") + "/en.js"}}), "credentials")] + \
           [(f"L-20 {v}", '{"i18n": {"en": %s}}' % v, "type") for v in ("null", "42", "true", '["assets/i18n/en.js"]', '{"url": "assets/i18n/en.js"}')] + \
           [("L-21", '{"i18n": "assets/i18n/en.js"}', "type"), ("L-22 empty", '{"i18n": {"en": ""}}', "empty"), ("L-22 spaces", '{"i18n": {"en": "   "}}', "whitespace"),
            ("L-23", '{"i18n": {"en": " assets/i18n/en.js"}}', "whitespace"), ("L-24", '{"i18n": {"en": "http://[::1"}}', "unparsable"), ("L-25", '{"i18n": {bad', "config-json")]
    for tid, cfg, reason in cfgs:
        L(tid, _cfg_failed(reason), route=_cfg_route(cfg), lang="fa", allowed=_warn(f"i18n: dictionary rejected: {reason}", f"{tid}: the invalid value under test"))
    for tid, cfg, path in (("L-19 sub/dir", '{"i18n": {"en": "sub/dir/en.js"}}', "sub/dir/en.js"), ("L-19 /app", '{"i18n": {"en": "/app/assets/en.js"}}', "app/assets/en.js")):
        L(tid, _cfg_applied(path), {"/" + path: per_attempt((C, 0))}, route=_cfg_route(cfg), lang="fa")
    for tid, cfg in (("L-26 no block", None), ("L-26 no i18n", "{}"), ("L-26 no en", '{"i18n": {}}')):
        L(tid, _cfg_applied(EN_PATH), {E: per_attempt((C, 0))}, route=_cfg_route(cfg) if cfg else None)
    for tid, cfg, _r in cfgs:
        L("L-27 " + tid, l27, query="", lang="fa", route=_cfg_route(cfg))
    out.append({"id": "L-29", "status": "pass", "failed_checks": [], "detail": "node: tools/test_site_i18n.mjs 'L-29 boot and resolveLang agree on every U row' (the boot script extracted from the HTML, run in vm)"})
    L("L-30", l30, {E: per_attempt((BODY("late", "L-30"), 0), (C, 0.5))}, allowed=_thr("L-30", "late"), init=[I12_WATCH])
    L("L-31", _fails_fast("execution-error"), {E: per_attempt((BODY("early", "L-31"), 0))}, allowed=_thr("L-31", "early"))
    L("L-32", l32, {E: per_attempt((BODY("empty"), 0))})
    L("L-33", l33, {E: per_attempt((BODY("twice"), 0))}, allowed=_warn("i18n: registered twice", "L-33: the second registration in one execution"))
    L("L-34", _fails_fast("no-registration"), {E: per_attempt((BODY("bad"), 0))}, allowed=_warn("i18n: invalid table", "L-34: three malformed registrations"))
    L("L-35", _fails_fast("execution-error"), {E: per_attempt((BODY("syntax"), 0))},
      allowed=[("pageerror", "Unexpected end of input", EN_PATH, "L-35 syntax"), ("onerror", "Uncaught SyntaxError: Unexpected end of input", EN_PATH, "L-35 syntax")])
    L("L-36", l36, {E: per_attempt((BODY("obsolete", "L-36"), 1.0), (C, 2.2))}, query="", allowed=_thr("L-36", "late"))
    L("L-37", l37, {E: per_attempt((C, 1.5))}, allowed=_warn("i18n: registration ignored (no attempt)", "L-37: the test-only inline registration"))
    L("L-38", _retry_applies(1), {E: per_attempt((BODY("late", "L-38"), 0), (C, 0))}, allowed=_thr("L-38", "late"))
    L("L-39", l39, {E: per_attempt((C, 3.6))})
    L("L-40", l40, {E: per_attempt((C, 0)), "/" + I18N_SRC: lambda f: (200, (ROOT / I18N_SRC).read_bytes(), JS_T, 3.6, {})})   # task 24: the engine (i18n.js) is what the accepted record waits for
    L("L-46", l46, {E: per_attempt((C, 0)), "/assets/js/site/app.js": lambda f: (200, (ROOT / "assets/js/site/app.js").read_bytes(), JS_T, 2.5, {})},
      init=[L46_INIT])
    L("L-41", _attributed("execution-error"), {"/assets/en%20d.js": per_attempt((BODY("late", "L-41"), 0))}, lang="fa",
      route=_cfg_route('{"i18n": {"en": "/assets/en%20d.js?h=1"}}'), allowed=_thr("L-41", "late", "assets/en%20d.js"))
    L("L-42", l42, {E: per_attempt((C, 1.0))}, allowed=[("onerror", "w2-inject:L-42", "", "L-42: the test's ErrorEvent with an empty filename")])
    L("L-43", l43, {E: per_attempt((C, 1.5)), "/w2-other.js": lambda f: (200, b"throw new Error('w2-inject:L-43:other');", JS_T, 0, {})},
      allowed=_thr("L-43", "other", "w2-other.js", "L-43: the error of another known (test-only) script"))
    red = o + "/assets/i18n/en-redirected.js"
    L("L-44", l13, {E: lambda f: (302, b"", "text/plain", 0, {"Location": "/assets/i18n/en-redirected.js"}), "/assets/i18n/en-redirected.js": per_attempt((C, 0))},
      redirects=[{"test": "L-44", "source": EN_URL(ctx), "status": 302, "target": red}],
      allowed=[("missing_asset", f"{EN_URL(ctx)} -> 302", EN_PATH, "L-44: the listed same-origin redirect (test-only (f) entry)")])
    L("L-45", _attributed(("execution-error", "execution-error-ambiguous")), {E: lambda f: (302, b"", "text/plain", 0, {"Location": "/assets/i18n/en-redirected.js"}),
      "/assets/i18n/en-redirected.js": per_attempt((BODY("late", "L-45"), 0))}, redirects=[{"test": "L-45", "source": EN_URL(ctx), "status": 302, "target": red}],
      # Chromium reports the pre-redirect URL as the error's script (observed 2026-11-11), so the injected error's source is en.js
      allowed=[("missing_asset", f"{EN_URL(ctx)} -> 302", EN_PATH, "L-45: the listed same-origin redirect (test-only (f) entry)")] + _thr("L-45", "late"))
    # retry tests
    out.append(_r_case(ctx, "R-01", None, EN_PATH, [(A, 0), (C, 0)], "/" + EN_PATH + "?i18n-retry=2"))
    out.append(_r_case(ctx, "R-02", "/assets/en.js?h=abc", "assets/en.js", [(A, 0), (C, 0)], "/assets/en.js?h=abc&i18n-retry=2"))
    out.append(_r_case(ctx, "R-03", "/assets/en.js#x", "assets/en.js", [(A, 0), (C, 0)], "/assets/en.js?i18n-retry=2#x"))
    out.append(_r_case(ctx, "R-04", "/assets/en.js?h=abc#x", "assets/en.js", [(A, 0), (C, 0)], "/assets/en.js?h=abc&i18n-retry=2#x"))
    out.append(_r_case(ctx, "R-05", "/assets/en.js?i18n-retry=1&h=abc", "assets/en.js", [(A, 0), (A, 0), (C, 0)], "/assets/en.js?i18n-retry=3&h=abc"))
    out.append(_r_case(ctx, "R-06", "/assets/en.js?i18n-retry=1&i18n-retry=2", "assets/en.js", [(A, 0), (A, 0), (C, 0)], "/assets/en.js?i18n-retry=3"))
    out.append({"id": "R-07", "status": "pass", "failed_checks": [], "detail": "node: tools/test_site_i18n.mjs 'retry URL R-01...R-07' (construction or re-validation fails, URL throws)"})

    def r08(page, reqs):
        _wait(page, 1, ("failed",), 2000)
        page.wait_for_timeout(10000)
        return {"no_automatic_retry": _ck(len(_dict_reqs(reqs)) == 1, str(_dict_reqs(reqs)))}
    L("R-08", r08, {E: per_attempt((A, 0))}, allowed=blk1("R-08"))
    out.append({"id": "R-09", "status": "pass", "failed_checks": [], "detail": "checked inside each of R-01...R-06 (R-09_origin_path)"})

    def r10(page, reqs):
        _wait(page, 1, ("failed",), 2000)
        _press_retry(page)
        dis = page.evaluate("() => document.getElementById('i18nRetryBtn').disabled")
        for _ in range(5): _press_retry(page)
        _wait(page, 2, ("applied", "failed", "fallback"), 4000)
        got = _dict_reqs(reqs)
        return {"disabled_while_loading": _ck(dis, ""), "one_request_for_attempt2": _ck(got == [EN_URL(ctx), EN_URL(ctx, "?i18n-retry=2")], str(got)),
                "applied": _ended(page, "applied")}
    L("R-10", r10, {E: per_attempt((A, 0), (C, 2.0))}, allowed=blk1("R-10"))
    for w_ in (375, 1280):
        out.append(notice_bar(ctx, f"notice-bar-{w_}", w_))
    out.append(run_l_file(ctx, "L-28", False))
    return out


# ----------------------------------------------------------------------------------------------- group: direction_mirror (task 19, spec 5.5)
# (section, selector, anchor, same_width): anchor "s" = the element hangs on the inline-start edge, "e" = on the inline-end edge. Text widths differ between
# Persian and English, so only the anchored edge is compared (distance from the viewport's start / end edge, +-2 px), and the width for grid cells whose
# width does not depend on text.
MIRROR_ITEMS = [
    ("header", ".pp-logo", "s", False), ("header", "#remoteRequestHeaderCta", "e", False), ("header", "#mobileMenuBtn", "e", False),
    ("hero", "#heroAskForm", "s", True), ("hero", ".pp-ask-box", "s", True), ("hero", "#heroAskBtn", "e", False),
    ("hero", ".pp-float", "s", False), ("hero", "#heroScan", "s", True),
    ("strip", ".pp-strip .pp-tile", "s", True),
    ("get-help", ".pp-help-list > .pp-help-card", "s", True), ("get-help", "#helpTitle", "s", False),
    ("ai-diagnostic", "#aiProblemInput", "s", True),
    ("remote-support", "#remoteSteps > .pp-step", "s", True), ("remote-support", ".pp-facts > .pp-fact", "s", True),
    ("remote-support", ".pp-two > .pp-card", "s", True),
    ("remote-support", ".pp-rs-grid > .pp-rs-card", "s", True),
    ("slow-pc", ".pp-bn-chips > .pp-bn-chip", "s", True),
    ("plans", ".pp-price-grid > .pp-price-card", "s", True), ("plans", "#pricePacks > .pp-pack", "s", True), ("plans", "#pricePlans > .pp-plan", "s", True),
    ("plans", "#plansTitle", "s", False),
    ("office", "#officeCard", "s", True), ("office", "#officeMap", "e", True), ("office", "#warrantyCard", "s", True),
    ("faq", ".pp-faq-side", "s", True), ("faq", "#faqList", "e", True), ("faq", "#faqFilters", "s", True),
    ("launcher", "#aiFloatingLauncher", "s", False), ("footer", ".pp-foot-brand", "s", False), ("footer", ".pp-foot-top", "e", False),
]
MIRROR_JS = r"""(items) => {
  const W = document.documentElement.clientWidth, rtl = document.documentElement.dir === 'rtl', out = {};
  for (const [sec, sel] of items) {
    const key = sec + '|' + sel;
    out[key] = [...document.querySelectorAll(sel)].map(e => {
      const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
      if (r.width <= 0 || r.height <= 0 || cs.visibility === 'hidden') return null;
      return {s: rtl ? W - r.right : r.left, e: rtl ? r.left : W - r.right, w: r.width};
    });
  }
  return out;
}"""
# Arrows: every [data-arrow] SVG; the font has no arrow glyphs, so a visible raw arrow character is a defect (one recorded exception).
ARROWS_JS = r"""() => {
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const svgs = [...document.querySelectorAll('svg[data-arrow]')];
  const glyph = [];
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
  while (n = w.nextNode()) { if (/[←→]/.test(n.nodeValue) && n.parentElement && !['SCRIPT','STYLE'].includes(n.parentElement.tagName)) glyph.push((n.parentElement.getAttribute('data-i18n') || n.parentElement.tagName) + ':' + n.nodeValue.trim().slice(0, 30)); }
  return {n: svgs.length, vis: svgs.filter(vis).length, kinds: [...new Set(svgs.map(e => e.getAttribute('data-arrow')))].sort(),
          tf: [...new Set(svgs.filter(vis).map(e => getComputedStyle(e).transform))], glyph};
}"""
# Phone numbers, codes and prices: a text node holding one must sit in <bdi>, dir="ltr", or a CSS-LTR element inside an RTL page.
ISOLATE_JS = r"""() => {
  const re = /[+]?[0-9۰-۹][0-9۰-۹\s().\-+٬,]{5,}|[A-Za-z]{2,}[-_ ]?[0-9]{2,}|[A-Z]{2,}-[0-9A-Z]+/;
  const bad = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n, seen = 0;
  while (n = w.nextNode()) {
    const t = n.nodeValue.trim(), e = n.parentElement;
    if (!t || !re.test(t) || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(e.tagName) || (!e.offsetParent && getComputedStyle(e).position !== 'fixed')) continue;
    seen++;
    let ok = false, x = e;
    while (x && x !== document.documentElement) { const cs = getComputedStyle(x); if (x.tagName === 'BDI' || x.getAttribute('dir') === 'ltr' || (x !== document.body && cs.direction === 'ltr') || cs.unicodeBidi === 'isolate') { ok = true; break; } x = x.parentElement; }
    if (!ok) bad.push(e.tagName + (e.id ? '#' + e.id : '') + ':' + t.slice(0, 40));
  }
  return {seen, bad};
}"""
MIRROR_ARROW_EXEMPT = ("drawer.remote.link",)    # audit.py S5-08 requires its Persian text, arrow glyph included, in the page


def mirror_snapshot(ctx, lang, w, tid):
    c, page, health = ctx.page(w, VIEWPORT_H[w], lang, "light", test_id=tid)
    try:
        ctx.load(page, lang)
        page.evaluate("() => document.querySelectorAll('.pp-rv').forEach(e => e.classList.add('in', 'is-in', 'pp-in'))")
        boxes = page.evaluate(MIRROR_JS, [[a, b] for a, b, _, _ in MIRROR_ITEMS])
        arrows = page.evaluate(ARROWS_JS)
        iso = page.evaluate(ISOLATE_JS)
        page.evaluate("() => { try { openBookingModal(); } catch (_) {} }"); page.wait_for_timeout(450)
        boxes["booking|close"] = page.evaluate("() => { const b = document.querySelector('#bookingModal button[aria-label]'); if (!b) return [null]; const W = document.documentElement.clientWidth, rtl = document.documentElement.dir === 'rtl', r = b.getBoundingClientRect(); return [{s: rtl ? W - r.right : r.left, e: rtl ? r.left : W - r.right, w: r.width}]; }")
        page.evaluate("() => { try { closeBookingModal(); } catch (_) {} }"); page.wait_for_timeout(450)
        page.evaluate("() => { try { toggleAiDrawer(true); } catch (_) {} }"); page.wait_for_timeout(450)
        boxes["drawer|panel"] = page.evaluate("() => { const b = document.querySelector('#aiChatDrawer'); if (!b) return [null]; const W = document.documentElement.clientWidth, rtl = document.documentElement.dir === 'rtl', r = b.getBoundingClientRect(); return [{s: rtl ? W - r.right : r.left, e: rtl ? r.left : W - r.right, w: r.width}]; }")
        rep = health.finish()
        return boxes, arrows, iso, rep
    finally:
        c.close()


def booking_en(ctx):
    """The booking window on the English page, filled in, with a signed-in customer."""
    tid, c = "DM-booking-en", None
    try:
        c, page, health = ctx.page(375, VIEWPORT_H[375], "en", "light", test_id=tid)
        c.route(f"{ctx.site.origin}/api/customer/credit-check", lambda r: r.fulfill(status=200, json={"available": 500, "freeUrgent": False, "paying": False}))
        ctx.load(page, "en")
        page.evaluate("""() => { customerSession = { phone: '09121234567', name: 'Sara' }; renderCustomerSession(); openBookingModal('ssd'); }""")
        st = page.evaluate("""async () => { const css = (e, k) => getComputedStyle(e)[k];
            const align = [...document.querySelectorAll('#bookServices .pp-svc-pick')].map(e => css(e, 'textAlign'));
            goToBookingStep(3); ['Charger', 'Backup', 'Password'].forEach(k => { document.getElementById('checkIntake' + k).checked = true; }); updateIntakeCheckboxesState();
            const btn = document.getElementById('bookSubmitBtn'), primary = document.querySelector('.pp-btn');
            await new Promise(r => setTimeout(r, 400));   // its colour change is animated
            const phones = () => ['bookPhoneInput', 'remotePhoneInput'].map(i => document.getElementById(i).value), en = phones();
            const shown = PoshtibanI18n.shown; window.PoshtibanI18n.shown = () => 'fa'; onLanguageChange(); const fa = phones(); window.PoshtibanI18n.shown = shown; onLanguageChange();
            return { align, phones: [...en, ...fa, ...phones()], enabled: !btn.disabled,
              send: [css(btn, 'backgroundColor'), css(btn, 'color')], primary: [css(primary, 'backgroundColor'), css(primary, 'color')] }; }""")
        return result(tid, {"services_read_left_to_right": _ck(len(st["align"]) > 5 and set(st["align"]) <= {"left", "start"}, f"text-align {st['align']}"),
                            "phone_in_latin_digits": _ck(st["phones"] == ["09121234567"] * 2 + ["۰۹۱۲۱۲۳۴۵۶۷"] * 2 + ["09121234567"] * 2, f"English, switched to Persian, back: {st['phones']}"),
                            "send_button_is_primary": _ck(st["enabled"] and st["send"] == st["primary"], f"send {st['send']} .pp-btn {st['primary']}"),
                            "health": health_check(health.finish())[0]})
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def run_direction_mirror(ctx):
    out = [booking_en(ctx)]
    items = MIRROR_ITEMS + [("booking", "close", "e", False), ("drawer", "panel", "s", False)]
    for w in (375, 1440):
        tid = f"DM-{w}"
        try:
            fa, fa_ar, fa_iso, fa_rep = mirror_snapshot(ctx, "fa", w, tid + "-fa")
            en, en_ar, en_iso, en_rep = mirror_snapshot(ctx, "en", w, tid + "-en")
            checks, bad, compared = {}, [], 0
            for sec, sel, anchor, same_w in items:
                k = sec + "|" + sel
                a, b = fa.get(k, []), en.get(k, [])
                if len(a) != len(b) or [x is None for x in a] != [x is None for x in b]:
                    bad.append(f"{k}: visible {sum(x is not None for x in a)} fa vs {sum(x is not None for x in b)} en"); continue
                for i, (x, y) in enumerate(zip(a, b)):
                    if x is None: continue
                    compared += 1
                    if abs(x[anchor] - y[anchor]) > 2 or (same_w and abs(x["w"] - y["w"]) > 2):
                        bad.append(f"{k}[{i}] {anchor}: fa {x[anchor]:.1f}/{x['w']:.1f} en {y[anchor]:.1f}/{y['w']:.1f}")
            checks["boxes_mirror_2px"] = _ck(not bad and compared > 0, f"{compared} boxes compared; " + "; ".join(bad[:12]))
            checks["arrows_flip_in_ltr"] = _ck(
                fa_ar["vis"] > 0 and fa_ar["n"] == en_ar["n"] and fa_ar["tf"] == ["none"] and len(en_ar["tf"]) == 1 and en_ar["tf"][0].startswith("matrix(-1"),
                f"fa {fa_ar['n']} svg transform {fa_ar['tf']} kinds {fa_ar['kinds']}; en {en_ar['n']} svg transform {en_ar['tf']}")
            raw = [g for g in fa_ar["glyph"] + en_ar["glyph"] if not any(x in g for x in MIRROR_ARROW_EXEMPT)]
            checks["no_arrow_glyph_text"] = _ck(not raw, f"raw arrow characters outside the exempt key: {raw[:5]}")
            checks["ltr_values_isolated"] = _ck(fa_iso["seen"] > 0 and not fa_iso["bad"] and not en_iso["bad"],
                                               f"fa {fa_iso['seen']} values, not isolated: {fa_iso['bad'][:6]}; en: {en_iso['bad'][:6]}")
            checks["health"] = health_check(fa_rep)[0]
            out.append(result(tid, checks))
        except Exception as e:
            out.append({"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]})
    return out


# ----------------------------------------------------------------------------------------------- group: production (task 21)
def _offline_build(tmp):
    """The one-file offline preview, built into tmp (never the repo's copy)."""
    out = Path(tmp) / "offline.html"
    r = subprocess.run([sys.executable, "tools/ops/assemble_offline.py"], cwd=ROOT, capture_output=True, text=True,
                       env={**{k: v for k, v in os.environ.items() if k != "POSHTIBAN_BUILD_MODE"}, "POSHTIBAN_OUT": str(out)})
    if r.returncode:
        raise RuntimeError("offline build failed: " + r.stderr[-300:])
    return out


def prod_offline_en(ctx):
    """Review Focus 5: file://...?lang=en shows English with no request for a dictionary and a visible page."""
    tid = "PROD-OFFLINE-EN"
    c = None
    try:
        with tempfile.TemporaryDirectory() as d:
            out = _offline_build(d)
            c = ctx.browser.new_context(viewport={"width": 1280, "height": 800}, locale="en-US", timezone_id="Asia/Tehran", reduced_motion="reduce")
            page = c.new_page(); reqs, errs = [], []
            page.on("request", lambda r: reqs.append(r.url))
            page.on("pageerror", lambda e: errs.append(str(e)))
            page.on("console", lambda m: errs.append(f"{m.type}: {m.text}") if m.type in ("error", "warning") else None)
            page.add_init_script("try{localStorage.setItem('poshtiban_consent', JSON.stringify({v:'%s', region:'other', prefs:false, at:'2026-11-07T00:00:00Z'}));}catch(_){}" % consent_version())
            page.goto(out.as_uri() + "?lang=en", wait_until="load"); settle(page)
            _settled_en(page, 4000)
            st = page.evaluate("""() => ({lang: document.documentElement.lang, dir: document.documentElement.dir, pending: document.documentElement.classList.contains('i18n-pending'),
              shown: window.PoshtibanI18n && PoshtibanI18n.shown(), title: document.title, og: document.querySelector('meta[property="og:locale"]').content,
              h1: (document.querySelector('h1') || {}).innerText || '', vis: getComputedStyle(document.body).visibility + '/' + getComputedStyle(document.body).display,
              h: document.body.getBoundingClientRect().height})""")
            net = [u for u in reqs if not u.startswith(("file:", "data:", "blob:"))]
            checks = {"english": _ck(st["shown"] == "en" and st["lang"] == "en" and st["dir"] == "ltr" and not st["pending"] and st["title"] == _en_title(), str(st)),
                      "page_visible": _ck(st["h"] > 500 and st["vis"] == "visible/block" and bool(st["h1"].strip()), f"{st['vis']} height {st['h']} h1 {st['h1'][:40]!r}"),
                      "og_locale_static": _ck(st["og"] == "en_US" or st["og"] == "fa_IR", st["og"]),
                      "no_network_requests": _ck(not net, f"{len(net)} request(s) other than file/data: {net[:3]}"),
                      "no_dictionary_request": _ck(not [u for u in reqs if re.search(r"/en(\.[0-9a-f]+)?\.js", u)], str([u for u in reqs if "en." in u][:3])),
                      "no_errors_or_warnings": _ck(not errs, str(errs[:3]))}
            return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def prod_noscript(ctx):
    """12 (JavaScript off): the notice is visible with the tel: link and the Persian and English drafts."""
    tid = "PROD-NOSCRIPT"
    c = None
    try:
        c = ctx.browser.new_context(viewport={"width": 375, "height": 800}, java_script_enabled=False, locale="fa-IR")
        c.route(lambda u: not u.startswith(ctx.site.origin) and not u.startswith("data:"), lambda r: r.abort())
        page = c.new_page(); page.goto(ctx.site.url(), wait_until="load")
        box = page.locator("#noscriptNotice")
        tel = box.locator("a[href='tel:+982188972211']")
        fa, en = box.locator("p[lang=fa]"), box.locator("p[lang=en]")
        bb = box.bounding_box() or {}
        checks = {"visible": _ck(box.is_visible() and bb.get("y", 9e9) < 400 and bb.get("width", 0) >= 300, str(bb)),
                  "tel_links": _ck(tel.count() == 2 and all(tel.nth(i).is_visible() for i in range(2)), f"{tel.count()} tel: link(s)"),
                  "persian_draft": _ck(fa.is_visible() and "جاوااسکریپت" in fa.inner_text() and fa.get_attribute("dir") == "rtl", fa.inner_text()[:50]),
                  "english_draft": _ck(en.is_visible() and "JavaScript is turned off" in en.inner_text() and en.get_attribute("dir") == "ltr", en.inner_text()[:50]),
                  "persian_content_present": _ck(page.locator("h1").first.inner_text().strip() != "", "the static Persian page is there")}
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def prod_error_pages(ctx):
    """12 / SEO-03 (L-01): the 404 and 50x pages carry both languages and are answered with their status codes (classification (e)).
    Caddy chooses the page (deploy/Caddyfile handle_errors, checked below); the test server answers the same files with those codes."""
    out = []
    caddy = (ROOT / "deploy/Caddyfile").read_text(encoding="utf-8")
    for tid, path, status, phrase, name, fa, en in (("PROD-ERROR-404", "/__w2_404", 404, "Not Found", "404.html", "این صفحه پیدا نشد", "This page was not found"),
                                            ("PROD-ERROR-50x", "/__w2_503", 503, "Service Unavailable", "50x.html", "سایت الان در دسترس نیست", "The site is not available right now")):
        c = None
        try:
            f = ctx.site.root / name
            body = (f if f.exists() else ROOT / "assets/pages" / name).read_bytes()
            ctx.site.inject[path] = (status, body, "text/html; charset=utf-8", tid)
            Health.expect(tid, "http", f"{status} {ctx.site.origin}{path}", "", f"{tid}: the {name} page's own status code (classification (e))")
            Health.expect(tid, "console_error", f"Failed to load resource: the server responded with a status of {status} ({phrase})", path.lstrip("/"),
                          f"{tid}: the browser's own log line for the {name} page's status code (classification (e))")
            c, page, health = ctx.page(375, 800, test_id=tid)
            resp = page.goto(ctx.site.origin + path, wait_until="load")
            rep = health.finish(required=())
            hc = health_check(rep)[0]
            checks = {"status_code": _ck(resp.status == status and resp.headers.get("x-w2-inject") == tid, f"{resp.status}"),
                      "persian_line": _ck(page.get_by_text(fa).first.is_visible() and page.locator("html").get_attribute("lang") == "fa", fa),
                      "english_line": _ck(page.locator("div.en[lang=en]").get_by_text(en).first.is_visible(), en),
                      "english_links_keep_language": _ck(page.locator("div.en a[href^='/en/'], div.en a[href^='tel:']").count() >= 2, "links in the English block"),
                      "no_script": _ck(page.locator("script").count() == 0, "no script element"),
                      "caddy_maps_status_to_page": _ck(f"rewrite * /{name}" in caddy, f"deploy/Caddyfile rewrites to /{name}"),
                      "health": hc}
            out.append(result(tid, checks))
        except Exception as e:
            out.append({"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]})
        finally:
            ctx.site.inject.pop(path, None)
            if c: c.close()
    return out


def prod_fixture_not_shipped(ctx):
    tid = "PROD-FIXTURE-NOT-SHIPPED"
    try:
        marks = ("w2.fixture", "FIXTURE TITLE", "focus_ring_fixtures", "i18n_en_fixture", "tools/fixtures")
        with tempfile.TemporaryDirectory() as d:
            off = _offline_build(d).read_text(encoding="utf-8")
        files = [f for f in ctx.site.root.rglob("*") if f.is_file()] if ctx.target == "prod" else []
        shipped = [str(f.relative_to(ctx.site.root)) for f in files if f.name in ("i18n_en_fixture.js", "focus_ring_fixtures.html")]
        hit = [str(f.relative_to(ctx.site.root)) for f in files if f.suffix in (".html", ".js", ".json") and any(m in f.read_text(encoding="utf-8", errors="ignore") for m in marks)]
        return result(tid, {"dist_has_no_fixture_file": _ck(not shipped and (ctx.target != "prod" or bool(files)), f"{len(files)} dist files; fixtures: {shipped or 'none'}" if ctx.target == "prod" else "dev target: dist not checked (the build test does)"),
                            "dist_text_has_no_fixture": _ck(not hit, str(hit or "none")),
                            "offline_file_has_no_fixture": _ck(not any(m in off for m in marks), "offline single file scanned")})
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}


def prod_english_hashed(ctx):
    """PROD-EN: --target prod only. An old ?lang=en link leads to /en/, which loads the hashed dictionary named by the config block, once, from the same origin."""
    tid = "PROD-EN"
    if ctx.target != "prod":
        return {"id": tid, "status": "n/a", "outcome": "not applicable", "failed_checks": [], "detail": "production target only (--target prod)"}
    def fn(page):
        cfg = page.evaluate("JSON.parse(document.getElementById('poshtiban-config').textContent)")
        want = ctx.site.origin + cfg["i18n"]["en"]
        got = [u for u in page_reqs if EN_DICT_RE.match(urllib.parse.urlsplit(u).path)]
        return {"config_names_hashed_file": _ck(bool(re.fullmatch(r"/assets/js/en\.[0-9a-f]{10}\.js", cfg["i18n"]["en"])), cfg["i18n"]["en"]),
                "dictionary_requested_once_from_config": _ck(got == [want], f"{got} vs {want}"),
                "english_title": _ck(page.title() == _en_title(), page.title()),
                "no_dev_path_request": _ck(not [u for u in page_reqs if u.endswith("/assets/i18n/en.js")], "no request for assets/i18n/en.js")}
    page_reqs = []
    c = None
    try:
        c, page, health = ctx.page(1280, 900, lang="en", test_id=tid)
        page.on("request", lambda r: page_reqs.append(r.url))
        page.goto(ctx.site.origin + "/?lang=en", wait_until="commit"); page.wait_for_url("**/en/"); settle(page); _settled_en(page)   # an old link leads to the English page
        checks = fn(page); checks["health"] = health_check(health.finish())[0]
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def run_production(ctx):
    out = [prod_english_hashed(ctx), prod_offline_en(ctx), prod_noscript(ctx), *prod_error_pages(ctx), prod_fixture_not_shipped(ctx)]
    unexpected = [r for r in REDIRECTS_SEEN if not r["listed"]]
    out.append(result("PROD-REDIRECTS", {"every_redirect_listed": _ck(not unexpected, f"{len(REDIRECTS_SEEN)} redirect(s) seen in this run so far; unexpected: {unexpected[:3] or 'none'}")},
                      redirects_seen=list(REDIRECTS_SEEN)))
    return out


# ----------------------------------------------------------------------------------------------- task 23: digit shapes and header sign-in fit
DIGITS_JS = r"""async (sels) => {
  await document.fonts.ready;
  const out = {};
  // The page font turns Latin digits into Persian shapes with ss01. Inside each element (so it inherits that element's features) a span of
  // Latin digits is measured against one of Persian digits: the same width means the same shapes, a different width means Latin shapes.
  for (const [k, sel] of Object.entries(sels)) {
    const el = document.querySelector(sel); if (!el) { out[k] = null; continue; }
    const w = t => { const s = document.createElement('span'); s.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;direction:ltr'; s.textContent = t; el.appendChild(s);
      const r = s.getBoundingClientRect().width; s.remove(); return r; };
    const lat = w('0123456789'), per = w('\u06F0\u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7\u06F8\u06F9');
    out[k] = {latin: Math.abs(lat - per) > 1, lat, per, features: getComputedStyle(el).fontFeatureSettings};
  }
  return out;
}"""
SIGNIN_JS = r"""() => {
  const b = document.getElementById('loginBtn'); if (!b) return null;
  const r = b.getBoundingClientRect(); if (!r.width) return {shown: false};
  const l = b.querySelector('.pp-hdr-label') || b, s = getComputedStyle(l);
  // 901-1100 px: every header link is icon-only by design (R-01), so the name is the aria-label and nothing can be cut
  if (s.display === 'none') return {shown: true, text: b.getAttribute('aria-label'), sw: 0, cw: 0, ellipsis: false, textInside: !!b.getAttribute('aria-label'), iconOnly: true};
  const rg = document.createRange(); rg.selectNodeContents(l); const t = rg.getBoundingClientRect();
  return {shown: true, text: l.textContent.trim(), sw: l.scrollWidth, cw: l.clientWidth, ellipsis: s.textOverflow === 'ellipsis' && l.scrollWidth > l.clientWidth,
          textInside: t.left >= r.left - 1 && t.right <= r.right + 1, btnRight: r.right, vw: document.documentElement.clientWidth};
}"""


def run_t23(ctx):
    out = []
    for lang in ("fa", "en"):
        tid = f"T23-digits-{lang}"
        c, page, health = ctx.page(1440, 900, lang, "light", test_id=tid)
        try:
            ctx.load(page, lang)
            page.evaluate("n => setPresenceOnline(n)", 3); settle(page)
            d = page.evaluate(DIGITS_JS, {"presence_pill": "#liveWorkStatusBadge", "office_hours": "#officePanel-office strong", "phone": ".pp-office-actions a[href^=tel] span[dir]"})
            want = lang == "en"
            checks = {k: _ck(v is not None and v["latin"] == want, f"{k}: Latin shapes {v and v['latin']}, want {want}; {v}") for k, v in d.items()}
            out.append(result(tid, checks))
        except Exception as e:
            out.append({"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:300]})
        finally:
            c.close()
    for lang in ("fa", "en"):
        for w in (1440, 1280, 1024, 375):
            tid = f"T23-signin-{lang}-{w}"
            c, page, health = ctx.page(w, 800, lang, "light", test_id=tid)
            try:
                ctx.load(page, lang)
                if w < 1024:
                    page.click("#mobileMenuBtn"); page.wait_for_timeout(200)
                    m = page.evaluate("() => { const a = document.getElementById('drawerLoginCustomer'); if (!a) return null; const r = a.getBoundingClientRect();"
                                      " const l = a.querySelector('span'); return r.width ? {shown: true, text: l.textContent.trim(), sw: l.scrollWidth, cw: l.clientWidth, ellipsis: false, textInside: true} : {shown: false}; }")
                else:
                    m = page.evaluate(SIGNIN_JS)
                if not m or not m.get("shown"):
                    out.append(result(tid, {"sign_in_shown": _ck(ctx.target == "dev", f"sign-in not shown ({m}); only acceptable on the dev target, where the portal is off")}))
                    continue
                out.append(result(tid, {"not_truncated": _ck(m["sw"] <= m["cw"] + 1 and not m["ellipsis"] and m["textInside"], f"{m}")}))
            except Exception as e:
                out.append({"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:300]})
            finally:
                c.close()
    return out


# ----------------------------------------------------------------------------------------------- group: v3shell
# V3 phase 1 (visual refresh): the fixed glass header. Later tasks of the phase add hero and footer checks to this same group.
def v3_page(ctx, theme="light", lang="fa", width=1440, height=900, touch=False, consent_dismissed=True):
    """A loaded page under the spec 19 conditions. Returns (browser context, page); the caller closes the context."""
    c, page, _health = ctx.page(width, height, lang, theme, test_id="v3shell", touch=touch, consent_dismissed=consent_dismissed)
    ctx.load(page, lang)
    prev, same = -1, 0    # phase 3: the page grows by 24 px about 300 ms after load (tabs); checks that measure first and photograph later need the final layout
    for _ in range(30):
        h = page.evaluate("document.documentElement.scrollHeight")
        same = same + 1 if h == prev else 0
        if same >= 3:
            break
        prev = h; page.wait_for_timeout(100)
    return c, page


V3_ALPHA_JS = r"""(sel) => { const m = getComputedStyle(document.querySelector(sel)).backgroundColor.match(/[\d.]+/g).map(Number);
  return m.length > 3 ? m[3] : 1; }"""
V3_SCROLL = "(y) => { window.scrollTo({top: y, behavior: 'instant'}); }"


def v3_settle(page, limit=40):
    """Wait until a smooth scroll has stopped: a fixed sleep is too short on a slow machine."""
    prev = -1
    for _ in range(limit):
        y = page.evaluate("scrollY")
        if y == prev:
            return
        prev = y; page.wait_for_timeout(100)
V3_TEXT_JS = r"""() => { const h = document.getElementById('mainHeader'), out = [];
  const w = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) {
    if (!n.nodeValue.trim()) continue;
    const e = n.parentElement, cs = getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden' || e.closest('[hidden]') || e.closest('.hidden')) continue;
    const r = document.createRange(); r.selectNodeContents(n); const b = r.getBoundingClientRect();
    if (b.width < 2 || b.height < 2) continue;
    const c = cs.color.match(/[\d.]+/g).map(Number);
    out.push({x: b.left, y: b.top, w: b.width, h: b.height, c: c.slice(0, 3), t: n.nodeValue.trim().slice(0, 20)}); }
  return out; }"""


def _lum(rgb):
    f = lambda v: v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = (f(x / 255) for x in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def v3_header_contrast(page):
    """Lowest contrast of any header text against the pixels painted behind it right now: the text is made transparent, the header
    is photographed, and every pixel of each text box is compared with the text colour (the worst pixel counts, not the mean)."""
    import numpy as np
    items = page.evaluate(V3_TEXT_JS)
    page.add_style_tag(content="#mainHeader *{color:transparent!important;text-shadow:none!important;transition:none!important}#mainHeader svg{opacity:0!important}")
    page.wait_for_timeout(60)
    hb = page.evaluate("() => { const r = document.getElementById('mainHeader').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }")
    png = page.screenshot(clip={"x": hb[0], "y": hb[1], "width": hb[2], "height": hb[3]})
    page.evaluate("() => { const s = [...document.querySelectorAll('style')].pop(); if (s) s.remove(); }")
    im = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"), dtype=float) / 255
    lin = np.where(im <= 0.03928, im / 12.92, ((im + 0.055) / 1.055) ** 2.4)
    L = lin @ np.array([0.2126, 0.7152, 0.0722])
    worst, who = 99.0, ""
    for it in items:
        x0, y0 = max(0, int(it["x"] - hb[0]) + 1), max(0, int(it["y"] - hb[1]) + 1)
        x1, y1 = min(L.shape[1], int(it["x"] - hb[0] + it["w"]) - 1), min(L.shape[0], int(it["y"] - hb[1] + it["h"]) - 1)
        if x1 <= x0 or y1 <= y0:
            continue
        lt = _lum(it["c"]); box = L[y0:y1, x0:x1]
        cr = np.minimum((box + .05) / (lt + .05), (lt + .05) / (box + .05)) if False else np.maximum(box + .05, lt + .05) / np.minimum(box + .05, lt + .05)
        m = float(cr.min())
        if m < worst:
            worst, who = m, it["t"]
    return worst, who


def v3_check_fixed(ctx):
    out = []
    for w, h in ((390, 800), (1440, 900)):
        c, page = v3_page(ctx, "light", "fa", w, h)
        try:
            page.evaluate(V3_SCROLL, 1200); page.wait_for_timeout(200)
            r = page.evaluate("() => { const e = document.getElementById('mainHeader'), b = e.getBoundingClientRect(); return [b.top, b.height, getComputedStyle(e).position, scrollY]; }")
            out.append((r[0] == 0 and r[1] > 0 and r[3] > 500 and r[2] == 'fixed', f"{w}x{h}: top {r[0]}, height {r[1]}, position {r[2]}, scrollY {r[3]}"))
        finally:
            c.close()
    return result("V3-HDR-FIXED", {"fixed_at_top_0": ("pass" if all(o for o, _ in out) else "fail", "; ".join(d for _, d in out))})


def v3_check_states(ctx):
    checks = {}
    for theme in ("light", "dark"):
        c, page = v3_page(ctx, theme)
        try:
            page.mouse.move(700, 600)    # the pointer starts at 0,0, which is on the header, and would make it solid
            d0 = page.evaluate("document.getElementById('mainHeader').dataset.hdr")
            page.evaluate(V3_SCROLL, 400); page.wait_for_timeout(300)
            d1 = page.evaluate("document.getElementById('mainHeader').dataset.hdr")
            a = page.evaluate(V3_ALPHA_JS, "#mainHeader")
            bf = page.evaluate("getComputedStyle(document.getElementById('mainHeader')).backdropFilter")
            page.mouse.move(700, 30)
            # owner bug 2026-11-18: on hover the blur vanished at once while the background was still fading in,
            # so the page showed sharp through the bar; while the bar is not yet solid it must stay blurred
            mid = page.evaluate("(() => { const s = getComputedStyle(document.getElementById('mainHeader')); return [s.backgroundColor, s.backdropFilter]; })()")
            mid_ok = not (("rgba" in mid[0] and float(mid[0].rsplit(",", 1)[1].strip(" )")) < 1) and mid[1] in ("none", ""))
            page.hover("#mainHeader .pp-logo"); page.wait_for_timeout(400)
            ah = page.evaluate(V3_ALPHA_JS, "#mainHeader")
            page.mouse.move(700, 600); page.wait_for_timeout(400)
            page.focus("#mainHeader .pp-nav a"); page.wait_for_timeout(400)
            af = page.evaluate(V3_ALPHA_JS, "#mainHeader")
            ok = d0 == "top" and d1 == "glass" and a < 1 and bf not in ("none", "") and ah == 1 and af == 1
            checks[f"states_{theme}"] = ("pass" if ok else "fail", f"data-hdr {d0!r} at 0 / {d1!r} at 400; glass alpha {a}, backdrop-filter {bf!r}; hover alpha {ah}; focus alpha {af}")
            checks[f"hover_keeps_blur_{theme}"] = ("pass" if mid_ok else "fail", f"first frame of hover: background {mid[0]}, backdrop-filter {mid[1]!r}")
        finally:
            c.close()
    return result("V3-HDR-STATES", checks)


def v3_check_contrast(ctx):
    checks = {}
    for theme in ("light", "dark"):
        for w, h, touch in ((390, 800, False), (1440, 900, False), (390, 800, True)):
            c, page = v3_page(ctx, theme, "fa", w, h, touch=touch)
            try:
                if touch:
                    hover_none = page.evaluate("matchMedia('(hover: none)').matches")
                    if not hover_none:
                        checks[f"touch_emulation_{theme}"] = ("fail", "(hover: none) is false in the touch context")
                page.mouse.move(w // 2, h - 4)    # the pointer starts at 0,0, on the header, and would make it solid
                total = page.evaluate("document.documentElement.scrollHeight")
                worst, at, who = 99.0, 0, ""
                for y in list(range(0, max(total - h, 0) + 1, 100)) + [max(total - h, 0)]:
                    page.evaluate(V3_SCROLL, y); page.wait_for_timeout(250)
                    m, t = v3_header_contrast(page)
                    if m < worst:
                        worst, at, who = m, y, t
                ok = worst >= 4.5
                checks[f"contrast_{theme}_{w}{'_touch' if touch else ''}"] = ("pass" if ok else "fail", f"min contrast {worst:.2f} at scrollY {at} (text {who!r}), page height {total}")
            finally:
                c.close()
    return result("V3-HDR-CONTRAST", checks)


def v3_check_menu(ctx):
    c, page = v3_page(ctx, "light", "fa", 390, 800)
    try:
        page.evaluate(V3_SCROLL, 1500); page.wait_for_timeout(250)
        page.click("#mobileMenuBtn"); page.wait_for_timeout(400)
        r = page.evaluate("() => { const b = document.getElementById('mobileDrawer').getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom, innerWidth, innerHeight]; }")
        a = page.evaluate(V3_ALPHA_JS, "#mainHeader"); am = page.evaluate(V3_ALPHA_JS, "#mobileDrawer")
        ok = r[0] >= 0 and r[1] >= 0 and r[2] <= r[4] and r[3] <= r[5] and a == 1 and am == 1 and page.evaluate("document.getElementById('mainHeader').dataset.hdr") == "glass"
        checks = {"menu_inside_and_solid": ("pass" if ok else "fail", f"drawer box {[round(v) for v in r]}; header alpha {a}; drawer alpha {am}")}
    finally:
        c.close()
    # a first visit still shows the consent banner: the open menu must sit above it, every item reachable
    for w, h in ((390, 844), (320, 568)):
        c, page = v3_page(ctx, "light", "fa", w, h, consent_dismissed=False)
        try:
            page.click("#mobileMenuBtn"); page.wait_for_timeout(400)
            hit = page.evaluate("""() => { const out = [], banner = document.getElementById('consentBanner');
              const shown = !!banner && banner.getClientRects().length > 0;
              for (const e of document.querySelectorAll('#mobileDrawer a, #mobileDrawer button')) {
                if (!e.getClientRects().length) continue;
                e.scrollIntoView({block: 'nearest'}); const r = e.getBoundingClientRect();
                const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                if (!t || !e.contains(t)) out.push((e.id || e.textContent.trim().slice(0, 16)) + ' under ' + (t ? (t.id || t.className || t.tagName) : 'nothing')); }
              return [shown, out]; }""")
            checks[f"menu_above_consent_{w}"] = ("pass" if hit[0] and not hit[1] else "fail", f"banner shown {hit[0]}; covered items {hit[1]}")
        finally:
            c.close()
    return result("V3-HDR-MENU", checks)


def v3_check_notice_gap(ctx):
    """The language-failure notice sits under the fixed header and clears it; the hero below must not clear the header a second time."""
    checks = {}
    for w in (1440, 390):
        c, page = v3_page(ctx, "light", "fa", w, 900)
        try:
            gap = "() => document.getElementById('heroTitle').getBoundingClientRect().top"
            plain = page.evaluate(gap) - page.evaluate("document.getElementById('mainHeader').getBoundingClientRect().bottom")
            # the same element i18n.js inserts when en.js cannot load (assets/js/site/i18n.js showNotice)
            page.evaluate("() => { const n = document.createElement('div'); n.id = 'i18nNotice'; n.className = 'pp-i18n-notice'; n.setAttribute('role', 'status'); n.innerHTML = '<p>x</p>'; const h = document.getElementById('mainHeader'); h.parentNode.insertBefore(n, h.nextSibling); }")
            page.wait_for_timeout(100)
            withn = page.evaluate(gap) - page.evaluate("document.getElementById('i18nNotice').getBoundingClientRect().bottom")
            under = page.evaluate("document.getElementById('i18nNotice').getBoundingClientRect().top >= document.getElementById('mainHeader').getBoundingClientRect().bottom - 0.5")
            checks[f"gap_{w}"] = ("pass" if under and abs(withn - plain) <= 2 else "fail", f"hero content {plain:.0f} px below the header without the notice, {withn:.0f} px below the notice with it; notice under header {under}")
        finally:
            c.close()
    return result("V3-HDR-NOTICE", checks)


def v3_check_anchor(ctx):
    checks = {}
    c, page = v3_page(ctx, "light", "fa", 1440, 900)
    try:
        hrefs = page.evaluate("() => [...document.querySelectorAll('#mainHeader .pp-nav a')].map(a => a.getAttribute('href'))")
        for i, href in enumerate(hrefs):
            page.evaluate(V3_SCROLL, 0); page.wait_for_timeout(100)
            page.click(f"#mainHeader .pp-nav a >> nth={i}")
            prev = -1
            for _ in range(40):
                y = page.evaluate("scrollY")
                if y == prev: break
                prev = y; page.wait_for_timeout(100)
            r = page.evaluate("(h) => [document.querySelector(h).getBoundingClientRect().top, document.getElementById('mainHeader').getBoundingClientRect().bottom]", href)
            checks[f"anchor_{i}_{href}"] = ("pass" if r[0] >= r[1] - 0.5 else "fail", f"target top {r[0]:.0f}, header bottom {r[1]:.0f}")
        # keyboard focus must not land under the header either
        page.evaluate(V3_SCROLL, 0); page.wait_for_timeout(100)
        for _ in range(60):
            page.keyboard.press("Tab")
        r = page.evaluate("() => { const e = document.activeElement.getBoundingClientRect(); return [e.top, document.getElementById('mainHeader').getBoundingClientRect().bottom, scrollY]; }")
        checks["focus_below_header"] = ("pass" if r[2] < 5 or r[0] >= r[1] else "fail", f"focused control top {r[0]:.0f}, header bottom {r[1]:.0f}, scrollY {r[2]:.0f}")
    finally:
        c.close()
    return result("V3-HDR-ANCHOR", checks)


def v3_check_noblur(ctx):
    c, page = v3_page(ctx, "light", "fa", 1440, 900)
    try:
        page.evaluate(V3_SCROLL, 400); page.wait_for_timeout(300)
        page.mouse.move(700, 600)
        page.evaluate("document.documentElement.classList.add('no-blur')"); page.wait_for_timeout(300)
        a = page.evaluate(V3_ALPHA_JS, "#mainHeader")
        bf = page.evaluate("getComputedStyle(document.getElementById('mainHeader')).backdropFilter")
        st = page.evaluate("document.getElementById('mainHeader').dataset.hdr")
        return result("V3-HDR-NOBLUR", {"solid_without_blur": ("pass" if st == "glass" and a == 1 and bf in ("none", "") else "fail", f"data-hdr {st!r}, alpha {a}, backdrop-filter {bf!r}")})
    finally:
        c.close()


def v3_check_plans(ctx):
    checks = {}
    c, page = v3_page(ctx, "light", "fa", 1440, 900)
    try:
        r = page.evaluate("""() => { const a = [...document.querySelectorAll('#mainHeader .pp-nav a')], i = a.findIndex(e => e.dataset.i18n === 'nav.plans');
          const repair = a.findIndex(e => e.dataset.i18n === 'nav.slow'), e = a[i];
          return {i, repair, text: e && e.textContent.trim(), href: e && e.getAttribute('href')}; }""")
        ok = r["i"] > r["repair"] >= 0 and r["text"] == "قیمت‌ها" and r["href"] == "#plans"
        checks["nav_link"] = ("pass" if ok else "fail", f"{r}")
        m = page.evaluate("() => [...document.querySelectorAll('#mobileDrawer a')].map(a => a.getAttribute('href') + ':' + (a.querySelector('[data-i18n]')||{}).dataset?.i18n)")
        checks["menu_link"] = ("pass" if "#plans:menu.plans" in m else "fail", f"drawer links {m}")
        bad = []
        for w in (901, 1024, 1100, 1280, 1440):
            page.set_viewport_size({"width": w, "height": 900}); page.wait_for_timeout(200)
            q = page.evaluate("""() => { const a = document.querySelector('#mainHeader .pp-nav a[href="#plans"]'), b = document.querySelector('#mainHeader .pp-hdr-bar'), r = a.getBoundingClientRect();
              const kids = [...b.children].filter(e => e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none');
              return {shown: r.width > 0 && getComputedStyle(a).display !== 'none', overflow: b.scrollWidth - b.clientWidth, clipped: kids.filter(e => { const x = e.getBoundingClientRect(); return x.left < -1 || x.right > innerWidth + 1; }).length, doc: document.documentElement.scrollWidth - innerWidth}; }""")
            if not q["shown"] or q["overflow"] > 1 or q["clipped"] or q["doc"] > 0:
                bad.append((w, q))
        checks["visible_no_overflow_fa_901_to_1440"] = ("pass" if not bad else "fail", f"bad widths {bad}")
    finally:
        c.close()
    # English labels are longer: the bar must fit there too (it overflowed by 59 px at 901 before the short button label)
    c, page = v3_page(ctx, "light", "en", 901, 900)
    try:
        bad = []
        for w in (901, 930, 960, 961, 1000, 1101, 1181, 1280):
            page.set_viewport_size({"width": w, "height": 900}); page.wait_for_timeout(200)
            q = page.evaluate("""() => { const b = document.querySelector('#mainHeader .pp-hdr-bar'), cta = document.getElementById('remoteRequestHeaderCta');
              return {overflow: b.scrollWidth - b.clientWidth, doc: document.documentElement.scrollWidth - innerWidth, cta: cta.textContent.trim(), name: cta.getAttribute('aria-label'), h: Math.round(cta.getBoundingClientRect().height)}; }""")
            if q["overflow"] > 1 or q["doc"] > 0 or q["name"] != "Request remote support" or q["h"] < 44:
                bad.append((w, q))
        checks["no_overflow_en_901_to_1280"] = ("pass" if not bad else "fail", f"bad widths {bad}")
    finally:
        c.close()
    return result("V3-HDR-PLANS", checks)


def v3_check_nav(ctx):
    checks = {}
    c, page = v3_page(ctx, "light", "fa", 1440, 900)
    try:
        page.mouse.move(700, 600)
        r = page.evaluate("""() => [...document.querySelectorAll('#mainHeader .pp-nav a')].map(a => [parseFloat(getComputedStyle(a).borderTopLeftRadius), a.getAttribute('href'), a.getAttribute('aria-current'), Math.round(a.getBoundingClientRect().height)])""")
        checks["pill_radius"] = ("pass" if r and all(x[0] >= 20 for x in r) and all(x[3] >= 44 for x in r) else "fail", f"{r}")
        cur = [i for i, x in enumerate(r) if x[2] == "true"]
        checks["active_at_top"] = ("pass" if cur == [] else "fail", f"aria-current on links {cur} (the hero is not a nav item: none expected)")
        page.evaluate("() => { const o = document.getElementById('office'); window.scrollTo({top: o.getBoundingClientRect().top + scrollY - 80, behavior: 'instant'}); }"); page.wait_for_timeout(400)
        r = page.evaluate("""() => [...document.querySelectorAll('#mainHeader .pp-nav a')].map(a => [a.getAttribute('href'), a.getAttribute('aria-current')])""")
        cur = [i for i, x in enumerate(r) if x[1] == "true"]
        last_office = max(i for i, x in enumerate(r) if x[0] == "#office")
        checks["active_at_office"] = ("pass" if cur == [last_office] else "fail", f"aria-current on {cur}, last #office link («دفتر ما») is {last_office}: {r}")
    finally:
        c.close()
    return result("V3-HDR-NAV", checks)


def v3_check_group(ctx):
    checks = {}
    c, page = v3_page(ctx, "light", "fa", 1440, 900)
    try:
        page.mouse.move(700, 600)
        r = page.evaluate("""() => { const g = document.querySelector('#mainHeader .pp-hdr-group');
          const tr = g && g.querySelector('[data-onclick="openTrackingModal()"]'), lg = document.getElementById('langToggleBtn'), th = document.getElementById('themeToggleBtn');
          if (!g || !tr || !lg || !th) return {missing: [!!g, !!tr, !!lg, !!th]};
          const cs = getComputedStyle(g), box = e => { const b = e.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; };
          const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
          const badge = document.getElementById('liveWorkStatusBadge'), login = document.getElementById('loginWrap'), cta = document.getElementById('remoteRequestHeaderCta');
          return {sameParent: tr.parentElement === g && lg.parentElement === g && th.parentElement === g, border: parseFloat(cs.borderTopWidth) + (cs.boxShadow !== 'none' ? 1 : 0), borderStyle: cs.borderTopStyle,
                  radius: parseFloat(cs.borderTopLeftRadius), boxes: [box(tr), box(lg), box(th)], order: before(tr, lg) && before(lg, th), around: before(badge, g) && before(g, login) && before(login, cta),
                  label: tr.getAttribute('aria-label')}; }""")
        ok = not r.get("missing") and r["sameParent"] and r["border"] == 0 and all(   # header phase 1 (owner 2026-11-28): the group has no box
                 w >= 44 and h >= 44 for w, h in r["boxes"]) and r["order"] and r["around"] and r["label"]
        checks["structure"] = ("pass" if ok else "fail", f"{r}")
        page.click("#mainHeader .pp-hdr-group [data-onclick='openTrackingModal()']"); page.wait_for_timeout(300)
        shown = page.evaluate("!document.getElementById('trackingModal').classList.contains('hidden')")
        checks["track_opens_modal"] = ("pass" if shown else "fail", f"trackingModal shown {shown}")
        page.evaluate("document.getElementById('trackingModal').classList.add('hidden'); document.getElementById('trackingModal').classList.remove('grid'); if (typeof layerClose === 'function') try { layerClose(document.getElementById('trackingModal')); } catch (e) {}")
    finally:
        c.close()
    c, page = v3_page(ctx, "light", "fa", 1440, 900)
    try:
        page.mouse.move(700, 600)
        a = page.evaluate("document.getElementById('themeToggleBtn').getAttribute('aria-label')")
        page.click("#themeToggleBtn"); page.wait_for_timeout(300)
        b = page.evaluate("document.getElementById('themeToggleBtn').getAttribute('aria-label')")
        checks["theme_toggles"] = ("pass" if a != b else "fail", f"aria-label {a!r} -> {b!r}")
        page.wait_for_function("!document.getElementById('langToggleBtn').disabled", timeout=5000)
        page.click("#langToggleBtn"); page.wait_for_timeout(1200)
        lang = page.evaluate("document.documentElement.lang")
        checks["language_switches"] = ("pass" if lang == "en" else "fail", f"html lang {lang!r} after the click")
    finally:
        c.close()
    return result("V3-HDR-GROUP", checks)


def v3_check_height(ctx):
    checks = {}
    for w, h in ((390, 800), (1440, 900)):
        c, page = v3_page(ctx, "light", "fa", w, h)
        try:
            r = page.evaluate("() => [document.getElementById('mainHeader').getBoundingClientRect().height, parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hdr-h'))]")
            checks[f"height_{w}"] = ("pass" if abs(r[0] - r[1]) < 0.5 else "fail", f"header {r[0]} px, --hdr-h {r[1]} px")
        finally:
            c.close()
    return result("V3-HDR-HEIGHT", checks)


# V3 phase 1, task 2: the hero (two columns, glow, large laptop, floating chips).
V3_HERO_RECTS_JS = r"""() => { const U = ss => { const bs = ss.map(s => document.querySelector(s).getBoundingClientRect());   /* union: the copy column can be display:contents */
    return {l: Math.min(...bs.map(b => b.left)), r: Math.max(...bs.map(b => b.right)), t: Math.min(...bs.map(b => b.top)), b: Math.max(...bs.map(b => b.bottom))}; };
  const R = s => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect();
  return {l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height}; };
  const h1 = document.getElementById('heroTitle'), lh = parseFloat(getComputedStyle(h1).lineHeight);
  return {vw: document.documentElement.clientWidth, vh: innerHeight, dir: document.documentElement.dir, sx: scrollX, sy: scrollY, sw: document.documentElement.scrollWidth,
    title: R('#heroTitle'), lines: Math.round(h1.getBoundingClientRect().height / lh), ask: R('.pp-ask-box'), btn: R('#heroAskBtn'), lid: R('.pp-laptop-lid'),
    copy: U(['#overview .pp-eyebrow', '#heroTitle', '#heroLead', '.pp-ask-form', '#heroTrust', '.pp-hero-alt']), stage: R('.pp-stage'), scan: R('#heroScan')}; }"""
V3_HERO_CHIPS_JS = r"""() => { const chips = [...document.querySelectorAll('#overview .pp-chip')].map(b => { const r = b.getBoundingClientRect();
    return {l: r.left, r: r.right, t: r.top, b: r.bottom, tag: b.tagName, pressed: b.getAttribute('aria-pressed')}; });
  const texts = []; for (const e of document.querySelectorAll('#heroScreen .pp-scr:not([hidden])')) { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) { if (!n.nodeValue.trim()) continue; const g = document.createRange(); g.selectNodeContents(n); const b = g.getBoundingClientRect();
      if (b.width > 1) texts.push({l: b.left, r: b.right, t: b.top, b: b.bottom}); } }
  const bs = ['#overview .pp-eyebrow', '#heroTitle', '#heroLead', '.pp-ask-form', '#heroTrust', '.pp-hero-alt'].map(s => document.querySelector(s).getBoundingClientRect()), vw = document.documentElement.clientWidth;
  return {chips, texts, copy: {l: Math.min(...bs.map(b => b.left)), r: Math.max(...bs.map(b => b.right)), t: Math.min(...bs.map(b => b.top)), b: Math.max(...bs.map(b => b.bottom))}, vw}; }"""
V3_HERO_TEXT_JS = r"""() => { const h = document.getElementById('overview'), out = [], w = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) { if (!n.nodeValue.trim()) continue; const e = n.parentElement, cs = getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden' || e.closest('[hidden]') || e.closest('.sr-only')) continue;
    const r = document.createRange(); r.selectNodeContents(n); const b = r.getBoundingClientRect(); if (b.width < 2 || b.height < 2) continue;
    const c = cs.color.match(/[\d.]+/g).map(Number);
    out.push({x: b.left + scrollX, y: b.top + scrollY, w: b.width, h: b.height, c: c.slice(0, 3), t: n.nodeValue.trim().slice(0, 24), big: !!e.closest('.pp-hl') || parseFloat(cs.fontSize) >= 24}); }
  const r = h.getBoundingClientRect(); return {items: out, box: [r.left + scrollX, r.top + scrollY, r.width, r.height]}; }"""


def _hit(a, b):
    return a["l"] < b["r"] - 0.5 and b["l"] < a["r"] - 0.5 and a["t"] < b["b"] - 0.5 and b["t"] < a["b"] - 0.5


def v3_hero_contrast(page):
    """(lowest contrast of normal text, lowest of large text, median luminance of the hero background, worst text). Hero text is made transparent,
    the hero photographed, and every pixel of each text box compared with the text colour (worst pixel counts)."""
    import numpy as np
    d = page.evaluate(V3_HERO_TEXT_JS)
    page.add_style_tag(content="#overview *{color:transparent!important;text-shadow:none!important;-webkit-text-fill-color:transparent!important}")
    page.wait_for_timeout(60)
    x, y, w, h = d["box"]
    png = page.screenshot(full_page=True, clip={"x": x, "y": y, "width": w, "height": h})
    page.evaluate("() => { const s = [...document.querySelectorAll('style')].pop(); if (s) s.remove(); }")
    im = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"), dtype=float) / 255
    L = np.where(im <= 0.03928, im / 12.92, ((im + 0.055) / 1.055) ** 2.4) @ np.array([0.2126, 0.7152, 0.0722])
    worst = {False: (99.0, ""), True: (99.0, "")}
    for it in d["items"]:
        x0, y0 = max(0, int(it["x"] - x) + 1), max(0, int(it["y"] - y) + 1)
        x1, y1 = min(L.shape[1], int(it["x"] - x + it["w"]) - 1), min(L.shape[0], int(it["y"] - y + it["h"]) - 1)
        if x1 <= x0 or y1 <= y0:
            continue
        lt = _lum(it["c"]); box = L[y0:y1, x0:x1]
        m = float((np.maximum(box + .05, lt + .05) / np.minimum(box + .05, lt + .05)).min())
        if m < worst[it["big"]][0]:
            worst[it["big"]] = (m, it["t"])
    return worst[False], worst[True], float(np.median(L))


def v3_check_hero_fold(ctx):
    checks = {}
    for w, h in ((1440, 900), (1280, 720)):
        c, page = v3_page(ctx, "light", "fa", w, h)
        try:
            r = page.evaluate(V3_HERO_RECTS_JS)
            bad = [k for k in ("title", "ask", "btn", "lid") if r[k] is None or r[k]["b"] > r["vh"] or r[k]["t"] < 0]
            checks[f"fold_{w}"] = ("pass" if not bad and r["sy"] == 0 else "fail",
                                   f"scrollY {r['sy']}; viewport h {r['vh']}; bottoms " + ", ".join(f"{k} {round(r[k]['b'])}" for k in ("title", "ask", "btn", "lid") if r[k]) + f"; outside: {bad}")
        finally:
            c.close()
    return result("V3-HERO-FOLD", checks)


def v3_hero_cols(r, wide):
    if wide:
        ok = r["stage"]["r"] <= r["copy"]["l"] + 1 if r["dir"] == "rtl" else r["stage"]["l"] >= r["copy"]["r"] - 1
    else:     # phones: the copy column is display:contents (owner 2026-12-06 order), so the headline sits above the laptop
        ok = r["lid"]["t"] >= r["title"]["b"] - 1
    return ok and r["sw"] <= r["vw"], (f"dir {r['dir']}; copy x {round(r['copy']['l'])}-{round(r['copy']['r'])}, y {round(r['copy']['t'])}-{round(r['copy']['b'])}; "
                                       f"stage x {round(r['stage']['l'])}-{round(r['stage']['r'])}, y {round(r['stage']['t'])}; scrollWidth {r['sw']} vs {r['vw']}")


def v3_check_hero_cols(ctx, lang="fa", tid="V3-HERO-COLS"):
    checks = {}
    for w, h, wide in ((1440, 900, True), (390, 800, False)):
        c, page = v3_page(ctx, "light", lang, w, h)
        try:
            ok, d = v3_hero_cols(page.evaluate(V3_HERO_RECTS_JS), wide)
            checks[f"{'columns' if wide else 'stacked'}_{w}"] = ("pass" if ok else "fail", d)
        finally:
            c.close()
    return result(tid, checks)


def v3_check_hero_wrap(ctx, lang="fa", tid="V3-HERO-WRAP"):
    checks = {}
    for w, h, mx in ((1440, 900, 2), (1024, 800, 3), (900, 800, 3), (390, 800, 3)):
        c, page = v3_page(ctx, "light", lang, w, h)
        try:
            r = page.evaluate(V3_HERO_RECTS_JS)
            checks[f"lines_{w}"] = ("pass" if r["lines"] <= mx else "fail", f"headline {r['lines']} lines (max {mx}); laptop x {round(r['lid']['l'])}-{round(r['lid']['r'])} of {r['vw']}")
            if w == 900 or w == 1024:
                inside = r["lid"]["l"] >= 0 and r["lid"]["r"] <= r["vw"] and r["sw"] <= r["vw"]
                checks[f"laptop_inside_{w}"] = ("pass" if inside else "fail", f"laptop {round(r['lid']['l'])}-{round(r['lid']['r'])}, scrollWidth {r['sw']} of {r['vw']}")
        finally:
            c.close()
    return result(tid, checks)


V3_HERO_STATE_JS = r"""(pid) => { const R = e => { if (!e) return null; const b = e.getBoundingClientRect(); return {l: b.left, r: b.right, t: b.top, b: b.bottom}; };   // the OS tag was removed (owner, phase 8): tag is null
  const chips = [...document.querySelectorAll('#overview .pp-chip')].map(e => ({...R(e), id: e.dataset.problem, tag: e.tagName, pressed: e.getAttribute('aria-pressed'), text: e.textContent.trim()}));
  const vis = [];   // what is visible on the screen of this problem: text nodes, and drawings (svg) where there is no text
  for (const e of document.querySelectorAll('#heroScreen .pp-scr:not([hidden])')) {
    const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) { if (!n.nodeValue.trim()) continue; const g = document.createRange(); g.selectNodeContents(n); const b = g.getBoundingClientRect(); if (b.width > 1) vis.push({l: b.left, r: b.right, t: b.top, b: b.bottom}); }
    for (const v of e.querySelectorAll('svg')) vis.push(R(v)); }
  return {chips, vis, groupLabel: document.querySelector('#heroChips [role="group"]')?.getAttribute('aria-label'), tag: R(document.querySelector('#overview .pp-float')), screen: R(document.getElementById('heroScreen')),
    dir: document.documentElement.dir, head: document.getElementById('heroScanHead').textContent, input: document.getElementById('heroAskInput').value, vw: document.documentElement.clientWidth}; }"""


def v3_check_hero_chips(ctx, langs=("fa", "en"), themes=("light", "dark"), sizes=((1440, 900), (1280, 720)), tid="V3-HERO-CHIPS"):
    """Every chip, every state: click it, then pressed state, scan text and ask box, no overlap with the screen content of that problem,
    with another chip, with the label or the tag, and 8 px of room to the viewport edge. The label and the tag keep clear of each other,
    of every chip and of the laptop screen."""
    checks = {}
    for theme in themes:
        for lang in langs:
            for w, h in sizes:
                c, page = v3_page(ctx, theme, lang, w, h)
                key = f"{theme}_{lang}_{w}"
                try:
                    bad, notes = [], []
                    for pid in ("bsod", "slow", "wifi", "fan"):
                        page.click(f"#overview .pp-chip[data-problem='{pid}']"); page.wait_for_timeout(450)
                        d = page.evaluate(V3_HERO_STATE_JS, pid)
                        ch = d["chips"]; me = next(x for x in ch if x["id"] == pid)
                        if len(ch) != 4 or any(x["tag"] != "BUTTON" for x in ch): bad.append(f"{pid}: chips are not 4 buttons")
                        if [x["id"] for x in ch if x["pressed"] == "true"] != [pid]: bad.append(f"{pid}: aria-pressed {[(x['id'], x['pressed']) for x in ch]}")
                        if me["text"] not in d["head"] or d["input"] != me["text"]: bad.append(f"{pid}: scan head {d['head']!r}, ask box {d['input']!r}")
                        on_vis = [i for i, x in enumerate(ch) for t in d["vis"] if _hit(x, t)]
                        if on_vis: bad.append(f"{pid}: chips {on_vis} over the screen content")
                        over = [(i, j) for i in range(4) for j in range(i + 1, 4) if _hit(ch[i], ch[j])]
                        if over: bad.append(f"{pid}: chips overlap {over}")
                        edge = [(x["id"], round(x["l"]), round(d["vw"] - x["r"])) for x in ch if x["l"] < 8 or d["vw"] - x["r"] < 8]
                        if edge: bad.append(f"{pid}: less than 8 px to the viewport edge {edge}")
                        if pid == "bsod":     # the visible label was removed (owner 2026-12-06): the chip group is named by aria-label; the tag stays clear of chips and screen
                            hits = [] if d["groupLabel"] else ["chip group has no aria-label"]
                            if d["tag"]: hits += [k for k, v in {"tag/screen": _hit(d["tag"], d["screen"]), "tag/chip": any(_hit(d["tag"], x) for x in ch)}.items() if v]
                            if hits: bad.append(f"tag {[round(v) for v in (d['tag'] or {}).values()]}: {hits}")
                            notes.append(f"group label {d['groupLabel']!r}" + (f", tag x {round(d['tag']['l'])}-{round(d['tag']['r'])} y {round(d['tag']['t'])}-{round(d['tag']['b'])}" if d['tag'] else ", no tag"))
                    checks[key] = ("pass" if not bad else "fail", "; ".join(bad) if bad else "4 chips x 4 states clear; " + "; ".join(notes))
                finally:
                    c.close()
    return result(tid, checks)


def v3_check_hero_en(ctx):
    parts = [v3_check_hero_cols(ctx, "en", "x"), v3_check_hero_chips(ctx, ("en",), ("light",), ((1440, 900),), "x"), v3_check_hero_wrap(ctx, "en", "x")]
    checks = {}
    for p in parts:
        for n, v in p["checks"].items():
            checks[n] = (v["status"], v["detail"])
    c, page = v3_page(ctx, "light", "en", 1440, 900)
    try:
        r = page.evaluate(V3_HERO_RECTS_JS)
        checks["ltr_mirrored"] = ("pass" if r["dir"] == "ltr" and r["copy"]["l"] < r["stage"]["l"] and r["stage"]["r"] <= r["vw"] else "fail",
                                  f"dir {r['dir']}; copy starts {round(r['copy']['l'])}, stage {round(r['stage']['l'])}-{round(r['stage']['r'])} of {r['vw']}")
    finally:
        c.close()
    return result("V3-HERO-EN", checks)


def v3_check_hero_theme(ctx):
    checks = {}
    for theme in ("dark", "light"):
        for lang in ("fa", "en"):
            c, page = v3_page(ctx, theme, lang, 1440, 900)
            try:
                col = page.evaluate("getComputedStyle(document.getElementById('heroTitle')).color.match(/[\\d.]+/g).slice(0, 3).map(Number)")
                ink = page.evaluate("(() => { const d = document.createElement('i'); d.style.color = 'var(--ink)'; document.body.append(d); const v = getComputedStyle(d).color.match(/[\\d.]+/g).slice(0, 3).map(Number); d.remove(); return v; })()")
                normal, large, bg = v3_hero_contrast(page)
                ok_c = normal[0] >= 4.5 and large[0] >= 3.0
                ok_t = (_lum(col) > 0.6 and bg < 0.12) if theme == "dark" else (col == ink and bg > 0.6)
                checks[f"{theme}_{lang}"] = ("pass" if ok_c and ok_t else "fail",
                    f"h1 colour {col}, --ink {ink}; hero median luminance {bg:.3f}; lowest normal text {normal[0]:.2f} ({normal[1]!r}), lowest large/accent text {large[0]:.2f} ({large[1]!r})")
            finally:
                c.close()
    return result("V3-HERO-THEME", checks)


def v3_check_hero_motion(ctx):
    c, page = v3_page(ctx, "light", "fa", 1440, 900)    # v3_page already emulates reduced motion
    try:
        run = page.evaluate("() => document.getElementById('overview').getAnimations({subtree: true}).filter(a => a.playState === 'running').map(a => a.animationName || a.transitionProperty || '?')")
        return result("V3-HERO-MOTION", {"no_running_animation": ("pass" if not run else "fail", f"running in #overview with reduced motion: {run[:6]}")})
    finally:
        c.close()


def v3_check_hero_text(ctx):
    base = json.loads((ROOT / "tools/fixtures/w2_fa_baseline.json").read_text(encoding="utf-8"))
    gone = {v["from"] for v in json.loads((ROOT / "tools/i18n_copy_status.json").read_text(encoding="utf-8"))["fa_changes"].values()
            if v.get("to") is None and v.get("status") == "approved"}   # owner-approved removals (e.g. the OS tag, phase 8)
    want = [e["text"] for e in base["html"] if e["selector"].startswith("#overview") and e["text"] not in gone] + ["عیب‌یاب هوشمند", "هر ساعت شبانه‌روز", "کنار توست"]
    c, page = v3_page(ctx, "light", "fa", 1440, 900)
    try:
        txt = re.sub(r"\s+", " ", page.evaluate("document.getElementById('overview').textContent"))
        miss = [t for t in want if re.sub(r"\s+", " ", t) not in txt]
        return result("V3-HERO-TEXT", {"nothing_removed": ("pass" if not miss else "fail", f"{len(want)} approved hero texts; missing {miss[:3]}")})
    finally:
        c.close()


V3_FOOT_TEXT_JS = r"""() => { const f = document.querySelector('footer.pp-foot'), out = [];
  const w = document.createTreeWalker(f, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) { if (!n.nodeValue.trim()) continue; const e = n.parentElement, cs = getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden' || e.closest('[hidden]') || e.closest('[aria-hidden="true"]') || e.closest('[data-feature]')) continue;
    const r = document.createRange(); r.selectNodeContents(n); const b = r.getBoundingClientRect(); if (b.width < 2 || b.height < 2) continue;
    out.push({x: b.left + scrollX, y: b.top + scrollY, w: b.width, h: b.height, c: cs.color.match(/[\d.]+/g).map(Number).slice(0, 3), t: n.nodeValue.trim().slice(0, 24)}); }
  const r = f.getBoundingClientRect(); return {items: out, box: [r.left + scrollX, r.top + scrollY - 200, r.width, r.height + 200]}; }"""


def v3_foot_contrast(page):
    """Lowest contrast of any visible footer text (and the band above its edge) against the pixels behind it; the decorative wordmark is aria-hidden and skipped."""
    import numpy as np
    d = page.evaluate(V3_FOOT_TEXT_JS)
    # the fixed header can sit over the footer at the bottom of the page; its own contrast is V3-HDR-CONTRAST, so it is hidden here
    page.add_style_tag(content="footer.pp-foot *{color:transparent!important;text-shadow:none!important;-webkit-text-fill-color:transparent!important}footer.pp-foot svg{opacity:0!important}#mainHeader{visibility:hidden!important}")
    page.wait_for_timeout(60)
    x, y, w, h = d["box"]
    png = page.screenshot(full_page=True, clip={"x": x, "y": y, "width": w, "height": h})
    page.evaluate("() => { const s = [...document.querySelectorAll('style')].pop(); if (s) s.remove(); }")
    im = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"), dtype=float) / 255
    L = np.where(im <= 0.03928, im / 12.92, ((im + 0.055) / 1.055) ** 2.4) @ np.array([0.2126, 0.7152, 0.0722])
    worst = (99.0, "")
    for it in d["items"]:
        x0, y0 = max(0, int(it["x"] - x) + 1), max(0, int(it["y"] - y) + 1)
        x1, y1 = min(L.shape[1], int(it["x"] - x + it["w"]) - 1), min(L.shape[0], int(it["y"] - y + it["h"]) - 1)
        if x1 <= x0 or y1 <= y0:
            continue
        lt = _lum(it["c"]); box = L[y0:y1, x0:x1]
        m = float((np.maximum(box + .05, lt + .05) / np.minimum(box + .05, lt + .05)).min())
        if m < worst[0]:
            worst = (m, it["t"])
    return worst


def v3_anchor_top(page, sel="#ai-diagnostic", limit=80):
    """Top of an anchor target once a long smooth scroll has reached it (phase 3: the first frame of the long scroll from the footer can take 300 ms with the page background, so two equal reads are no sign it stopped)."""
    for _ in range(limit):
        page.wait_for_timeout(100)
        top = page.evaluate("(s) => document.querySelector(s).getBoundingClientRect().top", sel)
        if 60 <= top < 400:
            break
    v3_settle(page)
    return page.evaluate("(s) => document.querySelector(s).getBoundingClientRect().top", sel)


V3_FOOT_BAND = ("هنوز حل نشده؟ یک کارشناس وصل می‌شود.", "اول عیب‌یاب هوشمند، بعد ریموت، و اگر لازم شد حضوری.")
# every a and button of the footer on origin/dev (676d895), 16 in all: (selector inside footer.pp-foot, data-i18n key or None)
V3_FOOT_LINKS = [(".pp-foot-links a[href='#ai-diagnostic']", "footer.ai"), (".pp-foot-links a[href='#remote-support']", "footer.remote"), (".pp-foot-links a[href='#office']", "footer.repair"),
                 (".pp-foot-links button[data-onclick='openTrackingModal()']", "footer.track"), (".pp-foot-links a[href='#faq']", "footer.faq"), (".pp-foot-links a[href='#plans']", "footer.plans"),
                 ("#footJoin[data-portal]", "footer.join"), (".pp-foot-office a[href='tel:+982188972211']", "footer.phone"), (".pp-foot-top a[href='#overview']", None),
                 ("a[href='https://ble.ir']", None), ("a[href='https://t.me']", None), ("a[href='https://wa.me']", None),
                 (".pp-foot-legal a[href='#privacy']", "footer.privacy"), (".pp-foot-legal a[href='#terms']", "footer.terms"), (".pp-foot-legal a[href='#cookies']", "footer.cookies"),
                 (".pp-foot-legal button[data-onclick='openConsentSettings()']", "footer.cookie.settings")]


def v3_check_foot_band(ctx):
    c, page = v3_page(ctx, "light", "fa", 1440, 900)
    try:
        r = page.evaluate("""() => { const b = document.querySelector('footer.pp-foot .pp-foot-band'); if (!b) return null;
          const bt = b.querySelector('[data-i18n="footer.band.title"]'), bl = b.querySelector('[data-i18n="footer.band.line"]');
          const btns = [...b.querySelectorAll('a, button')].map(e => ({h: e.getBoundingClientRect().height, on: e.getAttribute('data-onclick'), href: e.getAttribute('href'), key: e.getAttribute('data-i18n')}));
          return {title: bt && bt.textContent.trim(), line: bl && bl.textContent.trim(), btns}; }""")
        hdr = page.evaluate("(() => { const e = document.getElementById('remoteRequestHeaderCta'); return e.getAttribute('data-onclick'); })()")
        if not r:
            return result("V3-FOOT-BAND", {"band_present": ("fail", "footer .pp-foot-band missing")})
        b = r["btns"]
        checks = {"text": ("pass" if (r["title"], r["line"]) == V3_FOOT_BAND else "fail", f"title {r['title']!r}, line {r['line']!r}"),
                  "two_buttons": ("pass" if len(b) == 2 else "fail", f"{len(b)} buttons"),
                  "remote_same_as_header": ("pass" if len(b) == 2 and b[0]["on"] == hdr == "openRemoteModal()" and b[0]["key"] == "header.remote.long" else "fail", f"band {b[:1]}, header onclick {hdr!r}"),
                  "start_to_ai": ("pass" if len(b) == 2 and b[1]["href"] == "#ai-diagnostic" and b[1]["key"] == "hero.ask.button" else "fail", f"{b[1:]}"),
                  "tap_44": ("pass" if b and all(x["h"] >= 44 for x in b) else "fail", f"heights {[round(x['h']) for x in b]}")}
        if len(b) == 2:    # the second button really scrolls there, clear of the fixed header
            page.click("footer.pp-foot .pp-foot-band a[href='#ai-diagnostic']"); top = v3_anchor_top(page)
            checks["start_scrolls"] = ("pass" if 60 <= top < 400 else "fail", f"#ai-diagnostic top {top:.0f}")
            page.evaluate(V3_SCROLL, 0); page.wait_for_timeout(200)
            page.click("footer.pp-foot .pp-foot-band button[data-onclick='openRemoteModal()']", timeout=4000); page.wait_for_timeout(500)
            opened = page.evaluate("(() => { const m = document.getElementById('remoteModal'); return !!m && !m.classList.contains('hidden') && getComputedStyle(m).display !== 'none'; })()")
            checks["remote_opens"] = ("pass" if opened else "fail", f"remote dialog visible: {opened}")
        ce, pe = v3_page(ctx, "light", "en", 1440, 900)    # English: the en.js drafts, and both buttons still work
        try:
            src = (ROOT / "assets/i18n/en.js").read_text(encoding="utf-8")
            want = [re.search(r'"footer\.band\.%s": "([^"]*)"' % k, src).group(1) for k in ("title", "line")]
            got = pe.evaluate("['title', 'line'].map(k => document.querySelector('footer.pp-foot [data-i18n=\"footer.band.' + k + '\"]').textContent.trim())")
            checks["en_text"] = ("pass" if got == want else "fail", f"shown {got}, en.js {want}")
            lab = pe.evaluate("[...document.querySelectorAll('footer.pp-foot .pp-foot-band a, footer.pp-foot .pp-foot-band button')].map(e => e.textContent.trim())")
            checks["en_buttons_labels"] = ("pass" if lab == ["Request remote help", "Start troubleshooting"] else "fail", f"{lab}")
            pe.click("footer.pp-foot .pp-foot-band a[href='#ai-diagnostic']"); top = v3_anchor_top(pe)
            pe.evaluate(V3_SCROLL, 0); pe.wait_for_timeout(200)
            pe.click("footer.pp-foot .pp-foot-band button[data-onclick='openRemoteModal()']", timeout=4000); pe.wait_for_timeout(500)
            op = pe.evaluate("!document.getElementById('remoteModal').classList.contains('hidden')")
            checks["en_buttons_work"] = ("pass" if 60 <= top < 400 and op else "fail", f"#ai-diagnostic top {top:.0f}, dialog open {op}")
        finally:
            ce.close()
        return result("V3-FOOT-BAND", checks)
    finally:
        c.close()


def v3_check_foot_blocks(ctx):
    c, page = v3_page(ctx, "light", "fa", 1440, 900)
    try:
        miss = [f"{sel} [{k}]" for sel, k in V3_FOOT_LINKS if not page.evaluate(
            "([s, k]) => { const e = document.querySelector('footer.pp-foot ' + s); return !!e && (k === null || e.getAttribute('data-i18n') === k); }", [sel, k])]
        n = page.evaluate("document.querySelectorAll('footer.pp-foot a, footer.pp-foot button').length")
        hidden = page.evaluate("getComputedStyle(document.querySelector('footer.pp-foot [data-feature=messengers]')).display")
        txt = re.sub(r"\s+", " ", page.evaluate("document.querySelector('footer.pp-foot').textContent"))
        need = ["اداره‌شده توسط", "شرکت فنی مهندسی پویندگان فرانگر", "راه‌های کمک", "دفتر", "© ۱۴۰۵ پشتیبان پی‌سی", "قیمت‌ها و طرح‌ها"]
        lack = [t for t in need if t not in txt]
        lang = page.evaluate("(() => { const e = document.querySelector('footer.pp-foot [data-i18n=\"footer.operator.name\"]'); return e ? [e.textContent.trim()] : []; })()")
        return result("V3-FOOT-BLOCKS", {"links_present": ("pass" if not miss else "fail", f"{len(V3_FOOT_LINKS)} links of origin/dev (href or handler, and key); missing {miss}"),
                                         "count_not_lower": ("pass" if n >= len(V3_FOOT_LINKS) else "fail", f"{n} links and buttons in the footer, origin/dev had {len(V3_FOOT_LINKS)}"),
                                         "messengers_hidden": ("pass" if hidden == "none" else "fail", f"display {hidden!r}"),
                                         "texts_kept": ("pass" if not lack else "fail", f"missing {lack}"),
                                         "company_named": ("pass" if "شرکت فنی مهندسی پویندگان فرانگر" in lang else "fail", f"{lang} (English page: footer.operator.name, F10)")})
    finally:
        c.close()


def v3_check_foot_word(ctx):
    checks = {}
    for w, h in ((320, 700), (390, 800), (1440, 900)):
        for lang in ("fa", "en"):
            c, page = v3_page(ctx, "light", lang, w, h)
            try:
                r = page.evaluate("""() => { const e = document.querySelector('footer.pp-foot .pp-foot-word');
                  return {has: !!e, aria: e && e.getAttribute('aria-hidden'), text: e && e.textContent.trim(), key: e && e.getAttribute('data-i18n-attr'), shown: e && getComputedStyle(e, '::before').content,
                          sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, bsw: document.body.scrollWidth}; }""")
                want = '"Poshtiban PC"' if lang == "en" else '"پشتیبان پی\u200cسی"'
                ok = r["has"] and r["aria"] == "true" and r["text"] == "" and r["shown"] == want and r["key"] == "title:footer.brand" and r["sw"] <= r["cw"] and r["bsw"] <= r["cw"]
                checks[f"{w}_{lang}"] = ("pass" if ok else "fail", f"{r}")
            finally:
                c.close()
    return result("V3-FOOT-WORD", checks)


def v3_check_foot_theme(ctx):
    checks = {}
    for theme in ("dark", "light"):
        for lang, w in (("fa", 1440), ("en", 1440), ("fa", 390)):
            c, page = v3_page(ctx, theme, lang, w, 900)
            try:
                page.evaluate(V3_SCROLL, 10 ** 6); page.wait_for_timeout(250)
                m, t = v3_foot_contrast(page)
                checks[f"{theme}_{lang}_{w}"] = ("pass" if m >= 4.5 else "fail", f"lowest footer text contrast {m:.2f} ({t!r})")
            finally:
                c.close()
    return result("V3-FOOT-THEME", checks)


def v3_check_foot_404(ctx):
    checks = {}
    for name in ("assets/pages/404.html", "assets/pages/50x.html"):
        t = (ROOT / name).read_text(encoding="utf-8")
        checks[name] = ("pass" if "pp-foot-band" not in t and "footer.band" not in t else "fail", f"{name}: band markup {'found' if 'pp-foot-band' in t else 'absent'}")
    return result("V3-FOOT-404", checks)


HDR_P1_JS = r"""(st) => { const lw = document.getElementById('loginWrap'); if (lw) lw.hidden = false;   // the portal link is off in the test build; re-shown on every call (renderPortalLinks may hide it again)
  const t = document.getElementById('shopHoursStatusText');
  t.textContent = { online: T('presence.short.online', { n: fmtNum(12) }), offline: T('presence.short.offline'), unknown: T('presence.short.unknown') }[st];
  const bar = document.querySelector('.pp-hdr-bar'), lab = document.querySelector('#loginBtn .pp-hdr-label');
  const labShown = !!lab && getComputedStyle(lab).display !== 'none' && lab.offsetParent !== null;
  const boxed = sel => { const e = document.querySelector(sel); if (!e) return null; const c = getComputedStyle(e);
    return !/rgba\(0, 0, 0, 0\)|transparent/.test(c.backgroundColor) || (parseFloat(c.borderTopWidth) > 0 && !/rgba\(0, 0, 0, 0\)|transparent/.test(c.borderTopColor)) || c.boxShadow !== 'none'; };
  const L = document.getElementById('langToggleBtn'), M = document.getElementById('mobileLangBtn');
  return { over: bar.scrollWidth - bar.clientWidth, label: labShown ? lab.scrollWidth - lab.clientWidth : null, word: labShown ? lab.textContent.trim() : null, status: t.offsetParent ? t.scrollWidth - t.clientWidth : null,
           bare: [boxed('#mainHeader .pp-logo'), boxed('#mainHeader .pp-nav'), boxed('#liveWorkStatusBadge'), boxed('#mainHeader .pp-hdr-group')],
           kept: [boxed('#loginBtn'), boxed('#remoteRequestHeaderCta')], lang: [L.textContent, L.lang, L.getAttribute('aria-label'), M.textContent, M.lang, M.getAttribute('aria-label')] }; }"""


def v3_check_header_p1(ctx):
    """Header phase 1 (owner 2026-11-28): the language button names the language it switches to (EN on fa, FA on en); «ورود» is never
    clipped where its word is shown and the full status text fits (no state, online, offline); the logo, link group, status and icon group
    have no box, sign-in and the remote button keep theirs. fa and en, light and dark, 901-1920 px."""
    checks = {}
    for theme in ("light", "dark"):
        for lang in ("fa", "en"):
            c, page = v3_page(ctx, theme, lang, 1440, 600)
            try:
                want = ["FA", "fa", "فارسی"] * 2 if lang == "en" else ["EN", "en", "English"] * 2
                for w in (901, 1024, 1101, 1180, 1181, 1220, 1221, 1280, 1440, 1920):
                    page.set_viewport_size({"width": w, "height": 600}); page.wait_for_timeout(60)
                    for st in ("unknown", "online", "offline"):
                        r = page.evaluate(HDR_P1_JS, st)
                        word_shown = w >= (1181 if lang == "en" else 1101)   # below these widths «ورود» is icon only by design
                        label_ok = (r["word"] == ("Sign in" if lang == "en" else "ورود") and r["label"] <= 0) if word_shown else r["label"] is None
                        ok = (r["over"] <= 0 and label_ok and (r["status"] is None or r["status"] <= 0)
                              and not any(r["bare"]) and all(r["kept"]) and r["lang"] == want)
                        if not ok:
                            checks[f"{theme}-{lang}-{w}-{st}"] = ("fail", f"{r}")
            finally:
                c.close()
    checks["all"] = ("pass" if not checks else "fail", f"{len(checks)} failing combinations" if checks else "120 combinations")
    return result("HDR-P1", checks)


def run_v3shell(ctx):
    out = []
    for f in (v3_check_header_p1, v3_check_plans, v3_check_nav, v3_check_group, v3_check_height, v3_check_fixed, v3_check_states, v3_check_noblur, v3_check_menu, v3_check_notice_gap, v3_check_anchor, v3_check_contrast,
              v3_check_hero_fold, v3_check_hero_cols, v3_check_hero_wrap, v3_check_hero_chips, v3_check_hero_en, v3_check_hero_theme, v3_check_hero_motion, v3_check_hero_text,
              v3_check_foot_band, v3_check_foot_blocks, v3_check_foot_word, v3_check_foot_theme, v3_check_foot_404):
        try:
            out.append(f(ctx))
        except Exception as e:
            out.append({"id": f.__name__, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:300]})
    return out


# ----------------------------------------------------------------------------------------------- V3 phase 2 (group v3sections)
# Each part adds its checks only inside its own region and registers them with V3S_<LIST>.append(fn).

# ---------- V3 phase 2: remote ----------
V3S_REMOTE = []

V3S_RS = "#remote-support"
V3S_RP = "#remote-support details.pp-acc"
V3S_GAPS = """() => [...document.querySelectorAll('#remote-support details.pp-acc')].map(d => {
  const k = [...d.querySelectorAll(':scope > p, :scope > ul, :scope > button, :scope > .pp-tags')].map(e => e.getBoundingClientRect()); const g = [];
  for (let i = 1; i < k.length; i++) g.push(Math.round(k[i].top - k[i - 1].bottom)); return g; })"""


def v3s_remote_phone(ctx):
    checks = {}
    for lang in ("fa", "en"):
        for theme in ("light", "dark"):
            c, page = v3_page(ctx, theme, lang, 390, 844)
            try:
                k = f"{lang}_{theme}"
                r = page.evaluate("""() => { const s = document.querySelector('#remote-support'), p = [...s.querySelectorAll('details.pp-acc')];
                  return {navy: s.querySelectorAll('.pp-cta-navy').length, one: s.querySelectorAll('.pp-facts.pp-facts-one').length, facts: s.querySelectorAll('.pp-facts.pp-facts-one .pp-fact').length,
                          n: p.length, open: p.map(d => d.open), np: p.some(d => d.id === 'remoteNotPossible'), h: s.getBoundingClientRect().height}; }""")
                checks[f"{k}_no_navy_band"] = ("pass" if r["navy"] == 0 else "fail", f"{r['navy']} .pp-cta-navy")
                checks[f"{k}_one_facts_card"] = ("pass" if r["one"] == 1 and r["facts"] == 3 else "fail", f"{r['one']} card, {r['facts']} facts")
                checks[f"{k}_two_closed"] = ("pass" if r["n"] == 2 and not any(r["open"]) and r["np"] else "fail", f"{r['n']} panels, open {r['open']}, notPossible is panel {r['np']}")
                checks[f"{k}_height"] = ("pass" if r["h"] <= 2600 else "fail", f"section height {r['h']:.0f}")   # was 2300; phase 4 raised step and fact text to 16–18 px (owner's brief 2026-11-29), English measures 2494
                if r["n"] == 2:
                    sums = page.locator(V3S_RP + " > summary")
                    got = []
                    for i in range(2):
                        sums.nth(i).scroll_into_view_if_needed(); sums.nth(i).click(); page.wait_for_timeout(100)
                        got.append(page.evaluate("(i) => document.querySelectorAll('#remote-support details.pp-acc')[i].open", i))
                    checks[f"{k}_tap_opens"] = ("pass" if got == [True, True] else "fail", f"open after tap {got}")
                    page.evaluate("document.querySelectorAll('#remote-support details.pp-acc').forEach(d => d.open = false)")
                    sums.nth(0).focus(); page.keyboard.press("Enter"); page.wait_for_timeout(100)
                    o1 = page.evaluate("document.querySelector('#remote-support details.pp-acc').open")
                    page.keyboard.press("Enter"); page.wait_for_timeout(100)
                    o2 = page.evaluate("document.querySelector('#remote-support details.pp-acc').open")
                    checks[f"{k}_enter_toggles"] = ("pass" if (o1, o2) == (True, False) else "fail", f"after Enter {o1}, again {o2}")
            finally:
                c.close()
    c, page = v3_page(ctx, "light", "fa", 390, 844)
    try:
        page.evaluate("document.querySelectorAll('#remote-support details.pp-acc').forEach(d => d.open = true)"); page.wait_for_timeout(150)
        for i, g in enumerate(page.evaluate(V3S_GAPS)):
            checks[f"panel{i}_gaps"] = ("pass" if (g and min(g) >= 12) or (g == [] and i == 1) else "fail", f"p to list, list to button: {g}")   # panel 1 (safety) is one list since the AnyDesk tags were removed (owner 2026-11-30)
    finally:
        c.close()
    return result("V3-S-REMOTE-PHONE", checks)
V3S_REMOTE.append(v3s_remote_phone)


def v3s_remote_desk(ctx):
    checks = {}
    for lang in ("fa", "en"):
        for theme in ("light", "dark"):
            c, page = v3_page(ctx, theme, lang, 1440, 900)
            try:
                k = f"{lang}_{theme}"
                r = page.evaluate("""() => { const p = [...document.querySelectorAll('#remote-support details.pp-acc')], np = document.getElementById('remoteNotPossible');
                  const vis = e => e.getClientRects().length > 0;
                  return {n: p.length, open: p.map(d => d.open), tops: p.map(d => d.getBoundingClientRect().top), li: p.map(d => [...d.querySelectorAll('li')].filter(vis).length),
                          np: !!np && np.matches('details'), ti: p.map(d => d.querySelector('summary').getAttribute('tabindex')),
                          sign: p.map(d => getComputedStyle(d.querySelector('summary'), '::after').content + '|' + getComputedStyle(d.querySelector('summary'), '::before').content)}; }""")
                ok = r["n"] == 2 and all(r["open"])
                checks[f"{k}_both_open"] = ("pass" if ok else "fail", f"{r['n']} panels, open {r['open']}")
                if r["n"] != 2:
                    continue
                checks[f"{k}_side_by_side"] = ("pass" if abs(r["tops"][0] - r["tops"][1]) <= 2 else "fail", f"tops {r['tops']}")
                checks[f"{k}_items_visible"] = ("pass" if r["np"] and r["li"] == [7, 5] else "fail", f"visible li {r['li']}, notPossible is details {r['np']}")
                checks[f"{k}_no_sign"] = ("pass" if all(x in ('none|none', 'normal|normal', '""|""', 'none|normal', 'normal|none') or '+' not in x and '\u2013' not in x and '\u2212' not in x for x in r["sign"]) else "fail", f"{r['sign']}")
                checks[f"kbd_cannot_close_1440_{k}"] = ("pass" if r["ti"] == ["-1", "-1"] else "fail", f"summary tabindex {r['ti']}")
                page.locator(V3S_RP + " > summary").nth(0).click(); page.wait_for_timeout(100)
                page.evaluate("""() => { const s = document.querySelector('#remote-support details.pp-acc > summary');
                  for (const key of ['Enter', ' ']) { s.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true})); s.dispatchEvent(new KeyboardEvent('keyup', {key, bubbles: true, cancelable: true})); } }""")
                page.wait_for_timeout(100)
                o = page.evaluate("[...document.querySelectorAll('#remote-support details.pp-acc')].map(d => d.open)")
                checks[f"{k}_click_keeps_open"] = ("pass" if o == [True, True] else "fail", f"open after click and Enter/Space {o}")
            finally:
                c.close()
    c, page = v3_page(ctx, "light", "fa", 1440, 900)
    try:
        for i, g in enumerate(page.evaluate(V3S_GAPS)):
            checks[f"panel{i}_gaps"] = ("pass" if (g and min(g) >= 12) or (g == [] and i == 1) else "fail", f"p to list, list to button: {g}")   # panel 1 (safety) is one list since the AnyDesk tags were removed (owner 2026-11-30)
    finally:
        c.close()
    return result("V3-S-REMOTE-DESK", checks)
V3S_REMOTE.append(v3s_remote_desk)


def v3s_remote_cross(ctx):
    c, page = v3_page(ctx, "light", "fa", 390, 844)
    try:
        checks = {}
        q = "[...document.querySelectorAll('#remote-support details.pp-acc')]"
        page.evaluate(q + "[0].open = true"); page.evaluate(q + "[0].open = false")
        page.set_viewport_size({"width": 1000, "height": 900}); page.wait_for_timeout(300)
        o = page.evaluate(q + ".map(d => d.open)")
        checks["cross_900_opens"] = ("pass" if o == [True, True] else "fail", f"open at 1000: {o}")
        page.set_viewport_size({"width": 390, "height": 844}); page.wait_for_timeout(300)
        ti = page.evaluate(q + ".map(d => d.querySelector('summary').getAttribute('tabindex'))")
        checks["cross_back_focusable"] = ("pass" if all(t in (None, "0") for t in ti) else "fail", f"tabindex at 390: {ti}")
        return result("V3-S-REMOTE-CROSS", checks)
    finally:
        c.close()
V3S_REMOTE.append(v3s_remote_cross)


def v3s_remote_overflow(ctx):
    checks = {}
    c, page = v3_page(ctx, "light", "fa", 390, 844)
    try:
        for w in (320, 390, 768, 900, 1280, 1440):
            page.set_viewport_size({"width": w, "height": 900}); page.wait_for_timeout(250)
            sw, iw = page.evaluate("[document.documentElement.scrollWidth, innerWidth]")
            checks[f"overflow_{w}"] = ("pass" if sw <= iw + 1 else "fail", f"scrollWidth {sw}, innerWidth {iw}")
        return result("V3-S-REMOTE-OVERFLOW", checks)
    finally:
        c.close()
V3S_REMOTE.append(v3s_remote_overflow)


def v3s_remote_dl_focus(ctx):
    checks = {}
    for w in (390, 1440):
        c, page = v3_page(ctx, "light", "fa", w, 900)
        try:
            page.locator("#remote-support .pp-dl").first.scroll_into_view_if_needed()
            for i in range(2):
                page.locator("#remote-support .pp-dl").nth(i).focus(); page.keyboard.press("Shift+Tab"); page.keyboard.press("Tab"); page.wait_for_timeout(100)
                r = page.evaluate("""() => { const a = document.activeElement, cs = getComputedStyle(a), o = (parseFloat(cs.outlineWidth) || 0) + (parseFloat(cs.outlineOffset) || 0), b = a.getBoundingClientRect();
                  let n = a.parentElement, bad = null; const ring = {l: b.left - o, r: b.right + o, t: b.top - o, b: b.bottom + o};
                  for (; n && n !== document.body; n = n.parentElement) { const s = getComputedStyle(n); if (s.overflow !== 'visible' || s.overflowX !== 'visible' || s.overflowY !== 'visible') { const q = n.getBoundingClientRect();
                    if (ring.l < q.left || ring.r > q.right || ring.t < q.top || ring.b > q.bottom) { bad = n.className; break; } } }
                  return {dl: a.classList.contains('pp-dl'), o, bad}; }""")
                checks[f"dl{i}_{w}_ring_unclipped"] = ("pass" if r["dl"] and not r["bad"] else "fail", f"focused pp-dl {r['dl']}, ring {r['o']}px, clipped by {r['bad']}")
        finally:
            c.close()
    return result("V3-S-REMOTE-DL-FOCUS", checks)
V3S_REMOTE.append(v3s_remote_dl_focus)

# ---------- end V3 phase 2: remote ----------


# ---------- V3 phase 2: prices-faq ----------
V3S_PRICE_FAQ = []

V3_PF_OVF = "() => document.documentElement.scrollWidth <= innerWidth + 1"


def v3_check_plans_phone(ctx):
    checks = {}
    for theme in ("light", "dark"):
        c, page = v3_page(ctx, theme, "fa", 390, 844)
        try:
            r = page.evaluate("""() => { const row = document.getElementById('pricePlans'), vw = innerWidth;
              const tag = document.querySelector('.pp-plan.is-featured .pp-plan-tag');
              return {sw: row.scrollWidth, cw: row.clientWidth, snap: getComputedStyle(row).scrollSnapType,
                ws: [...row.querySelectorAll('.pp-plan')].map(p => p.getBoundingClientRect().width / vw),
                tag: tag && tag.textContent.trim(), first: !!tag && tag.parentElement.firstElementChild === tag,
                page: document.documentElement.scrollWidth <= innerWidth + 1}; }""")
            checks[f"{theme}_row_scrolls"] = ("pass" if r["sw"] > r["cw"] and "x" in r["snap"] else "fail", f"sw {r['sw']} cw {r['cw']} snap {r['snap']!r}")
            checks[f"{theme}_page_no_overflow"] = ("pass" if r["page"] else "fail", "")
            checks[f"{theme}_card_width"] = ("pass" if r["ws"] and all(.75 <= w <= .9 for w in r["ws"]) else "fail", f"{[round(w, 2) for w in r['ws']]}")
            checks[f"{theme}_tag_fa"] = ("pass" if r["tag"] == "پرطرفدار" and r["first"] else "fail", f"{r['tag']!r} first child {r['first']}")
            ct = page.evaluate("""() => { const t = document.querySelector('.pp-plan.is-featured .pp-plan-tag'); if (!t) return null;
              const cs = getComputedStyle(t); return {fg: cs.color.match(/[\\d.]+/g).slice(0, 3).map(Number), bg: cs.backgroundColor.match(/[\\d.]+/g).slice(0, 3).map(Number)}; }""")
            if ct:
                a, b = sorted((_lum(ct["fg"]), _lum(ct["bg"])), reverse=True)
                ratio = (a + .05) / (b + .05)
                checks[f"{theme}_tag_contrast"] = ("pass" if ratio >= 4.5 else "fail", f"{ratio:.2f}:1")
            else:
                checks[f"{theme}_tag_contrast"] = ("fail", "no tag")
        finally:
            c.close()
    return result("V3-S-PLANS-PHONE", checks)
V3S_PRICE_FAQ.append(v3_check_plans_phone)


def v3_check_plans_en_390(ctx):
    c, page = v3_page(ctx, "light", "en", 390, 844)
    try:
        t = page.evaluate("(document.querySelector('.pp-plan.is-featured .pp-plan-tag') || {}).textContent")
        ok = page.evaluate(V3_PF_OVF)
        return result("plans_row_en_390", {"tag_en": ("pass" if (t or "").strip() == "Popular" else "fail", f"{t!r}"),
                                           "page_no_overflow": ("pass" if ok else "fail", "")})
    finally:
        c.close()
V3S_PRICE_FAQ.append(v3_check_plans_en_390)


def v3_check_plans_desk(ctx):
    c, page = v3_page(ctx, "light", "fa", 1440, 900)
    try:
        r = page.evaluate("""() => { const ps = [...document.querySelectorAll('#pricePlans .pp-plan')], t = document.querySelector('.pp-plan-tag');
          const sec = document.getElementById('plans'); const tb = t && t.getBoundingClientRect();
          return {tops: ps.map(p => p.getBoundingClientRect().top), n: ps.length, want: PRICING.plans.length, tagTop: tb && tb.top, secTop: sec.getBoundingClientRect().top,
            vis: !!tb && tb.width > 0 && getComputedStyle(t).visibility !== 'hidden'}; }""")
        row = r["n"] == r["want"] > 0 and max(r["tops"]) - min(r["tops"]) <= 2   # every plan in one row (2 since 2026-12-10)
        return result("V3-S-PLANS-DESK", {"all_in_row": ("pass" if row else "fail", f"{r['n']} cards, tops {[round(x) for x in r['tops']]}"),
                                          "tag_visible_unclipped": ("pass" if r["vis"] and r["tagTop"] >= r["secTop"] else "fail", f"tag top {r['tagTop']}, section top {r['secTop']}")})
    finally:
        c.close()
V3S_PRICE_FAQ.append(v3_check_plans_desk)


def v3_check_faq_phone(ctx):
    c, page = v3_page(ctx, "light", "fa", 390, 844)
    try:
        r = page.evaluate("""() => { const q = s => document.querySelector(s), top = s => q(s).getBoundingClientRect().top;
          const lead = q('#faq .pp-sec-lead').getBoundingClientRect();
          return {order: [top('#faqTitle'), top('#faqFilters'), top('#faqList'), top('.pp-ask-card')], gap: q('#faqFilters').getBoundingClientRect().top - lead.bottom}; }""")
        o = r["order"]
        checks = {"order": ("pass" if o == sorted(o) and len(set(o)) == 4 else "fail", f"{[round(x) for x in o]}"),
                  "no_gap": ("pass" if r["gap"] <= 32 else "fail", f"lead to filters {r['gap']:.0f}px")}
        page.evaluate("""() => { const l = document.getElementById('faqList').getBoundingClientRect(); window.scrollTo({top: scrollY + l.top + l.height / 2 - 400, behavior: 'instant'}); }""")
        page.wait_for_timeout(200)
        s = page.evaluate("""() => { const f = document.getElementById('faqFilters'), h = document.getElementById('mainHeader').getBoundingClientRect(),
          cs = getComputedStyle(f), bg = cs.backgroundColor.match(/[\\d.]+/g).map(Number); return {ft: f.getBoundingClientRect().top, hb: h.bottom, a: bg.length > 3 ? bg[3] : 1, blur: cs.backdropFilter}; }""")
        checks["faq_sticky_under_header"] = ("pass" if s["hb"] - 1 <= s["ft"] <= s["hb"] + 4 and 0 < s["a"] < 1 and "blur" in s["blur"] else "fail", f"filters top {s['ft']:.1f}, header bottom {s['hb']:.1f}, alpha {s['a']} (glass: semi-transparent + blur), filter {s['blur']}")
        page.click("#faqFilters [data-cat='remote']"); page.wait_for_timeout(200)
        n = page.evaluate("[...document.querySelectorAll('#faqList .pp-faq-item')].filter(e => e.getBoundingClientRect().height > 0).length")
        checks["remote_filter_3"] = ("pass" if n == 3 else "fail", f"{n} visible")
        return result("V3-S-FAQ-PHONE", checks)
    finally:
        c.close()
V3S_PRICE_FAQ.append(v3_check_faq_phone)


def v3_check_faq_desk(ctx):
    c, page = v3_page(ctx, "light", "fa", 1440, 900)
    try:
        r = page.evaluate("""() => { const t = s => document.querySelector(s).getBoundingClientRect(), a = document.querySelector('.pp-ask-card');
          const kids = [...a.querySelectorAll('.pp-ask-row a, .pp-ask-row button')].map(e => e.getBoundingClientRect().top);
          const txt = a.querySelector('b').getBoundingClientRect().top;
          return {side: t('.pp-faq-side').top, list: t('#faqList').top, kids, txt, fit: a.scrollWidth <= a.clientWidth + 1}; }""")
        return result("V3-S-FAQ-DESK", {"two_columns": ("pass" if abs(r["side"] - r["list"]) <= 40 else "fail", f"side {r['side']:.0f}, list {r['list']:.0f}"),
            "ask_one_row": ("pass" if len(r["kids"]) == 2 and abs(r["kids"][0] - r["kids"][1]) <= 4 and abs(r["txt"] - r["kids"][0]) <= 60 else "fail", f"buttons {r['kids']}, text {r['txt']}"),
            "ask_fits": ("pass" if r["fit"] else "fail", "buttons stay inside the card")})
    finally:
        c.close()
V3S_PRICE_FAQ.append(v3_check_faq_desk)


def v3_check_faq_ask_mid(ctx):
    checks = {}
    c, page = v3_page(ctx, "light", "fa", 900, 900)
    try:
        for w in (900, 1000, 1100, 1200, 1280):
            page.set_viewport_size({"width": w, "height": 900}); page.wait_for_timeout(250)
            r = page.evaluate("""() => { const a = document.querySelector('.pp-ask-card'), ar = a.getBoundingClientRect();
              const sp = a.querySelector(':scope > span').getBoundingClientRect();
              const out = [...a.querySelectorAll('*')].some(e => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > ar.right + 1 || b.left < ar.left - 1); });
              return {sw: sp.width, out, fit: a.scrollWidth <= a.clientWidth + 1}; }""")
            checks[f"text_width_{w}"] = ("pass" if r["sw"] >= 200 else "fail", f"text block {r['sw']:.0f}px")
            checks[f"no_overflow_{w}"] = ("pass" if r["fit"] and not r["out"] else "fail", f"fit {r['fit']}, child outside {r['out']}")
        return result("V3-S-FAQ-DESK-MID", checks)
    finally:
        c.close()
V3S_PRICE_FAQ.append(v3_check_faq_ask_mid)


def v3_check_faq_focus_phone(ctx):
    c, page = v3_page(ctx, "light", "fa", 390, 844)
    try:
        page.evaluate("""() => { const l = document.getElementById('faqList').getBoundingClientRect(); window.scrollTo({top: scrollY + l.top + 600, behavior: 'instant'}); }""")
        page.wait_for_timeout(200)
        qs = page.locator("#faqList .pp-faq-q")
        qs.nth(2).focus(); page.keyboard.press("Shift+Tab"); page.keyboard.press("Shift+Tab"); page.wait_for_timeout(400)
        r = page.evaluate("""() => { const a = document.activeElement, f = document.getElementById('faqFilters').getBoundingClientRect();
          return {q: a.classList.contains('pp-faq-q'), top: a.getBoundingClientRect().top, fb: f.bottom}; }""")
        return result("V3-S-FAQ-FOCUS-PHONE", {"focused_below_filters": ("pass" if r["q"] and r["top"] >= r["fb"] - 0.5 else "fail", f"focused question {r['q']}, top {r['top']:.1f}, filters bottom {r['fb']:.1f}")})
    finally:
        c.close()
V3S_PRICE_FAQ.append(v3_check_faq_focus_phone)

# ---------- end V3 phase 2: prices-faq ----------


# ---------- V3 phase 2: sections ----------
V3S_SECTIONS = []

V3S_SEC_IDS = ["get-help", "ai-diagnostic", "remote-support", "slow-pc", "plans", "office", "faq"]
V3S_OPENERS = {"get-help": "#helpTitle", "ai-diagnostic": "#aiTitle", "slow-pc": "#slowTitle", "plans": "#plansTitle", "faq": "#faqTitle", "office": "#office"}   # remote-support is already navy
V3S_COMBOS = [("light", 1440), ("dark", 1440), ("light", 390), ("dark", 390)]
V3S_STYLE_JS = """(ids) => { const out = [];
  for (const id of ids) { const s = document.getElementById(id); if (!s) { out.push({id, missing: true}); continue; }
    const bad = [];
    for (const e of s.querySelectorAll('.pp-card, .pp-panel, .pp-price-card')) { if (!e.getClientRects().length) continue;
      const r = parseFloat(getComputedStyle(e).borderTopLeftRadius); if (r !== 28) bad.push('card ' + (e.className + '').slice(0, 24) + ' r=' + r); }
    for (const e of s.querySelectorAll('.pp-btn, .pp-btn-ghost, .pp-chip, .pp-filter')) { if (!e.getClientRects().length) continue; if (e.closest('.pp-ask-card')) continue;   /* the ask card belongs to prices-faq */
      const r = parseFloat(getComputedStyle(e).borderTopLeftRadius), h = e.getBoundingClientRect().height; if (!(r >= 999 || Math.abs(r - h / 2) < 1)) bad.push('pill ' + (e.className + '').slice(0, 24) + ' r=' + r + ' h=' + Math.round(h)); }
    for (const e of s.querySelectorAll('.pp-h2')) { const w = parseInt(getComputedStyle(e).fontWeight, 10); if (w !== 900) bad.push('h2 weight ' + w); }
    out.push({id, bad}); }
  return out; }"""
V3S_GLOW_JS = """(map) => { const out = {};
  for (const [id, sel] of Object.entries(map)) { const e = document.querySelector(sel); out[id] = e ? getComputedStyle(e).backgroundImage.includes('radial-gradient') : null; }
  const stray = [];
  for (const e of document.querySelectorAll('.pp-card *, .pp-card, p')) for (const p of [null, '::before', '::after'])
    if (getComputedStyle(e, p).backgroundImage.includes('radial-gradient')) stray.push((e.id || e.className || e.tagName).toString().slice(0, 30) + (p || ''));
  const o = document.querySelector('#helpTitle'), cs = o && getComputedStyle(o);
  return {out, stray, anim: cs ? [cs.animationName, cs.transitionDuration] : null}; }"""
V3S_TEXT_JS = r"""(id) => { const s = document.getElementById(id), out = [];
  const w = document.createTreeWalker(s, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) { const n = w.currentNode, t = n.textContent.trim(), e = n.parentElement; if (!t || !e) continue;
    if (e.closest('[hidden], .hidden, [aria-hidden="true"], svg, script, style, .sr-only')) continue;
    let o = 1, a = e; while (a && a !== document.body) { o *= parseFloat(getComputedStyle(a).opacity); a = a.parentElement; } if (o < 1) continue;
    if (e.closest('details:not([open])') && !e.closest('summary')) continue;   /* closed disclosure: content is not rendered */
    if (!e.checkVisibility({contentVisibilityAuto: true, visibilityProperty: true})) continue;
    const cs = getComputedStyle(e); if (cs.visibility === 'hidden') continue;
    const rg = document.createRange(); rg.selectNodeContents(n); const r = rg.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue;
    out.push({t: t.slice(0, 24), c: cs.color.match(/[\d.]+/g).slice(0, 3).map(Number), x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height}); }
  const b = s.getBoundingClientRect(); return {items: out, box: [Math.max(0, b.left + scrollX), b.top + scrollY, Math.min(b.width, document.documentElement.clientWidth), b.height]}; }"""


def v3s_section_contrast(page, sid):
    """Lowest contrast of the visible text of one section against the pixels behind it (text made transparent, section photographed)."""
    import numpy as np
    d = page.evaluate(V3S_TEXT_JS, sid)
    page.add_style_tag(content=f"#{sid} *{{color:transparent!important;text-shadow:none!important;-webkit-text-fill-color:transparent!important}}#{sid} svg{{opacity:0!important}}#mainHeader{{visibility:hidden!important}}")
    page.wait_for_timeout(60)
    x, y, w, h = d["box"]
    png = page.screenshot(full_page=True, clip={"x": x, "y": y, "width": w, "height": h})
    page.evaluate("() => { const s = [...document.querySelectorAll('style')].pop(); if (s) s.remove(); }")
    im = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"), dtype=float) / 255
    L = np.where(im <= 0.03928, im / 12.92, ((im + 0.055) / 1.055) ** 2.4) @ np.array([0.2126, 0.7152, 0.0722])
    worst = (99.0, "")
    for it in d["items"]:
        x0, y0 = max(0, int(it["x"] - x) + 1), max(0, int(it["y"] - y) + 1)
        x1, y1 = min(L.shape[1], int(it["x"] - x + it["w"]) - 1), min(L.shape[0], int(it["y"] - y + it["h"]) - 1)
        if x1 <= x0 or y1 <= y0:
            continue
        lt = _lum(it["c"]); box = L[y0:y1, x0:x1]
        m = float((np.maximum(box + .05, lt + .05) / np.minimum(box + .05, lt + .05)).min())
        if m < worst[0]:
            worst = (m, it["t"])
    return worst


def v3s_check_sect_style(ctx):
    checks = {}
    for theme, w in V3S_COMBOS:
        c, page = v3_page(ctx, theme, "fa", w, 900)
        try:
            for r in page.evaluate(V3S_STYLE_JS, V3S_SEC_IDS):
                checks[f"{theme}_{w}_{r['id']}"] = ("fail", "section missing") if r.get("missing") else ("pass" if not r["bad"] else "fail", f"{r['bad'][:4]}")
        finally:
            c.close()
    return result("V3-S-SECT-STYLE", checks)
V3S_SECTIONS.append(v3s_check_sect_style)


def v3s_check_sect_glow(ctx):
    checks = {}
    for theme, w in V3S_COMBOS:
        c, page = v3_page(ctx, theme, "fa", w, 900)
        try:
            r = page.evaluate(V3S_GLOW_JS, V3S_OPENERS)
            own = [k for k, v in r["out"].items() if v is not False]    # phase 3: the headings' own glows are gone, the page background (body) carries them
            checks[f"{theme}_{w}_openers"] = ("pass" if not own else "fail", f"openers with a radial gradient of their own: {own}")
            checks[f"{theme}_{w}_stray"] = ("pass" if not r["stray"] else "fail", f"glow inside a card or on a p: {r['stray'][:4]}")
        finally:
            c.close()
    c, page = v3_page(ctx, "light", "fa", 1440, 900)    # not animated, also with reduced motion
    try:
        page.emulate_media(reduced_motion="reduce")
        r = page.evaluate(V3S_GLOW_JS, V3S_OPENERS)
        checks["not_animated"] = ("pass" if r["anim"] and r["anim"][0] == "none" and set(r["anim"][1].split(", ")) <= {"0s"} else "fail", f"animation/transition on opener: {r['anim']}")
    finally:
        c.close()
    return result("V3-S-SECT-GLOW", checks)
V3S_SECTIONS.append(v3s_check_sect_glow)


def v3s_check_sect_contrast(ctx):
    checks = {}
    for theme, w in V3S_COMBOS:
        c, page = v3_page(ctx, theme, "fa", w, 900)
        try:
            page.add_style_tag(content=".pp-rv{opacity:1!important;transform:none!important;transition:none!important;animation:none!important}")
            for sid in V3S_SEC_IDS:
                m, t = v3s_section_contrast(page, sid)
                checks[f"{theme}_{w}_{sid}"] = ("pass" if m >= 4.5 else "fail", f"lowest text contrast {m:.2f} ({t!r})")
        finally:
            c.close()
    return result("V3-S-SECT-CONTRAST", checks)
V3S_SECTIONS.append(v3s_check_sect_contrast)


def v3s_check_eyebrow_glow(ctx):
    """Pixel check on the rendered eyebrow (text visible): the h2 glow paints over it, so measure the real result."""
    import io
    from PIL import Image
    checks = {}
    for theme in ("light", "dark"):
        c, page = v3_page(ctx, theme, "fa", 1440, 900)
        try:
            page.add_style_tag(content=".pp-rv{opacity:1!important;transform:none!important;transition:none!important;animation:none!important}")
            el = page.locator("#ai-diagnostic .pp-eyebrow").first
            el.scroll_into_view_if_needed(); page.wait_for_timeout(300)
            im = Image.open(io.BytesIO(el.screenshot())).convert("RGB")
            px = list(im.getdata())
            bg = sorted(px, key=lambda p: _lum(p))[len(px) // 2]
            fg = max(px, key=lambda p: abs(_lum(p) - _lum(bg)))
            a, b = sorted((_lum(fg), _lum(bg)), reverse=True)
            ratio = (a + .05) / (b + .05)
            checks[f"{theme}_ai_eyebrow"] = ("pass" if ratio >= 4.5 else "fail", f"{ratio:.2f}:1 (text {fg}, bg {bg})")
        finally:
            c.close()
    return result("V3-S-SECT-EYEBROW", checks)
V3S_SECTIONS.append(v3s_check_eyebrow_glow)

# ---------- end V3 phase 2: sections ----------


# ---------- V3 phase 2: dialogs-pages ----------
V3S_DIALOGS = []

V3D_IDS = (("remoteModal", "openRemoteModal()"), ("bookingModal", "openBookingModal()"), ("trackingModal", "openTrackingModal()"),
           ("legalModal", "openLegalModal('privacy')"), ("aiSettingsModal", "openAiSettingsModal(true)"))
# worst text contrast inside a box (title / body / button text) against the first fully opaque ancestor colour; alpha layers are composited
V3D_JS = r"""(id) => {
  const root = document.getElementById(id), shown = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && !e.closest('.hidden, [hidden]'); };
  const parse = c => { const m = c.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2], m.length > 3 ? m[3] : 1]; };
  const lum = c => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]); };
  const bgOf = e => { const layers = []; for (let n = e; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] >= 1) break; }
    let out = [255, 255, 255, 1];
    for (const c of layers.reverse()) out = [0, 1, 2].map(i => c[i] * c[3] + out[i] * (1 - c[3])).concat([1]); return out; };
  const worst = {title: 99, body: 99, button: 99}, tag = {title: '', body: '', button: ''};
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) {
    const e = n.parentElement; if (!n.nodeValue.trim() || !shown(e) || e.closest('option, :disabled')) continue;
    const t = parse(getComputedStyle(e).color), b = bgOf(e); if (t[3] < 1) { for (let i = 0; i < 3; i++) t[i] = t[i] * t[3] + b[i] * (1 - t[3]); }
    const l1 = lum(t), l2 = lum(b), r = (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05);
    const k = e.closest('button, a[role=button]') ? 'button' : e.closest('h2, h3') ? 'title' : 'body';
    if (r < worst[k]) { worst[k] = r; tag[k] = n.nodeValue.trim().slice(0, 24); } }
  const panel = id === 'consentBanner' ? root : root.firstElementChild, ps = getComputedStyle(panel), pr = panel.getBoundingClientRect();
  const prim = [...root.querySelectorAll('button')].filter(b => shown(b) && /bg-brand-blue|pp-btn|bg-brand-dark/.test(b.className) && !b.classList.contains('cal-day-cell'))
    .map(b => [b.id || b.textContent.trim().slice(0, 14), parseFloat(getComputedStyle(b).borderTopLeftRadius), b.getBoundingClientRect().height]).filter(x => x[1] < x[2] / 2 - .5);
  return {radius: parseFloat(ps.borderTopLeftRadius), w: pr.width, vw: innerWidth, worst, tag, square: prim, shadow: ps.boxShadow}; }"""
V3D_TRAP_JS = r"""(id) => { const r = document.getElementById(id), f = [...r.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
  .filter(e => !e.disabled && e.tabIndex >= 0 && e.getClientRects().length && !e.closest('.hidden, [hidden]')); if (!f.length) return false; f[f.length - 1].focus(); return true; }"""


def v3_check_dialogs(ctx):
    checks = {}
    for theme in ("light", "dark"):
        for w, h in ((1440, 900), (390, 800)):
            c, page = v3_page(ctx, theme, "fa", w, h)
            try:
                for mid, opener in V3D_IDS:
                    page.evaluate(opener); page.wait_for_timeout(350)
                    key = f"{mid}_{theme}_{w}"
                    if page.evaluate("id => document.getElementById(id).classList.contains('hidden')", mid):
                        checks[key] = ("fail", "dialog did not open"); continue
                    r = page.evaluate(V3D_JS, mid)
                    full = r["w"] >= r["vw"] - 34
                    checks[f"radius_{key}"] = ("pass" if r["radius"] == 28 or (full and r["radius"] >= 24) else "fail", f"radius {r['radius']} width {r['w']:.0f}/{r['vw']}")
                    checks[f"shadow_{key}"] = ("pass" if r["shadow"] != "none" else "fail", r["shadow"][:60])
                    checks[f"pill_{key}"] = ("pass" if not r["square"] else "fail", f"not pill: {r['square']}")
                    checks[f"dialog_contrast_{theme}_{mid}_{w}"] = ("pass" if min(r["worst"].values()) >= 4.5 else "fail", f"{ {k: round(v, 2) for k, v in r['worst'].items()} } {r['tag']}")
                    if w == 1440 and page.evaluate(V3D_TRAP_JS, mid):
                        page.keyboard.press("Tab"); page.wait_for_timeout(80)
                        inside = page.evaluate("id => document.getElementById(id).contains(document.activeElement)", mid)
                        checks[f"trap_{theme}_{mid}"] = ("pass" if inside else "fail", f"focus after Tab from the last control inside {mid}: {inside}")
                    page.keyboard.press("Escape"); page.wait_for_timeout(250)
            finally:
                c.close()
    return result("V3-S-DIALOGS", checks)
V3S_DIALOGS.append(v3_check_dialogs)


def v3_check_consent(ctx):
    checks = {}
    for theme in ("light", "dark"):
        for w, h in ((1440, 900), (390, 800)):
            c, page = v3_page(ctx, theme, "fa", w, h, consent_dismissed=False)
            try:
                page.wait_for_timeout(500)
                z = page.evaluate("getComputedStyle(document.getElementById('consentBanner')).zIndex")
                r = page.evaluate(V3D_JS, "consentBanner")
                sq = page.evaluate(r"""() => [...document.querySelectorAll('#consentBanner .pp-consent-actions button')].filter(e => e.getClientRects().length)
                  .filter(e => parseFloat(getComputedStyle(e).borderTopLeftRadius) < e.getBoundingClientRect().height / 2 - .5).map(e => e.id)""")
                k = f"{theme}_{w}"
                checks[f"stack_{k}"] = ("pass" if z == "45" else "fail", f"z-index {z}")
                checks[f"radius_{k}"] = ("pass" if r["radius"] == 28 else "fail", f"radius {r['radius']}")
                checks[f"pill_{k}"] = ("pass" if not sq else "fail", f"not pill {sq}")
                checks[f"contrast_{k}"] = ("pass" if min(r["worst"].values()) >= 4.5 else "fail", f"{ {a: round(v, 2) for a, v in r['worst'].items()} }")
            finally:
                c.close()
    return result("V3-S-CONSENT", checks)
V3S_DIALOGS.append(v3_check_consent)


def v3_check_pages(ctx):
    checks = {}
    for name in ("404", "50x"):
        src = (ROOT / f"assets/pages/{name}.html").read_text(encoding="utf-8")
        bad = "<script" in src or "pp-foot-band" in src
        checks[f"standalone_{name}"] = ("fail" if bad else "pass", "script or footer band present" if bad else "no script, no footer band")
        for theme in ("light", "dark"):
            c, page, _h = ctx.page(390, 800, "fa", theme, test_id=f"v3s-pages-{name}-{theme}")
            try:
                page.set_content(src)
                r = page.evaluate(r"""() => { const parse = c => c.match(/[\d.]+/g).map(Number), f = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; },
                  lum = c => .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]);
                  const main = document.querySelector('main'), mb = parse(getComputedStyle(main).backgroundColor);
                  let worst = 99, who = '';
                  for (const e of main.querySelectorAll('h1, h2, p, a')) { const t = parse(getComputedStyle(e).color), own = parse(getComputedStyle(e).backgroundColor), b = own.length < 4 || own[3] > 0 ? own : mb;
                    const l1 = lum(t), l2 = lum(b), q = (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05); if (q < worst) { worst = q; who = e.textContent.trim().slice(0, 20); } }
                  const a = document.querySelector('a.primary, a.btn'), as = getComputedStyle(a);
                  return {bg: getComputedStyle(document.body, '::before').backgroundImage, radius: parseFloat(as.borderTopLeftRadius), h: a.getBoundingClientRect().height, worst, who}; }""")
                checks[f"glow_{name}_{theme}"] = ("pass" if "radial-gradient" in r["bg"] else "fail", r["bg"][:60])
                checks[f"pill_{name}_{theme}"] = ("pass" if r["radius"] >= r["h"] / 2 - .5 else "fail", f"radius {r['radius']} height {r['h']:.0f}")
                checks[f"contrast_{name}_{theme}"] = ("pass" if r["worst"] >= 4.5 else "fail", f"worst {r['worst']:.2f} ({r['who']})")
            finally:
                c.close()
    return result("V3-S-PAGES", checks)
V3S_DIALOGS.append(v3_check_pages)

# ---------- end V3 phase 2: dialogs-pages ----------


def run_v3sections(ctx):
    out = []
    for f in V3S_REMOTE + V3S_PRICE_FAQ + V3S_SECTIONS + V3S_DIALOGS:
        try:
            out.append(f(ctx))
        except Exception as e:
            out.append({"id": f.__name__, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:300]})
    return out


REVEAL_JS = """async () => { const out = {}, f = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  document.documentElement.classList.remove('scroll-smooth');
  for (const s of document.querySelectorAll('.pp-rv')) {
    s.style.animation = 'none'; await f();
    const top = s.getBoundingClientRect().top + scrollY, w = document.createTreeWalker(s, NodeFilter.SHOW_TEXT); let n, first = Infinity;
    while (n = w.nextNode()) { if (!n.nodeValue.trim() || !n.parentElement.offsetParent) continue;
      const r = document.createRange(); r.selectNodeContents(n); const q = r.getClientRects()[0]; if (q && q.height > 4) first = Math.min(first, q.bottom + scrollY - top); }
    s.style.animation = '';
    const pos = () => { let y = 0; for (let e = s; e; e = e.offsetParent) y += e.offsetTop; return y; };   // layout position: no transform, and fresh if the page grew
    const at = async y => { for (let i = 0; i < 2; i++) { scrollTo({ top: pos() + y - innerHeight, behavior: 'instant' }); await f(); } return Number(getComputedStyle(s).opacity); };
    out[s.id || 'strip'] = [pos() > innerHeight ? await at(5) : 0, await at(first + 24)];   // 0: on the first screen already, it never enters
  } return out; }"""


def v3s_reveal_readable(ctx):
    """A section still fades in as it enters, but its first line is fully opaque once that line is 24 px inside the window."""
    checks = {}
    for w in (375, 1440):
        c, page, health = ctx.page(w, VIEWPORT_H[w], test_id=f"V3S-reveal-{w}")
        try:
            page.emulate_media(reduced_motion="no-preference"); ctx.load(page, "fa")
            st = page.evaluate(REVEAL_JS)
            checks[f"readable_{w}"] = _ck(len(st) == 8 and all(on >= 0.99 for _, on in st.values()), str(st))
            checks[f"still_fades_{w}"] = _ck(all(edge < 0.5 for edge, _ in st.values()), str(st))
            page.emulate_media(reduced_motion="reduce")
            still = page.evaluate(REVEAL_JS)
            checks[f"reduced_motion_{w}"] = _ck(all(on == 1 and edge in (0, 1) for edge, on in still.values()), str(still))
        finally:
            c.close()
    return result("V3S-reveal", checks)


V3S_SECTIONS.append(v3s_reveal_readable)


# ----------------------------------------------------------------------------------------------- V3 phase 3 (group v3bg)
# ---------- V3 phase 3: background ----------
V3BG = []
V3BG_COMBOS = [(t, lang, w) for t in ("light", "dark") for lang in ("fa", "en") for w in (1440, 390)]
V3BG_ONE_JS = """() => { const g = s => { const e = document.querySelector(s); if (!e) return null; const cs = getComputedStyle(e);
    return {img: cs.backgroundImage, col: cs.backgroundColor}; };
  const b = getComputedStyle(document.body), bp = getComputedStyle(document.body, '::before'), flat = ['#overview', '#ai-diagnostic', 'footer.pp-foot', ...[...document.querySelectorAll('.pp-sec')].map(e => '#' + e.id)].map(s => [s, g(s)]);
  return {bodyImg: b.backgroundImage, pos: bp.position, z: bp.zIndex, radial: (bp.backgroundImage.match(/radial-gradient/g) || []).length, linear: (bp.backgroundImage.match(/linear-gradient/g) || []).length, flat}; }"""
V3BG_TEXTS = ["#heroLead", ".pp-sec-lead:not(.pp-remote-intro *)", ".pp-h2:not(.pp-remote-intro *)", "#overview .pp-h1", ".pp-foot-links a", ".pp-foot-legal a, .pp-foot-legal button"]
V3BG_TEXT_JS = r"""(sels) => { const out = [], seen = new Set();
  for (const s of sels) for (const e of document.querySelectorAll(s)) { if (seen.has(e) || !e.getClientRects().length || e.closest('[hidden], .hidden, [data-feature]')) continue; seen.add(e);
    const cs = getComputedStyle(e); if (cs.visibility === 'hidden' || cs.opacity === '0') continue;
    const rg = document.createRange(); rg.selectNodeContents(e); const r = rg.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue;
    out.push({t: (e.textContent || '').trim().slice(0, 24), c: cs.color.match(/[\d.]+/g).slice(0, 3).map(Number), x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height}); }
  return out; }"""
V3BG_HIDE = "#mainHeader,#aiFloatingLauncherBtn,#consentBanner{visibility:hidden!important}"


def v3bg_shot(page, hide_text, clip=None):
    """Full-page screenshot (or the clip: x, y, width, height of the page) as luminance (0..1); header, launcher and banner hidden, optionally every text transparent so the pixels behind text show."""
    import numpy as np
    page.add_style_tag(content=V3BG_HIDE + ("*{color:transparent!important;text-shadow:none!important;-webkit-text-fill-color:transparent!important}svg{opacity:0!important}" if hide_text else ""))
    page.wait_for_timeout(80)
    im = np.asarray(Image.open(io.BytesIO(page.screenshot(full_page=True, clip=clip))).convert("RGB"), dtype=float) / 255
    page.evaluate("() => { const s = [...document.querySelectorAll('style')].pop(); if (s) s.remove(); }")
    return np.where(im <= 0.03928, im / 12.92, ((im + 0.055) / 1.055) ** 2.4) @ np.array([0.2126, 0.7152, 0.0722])


def v3bg_contrast(L, items, ox=0, oy=0):
    import numpy as np
    worst = (99.0, "")
    for it in items:
        x0, y0 = max(0, int(it["x"] - ox) + 1), max(0, int(it["y"] - oy) + 1)
        x1, y1 = min(L.shape[1], int(it["x"] - ox + it["w"]) - 1), min(L.shape[0], int(it["y"] - oy + it["h"]) - 1)
        if x1 <= x0 or y1 <= y0:
            continue
        lt = _lum(it["c"]); box = L[y0:y1, x0:x1]
        m = float((np.maximum(box + .05, lt + .05) / np.minimum(box + .05, lt + .05)).min())
        if m < worst[0]:
            worst = (m, it["t"])
    return worst


def v3bg_check_one(ctx):
    checks = {}
    for theme, lang, w in V3BG_COMBOS:
        c, page = v3_page(ctx, theme, lang, w, 900)
        try:
            r = page.evaluate(V3BG_ONE_JS)
            checks[f"{theme}_{lang}_{w}_body"] = ("pass" if r["bodyImg"] == "none" and r["pos"] == "fixed" and r["z"] == "-1" and r["radial"] >= 3 and r["linear"] == 1 else "fail", f"body image {r['bodyImg'][:20]}; body::before {r['pos']} z {r['z']}, {r['radial']} radial, {r['linear']} linear gradients")
            bad = [f"{s} {v['img'][:30]} {v['col']}" for s, v in r["flat"] if v and (v["img"] != "none" or v["col"] != "rgba(0, 0, 0, 0)")]
            checks[f"{theme}_{lang}_{w}_flat"] = ("pass" if not bad else "fail", f"{len(r['flat'])} elements; with own background: {bad[:3]}")
            # the glows must be painted, not only declared: hide the content and count colours on the screen
            page.evaluate("window.scrollTo(0, 3000)"); page.wait_for_timeout(200)
            page.add_style_tag(content="body > *{visibility:hidden!important}")
            from PIL import Image
            import io
            im = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
            n = len({im.getpixel((x, y)) for x in range(5, im.width, max(1, im.width // 8)) for y in range(5, im.height, 150)})
            checks[f"{theme}_{lang}_{w}_painted"] = ("pass", f"{n} colours") if n >= 8 else ("fail", f"flat screen: {n} colours")
        finally:
            c.close()
    return result("V3-BG-ONE", checks)
V3BG.append(v3bg_check_one)


def v3bg_check_nobox(ctx):
    checks = {}
    sels = (".pp-remote-intro", ".pp-ask-card", ".pp-foot-band")
    for theme, lang, w in V3BG_COMBOS:
        c, page = v3_page(ctx, theme, lang, w, 900)
        try:
            r = page.evaluate("""(sels) => sels.map(s => { const e = document.querySelector(s), cs = getComputedStyle(e), m = cs.backgroundColor.match(/[\\d.]+/g).map(Number);
              return {s, a: m.length > 3 ? m[3] : 1, bw: cs.borderTopWidth, bs: cs.borderTopStyle, bc: cs.borderTopColor, edge: getComputedStyle(document.documentElement).getPropertyValue('--edge').trim(),
                      probe: (() => { const p = document.createElement('i'); p.style.color = 'var(--edge)'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })()}; })""", list(sels))
            for x in r:
                ok = x["a"] <= 0.6 and x["bw"] == "1px" and x["bs"] == "solid" and x["bc"] == x["probe"]
                checks[f"{theme}_{lang}_{w}_{x['s']}"] = ("pass" if ok else "fail", f"alpha {x['a']}, border {x['bw']} {x['bs']} {x['bc']} (--edge {x['probe']})")
            f = page.evaluate("(() => { const cs = getComputedStyle(document.querySelector('footer.pp-foot')); return [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderTopWidth]; })()")
            checks[f"{theme}_{lang}_{w}_foot"] = ("pass" if f[0] == "0px" and f[1] == "0px" and f[2] == "0px" else "fail", f"footer radius {f[:2]}, top border {f[2]}")
            # text of the glass panels against the rendered pixels behind (and inside) them
            for s in sels:
                page.evaluate("(s) => document.querySelector(s).scrollIntoView({block: 'center', behavior: 'instant'})", s)
                page.wait_for_timeout(700)    # the section reveal (pp-rv) must have finished moving the text
                items = page.evaluate("""(s) => { const root = document.querySelector(s), out = [], w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
                  for (let n; (n = w.nextNode());) { if (!n.nodeValue.trim()) continue; const e = n.parentElement, cs = getComputedStyle(e);
                    if (cs.display === 'none' || cs.visibility === 'hidden' || e.closest('[hidden], svg, [aria-hidden="true"]')) continue;
                    const rg = document.createRange(); rg.selectNodeContents(n); const b = rg.getBoundingClientRect(); if (b.width < 2 || b.height < 2) continue;
                    out.push({t: n.nodeValue.trim().slice(0, 24), c: cs.color.match(/[\\d.]+/g).slice(0, 3).map(Number), x: b.left + scrollX, y: b.top + scrollY, w: b.width, h: b.height}); }
                  return out; }""", s)
                box = page.evaluate("(s) => { const r = document.querySelector(s).getBoundingClientRect(); return {x: Math.max(0, r.left + scrollX), y: r.top + scrollY, width: Math.min(r.width, document.documentElement.clientWidth), height: r.height}; }", s)
                L = v3bg_shot(page, True, box)
                m, t = v3bg_contrast(L, items, box["x"], box["y"])
                checks[f"{theme}_{lang}_{w}_{s}_contrast"] = ("pass" if m >= 4.5 else "fail", f"lowest text contrast {m:.2f} ({t!r})")
        finally:
            c.close()
    return result("V3-BG-NOBOX", checks)
V3BG.append(v3bg_check_nobox)


def v3bg_check_edges(ctx):
    import numpy as np
    checks = {}
    for theme, lang, w in V3BG_COMBOS:
        c, page = v3_page(ctx, theme, lang, w, 900)
        try:
            tops = page.evaluate("""() => [...document.querySelectorAll('main > section[id]:not(#overview), footer.pp-foot')].map(e => [e.id || 'footer', Math.round(e.getBoundingClientRect().top + scrollY)])""")
            # cards, tiles, panels and buttons (own background, border or shadow) are hidden: the step is judged on what the sections and the footer paint themselves
            page.evaluate("""() => { for (const e of document.querySelectorAll('main *, footer *')) { const cs = getComputedStyle(e);
              if (cs.boxShadow !== 'none' || cs.backgroundImage !== 'none' || cs.borderTopWidth !== '0px' || cs.backgroundColor !== 'rgba(0, 0, 0, 0)') e.style.setProperty('visibility', 'hidden', 'important'); } }""")
            L = v3bg_shot(page, True) ** (1 / 2.2) * 255    # perceptual lightness: a step between two dark navies counts as much as one between two lights
            W = L.shape[1]; worst = (0.0, "")
            for name, y in tops:
                for fx in (.25, .5, .75):
                    x = int(W * fx)
                    if y < 8 or y + 8 > L.shape[0]:
                        continue
                    step = abs(float(np.median(L[y - 8:y, x])) - float(np.median(L[y:y + 8, x])))
                    if step > worst[0]:
                        worst = (step, f"{name} at {int(fx * 100)}%")
            checks[f"{theme}_{lang}_{w}"] = ("pass" if worst[0] < 6 else "fail", f"{len(tops)} boundaries; largest luminance step {worst[0]:.1f} of 255 ({worst[1]})")
        finally:
            c.close()
    return result("V3-BG-EDGES", checks)
V3BG.append(v3bg_check_edges)


def v3bg_check_text(ctx):
    checks = {}
    for theme, lang, w in V3BG_COMBOS:
        c, page = v3_page(ctx, theme, lang, w, 900)
        try:
            items = page.evaluate(V3BG_TEXT_JS, V3BG_TEXTS)
            L = v3bg_shot(page, True)
            m, t = v3bg_contrast(L, items)
            checks[f"{theme}_{lang}_{w}"] = ("pass" if m >= 4.5 and len(items) >= 10 else "fail", f"{len(items)} texts outside cards; lowest contrast {m:.2f} ({t!r})")
        finally:
            c.close()
    return result("bg_text_contrast", checks)
V3BG.append(v3bg_check_text)


def v3bg_check_pages(ctx):
    checks = {}
    for name in ("404", "50x"):
        for scheme in ("light", "dark"):
            c = ctx.browser.new_context(viewport={"width": 1024, "height": 700}, color_scheme=scheme)
            page = c.new_page()
            try:
                page.goto((ROOT / f"assets/pages/{name}.html").as_uri())
                img = page.evaluate("getComputedStyle(document.body, '::before').backgroundImage")
                n = img.count("radial-gradient")
                L = v3bg_shot(page, True)
                items = page.evaluate("""() => [...document.querySelectorAll('h1, p, a')].map(e => { const cs = getComputedStyle(e), rg = document.createRange(); rg.selectNodeContents(e); const r = rg.getBoundingClientRect();
                  return {t: e.textContent.trim().slice(0, 20), c: cs.color.match(/[\\d.]+/g).slice(0, 3).map(Number), x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height}; })""")
                # text inside the card sits on the card surface: the page background shows only outside main; both are judged on rendered pixels
                m, t = v3bg_contrast(L, items)
                scripts = page.evaluate("document.querySelectorAll('script').length")
                checks[f"{name}_{scheme}"] = ("pass" if n >= 2 and m >= 4.5 and scripts == 0 else "fail", f"{n} radial gradients, lowest contrast {m:.2f} ({t!r}), {scripts} scripts")
            finally:
                c.close()
    return result("V3-BG-PAGES", checks)
V3BG.append(v3bg_check_pages)


def v3bg_check_perf(ctx):
    """The glows sit on a fixed viewport layer: a double click on a FAQ question (open, close 40 ms later) must have its answer hidden within 450 ms (the 12000 px body gradient took 1000-1600 ms)."""
    c, page = v3_page(ctx, "light", "fa", 1280, 900)
    try:
        page.emulate_media(reduced_motion="no-preference")
        r = page.evaluate("""async () => { const b = document.querySelectorAll('button[data-onclick^="toggleFaq"]')[0], a = b.nextElementSibling;
          b.click(); await new Promise(r => setTimeout(r, 40)); b.click(); const t0 = performance.now();
          while (getComputedStyle(a).display !== 'none' && performance.now() - t0 < 5000) await new Promise(r => requestAnimationFrame(r));
          return Math.round(performance.now() - t0); }""")
        bp = page.evaluate("() => { const b = getComputedStyle(document.body), p = getComputedStyle(document.body, '::before'); return [b.backgroundImage, p.position, (p.backgroundImage.match(/radial-gradient/g) || []).length]; }")
        checks = {"faq_double_click_ms": ("pass" if r < 450 else "fail", f"{r} ms (limit 450)"),
                  "body_image_none": ("pass" if bp[0] == "none" else "fail", bp[0][:40]),
                  "layer_fixed": ("pass" if bp[1] == "fixed" and bp[2] >= 3 else "fail", f"{bp[1]}, {bp[2]} radial gradients")}
    finally:
        c.close()
    return result("V3-BG-PERF", checks)
V3BG.append(v3bg_check_perf)

# ---------- end V3 phase 3: background ----------


def run_v3bg(ctx):
    out = []
    for f in V3BG:
        try:
            out.append(f(ctx))
        except Exception as e:
            out.append({"id": f.__name__, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:300]})
    return out


# ----------------------------------------------------------------------------------------------- human check (task 6)
# The static server answers GET /api/human-check with a real SHA-256 puzzle (answer 7, maxNumber 50); the POST routes are mocked, so the
# check here is the client side: each guarded call carries a well-formed x-human-check header whose number solves its puzzle, and the
# status line shows while a solve runs (3 lines: both request posts and the Enter-submitted track; the code window's own first send has
# no pressed button or form, so it shows none). Solve time: a real puzzle at the default difficulty (100000) with the real worker file,
# CPU throttled 4x (CDP), under 3000 ms.
HC_SEEN_JS = """(() => { window.__hcSeen = [];
  new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => { if (n.nodeType === 1 && n.tagName === 'SPAN' && n.getAttribute('aria-live') === 'polite')
    queueMicrotask(() => { if (n.textContent) window.__hcSeen.push(n.textContent); }); }))).observe(document, {childList: true, subtree: true}); })();"""
HC_SECRET = 98000
HC_BUDGET_MS = 3000
HC_SOLVE_JS = r"""async ([secret, maxNumber, workerUrl]) => {
  const enc = new TextEncoder(), hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
  const salt = 'expires=9999999999&' + Math.random().toString(36).slice(2);
  const p = {algorithm: 'SHA-256', salt, maxNumber, signature: 'smoke', challenge: hex(await crypto.subtle.digest('SHA-256', enc.encode(salt + secret)))};
  const t0 = performance.now();
  const n = await new Promise((res, rej) => { const w = new Worker(workerUrl); w.onmessage = e => { w.terminate(); res(e.data.number); }; w.onerror = () => rej(new Error('worker')); w.postMessage(p); });
  return {number: n, ms: performance.now() - t0}; }"""


def hc_flows(ctx):
    tid = "HC-flows"
    c = None
    for a in _allow(ctx, _http_allow(tid, 401, "api/requests", "Unauthorized")):   # the mocked PHONE_CODE_REQUIRED
        Health.expect(tid, *a)
    try:
        c, page, health = ctx.page(1280, 900, test_id=tid)
        page.__tid = tid
        page.set_default_timeout(4000)
        page.add_init_script(HC_SEEN_JS)
        posts, state = [], {"req": 0}
        def post(path, fn):
            def h(r):
                if r.request.method != "POST": return r.fallback()
                posts.append((path, r.request.headers.get("x-human-check"))); fn(r)
            c.route(f"{ctx.site.origin}{path}", h)
        def req(r):
            state["req"] += 1
            r.fulfill(status=401, json={"message": "PHONE_CODE_REQUIRED"}) if state["req"] == 1 else r.fulfill(status=201, json={"code": "PC-ABC123"})
        post("/api/requests", req)
        post("/api/auth/phone-number/send-otp", lambda r: r.fulfill(status=200, json={}))
        post("/api/auth/phone-number/verify", lambda r: r.fulfill(status=200, json={"user": {"name": "Sara"}}))
        post("/api/requests/track", lambda r: r.fulfill(status=200, json={"status": "in_progress", "publicNote": "ok"}))
        c.route(f"{ctx.site.origin}/api/human-check", lambda r: (time.sleep(0.4), r.fallback())[1])   # long enough to see the status line
        page.goto(ctx.site.url(), wait_until="load"); settle(page); page.evaluate(FP_JS)
        _fill_remote(page)
        page.click("#remoteSubmitBtn")
        poll(page, "() => __w2fp.shown('phoneCodeModal')", 4000)
        page.fill("#phoneCodeInput", "123456"); page.click("#phoneCodeSubmit")
        done = poll(page, "() => /PC-ABC123/.test(document.body.innerText)", 6000)
        before_track = page.evaluate("() => window.__hcSeen.length")
        page.evaluate("() => openTrackingModal()"); poll(page, "() => __w2fp.shown('trackingModal')", 1500)
        page.fill("#trackingSearchInput", "PC-ABC123"); page.fill("#trackingLast4Input", "4567")
        page.press("#trackingLast4Input", "Enter")                       # Enter-submit: focus is in a field, the line sits at the form's submit button
        shown = poll(page, "() => !document.getElementById('trackingResultCard').classList.contains('hidden')", 6000)
        seen = page.evaluate("() => window.__hcSeen")
        paths = [p for p, _ in posts]
        bad = []
        for pth, h in posts:
            if pth == "/api/auth/phone-number/verify": continue
            try:
                d = json.loads(base64.b64decode(h)); ok = d["number"] == 7 and hashlib.sha256((d["salt"] + "7").encode()).hexdigest() == d["challenge"]
            except Exception: ok = False
            if not ok: bad.append((pth, h))
        checks = {"guarded_calls_sent": _ck(paths.count("/api/auth/phone-number/send-otp") == 1 and paths.count("/api/requests") == 2 and paths.count("/api/requests/track") == 1, str(paths)),
                  "header_solves_puzzle": _ck(not bad and len(posts) == 5, f"bad {bad}"),
                  "verify_has_no_header": _ck(all(h is None for p_, h in posts if p_ == "/api/auth/phone-number/verify"), "verify carries none"),
                  "request_filed_and_tracked": _ck(done and shown, f"filed {done}, tracked {shown}"),
                  "status_line_shown": _ck(len(seen) == 4 and set(seen) == {"در حال بررسی…"}, f"{len(seen)} lines: {sorted(set(seen))}"),
                  "status_line_enter_submit": _ck(len(seen) > before_track, f"{before_track} before track, {len(seen)} after"),
                  "status_line_removed": _ck(page.evaluate("() => !document.querySelector('span[aria-live=polite].text-brand-gray')"), "none left")}
        checks["health"] = health_check(health.finish())[0]
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def hc_solve_time(ctx):
    tid = "HC-solve-time"
    c = None
    try:
        c = ctx.browser.new_context(viewport={"width": 375, "height": 800})
        page = c.new_page()
        page.goto(ctx.site.origin + "/assets/js/site/human-check-worker.js")      # same origin as the worker file; no page scripts
        arg = [HC_SECRET, 100000, "/assets/js/site/human-check-worker.js"]
        cold = page.evaluate(HC_SOLVE_JS, arg)                                       # unthrottled
        cdp = c.new_cdp_session(page)
        cdp.send("Emulation.setCPUThrottlingRate", {"rate": 4})
        r = page.evaluate(HC_SOLVE_JS, arg)
        cdp.send("Emulation.setCPUThrottlingRate", {"rate": 1})
        print(f"  human check solve at maxNumber 100000, secret {HC_SECRET}, CPU x4: {r['ms']:.0f} ms (unthrottled {cold['ms']:.0f} ms)")
        return result(tid, {"solved_right_number": _ck(r["number"] == HC_SECRET, str(r["number"])),
                            # CDP throttling does not slow a Worker thread (measured: ~1.1x), so the unthrottled worker time x4 stands in for a 4x slower phone
                            "under_budget_scaled_x4": _ck(cold["ms"] * 4 < HC_BUDGET_MS, f"{cold['ms']:.0f} ms unthrottled x 4 = {cold['ms'] * 4:.0f} ms, budget {HC_BUDGET_MS}"),
                            "under_budget": _ck(r["ms"] < HC_BUDGET_MS, f"{r['ms']:.0f} ms throttled x4, budget {HC_BUDGET_MS}; {cold['ms']:.0f} ms unthrottled")})
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def run_humancheck(ctx):
    return [hc_flows(ctx), hc_solve_time(ctx)]


# ----------------------------------------------------------------------------------------------- urgent option (money project 5)
def urg_flows(ctx, lang):
    """The «urgent» switch on the remote form: hidden while nobody is free or the option is off; sends urgent; too little credit offers
    buying or sending without it (new clientKey, same fields); it is off again after a sent request."""
    tid = f"URG-flows-{lang}"
    c = None
    for a in _allow(ctx, _http_allow(tid, 409, "api/requests", "Conflict")):   # the mocked NOT_ENOUGH_CREDITS
        Health.expect(tid, *a)
    try:
        c, page, health = ctx.page(375, 800, lang=lang, test_id=tid)
        page.__tid = tid
        page.set_default_timeout(4000)
        pres = {"online": 3, "freeNow": 0, "urgentFeeCredits": 30, "urgentMinutes": 15}
        posts, accept, have = [], {"urgent": False}, [40]
        c.route(f"{ctx.site.origin}/api/customer/credit-check", lambda r: r.fulfill(status=200, json={"available": have[0], "freeUrgent": False, "paying": False}))
        def req(r):
            if r.request.method != "POST": return r.fallback()
            b = json.loads(r.request.post_data); posts.append(b)
            r.fulfill(status=409, json={"message": "NOT_ENOUGH_CREDITS"}) if b.get("urgent") and not accept["urgent"] else r.fulfill(status=201, json={"code": "PC-ABC123"})
        c.route(f"{ctx.site.origin}/api/requests", req)
        c.route(f"{ctx.site.origin}/api/presence", lambda r: r.fulfill(status=200, json=pres))
        page.goto(ctx.site.url("?lang=en" if lang == "en" else ""), wait_until="load"); settle(page); page.evaluate(FP_JS)
        SHOWN = "() => __w2fp.shown('remoteUrgentRow')"
        _fill_remote(page)
        page.evaluate("() => refreshPresence()"); busy = not page.evaluate(SHOWN)
        pres.update(freeNow=1, urgentFeeCredits=0); page.evaluate("() => refreshPresence()"); off = not page.evaluate(SHOWN)
        pres.update(urgentFeeCredits=30); page.evaluate("() => refreshPresence()")
        shown = poll(page, SHOWN, 2000)
        text = page.evaluate("() => document.getElementById('remoteUrgentText').textContent.trim()")
        want = {"fa": "درخواست فوری — ۳۰ اعتبار، کارشناس تا ۱۵ دقیقه جواب می‌دهد؛ اگر نه، اعتبار برمی‌گردد.",
                "en": "Urgent request — 30 credits. A technician answers within 15 minutes, or you get the credits back."}[lang]
        page.locator("#remoteUrgentCheck").check()
        pres.update(freeNow=0); page.evaluate("() => refreshPresence()"); kept = page.evaluate(SHOWN)   # a tick is never dropped silently
        fits = page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
        if ctx.shots: page.locator("#remoteUrgentRow").scroll_into_view_if_needed(); page.screenshot(path=f"{ctx.shots}/urgent-{lang}.png")
        have[0] = 10   # spent meanwhile: the server refuses at sending
        page.click("#remoteSubmitBtn")
        short = poll(page, "() => __w2fp.shown('remoteCredit') && document.getElementById('remoteCredit').dataset.step === 'short'", 5000)
        one_message = not page.evaluate("() => __w2fp.shown('remoteSubmitError')")
        href = page.evaluate("() => document.querySelector('#remoteCredit a').getAttribute('href')")
        if ctx.shots: page.locator("#remoteCredit").scroll_into_view_if_needed(); page.screenshot(path=f"{ctx.shots}/urgent-short-{lang}.png")
        page.click("#remoteCredit button"); page.click("#remoteSubmitBtn")
        filed = poll(page, "() => __w2fp.shown('remoteSuccessView')", 5000)
        clean = page.evaluate("() => !document.getElementById('remoteUrgentCheck').checked && !__w2fp.shown('remoteCredit') && !__w2fp.shown('remoteUrgentRow')")
        NEXT = "() => document.getElementById('remoteSuccessNext').textContent"
        plain = page.evaluate(NEXT)
        # a paid one: the success screen repeats the promise; tracking shows it, then the miss
        accept["urgent"] = True; have[0] = 40; pres.update(freeNow=1)
        page.evaluate("() => { closeRemoteModal(); return refreshPresence(); }")
        _fill_remote(page); page.locator("#remoteUrgentCheck").check(); page.click("#remoteSubmitBtn")
        poll(page, "() => __w2fp.shown('remoteSuccessView')", 5000)
        promise = page.evaluate(NEXT)
        nextok = plain != promise and {"fa": "۱۵ دقیقه", "en": "15 minutes"}[lang] in promise and "15" not in plain and "۱۵" not in plain
        tr = {"status": "new", "publicNote": None, "appointment": None, "urgentUntil": "2099-01-01T10:30:00Z", "urgentMissed": False}
        c.route(f"{ctx.site.origin}/api/requests/track", lambda r: r.fulfill(status=200, json=tr))
        TR = "() => __w2fp.shown('trackUrgentRow') ? document.getElementById('trackUrgentRow').textContent.trim() : ''"
        def track():
            page.evaluate("async () => { document.getElementById('trackingSearchInput').value = 'PC-ABC123'; document.getElementById('trackingLast4Input').value = '0000'; await searchTrackingTicket(); }")
            return page.evaluate(TR)
        page.evaluate("() => { closeRemoteModal(); openTrackingModal(); }")
        t1 = track(); tr.update(urgentUntil=None, urgentMissed=True); t2 = track(); tr.update(urgentMissed=False); t3 = track()
        trok = {"fa": "۱۴:۰۰", "en": "14:00"}[lang] in t1 and bool(t2) and t2 != t1 and t3 == ""
        a, b = (posts + [{}, {}])[:2]
        same = {k: v for k, v in a.items() if k not in ("urgent", "clientKey")} == {k: v for k, v in b.items() if k != "clientKey"}
        checks = {"hidden_when_nobody_free": _ck(busy, str(busy)), "hidden_when_off": _ck(off, str(off)),
                  "shown_with_copy": _ck(shown and text == want, text), "no_sideways_scroll": _ck(fits, str(fits)),
                  "sends_urgent": _ck(a.get("urgent") is True, str(a)[:200]),
                  "short_credit_offer": _ck(short and one_message and "/dashboard/my/credits" in (href or ""), f"shown {short}, alone {one_message}, link {href}"),
                  "kept_while_ticked": _ck(kept, str(kept)), "promise_on_success": _ck(nextok, promise), "tracking": _ck(trok, f"{t1} | {t2} | {t3}"),
                  "resend_without": _ck(len(posts) == 3 and "urgent" not in b and same and a.get("clientKey") != b.get("clientKey"), str(b)[:200]),
                  "filed_and_reset": _ck(filed and clean, f"filed {filed}, reset {clean}")}
        checks["health"] = health_check(health.finish())[0]
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def visit_fee(ctx, lang):
    """The home-visit fee in the booking window: shown with its rules and a buy link when «کارشناس پیش من بیاید» is chosen, taken from the
    server's setting, repeated in the summary's cost line; nothing for the office choice or a free visit."""
    tid = f"URG-visit-fee-{lang}"
    c = None
    try:
        c, page, health = ctx.page(375, 800, lang=lang, test_id=tid)
        page.__tid = tid
        page.set_default_timeout(4000)
        pres = {"online": 3, "freeNow": 0, "urgentFeeCredits": 30, "urgentMinutes": 15, "visitFeeCredits": 50}
        c.route(f"{ctx.site.origin}/api/presence", lambda r: r.fulfill(status=200, json=pres))
        page.goto(ctx.site.url("?lang=en" if lang == "en" else ""), wait_until="load"); settle(page); page.evaluate(FP_JS)
        W = {"fa": ["هزینهٔ آمدن کارشناس ۵۰ اعتبار (۳۵۰٬۰۰۰ تومان) است.", "۵۰ اعتبار برای آمدن کارشناس؛ هزینهٔ کار بعد از بررسی دستگاه با تو هماهنگ می‌شود", "بعد از بررسی دستگاه با تو هماهنگ می‌شود", "۴۰ اعتبار (۲۸۰٬۰۰۰ تومان)"],
             "en": ["A home visit costs 50 credits (350,000 Toman).", "50 credits for the visit; the price of the work is agreed with you after the device is checked", "Agreed with you after the device is checked", "40 credits (280,000 Toman)"]}[lang]
        page.evaluate("async () => { await refreshPresence(); openBookingModal(); }"); poll(page, "() => __w2fp.shown('bookingModal')", 1500)
        SHOWN, TEXT = "() => __w2fp.shown('bookVisitFee')", "() => document.getElementById('bookVisitFeeText').textContent.trim()"
        PRICE = "() => { goToBookingStep(3); const p = document.getElementById('bookSummaryPriceText').textContent.trim(), b = __w2fp.shown('bookSummaryBuy'); goToBookingStep('where'); return [p, b]; }"
        FITS = "() => document.documentElement.scrollWidth <= innerWidth"
        page.evaluate("() => goToBookingStep('where')")
        office = [page.evaluate(SHOWN), page.evaluate(PRICE)]
        page.locator('input[name="bookVisitChoice"][value="visit"]').check()
        shown, text, fits1 = poll(page, SHOWN, 1500), page.evaluate(TEXT), page.evaluate(FITS)
        href = page.evaluate("() => document.querySelector('#bookVisitFee a').getAttribute('href')")
        if ctx.shots: page.locator("#bookVisitFee").scroll_into_view_if_needed(); page.screenshot(path=f"{ctx.shots}/visit-fee-{lang}.png")
        price = page.evaluate(PRICE)
        page.evaluate("() => goToBookingStep(3)"); fits3 = page.evaluate(FITS)
        if ctx.shots: page.locator("#bookSummaryPriceText").scroll_into_view_if_needed(); page.screenshot(path=f"{ctx.shots}/visit-fee-summary-{lang}.png")
        page.evaluate("() => goToBookingStep('where')")
        pres.update(visitFeeCredits=40); page.evaluate("() => refreshPresence()"); changed = page.evaluate(TEXT)
        pres.update(visitFeeCredits=0); page.evaluate("() => refreshPresence()"); free = [page.evaluate(SHOWN), page.evaluate(PRICE)]
        checks = {"office_says_nothing": _ck(office == [False, [W[2], False]], str(office)), "visit_shows_fee_and_rules": _ck(shown and text.startswith(W[0]) and len(text) > 200, text),
                  "buy_link": _ck("/dashboard/my/credits" in (href or ""), str(href)), "summary_line": _ck(price == [W[1], True], str(price)),
                  "follows_the_setting": _ck(W[3] in changed, changed[:120]), "free_visit_says_nothing": _ck(free == [False, [W[2], False]], str(free)),
                  "no_sideways_scroll": _ck(fits1 and fits3, f"{fits1} {fits3}")}
        checks["health"] = health_check(health.finish())[0]
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def run_urgent(ctx):
    return [urg_flows(ctx, "fa"), urg_flows(ctx, "en"), visit_fee(ctx, "fa"), visit_fee(ctx, "en")]


# ----------------------------------------------------------------------------------------------- registry and CLI
GROUPS = {name: None for name in GROUP_NAMES}      # None = not built yet (later tasks)
NARROWABLE = {"focus", "visibility", "probes", "blocked", "partial", "recovery"}
GROUPS.update({"matrix": run_matrix, "focus": run_focus, "visibility": run_visibility, "header": run_header, "zoom": run_zoom, "perf": run_perf,
               "probes": run_probes, "hero": run_hero, "tiles": run_tiles, "tabs": run_tabs, "remote": run_remote, "ai": run_ai, "plans": run_plans, "office": run_office, "faq": run_faq, "consent": run_consent, "layers": run_layers, "lang": run_lang, "production": run_production, "loader": run_loader, "direction_mirror": run_direction_mirror, "blocked": run_blocked, "partial": run_partial, "recovery": run_recovery, "v3shell": run_v3shell, "v3sections": run_v3sections, "v3bg": run_v3bg, "aifail": run_aifail, "drawer": run_drawer, "humancheck": run_humancheck, "urgent": run_urgent, "booking": run_booking, "map": run_map, "credit": run_credit})


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--target", choices=("dev", "prod"), default="dev")
    ap.add_argument("--only", help="comma-separated groups: " + ",".join(GROUP_NAMES))
    ap.add_argument("--shots", metavar="DIR")
    ap.add_argument("--out", default="reports/w2_smoke.json")
    ap.add_argument("--coverage", action="store_true")
    ap.add_argument("--ids", help="comma-separated result-id prefixes to narrow the focus, visibility, probes, blocked, partial or recovery "
                                  "groups, e.g. F-,V-13, FR-fa-light, S-09, S-04-P2, Q-05 (a narrowed run says so in its report; 3a acceptance needs all 25 V runs)")
    a = ap.parse_args()
    if a.coverage:
        cov = coverage()
        out = ROOT / "reports/w2_coverage.json"; out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(cov, ensure_ascii=False, indent=1), encoding="utf-8")
        for k, v in cov["generated"].items():
            print(f"  {k}: {v}" + ("" if v == cov["spec"][k] else f"   (spec: {cov['spec'][k]})"))
        print(f"spec table rows cross-checked: {cov['spec_rows_checked']}")
        print("COVERAGE: " + ("matches the section 12 table" if cov["match"] else "SPECIFICATION DEFECT: " + "; ".join(cov["specification_defects"])) + f" -> {out}")
        return 0 if cov["match"] else 1
    names = [n.strip() for n in a.only.split(",")] if a.only else [n for n, f in GROUPS.items() if f]
    for n in names:
        if n not in GROUPS:
            print(f"unknown group {n!r}; groups: {', '.join(GROUP_NAMES)}"); return 2
        if GROUPS[n] is None:
            print(f"group {n!r} is not built yet (part 2b/2c); refusing to skip it silently"); return 2
    if a.ids:
        if set(names) - NARROWABLE:
            print(f"--ids narrows only the {', '.join(sorted(NARROWABLE))} groups; pass --only with those"); return 2
        global IDS
        IDS = tuple(p.strip() for p in a.ids.split(",") if p.strip())
        known = (list(F_EXPECTED) + ["FC-01"] + [f"FR-{l}-{t}-{w}" for l, t, w in _site_states()] if "focus" in names else []) + \
                (list(V_RUNS) + list(V_REGRESSION) + ["V-12-page-step", "3a-acceptance"] + [f"VIS-{l}-{t}-{w}" for l, t, w in _site_states()]
                 if "visibility" in names else []) + \
                (list(PROBES) if "probes" in names else []) + \
                ([t[0] for t in failure_tests() if t[2] != "partial"] if "blocked" in names else []) + \
                (["P-k-record"] + [t[0] for t in failure_tests() if t[2] == "partial"] if "partial" in names else []) + \
                (list(Q_SEQ) if "recovery" in names else [])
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
            print("legend: PASS* = pass with spec deviation (a recorded deviation, never counted as a plain pass)")
            for n in names:
                print(f"== {n}", flush=True)
                res = GROUPS[n](ctx); report["groups"][n] = res
                for r in res:
                    print(f"  {('PASS*' if r['status'] == 'pass with spec deviation' else r['status'].upper()):4} {r['id']}" + (f"  [{', '.join(r['failed_checks'])}]" if r["failed_checks"] else "") + (f"  {r['error']}" if r.get("error") else ""))
            ctx.browser.close()
    finally:
        site.close()
        if tmp: tmp.cleanup()
    report["redirects_seen"] = REDIRECTS_SEEN
    print(f"redirects seen (category 6): {len(REDIRECTS_SEEN)}" + "".join(f"\n  {r['status']} {r['test']}: {r['source']} -> {r['location']} ({'expected (f-entry)' if r['listed'] else 'unexpected'})" for r in REDIRECTS_SEEN[:20]))
    report["manual"] = [m for res in report["groups"].values() for r in res for m in r.get("manual", [])]
    out = Path(a.out); out = out if out.is_absolute() else ROOT / out
    out.parent.mkdir(parents=True, exist_ok=True); out.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    total = fail = na = dev = 0
    for n, res in report["groups"].items():
        f = sum(r["status"] == "fail" for r in res); x = sum(r["status"] == "n/a" for r in res); d = sum(r["status"] == "pass with spec deviation" for r in res)
        total += len(res); fail += f; na += x; dev += d
        print(f"{n}: {len(res) - f - x - d} pass" + (f", {d} pass with spec deviation" if d else "") + f", {f} fail" + (f", {x} not applicable" if x else "") + f" of {len(res)}")
    print(f"manual review items: {len(report['manual'])}")
    print(f"SMOKE: {total - fail - na - dev} passed, {dev} passed with spec deviation, {fail} failed" + (f", {na} not applicable (feature not built yet)" if na else "") + f" -> {out}")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
