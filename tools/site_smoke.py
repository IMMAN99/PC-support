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
import argparse, datetime, functools, http.server, io, json, math, os, re, subprocess, sys, tempfile, threading, time, urllib.parse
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
               "recovery", "layers", "hero", "tiles", "tabs", "remote", "ai", "plans", "office", "faq", "consent", "perf", "links")

# ----------------------------------------------------------------------------------------------- health
CATEGORIES = ("pageerror", "onerror", "console_error", "console_warning", "requestfailed", "http", "missing_asset", "unhandledrejection")
CATEGORY_TITLES = {"pageerror": "page errors", "onerror": "window.onerror", "console_error": "console errors",
                   "console_warning": "console warnings", "requestfailed": "failed requests", "http": "HTTP >= 400 or redirect",
                   "missing_asset": "missing assets", "unhandledrejection": "unhandled rejections"}
EXPECTED = []          # Expected(test_id, category, exact, source, reason); anything not listed fails (spec 13)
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
        if self.lang == "en":
            need.add(self.origin + "/assets/i18n/en.js")
        failed = {i["key"] for i in self.items["requestfailed"]}
        for u in sorted(need):
            if u.startswith(self.origin) and self.responses.get(u) != 200:
                self._add("missing_asset", f"{u} -> {self.responses.get(u, 'request failed' if u in failed else 'not requested')}", self._path(u))
        if self.lang != "en":
            for u in self.responses:
                if u.split("?")[0].endswith("/assets/i18n/en.js"):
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
# Decision 10: in the light theme, controls inside these navy areas carry the dark ring pair.
NAVY_SCOPE = "html:not(.dark) :is(.pp-hdr, .pp-cta-navy, .pp-remote-intro, .pp-ask-card, .pp-foot, #aiFloatingLauncherBtn)"   # site.css, same selector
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

