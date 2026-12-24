#!/usr/bin/env python3
"""The page and our own guide model (window.POSHTIBAN_CONFIG.guideSearch): off sends nothing, on shows the server's card with an
honest source line, and a slow, failing or switched-off server leaves the rules' answer. Usage: python3 tools/test_guide_search.py"""
import asyncio, functools, http.server, json, sys, threading, time
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
QUESTION = "اینترنت دارم ولی سایت دانشگاه بالا نمیاد"
OWN, RULES = "انتخاب راهنما با هوش مصنوعی خودمان", "بدون هوش مصنوعی"
ASK = {"drawer": """async q => { window.LOCAL_THINK_MS = 0; toggleAiDrawer(true); document.getElementById('aiChatDrawerInput').value = q; await handleAiChatSubmit();
         return document.getElementById('aiChatHistoryContainer').lastElementChild.innerText; }""",
       "main": """async q => { window.LOCAL_THINK_MS = 0; document.getElementById('aiProblemInput').value = q; await runAiTextDiagnosis();
         return document.getElementById('diagReportCard').innerText; }"""}


async def ask(browser, origin, place, on, answer, question=QUESTION):
    sent, pg = [], await browser.new_page()
    async def api(route):
        if not route.request.url.endswith("/guide/search"): return await route.fulfill(status=503, body="{}")
        sent.append(json.loads(route.request.post_data))
        if answer == "slow": await asyncio.sleep(4)
        try: await route.fulfill(status=200 if isinstance(answer, dict) else 503, content_type="application/json", body=json.dumps(answer))
        except Exception: pass   # the page is already closed
    await pg.route("**/api/**", api)
    await pg.add_init_script("window.POSHTIBAN_CONFIG = " + json.dumps({"apiBase": "", **({"guideSearch": True} if on else {})}))
    await pg.goto(origin + "/%D9%BE%D8%B4%D8%AA%DB%8C%D8%A8%D8%A7%D9%86_%D8%B1%D8%A7%DB%8C%D8%A7%D9%86%D9%87.html")
    start = time.monotonic()
    text = await pg.evaluate(ASK[place], question)
    took = time.monotonic() - start
    await pg.close()
    return sent, text, took


async def main():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    origin, bad = f"http://127.0.0.1:{srv.server_port}", []
    def check(name, ok, detail=""):
        print("  ✓" if ok else "  ✗", name, "" if ok else str(detail)[:300])
        if not ok: bad.append(name)
    card = {"route": "answer", "card": "dev.printer", "candidates": []}
    async with async_playwright() as p:
        b = await p.chromium.launch()
        for place in ASK:
            sent, text, _ = await ask(b, origin, place, False, card)
            check(f"{place}: switched off, the question stays in the page", not sent and RULES in text, (sent, text))
            sent, text, _ = await ask(b, origin, place, True, card)
            check(f"{place}: switched on, the server's card is shown and named as our AI's pick", sent == [{"text": QUESTION}] and OWN in text and "پرینتر" in text, (sent, text))
            sent, text, _ = await ask(b, origin, place, True, card, "از لپ‌تاپم دود میاد")
            check(f"{place}: a danger the rules see is answered at once, nothing is sent", not sent and RULES in text, (sent, text))
            for why in (None, "slow"):
                sent, text, took = await ask(b, origin, place, True, why)
                check(f"{place}: server {'slow' if why else 'off'}, the rules answer within 3.5 s", len(sent) == 1 and RULES in text and took < 3.5, (sent, took, text))
        await b.close()
    srv.shutdown()
    if bad: sys.exit(f"FAIL: {bad}")
    print("PASS")

asyncio.run(main())
