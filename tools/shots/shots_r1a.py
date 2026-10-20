#!/usr/bin/env python3
"""R1a screenshots: light/dark × desktop/phone (390, 320) of the offline build, presence mocked at 2 online.
Also prints console errors, sideways scroll and small tap targets in the new sections.
Usage (repo root): python3 tools/shots/shots_r1a.py OUT_DIR"""
import asyncio, json, sys
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[2]
FILE = (ROOT / "پیش‌نمایش_آفلاین.html").as_uri()
OUT = Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
API = "http://api.test"
CORS = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Accept"}

PROBE = """() => {
  const doc = document.documentElement;
  const small = [...document.querySelectorAll('header a, header button, #overview a, #overview button, #get-help a, #get-help button, .pp-strip a')]
    .filter(e => e.offsetParent !== null)
    .map(e => ({ t: (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 30), w: Math.round(e.getBoundingClientRect().width), h: Math.round(e.getBoundingClientRect().height) }))
    .filter(r => r.w < 44 || r.h < 44);
  return { sideways: doc.scrollWidth - doc.clientWidth, small };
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
        for scheme in ("light", "dark"):
            for name, w, h in (("desktop", 1440, 900), ("phone390", 390, 844), ("phone320", 320, 700)):
                for motion in ("reduce",):
                    ctx = await b.new_context(viewport={"width": w, "height": h}, color_scheme=scheme, reduced_motion=motion,
                                              is_mobile=w < 500, has_touch=w < 500, device_scale_factor=1)
                    await ctx.add_init_script(f"window.POSHTIBAN_CONFIG={{apiBase:'{API}'}}")
                    await ctx.route(API + "/**", route)
                    pg = await ctx.new_page()
                    errs = []
                    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
                    pg.on("pageerror", lambda e: errs.append(str(e)))
                    await pg.goto(FILE)
                    await pg.wait_for_timeout(1500)
                    probe = await pg.evaluate(PROBE)
                    print(scheme, name, "errors:", errs, "sideways:", probe["sideways"], "small:", probe["small"])
                    # top of page = what a visitor sees first; then the full R1a part (header → help section)
                    await pg.screenshot(path=str(OUT / f"{scheme}-{name}-top.png"))
                    end = await pg.evaluate("() => { const e = document.getElementById('get-help'); return Math.ceil(e.getBoundingClientRect().bottom + scrollY); }")
                    await pg.set_viewport_size({"width": w, "height": end})
                    await pg.wait_for_timeout(300)
                    await pg.screenshot(path=str(OUT / f"{scheme}-{name}-r1a.png"), clip={"x": 0, "y": 0, "width": w, "height": end})
                    if name == "phone390":
                        await pg.set_viewport_size({"width": w, "height": h})
                        await pg.evaluate("scrollTo(0,0)")
                        await pg.click("#mobileMenuBtn")
                        await pg.wait_for_timeout(300)
                        await pg.screenshot(path=str(OUT / f"{scheme}-{name}-menu.png"))
                    await ctx.close()
        await b.close()

asyncio.run(main())