FOCUS_LIB = r"""() => { const NAVY_SCOPE = """ + json.dumps(NAVY_SCOPE) + r"""; if (window.__w2f) return true; const F = window.__w2f = {regs: [], saved: {}, ids: new WeakMap(), n: 0};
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
            navy: F.el.matches(NAVY_SCOPE + ', ' + NAVY_SCOPE + ' *')}; };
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
    inner, outer = RING["dark" if navy else theme]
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


def ring_pixels(img, rs, comp):
    """Evidence 2, rendered pixels: A, B1, B2, S at 3 points per side placed from the computed geometry; adjacency rule and
    band-to-band. Result pass / fail / inconclusive (spread > 10% luminance along a side, or a control < 12 px). A fully round side
    is judged at its apex only (spec v2.4.11 3.1)."""
    b1, b2, _ = ring_geometry(rs)
    box, rad = rs["box"], rs["radius"]
    w, h = box[2] - box[0], box[3] - box[1]
    outer = b2[1] if b2 else (b1[1] if b1 else 0)
    dist = {"A": None, "B1": (b1[0] + b1[1]) / 2 if b1 else None, "B2": (b2[0] + b2[1]) / 2 if b2 else None, "S": outer + 2}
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
    "S-02": {"file": "assets/js/ai/guide-knowledge.js"},
    "S-03": {"file": "assets/js/ai/local-guide.js"},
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
P_K = {("S-04", "P2"): (2, 5), ("S-05", "P2"): (1, 3), ("S-08", "P2"): (1, 1), ("S-09", "P2"): (21, 42), ("S-09", "P3"): (64, 129)}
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
    "FP-THEME-KEEP": ((1280,), None), "FP-LANG-BTN": ((375, 1280), "task 16"), "FP-LANG-URL": ((375, 1280), "task 16"),
    "FP-FORM": ((375, 1280), "task 18 (section 5.8 messages)"),
}
FP_STORAGE = {"FP-CONSENT-SHOW": "none", "FP-CONSENT-ACT": "none", "FP-THEME-KEEP": "prefs"}   # default: consent record, prefs off

# Step 10 record: the binding of each probe's first-step control (data-on* = dispatched by actions.js; addEventListener = bound by
# the named file). The probes group re-reads it from the page and fails on a difference. "-" = no script control (CSS or markup).
BINDING = {"FP-NAV-LINK": "- (native anchor)", "FP-NAV-MENU": "data-on* (#mobileMenuBtn toggleMobileMenu)", "FP-HDR-STICKY": "- (CSS)",
           # FP-LOGIN: mixed. app.js initLoginMenu binds mouseenter (opens), focusout, outside click and Esc with addEventListener; the click
           # itself is data-onclick. A pointer click works without actions.js (the hover opens it); Enter/Space on the button doesn't.
           "FP-LOGIN": "data-on* click/Enter (#loginBtn toggleLoginMenu) + addEventListener hover, focusout, Esc (app.js initLoginMenu)", "FP-LINK": "- (markup)", "FP-AI": "data-on* (#aiAnalyzeBtn runAiTextDiagnosis)",
           "FP-DRAWER": "data-on* (#aiFloatingLauncherBtn toggleAiDrawer)", "FP-TABS": "addEventListener (app.js initTabs)",
           "FP-REMOTE": "data-on* (#remoteRequestHeaderCta openRemoteModal)", "FP-WIN": "data-on* (openBookingModal; the legal window: hashchange in app.js)",
           "FP-FAQ": "data-on* (faqFilter)", "FP-OFFICE": "addEventListener (app.js initTabs on #officeTabs)",
           "FP-CALC": "data-on* (#creditCalcInput data-oninput updateCreditCalc)", "FP-CONSENT-SHOW": "- (consent.js start)",
           "FP-CONSENT-ACT": "data-on* (#consentAccept consentChoose)", "FP-THEME-SWITCH": "data-on* (#themeToggleBtn cycleThemeMode)",
           "FP-THEME-KEEP": "data-on* (#themeToggleBtn cycleThemeMode)"}
BINDING_SEL = {"FP-NAV-MENU": "#mobileMenuBtn", "FP-LOGIN": "#loginBtn", "FP-AI": "#aiAnalyzeBtn", "FP-DRAWER": "#aiFloatingLauncherBtn",
               "FP-TABS": "#helpTab-hard", "FP-REMOTE": "#remoteRequestHeaderCta", "FP-WIN": '[data-onclick*="openBookingModal"]',
               "FP-FAQ": '#faqFilters [data-cat="remote"]', "FP-OFFICE": "#officeTab-visit", "FP-CALC": "#creditCalcInput",
               "FP-CONSENT-ACT": "#consentAccept", "FP-THEME-SWITCH": "#themeToggleBtn", "FP-THEME-KEEP": "#themeToggleBtn"}
# Recorded spec deviations: a probe that passes only under a deviation reports its own status, never a plain pass.
PROBE_DEVIATION = {"FP-REMOTE": "D8: empty submit shows the browser's native validation message on the first invalid field (focused), not inline errors"}
DATA_ON = tuple(p for p, b in BINDING.items() if b.startswith("data-on*"))
# Decision 9 (b): probes that interact with the 3 hidden .rise blocks, with the control inside one (HTML lines 681, 888, 953).
MOTION_B = {"FP-AI": "#aiAnalyzeBtn", "FP-CALC": "#benchBtnHdd"}

# FP-CALC expected outputs, recorded in task 2 on the clean site (section 13 "expected values recorded in task 2").
CALC_INPUTS = ("0", "abc", "120", "۱۲۰")
CALC_BASELINE = {"credit 0": "عددی بین ۳۰ و ۳٬۰۰۰ بنویس", "credit abc": "عددی بین ۳۰ و ۳٬۰۰۰ بنویس", "credit 120": "۸۴۰٬۰۰۰ تومان",
                 "credit ۱۲۰": "۸۴۰٬۰۰۰ تومان", "bench Hdd": "۵۵ ثانیه | ۱۸٫۵ ثانیه | ۱۱۰ MB/s", "bench Sata": "۱۴ ثانیه | ۴٫۲ ثانیه | ۵۵۰ MB/s",
                 "bench Nvme": "۷ ثانیه | ۲٫۴ ثانیه | ۵٬۰۰۰ MB/s", "bottleneck score": "۳۰٪"}   # recorded 2026-11-04, 375 and 1280 identical

# Owner decision 8, answered (a) on 2026-11-05 (section 12 "(a) Isolate in W2"): task 20 guards the guide's start-up in app.js. With
# either guide file blocked or throwing, everything except the guide answer works; FP-HERO, FP-AI and FP-DRAWER show the phone and
# remote-support fallback. Allowed: the failed request (or the test throw), plus, for guide-knowledge.js, the one GUIDE_KNOWLEDGE_MISSING
# page error from local-guide.js; any error from app.js fails. Until task 20 the S-02/S-03 tests (throw-late/P5 excepted: nothing
# differs there) and Q-07 are not applicable (feature not built yet).
DECISION8_A = ("S-02", "S-03")
DECISION8_A_FROM = "task 20"
GUIDE_A_FALLBACK = {p: "shows the phone and remote-support fallback instead of a guide answer (decision 8 (a))" for p in ("FP-HERO", "FP-AI", "FP-DRAWER")}
GUIDE_EXTRA = [("pageerror", "GUIDE_KNOWLEDGE_MISSING", "assets/js/ai/local-guide.js"),
               ("onerror", "Uncaught Error: GUIDE_KNOWLEDGE_MISSING", "assets/js/ai/local-guide.js")]
# Owner decision 9 option (b): motion.js leaves these blocks at opacity 0 (count re-checked by the S-10 tests).
RISE_COUNT = (3, 0)     # (.rise, .rise-stagger), recorded in task 2

# Script acceptance matrix (section 12), decision 8 under option (a), decision 9 under option (b). must: "all" = every active probe not listed as unavailable.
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
    "S-10": {"unavailable": "MOTION_B", "extra": []},
    "S-11": {"unavailable": {}, "extra": [("pageerror", "AI_CONTRACT_MODULE_MISSING", "assets/js/ai/mock-provider.js"),
                                          ("onerror", "Uncaught Error: AI_CONTRACT_MODULE_MISSING", "assets/js/ai/mock-provider.js")]},
    "S-12": {"unavailable": {}, "extra": []},
}
# P tests whose P-table row says "may degrade" for a probe: pass, or the degradation (reported as unavailable as specified), never an
# unexpected health item. actions.js P2 (k = 2): only the `click` listener is attached, so data-onsubmit / data-oninput controls stop.
MAY_DEGRADE = {"S-04-P2": {"FP-REMOTE": "data-onsubmit not attached (P2)", "FP-DRAWER": "data-onsubmit not attached (P2)",
                           "FP-CALC": "data-oninput not attached (P2)"},
               # consent.js P2 (k = n = 1): its only start-up listener is the failing call, so the banner is never started ("banner
               # buttons not yet bound; storage")
               "S-08-P2": {"FP-CONSENT-SHOW": "consent.js start-up listener not attached (P2)", "FP-CONSENT-ACT": "banner not started (P2)",
                           "FP-THEME-KEEP": "storage (P2)"},
               # app.js P2 (k = 19) and P3 (k = 61): the features not yet started at the point, recorded 2026-11-05 (task 2f)
               "S-09-P2": {p: "not yet started at app.js P2 (recorded in task 2f)" for p in ("FP-DRAWER", "FP-WIN", "FP-OFFICE", "FP-THEME-KEEP")},
               "S-09-P3": {p: "not yet started at app.js P3 (recorded in task 2f)" for p in ("FP-DRAWER", "FP-TABS", "FP-WIN", "FP-OFFICE", "FP-THEME-KEEP")}}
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
    return {g: ("undefined" if g in gone else t) for g, t in GLOBALS.items()}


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
        self.extra = [] if point in ("throw-late", "P5") else list(ACCEPT.get(test, ACCEPT.get(sid, {"extra": []}))["extra"])

    def own(self, origin):
        """The mode's own event(s): one failure, seen in each health category it reaches (category, exact, source)."""
        url, f = f"{origin}/{self.file}" if self.file else "", self.file
        if self.point == "block":
            return [("requestfailed", url, f), ("console_error", "Failed to load resource: net::ERR_EMPTY_RESPONSE", f),
                    ("missing_asset", f"{url} -> request failed", f)]
        if self.point == "syntax":
            return [("pageerror", "Unexpected end of input", f), ("onerror", "Uncaught SyntaxError: Unexpected end of input", f)]
        if self.kind == "boot" or (self.sid, self.point) == ("S-10", "P2"):
            return []     # the boot phases and motion.js P2 catch the error themselves (evidence rule 3: documented recovery)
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
  if (HOW === 'global') Object.defineProperty(window, NAME, {configurable: true, get() { return undefined; },
    set(v) { delete window[NAME]; fire(1); }});
  if (HOW === 'listener') { const A = EventTarget.prototype.addEventListener; let n = 0;
    EventTarget.prototype.addEventListener = function (...a) { if (mine() && ++n === K) fire(n); return A.apply(this, a); }; }
  if (HOW === 'query') { let n = 0; for (const [o, m] of [[Document.prototype, 'querySelector'], [Document.prototype, 'getElementById'], [Element.prototype, 'querySelector']]) {
    const f = o[m]; o[m] = function (...a) { if (mine() && ++n === K) fire(n); return f.apply(this, a); }; } }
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
    if test == "S-01-loader":
        return "not applicable", "feature not built yet: the boot script has no loader phase until task 16 (no document.createElement('script') to fail)"
    if kind == "partial" and P_K.get((sid, point), (1, 1))[1] == 0:
        what = "addEventListener" if point == "P2" else "querySelector/getElementById"
        return "not applicable", f"n = 0: the clean run makes no {what} call from {row['file']}'s code during start-up, so there is no call to fail"
    if sid in DECISION8_A and point not in ("throw-late", "P5"):
        return "not applicable", f"feature not built yet: decision 8 (a) isolation of the guide's start-up in app.js ({DECISION8_A_FROM})"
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


