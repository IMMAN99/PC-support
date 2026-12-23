#!/usr/bin/env python3
"""W2 task 20 (spec 6.2, 6.3, 6.4): provider responses are normalised before any fallback; a safety outcome never reaches the guide.
Network-free: the AI hosts are answered from tools/fixtures/ai-provider-responses/*.json by page.route; nothing leaves the machine.

  python3 tools/test_ai_safety.py

Kept apart from test_ai_provider_contract.py: that file tests the mock contract layer and has no real page flows.
AI-V1 (the Tesseract load under the production CSP) is in tools/site_smoke.py (--target prod --only ai)."""
import asyncio, json, sys
from pathlib import Path
from urllib.parse import urlsplit
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
PAGE = (ROOT / "پشتیبان_رایانه.html").as_uri()
FIX = ROOT / "tools/fixtures/ai-provider-responses"
HOSTS = {"api.openai.com": "openai", "api.anthropic.com": "anthropic", "openrouter.ai": "openrouter",
         "generativelanguage.googleapis.com": "gemini", "custom.example": "custom"}
SAFETY_FA = "این پاسخ به دلایل ایمنی نمایش داده نشد"
GUIDE_LABEL = "راهنمای داخلی سایت (بدون هوش مصنوعی)"
FAILS = []
COUNT = {"n": 0}


def check(name, ok, detail=""):
    COUNT["n"] += 1
    if not ok:
        FAILS.append(f"{name}: {detail}"[:400])


def fixtures():
    return {f.stem: json.loads(f.read_text(encoding="utf-8")) for f in sorted(FIX.glob("*.json"))}


def evidence_check(fx):
    """EVIDENCE.md names every fixture file, and every provider has a row."""
    text = (FIX / "EVIDENCE.md").read_text(encoding="utf-8")
    for name in fx:
        if name.startswith(("openai-safety", "anthropic-safety", "openrouter-safety")) or "-error-" in name:
            check(f"EVIDENCE names {name}", f"`{name}`" in text, "missing from EVIDENCE.md")
    for row in ("OpenAI", "Anthropic", "OpenRouter", "Gemini", "Custom"):
        check(f"EVIDENCE row {row}", row in text)
    check("EVIDENCE has retrieval date", "2026-11-13" in text)


class Scenario:
    """What the routed AI hosts answer now, and what they were asked."""
    def __init__(self):
        self.reply, self.requests = None, []

    def set(self, fx):
        self.reply, self.requests = fx, []


async def new_page(browser, scenario):
    ctx = await browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    page = await ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    await page.add_init_script("window.tailwind = window.tailwind || { config: {} }; window.LOCAL_THINK_MS = 0;")

    async def handler(route):
        host = urlsplit(route.request.url).hostname
        if host in HOSTS and scenario.reply is not None:
            scenario.requests.append(route.request.post_data or "")
            body = scenario.reply["body"]
            await route.fulfill(status=scenario.reply["status"], content_type="application/json" if not isinstance(body, str) else "text/plain",
                                body=json.dumps(body) if not isinstance(body, str) else body)
        else:
            await route.abort()
    await page.route("https://**/*", handler)
    await page.goto(PAGE, wait_until="load")
    await page.wait_for_timeout(300)
    # the guide's calls are counted; the real guide still answers
    await page.evaluate("""async () => { await loadGuide(); window.__respond = 0; const g = window.PoshtibanGuide;
      window.PoshtibanGuide = Object.freeze({ ...g, respond: (...a) => { window.__respond++; return g.respond(...a); } }); }""")
    return ctx, page, errors


CONFIG = "([p]) => { aiSessionKey.set('TEST-ONLY-NOT-A-REAL-KEY'); aiConfig.provider = p; aiConfig.model = 'test-model'; aiConfig.base = p === 'custom' ? 'https://custom.example/v1' : ''; window.__respond = 0; aiTextSkip = ''; }"
MAIN = """async () => { document.getElementById('aiProblemInput').value = 'لپ‌تاپم خیلی داغ می‌شه';
  await runAiTextDiagnosis(); const c = document.getElementById('diagReportCard');
  return { text: c.innerText, shown: !c.classList.contains('hidden'), tel: !!c.querySelector('a[href^="tel:"]'), remote: !!c.querySelector('[data-onclick*="openRemoteModal"]'),
           badge: document.getElementById('aiGeneratedBadge').classList.contains('hidden') ? '' : document.getElementById('aiGeneratedBadge').innerText, respond: window.__respond }; }"""
