#!/usr/bin/env python3
"""R1 screenshots: whole page and every window, light/dark × desktop/phone (390, 320), presence mocked at 2.
Prints console errors, sideways scroll and small tap targets for the page and each open window.
Usage (repo root): python3 tools/shots/shots_r1b.py OUT_DIR [--quick]"""
import asyncio, json, sys
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[2]
FILE = (ROOT / "پیش‌نمایش_آفلاین.html").as_uri()
OUT = Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
QUICK = "--quick" in sys.argv
API = "http://api.test"
CORS = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Accept"}
WINDOWS = {
    "remote": "openRemoteModal()",
    "booking": "openBookingModal()",
    "tracking": "openTrackingModal()",
    "ai-drawer": "toggleAiDrawer(true)",
}
PROBE = """(scope) => {
  const doc = document.documentElement;
  const root = scope ? document.querySelector(scope) : document;
  const small = [...root.querySelectorAll('a, button, input[type=radio], input[type=checkbox], select')]
    .filter(e => e.offsetParent !== null && !e.closest('[data-feature]'))
    .map(e => { const r = e.getBoundingClientRect(); return { t: (e.getAttribute('aria-label') || e.textContent || e.id).trim().slice(0, 28), w: Math.round(r.width), h: Math.round(r.height) }; })
    .filter(r => r.w < 24 || r.h < 24);
  return { sideways: doc.scrollWidth - doc.clientWidth, small: small.slice(0, 8) };
}"""


async def route(r):
    if r.request.method == "OPTIONS":
        return await r.fulfill(status=204, headers=CORS)
    if r.request.url.endswith("/api/presence"):
        return await r.fulfill(status=200, headers=CORS, content_type="application/json", body=json.dumps({"online": 2}))
    return await r.fulfill(status=404, headers=CORS, body="{}")


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        sizes = (("desktop", 1440, 900), ("phone390", 390, 844), ("phone320", 320, 700))
        for scheme in ("light", "dark"):
            for name, w, h in (sizes[:1] if QUICK else sizes):
                ctx = await b.new_context(viewport={"width": w, "height": h}, color_scheme=scheme, reduced_motion="reduce",
                                          is_mobile=w < 500, has_touch=w < 500)
                await ctx.add_init_script(f"window.POSHTIBAN_CONFIG={{apiBase:'{API}'}}")
                await ctx.route(API + "/**", route)
                pg = await ctx.new_page()
                errs = []
                pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
                pg.on("pageerror", lambda e: errs.append(str(e)))
                await pg.goto(FILE)
                await pg.wait_for_timeout(1200)
                print(scheme, name, "page", await pg.evaluate(PROBE, None))
                full = await pg.evaluate("document.documentElement.scrollHeight")
                await pg.set_viewport_size({"width": w, "height": full})
                await pg.wait_for_timeout(300)
                await pg.screenshot(path=str(OUT / f"{scheme}-{name}-page.png"))
                await pg.set_viewport_size({"width": w, "height": h})
                for win, js in WINDOWS.items():
                    await pg.evaluate("scrollTo(0,0)")
                    await pg.evaluate(js)
                    await pg.wait_for_timeout(1000)
                    print(scheme, name, win, await pg.evaluate(PROBE, None))
                    await pg.screenshot(path=str(OUT / f"{scheme}-{name}-{win}.png"))
                    await pg.keyboard.press("Escape")
                    await pg.evaluate("toggleAiDrawer(false)")
                    await pg.wait_for_timeout(300)
                print(scheme, name, "errors", errs)
                await ctx.close()
        await b.close()

asyncio.run(main())