def fp_page(ctx, w, test, inj=None, storage="dismissed", seed_extra="", before_goto=None):
    """A fresh probe page: Persian, light, width w, API answered by fixed data. The storage seed is written once per context."""
    c, page, health = ctx.page(w, VIEWPORT_H.get(w, 900), test_id=test, consent_dismissed=False)
    page.set_default_timeout(2500)
    seed = "" if storage == "none" else f"localStorage.setItem('poshtiban_consent', JSON.stringify({SEED[storage] % json.dumps(consent_version())}));"
    page.add_init_script("try{if(!sessionStorage.getItem('__w2seed')){sessionStorage.setItem('__w2seed','1');" + seed + seed_extra + "}}catch(_){}")
    for js in (inj.init if inj else []):
        page.add_init_script(js)
    if inj and inj.motion:
        page.emulate_media(reduced_motion="no-preference")
    c.route(f"{ctx.site.origin}/api/requests", lambda r: r.fulfill(status=201, json={"code": "PC-ABC123"}) if r.request.method == "POST" else r.fallback())
    if before_goto: before_goto(page)
    try:
        page.goto(ctx.site.url(), wait_until="load")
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
    guide = "راهنمای داخلی سایت" in t and len(t.strip()) > 60
    return True, guide, f"answer {len(t.strip())} chars, guide source label {guide}, busy seen then cleared {busy}"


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
    reply = poll(page, f"() => document.getElementById('aiChatHistoryContainer').children.length >= {n0} + 2", 8000)
    page.keyboard.press("Escape")
    closed = poll(page, "() => document.getElementById('aiChatDrawer').classList.contains('pp-drawer-closed') || document.getElementById('aiChatDrawer').classList.contains('hidden')", 2000)
    f = _ev(page, "__w2fp.focusId()")
    back = _ev(page, f"() => document.activeElement === document.querySelector({json.dumps(op)})")
    need_back = w != 375
    return True, reply and closed and (back or not need_back), f"opened by {op}; reply {reply}; Esc closed {closed}; focus {f} (on the opener {back}{'' if need_back else ', recorded only: the menu closed'})"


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
    empty = poll(page, """() => { const a = document.activeElement, m = document.getElementById('remoteModal'), t = document.getElementById('toastBox'),
        e = document.getElementById('remoteSubmitError');
      // D8: the site has no inline errors; only the browser's own validation message on the FIRST invalid field, focused, counts
      const first = m.querySelector('form input:invalid, form textarea:invalid, form select:invalid');
      return !!a && a === first && !!a.validationMessage; }""", 1500)
    first = _ev(page, "() => { const a = document.activeElement; return (a.id || a.tagName) + ': ' + (a.validationMessage || document.getElementById('toastBox')?.textContent || '').trim(); }")
    page.fill("#remoteNameInput", "آزمون"); page.fill("#remotePhoneInput", "09121234567"); page.fill("#remoteProblemInput", "ویندوز بالا نمی‌آید")
    _ev(page, "() => { const c = document.getElementById('remoteConsentCheck'); c.checked = true; c.dispatchEvent(new Event('change', {bubbles: true})); }")
    page.click("#remoteSubmitBtn")
    ok_view = poll(page, "() => __w2fp.shown('remoteSuccessView') && document.getElementById('remoteSuccessCode').textContent.trim() === 'PC-ABC123'", 5000)
    closed = False
    if ok_view:
        page.locator('#remoteSuccessView [data-onclick="closeRemoteModal()"]:visible').first.click()
        closed = poll(page, "() => !__w2fp.shown('remoteModal')", 1500)
    f = _ev(page, "__w2fp.focusId()")
    ok = empty and ok_view and closed and f == "remoteRequestHeaderCta"
    return True, ok, f"opened; empty submit: message shown with focus in the form {empty} (focus {first}); mocked 201 confirmation {ok_view}; closed {closed}; focus {f}"


WINDOWS = (("bookingModal", '[data-onclick*="openBookingModal"]', "closeBookingModal()"), ("trackingModal", '[data-onclick*="openTrackingModal"]', "closeTrackingModal()"),
           ("walletModal", "#remoteCreditChip", "closeWalletModal()"), ("legalModal", 'a[href="#terms"]', "closeLegalModal()"))


def fp_win(page, w):
    rows, first_open = {}, None
    for mid, opener, close in WINDOWS:
        def open_():
            loc = page.locator(f"{opener}:visible")
            if loc.count():
                loc.first.click(); how = "click"
            else:    # W-06: every wallet opener is display:none (data-feature="credits"); a scripted click still reaches actions.js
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
    for b in ("Hdd", "Sata", "Nvme"):
        page.click(f"#benchBtn{b}")
        out[f"bench {b}"] = page.evaluate(stable % "['benchBootTime','benchAppTime','benchReadSpeed'].map(i => document.getElementById(i).textContent.trim()).join(' | ')")
    page.click("#slowTab-bottleneck")
    out["bottleneck score"] = page.evaluate(stable % "document.getElementById('simScoreVal').textContent.trim()")
    return out


def fp_calc(page, w):
    before = _ev(page, "document.getElementById('creditCalcOut').innerText.trim()")
    vals = calc_values(page)
    worked = vals["credit 0"] != before
    if CALC_BASELINE is None:
        return worked, False, f"baseline not recorded; values {vals}"
    diff = {k: (v, CALC_BASELINE.get(k)) for k, v in vals.items() if v != CALC_BASELINE.get(k)}
    return worked, not diff, f"output changed on input {worked}; differences from the task 2 baseline: {diff or 'none'}"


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
    want = ["خودکار", "روشن", "تیره"]
    ok = all(want[i] in seq[i][0] for i in range(3)) and seq[2][1] and not seq[1][1]
    return seq[1][0] != seq[0][0], ok, f"labels/dark: {seq}"


def fp_theme_keep(page, w):
    for _ in range(3):
        if "تیره" in _theme(page)[0]:
            break
        page.click("#themeToggleBtn"); raf2(page)
    chosen = _theme(page)
    fp_reload(page)
    after = _theme(page)
    ok = "تیره" in after[0] and after[1]
    return ok, ok, f"chosen {chosen}; after reload {after}; stored {_ev(page, 'localStorage.getItem(\"poshtiban_theme\")')!r}"


def fp_hero(page, w):
    """FP-HERO (section 13): empty submit shows the hint and makes no request; text submit copies it unchanged, runs the tool once, sets
    then clears the busy state, and focuses #diagReportTitle."""
    page.evaluate(HERO_SPY)
    page.fill("#heroAskInput", " ")
    page.click("#heroAskBtn")
    empty_ok = poll(page, "() => __w2fp.vis('#heroAskHint')", 800) and page.evaluate("window.__w2heroCalls") == 0
    page.fill("#heroAskInput", HERO_TEXT)
    page.click("#heroAskBtn")
    busy = poll(page, "() => document.getElementById('heroAskBtn').getAttribute('aria-busy') === 'true'", 700)
    copied = page.input_value("#aiProblemInput") == HERO_TEXT
    done = poll(page, HERO_DONE, 8000)
    n = page.evaluate("window.__w2heroCalls")
    return copied or n > 0, empty_ok and copied and n == 1 and done, f"empty blocked {empty_ok}; copied {copied}; calls {n}; busy seen {busy}; answer+focus {done}"


FP_FN = {"FP-HERO": fp_hero, "FP-NAV-LINK": fp_nav_link, "FP-NAV-MENU": fp_nav_menu, "FP-HDR-STICKY": fp_hdr_sticky, "FP-LOGIN": fp_login, "FP-LINK": fp_link,
         "FP-AI": fp_ai, "FP-DRAWER": fp_drawer, "FP-TABS": fp_tabs, "FP-REMOTE": fp_remote, "FP-WIN": fp_win, "FP-FAQ": fp_faq,
         "FP-OFFICE": fp_office, "FP-CALC": fp_calc, "FP-CONSENT-SHOW": fp_consent_show, "FP-CONSENT-ACT": fp_consent_act,
         "FP-THEME-SWITCH": fp_theme_switch, "FP-THEME-KEEP": fp_theme_keep}
RISE_JS = """() => [...document.querySelectorAll('.rise, .rise-stagger')].map(e => ({id: e.id || e.querySelector('[id]')?.id || e.className.slice(0, 40),
  opacity: getComputedStyle(e).opacity, in: e.classList.contains('in'), rendered: e.getClientRects().length > 0}))"""
HIDDEN_IN_RISE = """(sel) => { const e = document.querySelector(sel); const r = e && e.closest('.rise, .rise-stagger'); return !!r && getComputedStyle(r).opacity === '0'; }"""


def unavailable_set(test, sid):
    u = ACCEPT.get(test, ACCEPT.get(sid, {})).get("unavailable", {})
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
            try:
                worked, ok, detail = FP_FN[pid](page, w)
            except Exception as e:    # a control that can't be operated: a failure, or (asserted unavailable / may degrade) the degradation
                if expect == "pass":
                    raise
                worked, ok, detail = False, False, f"control not operable: {type(e).__name__}: {str(e).splitlines()[0]}"[:300]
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
    c, page, health = fp_page(ctx, w, test, inj, storage, extra, watch)
    try:
        return _evidence(ctx, test, sid, point, inj, c, page, health, hdr, n_hits)
    finally:
        c.close()