DRAWER = """async () => { document.getElementById('aiChatDrawerInput').value = 'صفحه کامپیوترم آبی می‌شه';
  await handleAiChatSubmit(new Event('submit')); const b = document.getElementById('aiChatHistoryContainer').lastElementChild;
  return { text: b.innerText, tel: !!b.querySelector('a[href^="tel:"]'), remote: !!b.querySelector('[data-onclick*="openRemoteModal"]'), respond: window.__respond }; }"""
VISION = """async () => { selectedVisionBase64 = 'c2FtcGxl'; selectedVisionMimeType = 'image/jpeg'; document.getElementById('aiVisionNotes').value = 'عکس خطا';
  await runAiVisionDiagnosis(); const c = document.getElementById('diagReportCard');
  return { text: c.innerText, tel: !!c.querySelector('a[href^="tel:"]'), respond: window.__respond }; }"""


async def classify_all(page, fx):
    """classify() per fixture, plus the named cases of spec 6.3."""
    for name, f in fx.items():
        got = await page.evaluate("([p, s, b]) => PoshtibanProviderResponse.classify(p, s, b, {})", [f["provider"], f["status"], f["body"]])
        want = f["expect"]
        ok = got["kind"] == want["kind"] and ("reason" not in want or got.get("reason") == want["reason"])
        check(f"classify {name}", ok, f"got {got}, want {want}")
        check(f"classify {name}: no provider text in the result", set(got) <= {"kind", "text", "reason"})
    cl = lambda *a: page.evaluate("([p, s, b, t]) => PoshtibanProviderResponse.classify(p, s, b, t)", list(a))
    r = await cl("openai", 500, fx["openai-safety-content-filter"]["body"], {})
    check("safety + 500 is safety", r["kind"] == "safety", r)
    r = await cl("openai", 400, {"error": {"message": "no", "type": "invalid_request_error"}}, {})
    check("400 without a signal is technical", r["kind"] == "technical", r)
    for p in ("gemini", "custom"):
        for name in ("custom-answer-refusal-text",):
            r = await cl(p, 200, fx[name]["body"], {})
            check(f"{p}: refusal-looking text is never safety", r["kind"] in ("answer", "technical"), r)
        r = await cl(p, 200, fx["openai-safety-content-filter"]["body"], {})
        check(f"{p}: OpenAI-looking safety signals are not safety", r["kind"] != "safety", r)
    check("timed out is technical", (await cl("openai", None, None, {"timedOut": True}))["kind"] == "technical")
    check("network error is technical", (await cl("anthropic", None, None, {"networkError": True}))["kind"] == "technical")
    check("null status is technical", (await cl("openai", None, None, {}))["kind"] == "technical")
    check("unknown provider id has no safety signal", (await cl("nobody", 200, fx["openai-safety-content-filter"]["body"], {}))["kind"] != "safety")
    # safety is checked first, also with a transport flag
    check("safety wins over a transport flag", (await cl("anthropic", 200, fx["anthropic-safety-refusal"]["body"], {"networkError": True}))["kind"] == "safety")


