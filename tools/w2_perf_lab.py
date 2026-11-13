# -*- coding: utf-8 -*-
"""W2 task 22: lab performance run (spec 10). Production build, Chromium CDP throttling (CPU 4x, Slow 4G 150 ms RTT / 1.6 Mbps),
375 px, 5 runs each for fa and en. Reports every run; never counts missing data as a pass.
  python3 tools/w2_perf_lab.py [--runs 5] [--out report.json]"""
import argparse, json, platform, statistics, sys, time
from importlib.metadata import version
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import site_smoke as ss
from playwright.sync_api import sync_playwright

INIT = r"""(() => { const P = window.__perf = {lcp: null, cls: 0, ev: [], supported: (PerformanceObserver.supportedEntryTypes || []).includes('event')};
  try { new PerformanceObserver(l => l.getEntries().forEach(e => { P.lcp = e.startTime; P.lcpEl = (e.element && (e.element.id || e.element.tagName)) || ''; })).observe({type: 'largest-contentful-paint', buffered: true}); } catch (_) {}
  try { new PerformanceObserver(l => l.getEntries().forEach(e => { if (!e.hadRecentInput) P.cls += e.value; })).observe({type: 'layout-shift', buffered: true}); } catch (_) {}
  try { new PerformanceObserver(l => l.getEntries().forEach(e => P.ev.push({n: e.name, id: e.interactionId, d: e.duration, t: e.target && (e.target.id || e.target.localName)}))).observe({type: 'event', durationThreshold: 16, buffered: false}); } catch (_) {}
})();"""
CONTROL = r"""() => { const b = document.createElement('button'); b.id = 'w2PerfCtl'; b.textContent = 'ctl'; b.style.cssText = 'position:fixed;top:4px;left:4px;width:90px;height:44px;z-index:99999';
  b.addEventListener('click', () => { const t = performance.now(); while (performance.now() - t < 60); }); document.body.appendChild(b); }"""


class GzSite(ss.Site):
    """The production build served like deploy/Caddyfile (`encode gzip`): text files gzip-compressed; same API stubs and CSP as ss.Site."""
    def __init__(self, root, csp):
        import gzip, http.server, functools, mimetypes, threading, urllib.parse
        self.root, self.csp, self.inject, self.log, self.hits, self.dyn = Path(root), csp, {}, [], [], {}
        base = self.root; cache = {}

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def do_GET(self):
                path = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
                if path in ("/api/presence", "/api/auth/get-session"):
                    b = json.dumps({"online": 3} if path.endswith("presence") else None).encode(); ct = "application/json"; enc = None
                else:
                    f = base / (path.lstrip("/") or "index.html")
                    if not f.is_file(): self.send_error(404); return
                    b = f.read_bytes(); ct = mimetypes.guess_type(str(f))[0] or "application/octet-stream"; enc = None
                    if f.suffix in (".html", ".js", ".css", ".json", ".svg", ".xml", ".txt"):
                        b = cache.setdefault(str(f), gzip.compress(b, 6)); enc = "gzip"
                self.send_response(200); self.send_header("Content-Type", ct + ("; charset=utf-8" if ct.startswith("text/") or "javascript" in ct else ""))
                if enc: self.send_header("Content-Encoding", enc)
                if csp: self.send_header("Content-Security-Policy", csp)
                self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.origin = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()


def throttle(ctx, page):
    cdp = ctx.new_cdp_session(page)
    cdp.send("Emulation.setCPUThrottlingRate", {"rate": 4})
    cdp.send("Network.enable")
    cdp.send("Network.emulateNetworkConditions", {"offline": False, "latency": 150, "downloadThroughput": 1.6e6 / 8, "uploadThroughput": 750e3 / 8})
    return cdp


def newctx(browser, site, lang, consent):
    ctx = browser.new_context(viewport={"width": 375, "height": 800}, device_scale_factor=1, locale="en-US" if lang == "en" else "fa-IR", timezone_id="Asia/Tehran")
    ctx.route(lambda u: not u.startswith(site.origin) and not u.startswith("data:"), lambda r: r.abort())
    ctx.add_init_script(INIT)
    if consent:
        ctx.add_init_script("try{localStorage.setItem('poshtiban_consent', JSON.stringify({v:'%s', region:'other', prefs:false, at:'2026-11-07T00:00:00Z'}))}catch(_){}" % ss.consent_version())
    return ctx


def load_metrics(browser, site, lang):
    """first visit (consent banner shown), cold cache"""
    ctx = newctx(browser, site, lang, False); page = ctx.new_page(); throttle(ctx, page)
    try:
        page.goto(site.url("?lang=en" if lang == "en" else ""), wait_until="load", timeout=120000)
        page.wait_for_timeout(4000)
        p = page.evaluate("window.__perf")
        return {"lcp_ms": p["lcp"], "lcp_el": p.get("lcpEl"), "cls": round(p["cls"], 4), "status": "ok" if p["lcp"] is not None else "failed: no LCP entry"}
    except Exception as e:
        return {"status": f"failed: {type(e).__name__}: {e}"[:200]}
    finally:
        ctx.close()