def _evidence(ctx, test, sid, point, inj, c, page, health, hdr, n_hits):
    page.wait_for_timeout(300)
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
    r5 = st["lang"] == "fa" and st["dir"] == "rtl" and st["bodyVisible"] and not st["pending"] and st["tel"] and not bad_g
    detail5 = (f"lang {st['lang']} dir {st['dir']} body visible {st['bodyVisible']} i18n-pending {st['pending']}; globals "
               + ("as expected" if not bad_g else f"MISMATCH (got, expected) {bad_g}") + f" {st['globals']}")
    if test == "S-01-theme":
        r5 = r5 and st["themeMode"] == "auto" and "dark" not in st["html"].split()
        detail5 += f"; theme mode {st['themeMode']!r} (saved 'dark' must not apply), html class {st['html']!r}"
        c2 = c.new_page(); c2.goto(ctx.site.url(), wait_until="load")     # a reload without the injection: the saved dark theme applies
        again = c2.evaluate("[window.__poshtibanThemeMode, document.documentElement.classList.contains('dark')]")
        checks["reload_without_injection"] = ("pass" if again == ["dark", True] else "fail", f"theme after a reload without the hook: {again}")
    if sid == "S-10":    # decision 9 (b): nothing reveals the blocks after block/syntax/throw-early; P2 (own catch) and throw-late show them
        hidden = [r["id"] for r in st["rise"] if r["opacity"] == "0"]
        n_rise = (page.evaluate("document.querySelectorAll('.rise').length"), page.evaluate("document.querySelectorAll('.rise-stagger').length"))
        want_hidden = point in ("block", "syntax", "throw-early")
        # a block in a hidden tab panel (the bottleneck card) is never intersecting, so it stays at 0 on the clean site too
        shown_hidden = [r["id"] for r in st["rise"] if r["opacity"] == "0" and r["rendered"]]
        ok_m = n_rise == RISE_COUNT and (len(hidden) == sum(RISE_COUNT) if want_hidden else not shown_hidden)
        r5 = r5 and ok_m
        detail5 += f"; .rise/.rise-stagger {n_rise} (recorded {RISE_COUNT}); at opacity 0 after scrolling: {hidden} (all hidden expected: {want_hidden})"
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
        unavailable = {} if point in ("throw-late", "P5") or (kind == "partial" and sid not in P_AS_ROW) else unavailable_set(test, sid)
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
    a = _theme(page); page.click("#themeToggleBtn"); raf2(page); b = _theme(page)
    return a[0] != b[0], f"{a} -> {b}"


def q_consent_keep(page):
    """Accept preferences in the banner; pick dark; reload; the theme is kept."""
    if not poll(page, "() => __w2fp.vis('#consentBanner')", 1500):
        return False, "no banner"
    page.click("#consentAccept")
    if not poll(page, "() => !__w2fp.vis('#consentBanner')", 1500):
        return False, "accept did nothing"
    return fp_theme_keep(page, 1280)[1:]


def q_step(ctx, test, inj, name, fn, expect, storage="dismissed", w=1280):
    """One Q step on a fresh page: expect 'works' or 'degraded' (the control does nothing, nothing throws)."""
    c = None
    try:
        c, page, health = fp_page(ctx, w, test, inj, storage)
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
                steps.append(_na("language switches for the page; not kept after a reload", "task 16"))
                steps.append(q_step(ctx, tid, inj, "remote window: open, Tab inside, Esc, focus returns", q_remote_window, "works"))
                steps.append(_probe_step(run_probe(ctx, "FP-HERO", tid, inj), "hero box submit answered by the guide"))
                steps.append(_probe_step(run_probe(ctx, "FP-FAQ", tid, inj), "FAQ filter"))
            elif qid == "Q-05":
                for p in ("FP-NAV-LINK", "FP-CONSENT-SHOW"):
                    steps.append(_probe_step(run_probe(ctx, p, tid, inj), p))
                steps.append(q_step(ctx, tid, inj, "native fields accept text", lambda p: (p.fill("#aiProblemInput", "متن") or p.input_value("#aiProblemInput") == "متن", "typed into #aiProblemInput"), "works"))
                steps.append(_na("FP-LANG-BTN switches; FP-LANG-URL works", "task 16"))
                for p in ("FP-CONSENT-ACT", "FP-REMOTE", "FP-NAV-MENU"):
                    steps.append(_probe_step(run_probe(ctx, p, tid, inj, "unavailable", "data-on*"), f"{p} asserted unavailable"))
                steps.append(q_step(ctx, tid, inj, "the tel: link is present", lambda p: (p.evaluate("__w2fp.tel()"), "visible tel link"), "works"))
            elif qid == "Q-06":
                steps.append(_probe_step(run_probe(ctx, "FP-NAV-LINK", tid, inj), "links and anchors work"))
                steps.append(_na("static text switches language with the button", "task 16"))
                steps.append(_probe_step(run_probe(ctx, "FP-CONSENT-ACT", tid, inj), "consent banner buttons work"))
                steps.append(_probe_step(run_probe(ctx, "FP-HERO", tid, inj, "unavailable", "data-on*"), "hero submit does nothing"))
                steps.append(q_step(ctx, tid, inj, "windows do nothing and nothing throws", lambda p: fp_remote(p, 1280)[::2], "degraded"))
            elif qid == "Q-07":     # decision 8 (a): Q-01 passes, except that the AI tool shows the phone and remote-support fallback
                steps.append({"step": tag("only the allowed items; Persian, visible"), **_evidence_step(ctx, tid, sid, kind, point, inj)})
                steps.append(q_step(ctx, tid, inj, tag("remote window: open, Tab inside, Esc, focus returns"), q_remote_window, "works"))
                steps.append(_probe_step(run_probe(ctx, "FP-HERO", tid, inj, "unavailable", GUIDE_A_FALLBACK["FP-HERO"]), tag("hero box submit: fallback, no guide answer")))
                steps.append(_probe_step(run_probe(ctx, "FP-AI", tid, inj, "unavailable", GUIDE_A_FALLBACK["FP-AI"]), tag("AI tool: fallback, no guide answer")))
                steps.append(_probe_step(run_probe(ctx, "FP-FAQ", tid, inj), tag("FAQ filter")))
                steps.append(q_step(ctx, tid, inj, tag("theme change"), q_theme_change, "works"))
                steps.append(q_step(ctx, tid, inj, tag("accept preferences; reload; theme kept"), q_consent_keep, "works", "none"))
                steps.append(_na(tag("language button disabled; ?lang=en gives Persian"), "task 16"))
            elif qid == "Q-08":
                steps.append(q_motion(ctx, tid, inj))
            elif qid == "Q-10":
                res = run_probe_set(ctx, tid, inj, {})
                steps += [_probe_step(r, tag(p)) for p, r in res.items()]
        finally:
            inj.disarm(ctx.site)
    bad = [s["step"] for s in steps if s["status"] == "fail"]
    # a failed step wins; otherwise any step passing only under a recorded deviation makes the row a deviation pass
    ok = "pass with spec deviation" if any(s["status"] == "pass with spec deviation" for s in steps) else "pass"
    return {"id": qid, "status": "fail" if bad else ok, "outcome": "failed" if bad else ok, "follows": follows,
            "failed_checks": bad, "steps": steps}


def _evidence_step(ctx, tid, sid, kind, point, inj):
    outcome, checks, _ = evidence(ctx, tid, sid, kind, point, inj)
    return {"status": "pass" if outcome == "pass" else "fail", "detail": {n: s for n, (s, _) in checks.items()}}


