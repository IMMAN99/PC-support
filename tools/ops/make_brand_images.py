#!/usr/bin/env python3
"""QA-1 (SEO-02, L-02): renders the link-preview image (assets/img/share.png, 1200×630) and the home-screen icon
(assets/img/apple-touch-icon.png, 180×180) in Chromium, so the Persian text is shaped by a real browser with the
site's own Vazirmatn font. Re-run after changing the wording or colours; the PNGs are committed.
Usage (repo root): python3 tools/ops/make_brand_images.py"""
import asyncio
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[2]
FONTS = (ROOT / "assets/vazirmatn-inlined.css").read_text(encoding="utf-8")
LOGO = ('<svg viewBox="0 0 24 24" fill="none" stroke="#FFB38A" stroke-width="1.8" stroke-linecap="round" '
        'stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"></rect><path d="M8 20h8M12 16v4"></path>'
        '<path d="M7 10h2l1.5-2.5L13 12l1.5-2H17"></path></svg>')

SHARE = f"""<!DOCTYPE html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><style>{FONTS}
* {{ box-sizing: border-box; }}
html, body {{ margin: 0; width: 1200px; height: 630px; overflow: hidden; }}
body {{ background: #13213C; color: #fff; font-family: Vazirmatn; position: relative; }}
.box {{ position: absolute; inset: 0 96px; display: flex; flex-direction: column; justify-content: center; }}
.blob {{ position: absolute; left: -120px; bottom: -160px; width: 520px; height: 520px; border-radius: 50%; background: #1C2D50; }}
.logo {{ display: flex; align-items: center; gap: 20px; font-size: 44px; font-weight: 800; color: #FFB38A; position: relative; }}
.logo svg {{ width: 76px; height: 76px; }}
h1 {{ font-size: 68px; font-weight: 900; line-height: 1.35; margin: 36px 0 18px; position: relative; }}
h1 span {{ color: #FF6B2C; }}
p {{ font-size: 32px; font-weight: 500; color: #D5DEEE; margin: 0; position: relative; }}
</style></head><body><div class="blob"></div><div class="box">
<div class="logo">{LOGO}<span>پشتیبان پی‌سی</span></div>
<h1>پشتیبانی رایانه <span>از راه دور</span> و حضوری</h1>
<p>عیب‌یاب هوشمند · کارشناس واقعی · دفتر در تهران</p>
</div></body></html>"""

ICON = f"""<!DOCTYPE html><html><head><style>
html, body {{ margin: 0; width: 180px; height: 180px; background: #13213C; }}
body {{ display: grid; place-items: center; }} svg {{ width: 124px; height: 124px; }}
</style></head><body>{LOGO}</body></html>"""


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        for html, (w, h), out in ((SHARE, (1200, 630), "share.png"), (ICON, (180, 180), "apple-touch-icon.png")):
            pg = await b.new_page(viewport={"width": w, "height": h})
            await pg.set_content(html)
            await pg.evaluate("document.fonts.ready")
            await pg.screenshot(path=str(ROOT / "assets/img" / out))
            await pg.close()
        await b.close()
    print("wrote assets/img/share.png and assets/img/apple-touch-icon.png")


asyncio.run(main())
