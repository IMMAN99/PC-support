# -*- coding: utf-8 -*-
"""W2 task 22 step 5: one PNG per page section at 375 and 1440, fa/en, light/dark (production build, DPR 1, spec 19 page conditions).
  python3 tools/w2_section_shots.py OUTDIR"""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import site_smoke as ss
from playwright.sync_api import sync_playwright

SECTIONS = ["#mainHeader", "#overview", "#get-help", "#ai-diagnostic", "#remote-support", "#slow-pc", "#plans", "#office", "#faq", "footer"]


def main(out):
    out = Path(out); out.mkdir(parents=True, exist_ok=True)
    site, tmp = ss.start_site("prod"); n = miss = 0
    with sync_playwright() as pw:
        ctx = ss.Ctx(pw, site, "prod", None)
        for lang in ("fa", "en"):
            for theme in ("light", "dark"):
                for w, h in ((375, 800), (1440, 900)):
                    c, page, health = ctx.page(w, h, lang, theme, test_id="shots")
                    ctx.load(page, lang)
                    for sel in SECTIONS:
                        loc = page.locator(sel).first
                        if not loc.count():
                            print("missing", sel, lang, theme, w); miss += 1; continue
                        loc.scroll_into_view_if_needed(); page.wait_for_timeout(150)
                        loc.screenshot(path=str(out / f"{lang}-{theme}-{w}-{sel.strip('#')}.png")); n += 1
                    c.close()
        ctx.browser.close()
    site.close()
    print(f"{n} screenshots, {miss} missing -> {out}")


main(sys.argv[1])