def q_motion(ctx, tid, inj):
    """Q-08 under decision 9 (b): with motion allowed the three blocks stay at opacity 0; whether Tab reaches the hidden AI text card
    is recorded (a known accessibility defect of (b)); with reduced motion they show."""
    c = None
    try:
        c, page, health = fp_page(ctx, 1280, tid, inj)
        page.wait_for_timeout(500)
        for y in range(0, page.evaluate("document.documentElement.scrollHeight"), 600):
            page.evaluate(f"scrollTo({{top: {y}, behavior: 'instant'}})"); page.wait_for_timeout(30)
        rise = page.evaluate(RISE_JS)
        page.evaluate("scrollTo({top: 0, behavior: 'instant'})")
        reached = None
        for i in range(250):
            page.keyboard.press("Tab")
            hit = page.evaluate("() => { const a = document.activeElement; const r = a && a.closest('.rise, .rise-stagger'); return r && getComputedStyle(r).opacity === '0' ? (a.id || a.tagName) + ' in ' + (r.id || r.className.slice(0, 30)) : null; }")
            if hit:
                reached = f"Tab stop {i + 1}: {hit}"; break
        hc, _ = health_check(health.finish())
        c.close(); c = None
        c, page, health2 = fp_page(ctx, 1280, tid, _no_motion(inj))
        shown = page.evaluate(RISE_JS)
        hc2, _ = health_check(health2.finish())
        hidden_ok = len(rise) == sum(RISE_COUNT) and all(r["opacity"] == "0" for r in rise)
        shown_ok = all(r["opacity"] == "1" for r in shown)
        ok = hidden_ok and shown_ok and hc[0] == "pass" and hc2[0] == "pass"
        return {"step": "three blocks stay hidden with motion allowed; reduced motion shows them; Tab reach recorded",
                "status": "pass" if ok else "fail",
                "detail": {"motion_allowed": rise, "reduced_motion": shown, "tab_reaches_hidden_block (recorded, accessibility defect of (b))": reached or "not within 250 Tab stops",
                           "health": [hc[1], hc2[1]]}}
    except Exception as e:
        return {"step": "Q-08", "status": "fail", "detail": f"{type(e).__name__}: {e}"[:300]}
    finally:
        if c: c.close()


def _no_motion(inj):
    import copy
    n = copy.copy(inj); n.motion = False
    return n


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
    m = page.evaluate("() => ({bottom: document.getElementById('heroAskForm').getBoundingClientRect().bottom, ih: innerHeight, sy: scrollY})")
    order = page.evaluate("""() => ['heroTitle', 'heroLead', 'heroAskForm', 'heroChips', 'heroTrust', 'heroScan'].map(id => document.getElementById(id).getBoundingClientRect().top)""")
    return {"ask_in_first_screen": _ck(m["sy"] == 0 and m["bottom"] <= m["ih"], f"form bottom {m['bottom']:.0f} <= innerHeight {m['ih']} (375 x {VIEWPORT_H[375]})"),
            "phone_order": _ck(order == sorted(order), f"tops h1, paragraph, ask box, chips, trust line, scan card {[round(x) for x in order]}")}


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
                      ("ArrowRight", "helpTab-track"), ("ArrowLeft", "helpTab-ai")):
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


ROW_JS = r"""() => { const l = document.getElementById('helpTabs'), r = l.getBoundingClientRect(), cs = getComputedStyle(l);
  const sel = l.querySelector('[aria-selected="true"]').getBoundingClientRect(), de = document.documentElement;
  const nav = [...document.querySelectorAll('#get-help .pp-tabs-nav')];
  return {ox: cs.overflowX, snap: cs.scrollSnapType, sw: l.scrollWidth, cw: l.clientWidth, page: [de.scrollWidth, de.clientWidth],
          guard: [getComputedStyle(de).overflowX, getComputedStyle(document.body).overflowX],
          inView: sel.left >= r.left - 1 && sel.right <= r.right + 1, startEdge: [Math.round(l.querySelector('[role="tab"]').getBoundingClientRect().right), Math.round(r.right)],
          nav: nav.map(b => __w2fp.vis(b)), navTargets: nav.map(b => { const q = b.getBoundingClientRect(); return [Math.round(q.width), Math.round(q.height)]; }),
          tops: [...l.querySelectorAll('[role="tab"]')].map(t => Math.round(t.getBoundingClientRect().top)),
          dotsHidden: [...document.querySelectorAll('#get-help .pp-tabs-dots')].map(d => d.getAttribute('aria-hidden')),
          dotsShown: [...document.querySelectorAll('#get-help .pp-tabs-dots')].map(d => d.getClientRects().length > 0)}; }"""


def tabs_phone_swipe(page):
    r0 = page.evaluate(ROW_JS)
    page.focus("#helpTab-ai"); page.keyboard.press("End")
    page.wait_for_timeout(600)
    r1 = page.evaluate(ROW_JS)
    return {"row_scrolls": _ck(r0["ox"] in ("auto", "scroll") and "x" in r0["snap"] and r0["sw"] > r0["cw"], f"overflow-x {r0['ox']}, snap {r0['snap']}, {r0['sw']} > {r0['cw']}"),
            "starts_inline_start": _ck(r0["startEdge"][0] >= r0["startEdge"][1] - 24, f"first tab right {r0['startEdge'][0]} vs row right {r0['startEdge'][1]} (RTL)"),
            "page_no_hscroll": _ck(r1["page"][0] <= r1["page"][1] and "clip" in r1["guard"], f"scrollWidth/clientWidth {r1['page']}, overflow-x html/body {r1['guard']}"),
            "selected_in_view": _ck(r1["inView"] and page.evaluate(TABS_STATE_JS)["on"] == ["helpTab-track"], f"after End: in view {r1['inView']}"),
            "dots_hidden": _ck(r0["dotsHidden"] == ["true"], f"dots aria-hidden {r0['dotsHidden']}")}


def tabs_prevnext_only_when_overflow(page):
    out = {}
    for w in (375, 768, 1024, 1280):
        page.set_viewport_size({"width": w, "height": VIEWPORT_H[w]}); page.wait_for_timeout(250)
        r = page.evaluate(ROW_JS)
        over = r["sw"] > r["cw"] + 1
        want = w <= 768 and over
        out[f"nav_{w}"] = _ck(r["nav"] == [want, want] and (not want or all(a >= 44 and b >= 44 for a, b in r["navTargets"])),
                              f"overflow {over}, nav shown {r['nav']}, sizes {r['navTargets']}")
        if w >= 1024:
            out[f"grid_{w}"] = _ck(not over and len(set(r["tops"])) == 1 and r["dotsShown"] == [False], f"one row of four, tops {r['tops']}, dots shown {r['dotsShown']}")
    page.set_viewport_size({"width": 375, "height": VIEWPORT_H[375]}); page.wait_for_timeout(250)
    page.click("#get-help .pp-tabs-nav[data-step='1']")
    st = page.evaluate(TABS_STATE_JS)
    out["next_selects"] = _ck(st["on"] == ["helpTab-soft"] and st["shown"] == ["helpTab-soft"], f"next -> {st['on']}")
    page.click("#get-help .pp-tabs-nav[data-step='-1']")
    out["prev_selects"] = _ck(page.evaluate(TABS_STATE_JS)["on"] == ["helpTab-ai"], "previous -> helpTab-ai")
    return out


def tabs_drawings(page):
    d = page.evaluate("""() => [...document.querySelectorAll('#helpTabs [role="tab"]')].map(t => { const s = t.querySelector('.pp-tab-art svg'), b = t.querySelector('.pp-tab-art');
      return s ? {bytes: new Blob([s.outerHTML]).size, hidden: b.getAttribute('aria-hidden'), text: s.querySelectorAll('text').length + (s.textContent.trim() ? 1 : 0),
                  box: [b.getBoundingClientRect().width, b.getBoundingClientRect().height], num: !!t.querySelector('.pp-tab-num')} : null; })""")
    ok = all(x and x["bytes"] <= 6144 and x["hidden"] == "true" and x["text"] == 0 and not x["num"] for x in d)
    return {"svg_le_6kb_decorative": _ck(ok, f"{d}"), "fixed_boxes": _ck(all(x and x["box"] == d[0]["box"] for x in d), f"boxes {[x and x['box'] for x in d]}")}


