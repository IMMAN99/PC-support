#!/usr/bin/env python3
"""LA: the production website build (tools/ops/assemble_offline.py with POSHTIBAN_BUILD_MODE=production).
Checks: real title, same-origin API, the portal address, no script/stylesheet from another site (W1-18), photo text
reading switched off with production wording (no CDN script), and no page errors. Usage: python3 tools/test_production_build.py"""
import asyncio, json, os, re, subprocess, sys, tempfile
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
        cfg = re.search(r"window\.POSHTIBAN_CONFIG = (\{.*?\});", html)
        if not cfg or json.loads(cfg.group(1)) != {"apiBase": "", "portalBase": "https://portal.poshtiban.example"}: bad.append(f"config {cfg and cfg.group(1)}")
        if re.search(r'<script[^>]*\ssrc=["\']https?:', html, re.I): bad.append("external <script src>")
        if re.search(r'<link[^>]*rel=["\']stylesheet["\'][^>]*href=["\']https?:', html, re.I): bad.append("external stylesheet")
        if 'content="production"' not in html: bad.append("no production build marker")
        async with async_playwright() as p:
            b = await p.chromium.launch(); pg = await b.new_page(); errs = []
            pg.on("pageerror", lambda e: errs.append(str(e)))
            await pg.goto(out.as_uri()); await pg.wait_for_timeout(600)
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