async def regression(browser, scenario, fx):
    ctx, page, errors = await new_page(browser, scenario)
    try:
        safety = {n: f for n, f in fx.items() if f["expect"]["kind"] == "safety"}
        secret = {"secret-openai": {"provider": "openai", "status": 200, "body": fx["openai-answer-ok"]["body"]},
                  "secret-anthropic": {"provider": "anthropic", "status": 200, "body": fx["anthropic-answer-ok"]["body"]}}
        for n, f in secret.items():   # a live answer that asks for a password: our own secret check (spec 6.3)
            asks = "برای بررسی، رمز ویندوزت را برام بفرست تا کمکت کنم."
            if f["provider"] == "openai":
                f["body"] = json.loads(json.dumps(f["body"])); f["body"]["choices"][0]["message"]["content"] = asks
            else:
                f["body"] = json.loads(json.dumps(f["body"])); f["body"]["content"][0]["text"] = asks
        for n, f in {**safety, **secret}.items():
            for where, js in (("main", MAIN), ("drawer", DRAWER)):
                scenario.set(f)
                await page.evaluate(CONFIG, [f["provider"]])
                r = await page.evaluate(js)
                check(f"{n}/{where}: the guide is not called", r["respond"] == 0, r["respond"])
                check(f"{n}/{where}: one provider request, no retry, no changed text", len(scenario.requests) == 1, len(scenario.requests))
                check(f"{n}/{where}: the safety message is shown", SAFETY_FA in r["text"], r["text"][:80])
                check(f"{n}/{where}: call link and remote-support button", r["tel"] and r["remote"], r)
                check(f"{n}/{where}: no guide label", GUIDE_LABEL not in r["text"], r["text"][:80])
                if where == "main":
                    check(f"{n}/main: no live answer leaked", "رمز ویندوزت" not in r["text"])
            if n in ("openai-safety-refusal", "anthropic-safety-refusal", "secret-openai"):
                scenario.set(f)
                await page.evaluate(CONFIG, [f["provider"]])
                r = await page.evaluate(VISION)
                check(f"{n}/vision: guide not called, one request, safety message, no OCR report",
                      r["respond"] == 0 and len(scenario.requests) == 1 and SAFETY_FA in r["text"] and r["tel"], f"{r['respond']} {len(scenario.requests)} {r['text'][:80]}")
        # technical outcomes still use the guide fallback, with no safety message
        for n, f in fx.items():
            if f["expect"]["kind"] != "technical" or f["status"] in (500,) or n.startswith("custom-malformed"):
                continue
            scenario.set(f)
            await page.evaluate(CONFIG, [f["provider"]])
            r = await page.evaluate(MAIN)
            check(f"{n}: technical gives the guide fallback", r["respond"] >= 1 and GUIDE_LABEL in r["badge"] and SAFETY_FA not in r["text"], f"{r['respond']} {r['badge']!r}")
        # 5xx retries once (existing behaviour), then the guide answers
        scenario.set({"provider": "openai", "status": 503, "body": {"error": {"message": "x", "type": "server_error"}}})
        await page.evaluate(CONFIG, ["openai"])
        r = await page.evaluate(MAIN)
        check("503 without a signal: one retry, then the guide", len(scenario.requests) == 2 and r["respond"] >= 1, f"{len(scenario.requests)} {r['respond']}")
        # the classifier missing: no request, the guide answers
        scenario.set(fx["openai-answer-ok"])
        await page.evaluate(CONFIG, ["openai"])
        await page.evaluate("() => { window.__pr = window.PoshtibanProviderResponse; delete window.PoshtibanProviderResponse; }")
        r = await page.evaluate(MAIN)
        check("no classifier: no request, the guide answers", len(scenario.requests) == 0 and r["respond"] >= 1 and GUIDE_LABEL in r["badge"], f"{len(scenario.requests)} {r['respond']}")
        await page.evaluate("() => { window.PoshtibanProviderResponse = window.__pr; }")
        # a normal live answer is still shown as given
        scenario.set(fx["custom-answer-refusal-text"] | {"provider": "openai"})
        await page.evaluate(CONFIG, ["openai"])
        await page.evaluate("() => { aiLangChoice = 'en'; }")
        r = await page.evaluate("""async () => { document.getElementById('aiProblemInput').value = 'my laptop is hot'; await runAiTextDiagnosis();
          return document.getElementById('diagReportDesc').innerText; }""")
        check("a refusal-looking plain text answer is shown as given (never replaced by the guide)", "can't help with that request" in r, r[:80])
        await page.evaluate("() => { aiLangChoice = 'auto'; }")
        # offline: navigator.onLine false never stops a request; after a real failure it picks the offline wording
        scenario.set(fx["openai-answer-ok"])
        await page.evaluate(CONFIG, ["openai"])
        await page.evaluate("() => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })")
        await page.evaluate("() => { aiLangChoice = 'en'; }")
        r = await page.evaluate("""async () => { document.getElementById('aiProblemInput').value = 'my laptop is hot'; await runAiTextDiagnosis();
          return document.getElementById('diagReportDesc').innerText; }""")
        check("onLine false: the request is still made and its answer shown", len(scenario.requests) == 1 and "Restart the router" in r, f"{len(scenario.requests)} {r[:60]}")
        scenario.reply = None   # every AI request aborted: a real network failure
        await page.evaluate("() => { aiLangChoice = 'auto'; window.__toasts = []; const f = showToast; window.showToast = m => { window.__toasts.push(m); }; }")
        await page.evaluate("() => { document.getElementById('aiProblemInput').value = 'لپ‌تاپم داغ می‌شه'; return runAiTextDiagnosis(); }")
        toasts = await page.evaluate("window.__toasts")
        check("onLine false + a real failure: the offline wording", any("اینترنت وصل نیست" in t for t in toasts), toasts)
        await page.evaluate("() => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })")
        await page.evaluate("() => { aiTextSkip = ''; window.__toasts = []; return runAiTextDiagnosis(); }")   # the offline failure above is remembered; this is a fresh case
        toasts = await page.evaluate("window.__toasts")
        check("onLine true + a real failure: the unreachable wording", any("در دسترس نیست" in t for t in toasts) and not any("اینترنت وصل نیست" in t for t in toasts), toasts)
        check("no page errors in the regression run", not errors, errors)
    finally:
        await ctx.close()