def run_tabs(ctx):
    return [_hero_case(ctx, "tabs_state_sync", tabs_state_sync), _hero_case(ctx, "tabs_state_sync_375", tabs_state_sync, 375),
            _hero_case(ctx, "tabs_arrows_follow_direction", tabs_arrows_follow_direction),
            _hero_case(ctx, "tabs_phone_swipe", tabs_phone_swipe, 375),
            _hero_case(ctx, "tabs_prevnext_only_when_overflow", tabs_prevnext_only_when_overflow, 375),
            _hero_case(ctx, "tabs_drawings", tabs_drawings)]


# ----------------------------------------------------------------------------------------------- remote support (task 8, spec C8, 7.2, 8)
REMOTE_STEPS = [("درخواست بده", "اسم، شماره و مشکلت را بنویس؛ یک کد پیگیری می‌گیری."),
                ("اتصال با اجازهٔ تو", "کارشناس از راهی که خودت انتخاب کردی (تماس یا پیام‌رسان) با تو در ارتباط است؛ AnyDesk یا درسان‌دسک را باز می‌کنی و شناسه و کد یک‌بارمصرف را فقط به همان کارشناس می‌گویی."),
                ("حل مشکل یا ارجاع", "اگر از راه دور حل نشد، آوردن دستگاه به دفتر یا آمدن کارشناس پیش تو را هماهنگ می‌کنیم.")]
