#!/usr/bin/env python3
"""W2 site smoke harness (part 2a: server, browser-health collector, matrix, header, zoom and perf groups).

  python3 tools/site_smoke.py --target dev --only matrix,header,zoom,perf [--shots DIR] [--out reports/w2_smoke.json]

Groups are registered once in GROUPS. A group that is not built yet (None) is refused by --only, never silently skipped.
Everything a run finds is reported; nothing is hidden. Exit code 1 when any result failed, 2 for a usage problem.
Spec: docs/superpowers/specs/2026-11-01-w2-website-redesign-design.md (13 matrix and browser health, 7.3 header, 10 perf, 19 screenshots).
"""
import argparse, datetime, functools, http.server, json, os, re, subprocess, sys, tempfile, threading, urllib.parse
from pathlib import Path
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
        except Exception:
            w = {"onerror": [], "rejection": []}
        for e in w["onerror"]: self._add("onerror", e["message"], self._path(e["source"]))
        for e in w["rejection"]: self._add("unhandledrejection", e["message"], "")
        need = set(required)
        try:
            need.update(self.page.evaluate("""[...document.querySelectorAll('script[src],link[rel=stylesheet][href]')].map(e => e.src || e.href)""" ))
        except Exception:
            pass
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
            # dev only, like the Tailwind stub: the source HTML links Google Fonts (the production build inlines the font); empty CSS
            ctx.route("https://fonts.googleapis.com/**", lambda r: r.fulfill(status=200, content_type="text/css", body=""))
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


SETTLE = """async () => { await document.fonts.ready; return document.fonts.check('16px Vazirmatn'); }"""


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
  const targets = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab],[tabindex]:not([tabindex="-1"])')]
    .filter(e => !e.disabled && vis(e)).map(e => { const r = e.getBoundingClientRect();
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
          fontsOk: document.fonts.check('16px Vazirmatn'), persianLeaks: leaks, leakSample};
}"""


def run_axe(ctx, page):
    if ctx.axe is None:
        return {"status": "not run", "detail": "portal/node_modules/axe-core/axe.min.js is absent"}
    page.evaluate(ctx.axe)
    res = page.evaluate("async () => { const r = await axe.run(document, {resultTypes: ['violations'], preload: false}); return r.violations.map(v => ({id: v.id, impact: v.impact, nodes: v.nodes.length})); }")
    bad = [v for v in res if v["impact"] in ("serious", "critical")]
    return {"status": "fail" if bad else "pass", "serious_critical": bad, "all_violations": len(res)}


def result(test_id, checks, **extra):
    """checks: {name: (status, detail)}; the result fails if any check failed. `not run` is reported and does not hide a failure."""
    failed = [n for n, (s, _) in checks.items() if s == "fail"]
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
                        "fonts": ("pass" if fonts else "fail", f"document.fonts.check('16px Vazirmatn') = {fonts}"),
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
                                      other_checks_pending=["focus-ring check: group focus (part 2b)"]))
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
    miss = [x for x in m["missing"] if not (want_lang_in_menu and x.startswith("lang") and menu_open)]
    checks["items_present"] = ("fail" if miss else "pass", f"missing {miss}" if miss else f"widths {m['widths']}")
    checks["no_overlap"] = ("fail" if m["overlaps"] else "pass", f"overlaps {m['overlaps']}")
    checks["centred_2px"] = ("fail" if m["off"] else "pass", f"off-centre {m['off']}")
    checks["menu_gap_8px"] = ("fail" if m["gap"] is not None and m["gap"] < 8 else "pass", f"gap to nearest neighbour {m['gap']}")
    checks["controls_44"] = ("fail" if m["small"] else "pass", f"under 44x44: {m['small']}")
    checks["no_clipping"] = ("fail" if m["clipped"] or m["rowClipped"] or m["pageOverflow"] else "pass", f"clipped {m['clipped']} row {m['rowClipped']} page {m['pageOverflow']}")
    checks["no_wrapping"] = ("fail" if m["wrapped"] else "pass", f"wrapped {m['wrapped']}")
    lp = m["langPlace"]
    checks["language_button_placement"] = (("pass" if (lp == "menu") == want_lang_in_menu and lp else "fail") if (lp or not menu_open) else "fail",
                                           f"language button in {lp!r}, spec: {'menu top row' if want_lang_in_menu else 'bar'} at {w}px")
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


# ----------------------------------------------------------------------------------------------- registry and CLI
GROUPS = {name: None for name in GROUP_NAMES}      # None = not built yet (parts 2b and 2c)
GROUPS.update({"matrix": run_matrix, "header": run_header, "zoom": run_zoom, "perf": run_perf})


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--target", choices=("dev", "prod"), default="dev")
    ap.add_argument("--only", help="comma-separated groups: " + ",".join(GROUP_NAMES))
    ap.add_argument("--shots", metavar="DIR")
    ap.add_argument("--out", default="reports/w2_smoke.json")
    ap.add_argument("--coverage", action="store_true")
    a = ap.parse_args()
    if a.coverage:
        print("coverage: not implemented (part 2c)"); return 2
    names = [n.strip() for n in a.only.split(",")] if a.only else [n for n, f in GROUPS.items() if f]
    for n in names:
        if n not in GROUPS:
            print(f"unknown group {n!r}; groups: {', '.join(GROUP_NAMES)}"); return 2
        if GROUPS[n] is None:
            print(f"group {n!r} is not built yet (part 2b/2c); refusing to skip it silently"); return 2
    if a.shots: Path(a.shots).mkdir(parents=True, exist_ok=True)
    site, tmp = start_site(a.target)
    report = {"target": a.target, "commit": subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip(),
              "groups": {}}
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
    out = Path(a.out); out = out if out.is_absolute() else ROOT / out
    out.parent.mkdir(parents=True, exist_ok=True); out.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    total = fail = 0
    for n, res in report["groups"].items():
        f = sum(r["status"] == "fail" for r in res); total += len(res); fail += f
        print(f"{n}: {len(res) - f} pass, {f} fail of {len(res)}")
    print(f"SMOKE: {total - fail} passed, {fail} failed -> {out}")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
