#!/usr/bin/env python3
"""Mock-only browser checks for AI key migration, in-memory lifetime, and header auth."""
import asyncio
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import quote
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
PAGE_FILES = {
    "source": "پشتیبان_رایانه.html",
    "offline preview": "پیش‌نمایش_آفلاین.html",
}


class QuietWorkspaceHandler(SimpleHTTPRequestHandler):
    """Temporary loopback-only static server for an isolated browser origin."""
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, _format, *_args):
        pass
LEGACY_KEY_NAME = "poshtiban_custom_api_key"
LEGACY_TEST_VALUE = "LEGACY-TEST-VALUE-MUST-NEVER-BE-READ"
SESSION_TEST_VALUE = "SESSION-TEST-ONLY-NOT-A-REAL-KEY"
AI_HOSTS = ("api.openai.com", "api.anthropic.com", "openrouter.ai", "generativelanguage.googleapis.com")


async def run_page(browser, label, url):
    context = await browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    page = await context.new_page()
    page_errors = []
    ai_requests = []   # any AI service the visitor can pick (AI1)
    page.on("pageerror", lambda error: page_errors.append(str(error)))
    page.on("request", lambda request: ai_requests.append(request.url)
            if any(h in request.url for h in AI_HOSTS) else None)
    await page.route("https://**/*", lambda route: route.abort())
    if label == "source":
        await page.add_init_script("window.tailwind = window.tailwind || { config: {} };")

    await page.goto(url, wait_until="load")
    await page.evaluate(
        "([name, value]) => localStorage.setItem(name, value)",
        [LEGACY_KEY_NAME, LEGACY_TEST_VALUE],
    )
    # Track reads of the old credential across the reload that runs migration detection.
    await page.add_init_script(f"""(() => {{
      window.__legacyGeminiKeyReadCount = 0;
      const originalGetItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function(name) {{
        if (name === {LEGACY_KEY_NAME!r}) window.__legacyGeminiKeyReadCount += 1;
        return originalGetItem.call(this, name);
      }};
    }})();""")
    await page.reload(wait_until="load")
    await page.wait_for_timeout(50)

    migration = await page.evaluate("""() => {
      const modal = document.getElementById('aiSettingsModal');
      const notice = document.getElementById('legacyApiKeyMigrationNotice');
      const storageHasKeyName = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
        .includes('poshtiban_custom_api_key');
      return {
        promptOpen: !!modal && !modal.classList.contains('hidden'),
        noticeVisible: !!notice && !notice.classList.contains('hidden'),
        inputBlank: document.getElementById('userCustomApiKeyInput').value === '',
        keyNameStillStored: storageHasKeyName,
        valueReadCount: window.__legacyGeminiKeyReadCount,
        effectiveKey: getEffectiveApiKey(),
        pendingRemoval: legacyGeminiKeyPendingRemoval
      };
    }""")
    assert migration == {
        "promptOpen": True,
        "noticeVisible": True,
        "inputBlank": True,
        "keyNameStillStored": True,
        "valueReadCount": 0,
        "effectiveKey": "",
        "pendingRemoval": True,
    }, {"page": label, "migration": migration}

    # Closing settings clears an unsaved input value; declining preserves but ignores the legacy value.
    await page.locator("#userCustomApiKeyInput").fill("UNSAVED-TEST-ONLY-VALUE")
    await page.locator("#dismissLegacyApiKeyMigrationBtn").click()
    declined = await page.evaluate("""() => ({
      modalHidden: document.getElementById('aiSettingsModal').classList.contains('hidden'),
      inputBlank: document.getElementById('userCustomApiKeyInput').value === '',
      keyNameStillStored: Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
        .includes('poshtiban_custom_api_key'),
      valueReadCount: window.__legacyGeminiKeyReadCount,
      effectiveKey: getEffectiveApiKey(),
      pendingRemoval: legacyGeminiKeyPendingRemoval
    })""")
    assert declined == {
        "modalHidden": True,
        "inputBlank": True,
        "keyNameStillStored": True,
        "valueReadCount": 0,
        "effectiveKey": "",
        "pendingRemoval": True,
    }, {"page": label, "declined": declined}

    # Reopening settings exposes the explicit removal choice; confirmation removes by key name only.
    await page.evaluate("openAiSettingsModal(true)")
    assert await page.locator("#legacyApiKeyMigrationNotice").is_visible()
    await page.locator("#confirmLegacyApiKeyRemovalBtn").click()
    removed = await page.evaluate("""() => ({
      keyNameStillStored: Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
        .includes('poshtiban_custom_api_key'),
      valueReadCount: window.__legacyGeminiKeyReadCount,
      effectiveKey: getEffectiveApiKey(),
      pendingRemoval: legacyGeminiKeyPendingRemoval,
      noticeHidden: document.getElementById('legacyApiKeyMigrationNotice').classList.contains('hidden')
    })""")
    assert removed == {
        "keyNameStillStored": False,
        "valueReadCount": 0,
        "effectiveKey": "",
        "pendingRemoval": False,
        "noticeHidden": True,
    }, {"page": label, "removed": removed}

    # A newly entered key works only in memory; the mocked request carries it in the auth header.
    await page.evaluate("openAiSettingsModal(true)")
    # IRAN-01: no service is preselected; Save stays off until one is chosen
    await page.locator("#aiProviderSelect-trigger").click()
    await page.locator(".aiProviderSelect-opt[data-value=openai]").click()
    await page.locator("#userCustomApiKeyInput").fill(SESSION_TEST_VALUE)
    await page.locator("#aiSettingsModal button[data-onclick='saveCustomApiKey()']").click()
    request_check = await page.evaluate("""async (testKey) => {
      const names = (storage) => Array.from({ length: storage.length }, (_, i) => storage.key(i));
      const stateAfterSave = {
        effectiveKey: getEffectiveApiKey(),
        localStorageHasKeyName: names(localStorage).includes('poshtiban_custom_api_key'),
        sessionStorageHasKeyName: names(sessionStorage).includes('poshtiban_custom_api_key'),
        inputBlank: document.getElementById('userCustomApiKeyInput').value === ''
      };
      let captured = null;
      let failureCaptured = null;
      const originalFetch = window.fetch;
      const logLevels = ['log', 'warn', 'error'];
      const originalLogs = Object.fromEntries(logLevels.map(level => [level, console[level]]));
      const logs = [];
      for (const level of logLevels) console[level] = (...args) => logs.push(args.map(String).join(' '));
      let output = '';
      let failureMessage = '';
      try {
        window.fetch = async (url, options) => {
          captured = { url: String(url), options };
          return {
            ok: true,
            status: 200,
            json: async () => ({ choices: [{ message: { content: 'MOCKED_PROVIDER_RESPONSE' } }] })
          };
        };
        output = await callAiApi({ system: 'synthetic system', messages: [{ role: 'user', text: 'synthetic fixture' }] }, 0);
        window.fetch = async (url, options) => {
          failureCaptured = { url: String(url), options };
          return { ok: false, status: 403, json: async () => ({ error: { message: 'synthetic refusal' } }) };
        };
        try { await callAiApi({ system: 'synthetic system', messages: [{ role: 'user', text: 'synthetic failure fixture' }] }, 0); }
        catch (error) { failureMessage = String(error.message); }
      } finally {
        window.fetch = originalFetch;
        for (const level of logLevels) console[level] = originalLogs[level];
      }
      const headers = new Headers(captured.options.headers);
      const parsedUrl = new URL(captured.url);
      const failureHeaders = new Headers(failureCaptured.options.headers);
      const failureUrl = new URL(failureCaptured.url);
      return {
        stateAfterSave,
        output,
        method: captured.options.method,
        headerKey: headers.get('authorization'),
        keyInUrl: parsedUrl.searchParams.has('key') || captured.url.includes(testKey),
        keyInBody: String(captured.options.body).includes(testKey),
        failureMessage,
        keyInFailureMessage: failureMessage.includes(testKey),
        failureHeaderKey: failureHeaders.get('authorization'),
        keyInFailureUrl: failureUrl.searchParams.has('key') || failureCaptured.url.includes(testKey),
        keyInFailureBody: String(failureCaptured.options.body).includes(testKey),
        keyInLogs: logs.join(' ').includes(testKey),
        mockedUrl: captured.url
      };
    }""", SESSION_TEST_VALUE)
    assert request_check["stateAfterSave"] == {
        "effectiveKey": SESSION_TEST_VALUE,
        "localStorageHasKeyName": False,
        "sessionStorageHasKeyName": False,
        "inputBlank": True,
    }, {"page": label, "request": request_check}
    assert request_check["output"] == "MOCKED_PROVIDER_RESPONSE", request_check
    assert request_check["method"] == "POST", request_check
    assert request_check["headerKey"] == "Bearer " + SESSION_TEST_VALUE, request_check
    assert request_check["keyInUrl"] is False and request_check["keyInBody"] is False, request_check
    assert request_check["failureMessage"] == "AI_KEY_REJECTED", request_check
    assert request_check["keyInFailureMessage"] is False and request_check["keyInLogs"] is False, request_check
    assert request_check["failureHeaderKey"] == "Bearer " + SESSION_TEST_VALUE, request_check
    assert request_check["keyInFailureUrl"] is False and request_check["keyInFailureBody"] is False, request_check

    await page.reload(wait_until="load")
    after_reload = await page.evaluate("""() => ({
      effectiveKey: getEffectiveApiKey(),
      legacyPromptOpen: !document.getElementById('aiSettingsModal').classList.contains('hidden'),
      localStorageHasKeyName: Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
        .includes('poshtiban_custom_api_key'),
      sessionStorageHasKeyName: Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i))
        .includes('poshtiban_custom_api_key')
    })""")
    assert after_reload == {
        "effectiveKey": "",
        "legacyPromptOpen": False,
        "localStorageHasKeyName": False,
        "sessionStorageHasKeyName": False,
    }, {"page": label, "after_reload": after_reload}
    assert not ai_requests, {"page": label, "ai_requests": ai_requests}
    assert not page_errors, {"page": label, "page_errors": page_errors}
    await context.close()
    return migration, declined, removed, request_check, after_reload


async def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), QuietWorkspaceHandler)
    server_thread = Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    port = server.server_address[1]
    pages = {
        label: f"http://127.0.0.1:{port}/{quote(filename)}"
        for label, filename in PAGE_FILES.items()
    }
    try:
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch()
            try:
                for label, url in pages.items():
                    await run_page(browser, label, url)
            finally:
                await browser.close()
    finally:
        server.shutdown()
        server.server_close()
        server_thread.join(timeout=2)
    print("PASS: legacy key is never read, decline preserves-but-ignores it, and explicit confirmation removes it.")
    print("      New keys are memory-only, disappear on reload, use the Authorization header (default service OpenAI), and stay out of mocked errors/logs.")
    print("      Source and offline-preview tests block external requests; the temporary static origin is loopback-only.")
    print("      No live AI call was made.")


if __name__ == "__main__":
    asyncio.run(main())