REMOTE_JS = r"""() => { const S = document.getElementById('remote-support'), V = e => __w2fp.vis(e);
  const has = t => [...S.querySelectorAll('*')].some(e => V(e) && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.includes(t)));
  const link = h => [...S.querySelectorAll(`a[href="${h}"]`)].map(a => { const r = a.getBoundingClientRect();
    return {vis: V(a), blank: a.target === '_blank', noopener: /\bnoopener\b/.test(a.rel), w: Math.round(r.width), h: Math.round(r.height)}; });
  const list = h => { const c = [...S.querySelectorAll('h3')].find(e => e.textContent.trim().endsWith(h)), ul = c && c.parentElement.querySelector('ul');
    return {head: !!c && V(c), items: ul ? [...ul.children].filter(V).length : 0}; };
  return {steps: [...S.querySelectorAll('#remoteSteps .pp-step')].map(b => [V(b), b.querySelector('b').textContent.trim(), b.querySelector('span:last-child').textContent.trim()]),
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


def run_remote(ctx):
    return [_hero_case(ctx, "remote_content_intact", remote_content_intact), _hero_case(ctx, "remote_content_intact_375", remote_content_intact, 375),
            _hero_case(ctx, "remote_intro_panel", remote_intro_panel), _hero_case(ctx, "remote_intro_panel_375", remote_intro_panel, 375),
            _hero_case(ctx, "remote_drawing_phone_cap", remote_drawing_phone_cap, 375)]


# ----------------------------------------------------------------------------------------------- plans and pricing (task 11)
# Every price, pack and plan text equals the baseline (own text of each element, as the audit extracts it); the calculator answers as before.
PLANS_TEXT_JS = r"""() => { const out = [];
  document.querySelectorAll('#plans, #plans *:not(#creditCalcOut)').forEach(e => { const t = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').replace(/\s+/g, ' ').trim(); if (t) out.push(t); });
  return out; }"""
CALC_JS = "() => { const o = document.getElementById('creditCalcOut'); return [o.textContent, o.dataset.state]; }"
# reference outputs of the calculator at BASE 16fcee1 (inputs ۱۲۰, 120, 0, abc)
CALC_REF = {"۱۲۰": ["۸۴۰٬۰۰۰ تومان", "ok"], "120": ["۸۴۰٬۰۰۰ تومان", "ok"], "0": ["عددی بین ۳۰ و ۳٬۰۰۰ بنویس", "error"], "abc": ["عددی بین ۳۰ و ۳٬۰۰۰ بنویس", "error"]}


def plans_prices_unchanged(page):
    from collections import Counter
    base = json.loads((ROOT / "tools/fixtures/w2_fa_baseline.json").read_text(encoding="utf-8"))["html"]
    want = Counter(re.sub(r"\s+", " ", e["text"]).strip() for e in base if e["selector"].split(" ")[0] in ("#plans", "#plansTitle", "#priceJobs", "#pricePacks", "#pricePlans"))
    have = Counter(page.evaluate(PLANS_TEXT_JS))
    miss, extra = list((want - have).elements()), list((have - want).elements())
    got = {}
    for v in CALC_REF:
        page.fill("#creditCalcInput", v); got[v] = page.evaluate(CALC_JS)
    page.fill("#creditCalcInput", "۱۲۰")
    return {"texts_equal_baseline": _ck(not miss and not extra and sum(want.values()) > 60, f"{sum(want.values())} baseline texts; missing {miss[:3]}, extra {extra[:3]}"),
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
LAYER_IDS = ["remoteModal", "bookingModal", "trackingModal", "walletModal", "aiSettingsModal", "aiChatDrawer", "phoneCodeModal", "legalModal"]
LAYER_JS = r"""() => { const IDS = """ + json.dumps(LAYER_IDS) + r""", a = document.activeElement, el = id => document.getElementById(id);
  const open = id => !!el(id) && !el(id).classList.contains('hidden') && !el(id).classList.contains('pp-drawer-closed');
  const top = typeof layerTop === 'function' ? (layerTop() ? layerTop().id : null) : 'no layerTop()';
  const kids = [...document.body.children].filter(e => e.tagName !== 'SCRIPT');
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
    return poll(page, f"() => document.getElementById('aiChatHistoryContainer').children.length >= {n0} + 2", 8000)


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
    page.locator('#aiChatDrawer button[aria-label="تنظیمات کلید هوش مصنوعی"]').focus(); page.keyboard.press("Enter")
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
    return {"to_opener_in_drawer": _ck(a["focus"] == "BUTTON[تنظیمات کلید هوش مصنوعی]" and a["focus_in"] == "aiChatDrawer", f"{a}"),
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
    page.focus("#benchBtnHdd")
    page.evaluate("""() => { const r = document.getElementById('benchBtnSata').getBoundingClientRect();
        scrollTo({top: scrollY + r.bottom - document.documentElement.clientHeight + 1.5, behavior: 'instant'}); }""")
    before = page.evaluate("() => document.getElementById('benchBtnSata').getBoundingClientRect().bottom")
    page.keyboard.press("Tab"); _scroll_settle(page)
    a = page.evaluate(RING, "benchBtnSata")
    page.evaluate("""() => { const r = document.getElementById('benchBtnHdd').getBoundingClientRect(), h = document.getElementById('mainHeader').getBoundingClientRect().bottom;
        scrollTo({top: scrollY + r.top - h - 1, behavior: 'instant'}); }""")
    before_top = page.evaluate("() => document.getElementById('benchBtnHdd').getBoundingClientRect().top - document.getElementById('mainHeader').getBoundingClientRect().bottom")
    page.keyboard.press("Shift+Tab"); _scroll_settle(page)
    b = page.evaluate(RING, "benchBtnHdd")
    return {"bottom_edge": _ck(a["id"] == "benchBtnSata" and a["ok"], f"box bottom before Tab {before:.1f}; after {a}"),
            "under_header": _ck(b["id"] == "benchBtnHdd" and b["ok"], f"box top {before_top:.1f} px below the header before Shift+Tab; after {b}")}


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


def run_ai(ctx):
    return [drawer_focus_ring(ctx, t, w) for t in ("light", "dark") for w in (375, 1440)] + [_hero_case(ctx, "drawer_side_follows_direction_rtl", drawer_side_rtl), _hero_case(ctx, "drawer_side_follows_direction_rtl_375", drawer_side_rtl, 375),
            _hero_case(ctx, "drawer_side_follows_direction_ltr", drawer_side_ltr), _hero_case(ctx, "drawer_side_follows_direction_ltr_375", drawer_side_ltr, 375),
            _hero_case(ctx, "ai_tool_functions_unchanged", ai_tool_functions_unchanged), _hero_case(ctx, "ai_tool_functions_unchanged_375", ai_tool_functions_unchanged, 375)]


# ----------------------------------------------------------------------------------------------- language engine (task 15, spec 5.4, 5.7)
# Step 4 smoke tests: English comes from a temporary in-test register('en', {...}) plus one test-only keyed element (the real en.js and
# the keys come later). The browser I tests (5.7 "Where each I test runs") inject a minimal queueing stand-in for task 16's boot stub
# where a scenario needs one; I-01, I-02, I-12 test that stub itself and I-17 its loader, so they are not applicable until task 16.
I18N_SRC = "assets/js/site/i18n.js"
LANG_EN = {"w2.fixture": "FIXTURE TITLE", "meta.title": "FIXTURE PAGE TITLE", "meta.description": "FIXTURE DESCRIPTION"}
FA_TITLE = re.search(r"<title>(.*?)</title>", SOURCE_HTML.read_text(encoding="utf-8")).group(1)
FA_DESC = re.search(r'<meta name="description" content="([^"]*)"', SOURCE_HTML.read_text(encoding="utf-8")).group(1)
LANG_STUB = "window.PoshtibanI18n = {_stub: true, _q: %s, register(l, t) { this._q.push({lang: l, table: t}); }, t: () => '', shown: () => 'fa'};"
LANG_STUB_EN = LANG_STUB % json.dumps([{"lang": "en", "table": LANG_EN}])
LANG_STUB_BROKEN = ("window.__w2got = []; window.PoshtibanI18n = {_stub: true, get _q() { throw new Error('w2-inject:_q'); },"
                    " register(l, t) { window.__w2got.push(l); }, t: () => '', shown: () => 'fa'};")
FROM_I18N = "(() => String(new Error().stack).includes('/" + I18N_SRC + "'))()"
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
LANG_FIXTURE = """(en) => { const p = document.createElement('p'); p.id = 'w2LangFixture'; p.hidden = true; p.setAttribute('data-i18n', 'w2.fixture');
  p.textContent = 'متن آزمون'; document.body.appendChild(p); if (en) PoshtibanI18n.register('en', en); }"""
LANG_STATE = """() => ({lang: document.documentElement.lang, dir: document.documentElement.dir, shown: window.PoshtibanI18n && PoshtibanI18n.shown(),
  url: location.search + location.hash, fixture: (document.getElementById('w2LangFixture') || {}).textContent, focus: __w2fp.focusId(),
  og: document.querySelector('meta[property="og:locale"]').content, title: document.title, desc: document.querySelector('meta[name="description"]').content, engine: !!(window.PoshtibanI18n && PoshtibanI18n._engine),
  stub: !!(window.PoshtibanI18n && PoshtibanI18n._stub), disabled: ['langToggleBtn', 'mobileLangBtn'].map(i => document.getElementById(i).disabled)})"""


def _lang_page(ctx, tid, init=(), query="", route=None, w=1280):
    c, page, health = ctx.page(w, VIEWPORT_H.get(w, 900), test_id=tid)
    page.set_default_timeout(2500)
    msgs = []
    page.on("console", lambda m: msgs.append((m.type, m.text)))
    for js in init:
        page.add_init_script(js)
    if route: route(page)
    page.goto(ctx.site.url(query), wait_until="load")
    settle(page); page.evaluate(FP_JS)
    return c, page, health, msgs


def _lang_switch(page, want, url=True):
    """Press the header language button with the keyboard (focus stays on it); `want` is the language expected after. url=False: the
    test made history.replaceState throw, so only the URL may not follow."""
    page.focus("#langToggleBtn"); page.keyboard.press("Enter")
    st = page.evaluate(LANG_STATE)
    ok = st["shown"] == want and st["lang"] == want and st["dir"] == ("ltr" if want == "en" else "rtl") and st["og"] == ("en_US" if want == "en" else "fa_IR") \
        and st["fixture"] == ("FIXTURE TITLE" if want == "en" else "متن آزمون") \
        and (st["title"], st["desc"]) == (("FIXTURE PAGE TITLE", "FIXTURE DESCRIPTION") if want == "en" else (FA_TITLE, FA_DESC)) and st["focus"] == "langToggleBtn" and (not url or ("lang=en" in st["url"]) == (want == "en"))
    return _ck(ok, str(st))


def _lang_case(ctx, tid, fn, w=1280):
    c = None
    try:
        c, page, health, _ = _lang_page(ctx, tid, w=w)
        page.evaluate(HERO_SPY)
        page.evaluate(LANG_FIXTURE, LANG_EN)
        checks = fn(page)
        checks["health"] = health_check(health.finish())[0]
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def lang_hero_text_survives(page):
    out = {"buttons_enabled": _ck(page.evaluate(LANG_STATE)["disabled"] == [False, False], "enabled once an en table exists")}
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
    # a keyed element inside a [data-i18n-skip] container in the answer: the engine must not walk into it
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
    _remote_filled(page)
    page.focus("#remoteProblemInput")
    before = page.evaluate(LAYER_JS)
    # the background is inert while the window is open, so the switch comes from the engine (as a loader or popstate would apply it)
    page.evaluate("() => PoshtibanI18n.apply('en')")
    after = page.evaluate(LAYER_JS); st = page.evaluate(LANG_STATE)
    vals = page.evaluate("() => ['remoteNameInput', 'remotePhoneInput', 'remoteProblemInput'].map(i => document.getElementById(i).value).concat(document.getElementById('remoteConsentCheck').checked)")
    out = {"applied": _ck(st["shown"] == "en" and st["dir"] == "ltr" and st["fixture"] == "FIXTURE TITLE", str(st)),
           "window_open_same_layer": _ck(after == before and after["top"] == "remoteModal" and after["inert_ok"], f"before {before} after {after}"),
           "values_kept": _ck(vals == ["آزمون", "09121234567", "ویندوز بالا نمی‌آید", True], str(vals))}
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


def _i_case(ctx, tid, fn, init=(), query="", route=None, allowed=()):
    """One browser I test: `allowed` = (category, exact message, why) items from i18n.js listed for this test only (spec 5.7 last column)."""
    for cat, exact, why in allowed:
        Health.expect(tid, cat, exact, I18N_SRC, why)
    c = None
    try:
        c, page, health, msgs = _lang_page(ctx, tid, init, query, route)
        checks = fn(page, msgs)
        rep = health.finish()
        checks["health"] = health_check(rep)[0]
        got = sorted((cat, i["key"]) for cat in CATEGORIES for i in rep[cat]["expected"])
        checks["allowed_items_exactly"] = _ck(got == sorted((cat, m) for cat, m, _ in allowed), f"observed {got}")
        return result(tid, checks)
    except Exception as e:
        return {"id": tid, "status": "fail", "failed_checks": ["run"], "error": f"{type(e).__name__}: {e}"[:400]}
    finally:
        if c: c.close()


def _infos(msgs):
    return [t for k, t in msgs if k == "info" and t.startswith("i18n:")]


def _engine_ok(page, msgs, en=True, url=True):
    st = page.evaluate(LANG_STATE)
    out = {"engine_installed": _ck(st["engine"] and not st["stub"] and st["shown"] == "fa" and st["lang"] == "fa", str(st)),
           "tables_once": _ck(_infos(msgs) == [], f"replacement infos {_infos(msgs)}")}
    if en:
        out["buttons_enabled"] = _ck(st["disabled"] == [False, False], str(st["disabled"]))
        page.evaluate(LANG_FIXTURE, None)      # the keyed test element only; the table is the queued one
        out["switch_works"] = _lang_switch(page, "en", url)
    return out


def _run_again(page):
    page.add_script_tag(url=I18N_SRC); raf2(page)


def i05(page, msgs):
    t = _ck(page.evaluate("() => PoshtibanI18n.t('w2.none')") == "", "the fa table is empty until task 18: t() gives '' (with the expected warning), never the key")
    return {**_engine_ok(page, msgs), "t_persian": t}


def i05_default(page, msgs):     # the Persian default path: no English table, so the buttons stay disabled until task 16's loader
    st = page.evaluate(LANG_STATE)
    return {"engine_installed": _ck(st["engine"] and st["lang"] == "fa" and st["dir"] == "rtl" and st["og"] == "fa_IR" and st["url"] == "", str(st)),
            "buttons_disabled": _ck(st["disabled"] == [True, True], str(st["disabled"])), "no_i18n_messages": _ck(not [m for m in msgs if m[1].startswith("i18n:")], str(msgs[:5]))}


def i06_route(page):
    def html(route):
        r = route.fetch(); b = r.text()
        a, f = '  <script src="assets/js/site/i18n.js"></script>\n', '  <script src="assets/i18n/fa.js"></script>\n'
        assert b.count(a + f) == 1, "script order changed"
        route.fulfill(response=r, body=b.replace(a + f, f + a))
    page.route("**/" + urllib.parse.quote(SOURCE_HTML.name), html)
    page.route("**/assets/i18n/fa.js", lambda r: r.fulfill(status=200, content_type="application/javascript",
               body="window.PoshtibanI18n.register('fa', {'w2.i06': 'ششم'});"))


def i06(page, msgs):
    out = _engine_ok(page, msgs)
    out["queued_fa_served"] = _ck(page.evaluate("() => PoshtibanI18n.t('w2.i06')") == "ششم", "the engine serves the fa table queued before it ran")
    return out


def _stub_kept(page, msgs, n_fa=1):
    st = page.evaluate(LANG_STATE)
    got = page.evaluate("() => window.__w2got || PoshtibanI18n._q.map(e => e.lang)")
    return {"stub_stays": _ck(st["stub"] and not st["engine"] and st["lang"] == "fa", str(st)),
            "fa_reaches_stub": _ck(got == ["fa"] * n_fa, f"registrations reaching the stub {got}"),
            "buttons_disabled": _ck(st["disabled"] == [True, True], str(st["disabled"]))}


def i07(page, msgs):
    out = _stub_kept(page, msgs)
    out["stub_t"] = ("n/a", "the stub's t() answering from the new table is task 16's stub; the stand-in here only records registrations")
    return out


I13_INIT = ("(() => { const s = {_stub: true, _q: [], register(l, t) { this._q.push({lang: l, table: t}); }, t: () => '', shown: () => 'fa'};"
            " Object.defineProperty(window, 'PoshtibanI18n', {configurable: true, get() { return s; }, set(v) { window.__w2rec = v; throw new Error('w2-inject:I-13'); }}); })();")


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


def i19(page, msgs):
    st = page.evaluate(LANG_STATE)
    page.evaluate(LANG_FIXTURE, None)
    return {"engine_installed": _ck(st["engine"] and not st["stub"], str(st)), "buttons_disabled": _ck(st["disabled"] == [True, True], str(st["disabled"])),
            "programmatic_en_works": _ck(page.evaluate("() => { PoshtibanI18n.apply('en'); return document.getElementById('w2LangFixture').textContent; }") == "FIXTURE TITLE",
                                         "?lang=en itself is task 16's loader; the engine's apply('en') stands for it")}


def _err(step):
    return ("console_error", f"i18n: {step} failed", f"spec 5.7 I table: the injected {step} failure is reported once")


INIT_FAILED = ("console_error", "i18n: init failed", "spec 5.7 I table: the takeover is refused and reported once")
I_BROWSER = {      # id -> (fn, init scripts, query, route, allowed items); spec 5.7 I table
    "I-05": (i05, [LANG_STUB_EN], "", None, [("console_warning", "i18n: missing key w2.none", "the test's own deliberate unknown key (t() never returns it)")]),
    "I-05-default": (i05_default, [], "", None, []),
    "I-06": (i06, [LANG_STUB_EN], "", i06_route, []),
    "I-07": (i07, [LANG_STUB_BROKEN], "", None, [INIT_FAILED]),
    "I-11": (i11, [LANG_STUB_EN], "", None, [("console_warning", "i18n: already initialised", "spec 5.7 I-11")]),
    "I-13": (i13, [I13_INIT], "", None, [INIT_FAILED]),
    "I-14": (i14, [LANG_STUB_EN, LANG_INJECT["replaceState"]], "?lang=de", None, [_err("normalise")]),
    "I-15": (i15, [LANG_COUNT, LANG_STUB_EN], "", None, [("console_warning", "i18n: already initialised", "spec 5.7 I-15 (as I-11)")]),
    "I-16": (i16, [LANG_STUB_BROKEN], "", None, [INIT_FAILED, ("console_warning", "i18n: not retried", "spec 5.7 I-16")]),
    "I-18": (i18, [LANG_COUNT, LANG_INJECT["popstate"], LANG_STUB_EN], "", None, [_err("popstate")]),
    "I-19": (i19, [LANG_INJECT["bind"], LANG_STUB_EN], "", None, [_err("bind")]),
    "I-20": (i19, [LANG_INJECT["enable"], LANG_STUB_EN], "", None, [_err("enable")]),
    "I-21": (i14, [LANG_STUB_EN, LANG_INJECT["replaceState"], LANG_INJECT["popstate"]], "?lang=de", None, [_err("normalise"), _err("popstate")]),
}
I_NEEDS_16 = {"I-01": "i18n.js blocked: Persian from task 16's boot stub t() and its fa queue",
              "I-02": "i18n.js throw-early: as I-01, needs task 16's boot stub",
              "I-12": "English visit with i18n.js throw-early: needs task 16's boot stub, loader and 3 s timer",
              "I-17": "takeover throws on an English visit: needs task 16's boot attempt, timer and loader (the takeover step adopts them)"}


def run_lang(ctx):
    out = [_lang_case(ctx, tid, fn) for tid, fn in LANG_SMOKE]
    for tid, (fn, init, query, route, allowed) in I_BROWSER.items():
        out.append(_i_case(ctx, tid, fn, init, query, route, allowed))
    for tid, why in I_NEEDS_16.items():
        out.append({"id": tid, "status": "n/a", "failed_checks": [], "reason": "not applicable (needs task 16): " + why})
    return out


# ----------------------------------------------------------------------------------------------- registry and CLI
GROUPS = {name: None for name in GROUP_NAMES}      # None = not built yet (later tasks)
NARROWABLE = {"focus", "visibility", "probes", "blocked", "partial", "recovery"}
GROUPS.update({"matrix": run_matrix, "focus": run_focus, "visibility": run_visibility, "header": run_header, "zoom": run_zoom, "perf": run_perf,
               "probes": run_probes, "hero": run_hero, "tiles": run_tiles, "tabs": run_tabs, "remote": run_remote, "ai": run_ai, "plans": run_plans, "office": run_office, "faq": run_faq, "consent": run_consent, "layers": run_layers, "lang": run_lang, "blocked": run_blocked, "partial": run_partial, "recovery": run_recovery})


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