def tap(page, sel):
    loc = page.locator(sel).first
    loc.scroll_into_view_if_needed(timeout=30000); page.wait_for_timeout(300)
    bb = loc.bounding_box()
    page.evaluate("window.__perf.ev.length = 0")
    page.mouse.click(bb["x"] + bb["width"] / 2, bb["y"] + bb["height"] / 2)
    page.wait_for_timeout(1200)
    return page.evaluate("window.__perf.ev")


def interactions(browser, site, lang):
    ctx = newctx(browser, site, lang, True); page = ctx.new_page(); out = {}
    try:
        page.goto(site.url("?lang=en" if lang == "en" else ""), wait_until="load", timeout=120000)
        page.wait_for_timeout(3000)
        if not page.evaluate("window.__perf.supported"):
            return {k: {"outcome": "unsupported", "ms": None} for k in ("language", "theme", "tab", "chip", "ask", "control")}
        # control: proves the observer works in this run
        page.evaluate(CONTROL)
        ev = tap(page, "#w2PerfCtl"); ctl = [e for e in ev if e["id"] and e["d"] >= 50]
        control_ok = bool(ctl); out["control"] = {"outcome": "measured" if control_ok else "failed", "ms": max([e["d"] for e in ctl], default=None)}
        page.evaluate("document.getElementById('w2PerfCtl').remove()")
        plan = [("language", "#langToggleBtn"), ("theme", "#mobileThemeBtn"), ("tab", "#helpTab-soft"), ("chip", "#heroChips .pp-chip"), ("ask", "#heroAskBtn")]
        for name, sel in plan:
            try:
                if name == "theme":      # at 375 px the theme button lives in the phone menu: open it (untimed), then tap it
                    page.evaluate("document.getElementById('mobileMenuBtn').click()"); page.wait_for_timeout(800)
                if name == "ask":
                    page.evaluate("document.getElementById('heroAskInput').value='my computer is slow'")
                ev = tap(page, sel)
                if name == "theme":
                    page.evaluate("document.getElementById('mobileMenuBtn').click()"); page.wait_for_timeout(600)
                inter = [e for e in ev if e["id"]]
                if inter:
                    out[name] = {"outcome": "measured", "ms": max(e["d"] for e in inter), "entries": [(e["n"], e["d"]) for e in inter]}
                elif control_ok:
                    out[name] = {"outcome": "below threshold", "ms": "<16"}
                else:
                    out[name] = {"outcome": "failed: no entry and the control did not prove the observer", "ms": None}
            except Exception as e:
                out[name] = {"outcome": f"failed: {type(e).__name__}: {e}"[:160], "ms": None}
        return out
    except Exception as e:
        return {"run": {"outcome": f"failed: {type(e).__name__}: {e}"[:200]}}
    finally:
        ctx.close()


def med(vals):
    v = [x for x in vals if isinstance(x, (int, float))]
    return (statistics.median(v), len(v)) if v else (None, 0)


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--runs", type=int, default=5); ap.add_argument("--out", default="perf_report.json"); ap.add_argument("--gzip", action="store_true"); a = ap.parse_args()
    site, tmp = ss.start_site("prod")
    if a.gzip:
        site.close(); site = GzSite(site.root, site.csp)
    rep = {"env": {"playwright": version("playwright"), "os": platform.platform(), "cpu_throttle": "4x", "network": "150 ms RTT, 1.6 Mbps down, 750 kbps up",
                   "viewport": "375x800 dpr1", "commit": __import__("subprocess").run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip(),
                   "build": "production (assemble_offline, POSHTIBAN_BUILD_MODE=production)", "server": "gzip like deploy/Caddyfile `encode gzip`" if a.gzip else "static server, no compression"}, "runs": {}}
    with sync_playwright() as pw:
        b = pw.chromium.launch(); rep["env"]["browser"] = "chromium " + b.version
        for lang in ("fa", "en"):
            rep["runs"][lang] = []
            for i in range(a.runs):
                t = time.time(); r = {"run": i + 1, "load": load_metrics(b, site, lang), "interactions": interactions(b, site, lang), "secs": round(time.time() - t)}
                rep["runs"][lang].append(r); print(lang, i + 1, json.dumps(r, ensure_ascii=False)[:400], flush=True)
        b.close()
    site.close()
    for lang in ("fa", "en"):
        R = rep["runs"][lang]; s = {}
        s["lcp_median"], s["lcp_n"] = med([r["load"].get("lcp_ms") for r in R]); s["cls_median"], s["cls_n"] = med([r["load"].get("cls") for r in R])
        for k in ("language", "theme", "tab", "chip", "ask"):
            vals = []
            for r in R:
                o = r["interactions"].get(k, {})
                vals.append(o.get("ms") if o.get("outcome") == "measured" else (0 if o.get("outcome") == "below threshold" else None))
            s[k + "_median"], s[k + "_n"] = med(vals)
        rep.setdefault("summary", {})[lang] = s
    Path(a.out).write_text(json.dumps(rep, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(rep["summary"], indent=1))


main()
