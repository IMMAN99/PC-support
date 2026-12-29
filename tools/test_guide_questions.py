#!/usr/bin/env python3
"""The optional «سؤال‌هایم را ذخیره کنید» tick (window.POSHTIBAN_CONFIG.guideQuestions): hidden when switched off, nothing is sent without
the tick, one tick covers both message boxes, only the text is sent, and a failing server changes nothing for the visitor.
Usage: python3 tools/test_guide_questions.py"""
import asyncio, functools, http.server, json, sys, threading
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
Q1, Q2 = "پرینترم چاپ نمی‌کند", "لپ‌تاپم کند شده"
MAIN = "async q => { window.LOCAL_THINK_MS = 0; document.getElementById('aiProblemInput').value = q; await runAiTextDiagnosis(); return document.getElementById('diagReportCard').innerText; }"
CHAT = "async q => { window.LOCAL_THINK_MS = 0; toggleAiDrawer(true); document.getElementById('aiChatDrawerInput').value = q; await handleAiChatSubmit(); return document.getElementById('aiChatHistoryContainer').lastElementChild.innerText; }"


async def main():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    bad = []
    def check(name, ok, detail=""):
        print("  ✓" if ok else "  ✗", name, "" if ok else str(detail)[:300])
        if not ok: bad.append(name)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        async def page(on):
            pg, sent = await b.new_page(), []
            async def api(route):
                if route.request.url.endswith("/api/guide-questions"): sent.append(json.loads(route.request.post_data))
                await route.fulfill(status=503, body="{}")
            await pg.route("**/api/**", api)
            await pg.add_init_script("window.POSHTIBAN_CONFIG = " + json.dumps({"apiBase": "", **({"guideQuestions": True} if on else {})}))
            await pg.goto(f"http://127.0.0.1:{srv.server_port}/%D9%BE%D8%B4%D8%AA%DB%8C%D8%A8%D8%A7%D9%86_%D8%B1%D8%A7%DB%8C%D8%A7%D9%86%D9%87.html")
            return pg, sent
        pg, sent = await page(False)
        check("switched off: no tick", await pg.locator("[data-guide-save]:visible").count() == 0)
        await pg.evaluate(MAIN, Q1)
        check("switched off: nothing is sent", not sent, sent)
        pg, sent = await page(True)
        ticks = pg.locator("[data-guide-save] input")
        check("switched on: two ticks, both off", await ticks.count() == 2 and not await ticks.nth(0).is_checked() and not await ticks.nth(1).is_checked())
        await pg.evaluate(MAIN, Q1)
        check("no tick: nothing is sent", not sent, sent)
        await ticks.nth(0).check()
        check("one tick covers both boxes", await ticks.nth(1).is_checked())
        a, c = await pg.evaluate(MAIN, Q1), await pg.evaluate(CHAT, Q2)
        check("only the text is sent, once a question", sent == [{"text": Q1}, {"text": Q2}], sent)
        check("a failing server changes nothing for the visitor", "پرینتر" in a and "کند" in c, (a, c))
        await pg.evaluate(CHAT, "۱")
        await ticks.nth(1).uncheck()
        await pg.evaluate(CHAT, Q1)
        check("a menu choice is not sent, and nothing after unticking", len(sent) == 2, sent)
        await pg.reload()
        check("off again after a reload", not await pg.locator("[data-guide-save] input").nth(0).is_checked())
        if len(sys.argv) > 1:   # a folder for pictures
            for name, w, dark in (("desktop", 1200, False), ("phone", 375, True)):
                await pg.set_viewport_size({"width": w, "height": 800}); await pg.emulate_media(color_scheme="dark" if dark else "light")
                await pg.locator("#aiTextDiagnosticCard").scroll_into_view_if_needed(); await pg.wait_for_timeout(700)
                await pg.locator("#aiTextDiagnosticCard").screenshot(path=f"{sys.argv[1]}/{name}-main.png")
                await pg.evaluate("toggleAiDrawer(true)"); await pg.wait_for_timeout(900)
                await pg.screenshot(path=f"{sys.argv[1]}/{name}-chat.png"); await pg.evaluate("toggleAiDrawer(false)"); await pg.wait_for_timeout(600)
        await b.close()
    srv.shutdown()
    if bad: sys.exit(f"FAIL: {bad}")
    print("PASS")

asyncio.run(main())