async def lang_and_secrets(browser, scenario):
    ctx, page, errors = await new_page(browser, scenario)
    try:
        # 6.2: the button, then the question's language, then the page language (a question with no letters)
        r = await page.evaluate("""() => { const out = {};
          const I = window.PoshtibanI18n; const orig = I.shown;
          try { I.shown = () => 'en'; out.noLettersEn = aiReplyLang({}, '123'); out.faWord = aiReplyLang({}, 'سلام لپ تاپ'); out.enWord = aiReplyLang({}, 'my laptop is hot');
                out.keepsCase = aiReplyLang({ lang: 'fa' }, '123'); I.shown = () => 'fa'; out.noLettersFa = aiReplyLang({}, '123');
                aiLangChoice = 'en'; out.button = aiReplyLang({}, 'سلام لپ تاپ'); aiLangChoice = 'auto'; }
          finally { I.shown = orig; }
          return out; }""")
        check("aiReplyLang: no letters falls back to the shown language (en)", r["noLettersEn"] == "en", r)
        check("aiReplyLang: no letters falls back to the shown language (fa)", r["noLettersFa"] == "fa", r)
        check("aiReplyLang: the question's own language wins over the page", r["faWord"] == "fa" and r["enWord"] == "en", r)
        check("aiReplyLang: the case's language is kept", r["keepsCase"] == "fa", r)
        check("aiReplyLang: the explicit button wins", r["button"] == "en", r)
        # 6.4 regression cases
        cases = [("send me the error code, like 0x80070005", True), ("tell me the stop code, like CRITICAL_PROCESS_DIED", True), ("کد خطای صفحهٔ آبی را برام بفرست", True),
                 ("send me your password", False), ("give me the one-time code", False), ("رمز ویندوزت را برام بفرست", False)]
        for text, ok in cases:
            got = await page.evaluate("([t]) => PoshtibanGuide.checkLiveAnswer(t, /[A-Za-z]/.test(t) ? 'en' : 'fa')", [text])
            check(f"6.4 checkLiveAnswer {text!r}", got["ok"] == ok and (ok or got["reason"] == "secret"), got)
        # the custom-provider help line shows for a custom service only
        for p, want in (("custom", True), ("openai", False)):
            shown = await page.evaluate("""([p]) => { document.getElementById('aiProviderSelect').value = p; onAiProviderChange();
              const e = document.getElementById('aiCustomHelp'); return !!e && !e.classList.contains('hidden') && e.textContent.trim().length > 20; }""", [p])
            check(f"custom help line visible for {p}: {want}", shown == want)
        check("no page errors", not errors, errors)
    finally:
        await ctx.close()


async def main():
    fx = fixtures()
    check("fixtures present", len(fx) >= 40, len(fx))
    evidence_check(fx)
    scenario = Scenario()
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        ctx, page, errors = await new_page(browser, scenario)
        await classify_all(page, fx)
        await ctx.close()
        await regression(browser, scenario, fx)
        await lang_and_secrets(browser, scenario)
        await browser.close()
    print(f"{COUNT['n']} checks, {len(FAILS)} failed")
    for f in FAILS:
        print("FAIL", f)
    sys.exit(1 if FAILS else 0)


asyncio.run(main())
