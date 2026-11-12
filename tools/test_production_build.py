#!/usr/bin/env python3
"""LA: the production website build (tools/ops/assemble_offline.py with POSHTIBAN_BUILD_MODE=production).
Checks: real title, same-origin API, the portal address, no script/stylesheet from another site (W1-18), photo text
reading switched off with production wording (no CDN script), and no page errors. Usage: python3 tools/test_production_build.py"""
import asyncio, base64, hashlib, json, os, re, subprocess, sys, tempfile
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
SOURCE_TITLE = re.search(r"<title>(.*?)</title>", (ROOT / "پشتیبان_رایانه.html").read_text(encoding="utf-8")).group(1)


def build(out: Path, **env) -> subprocess.CompletedProcess:
    e = {**os.environ, "POSHTIBAN_BUILD_MODE": "production", "POSHTIBAN_OUT": str(out), **env}
    return subprocess.run([sys.executable, "tools/ops/assemble_offline.py"], cwd=ROOT, env=e, capture_output=True, text=True)


async def main():
    bad = []
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "site" / "index.html"
        r = build(out, POSHTIBAN_PORTAL_BASE="https://portal.poshtiban.example")
        if r.returncode != 0:
            raise SystemExit(f"FAIL build: {r.stderr[-400:]}")
        html = out.read_text(encoding="utf-8")
        if f"<title>{SOURCE_TITLE}</title>" not in html: bad.append("title is not the site's own title")
        if "پیش‌نمایش آفلاین" in re.search(r"<title>(.*?)</title>", html).group(1): bad.append("offline-preview title in production")
        cfg = re.search(r'<script type="application/json" id="poshtiban-config">(\{.*?\})</script>', html)
        if not cfg or json.loads(cfg.group(1)) != {"apiBase": "", "portalBase": "https://portal.poshtiban.example"}: bad.append(f"config {cfg and cfg.group(1)}")
        if re.search(r'<script[^>]*\ssrc=["\']https?:', html, re.I): bad.append("external <script src>")
        if re.search(r'<link[^>]*rel=["\']stylesheet["\'][^>]*href=["\']https?:', html, re.I): bad.append("external stylesheet")
        if 'content="production"' not in html: bad.append("no production build marker")
        # QA-1 (S-01/P-01): scripts and fonts are separate files; the only inline script is allowed by the Caddyfile hash
        js = sorted(p.name for p in (out.parent / "assets/js").glob("*.js"))
        fonts = sorted(p.name for p in (out.parent / "assets/fonts").glob("*.woff2"))
        if len(js) != 11 or len(fonts) != 6: bad.append(f"emitted files js={js} fonts={fonts}")
        if "base64," in html and "font/woff2;base64" in html: bad.append("fonts still inline")
        inline = [m.group(1) for m in re.finditer(r'<script(?![^>]*\bsrc=)(?![^>]*type="application/(?:ld\+)?json")[^>]*>(.*?)</script>', html, re.S)]
        site_csp = re.findall(r'header Content-Security-Policy "([^"]*)"', (ROOT / "deploy/Caddyfile").read_text())[0]
        for body in inline:
            h = "'sha256-" + base64.b64encode(hashlib.sha256(body.encode("utf-8")).digest()).decode() + "'"
            if h not in site_csp: bad.append(f"inline script hash {h} is not in deploy/Caddyfile's website CSP")
        if "'unsafe-inline'" in site_csp.split("script-src", 1)[1].split(";", 1)[0]: bad.append("script-src allows 'unsafe-inline'")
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
        async with async_playwright() as p:
            b = await p.chromium.launch(); pg = await b.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(out.as_uri()); await pg.wait_for_timeout(600)
            missing = await pg.evaluate("""() => { const out = [];
                document.querySelectorAll('*').forEach(el => [...el.attributes].filter(a => a.name.startsWith('data-on')).forEach(a =>
                  (a.value.match(/[A-Za-z_$][\\w$]*(?=\\()/g) || []).forEach(n => { if (!['event', 'preventDefault', 'stopPropagation'].includes(n) && typeof window[n] !== 'function') out.push(n); })));
                return out; }""")
            if missing: bad.append(f"data-on* handlers name missing functions: {sorted(set(missing))}")
            ocr = await pg.evaluate("""async () => { let e = ''; try { await loadTesseractOcr(); } catch (x) { e = x.message; }
                return { e, scripts: document.querySelectorAll('script[src*="tesseract"]').length }; }""")
            report = await pg.evaluate("""async () => { window.LOCAL_THINK_MS = 0; selectedVisionBase64 = 'c2FtcGxl'; selectedVisionMimeType = 'image/jpeg';
                await runAiVisionDiagnosis(); return document.getElementById('diagReportDesc').innerText; }""")
            await b.close()
        if ocr != {"e": "OCR_DISABLED", "scripts": 0}: bad.append(f"ocr {ocr}")
        if "پیش‌نمایش آفلاین" in report or "خواندن خودکار متن عکس در سایت فعال نیست" not in report: bad.append(f"photo report wording: {report[-160:]!r}")
        if errs: bad.append(f"page errors {errs}")
        r2 = build(Path(d) / "x.html", POSHTIBAN_PORTAL_BASE="http://portal.poshtiban.example")
        if r2.returncode == 0: bad.append("an http:// portal address was accepted for production")
    print("PASS" if not bad else "FAIL:\n- " + "\n- ".join(bad))
    sys.exit(1 if bad else 0)


asyncio.run(main())
