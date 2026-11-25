#!/usr/bin/env python3
"""Deterministic, network-free browser checks for the inline AI contract/mock layer."""
import asyncio
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
SOURCE = (ROOT / "پشتیبان_رایانه.html").as_uri()
PREVIEW = (ROOT / "پیش‌نمایش_آفلاین.html").as_uri()

JS_TEST = r"""async () => {
  const AI = window.PoshtibanAI;
  let fetchCalls = 0;
  const originalFetch = window.fetch;
  window.fetch = async () => { fetchCalls += 1; throw new Error('Network forbidden in contract test'); };
  try {
    const textRequest = {
      contractVersion: AI.contractVersion,
      type: 'text',
      input: { text: 'SYNTHETIC-PRIVATE-TEXT' }
    };
    const visionRequest = {
      contractVersion: AI.contractVersion,
      type: 'vision',
      input: { image: { mimeType: 'image/jpeg', base64: 'c2FtcGxl' }, notes: 'fixture only' }
    };
    const chatRequest = {
      contractVersion: AI.contractVersion,
      type: 'chat',
      input: { messages: [{ role: 'user', content: 'synthetic question' }] }
    };

    const validRequests = [textRequest, visionRequest, chatRequest]
      .map(request => AI.validateRequest(request).ok);
    const invalidRequest = AI.validateRequest({ ...textRequest, apiKey: 'NEVER-ALLOWED' });
    const success = await AI.runProviderRequest('mock', textRequest);
    const providerError = await AI.runProviderRequest('mock', textRequest, { scenario: 'provider_error' });
    const malformed = await AI.runProviderRequest('mock', textRequest, { scenario: 'malformed' });
    const timeout = await AI.runProviderRequest('mock', textRequest, {
      scenario: 'timeout', timeoutMs: 40
    });

    const controller = new AbortController();
    const cancelledPromise = AI.runProviderRequest('mock', textRequest, {
      scenario: 'timeout', timeoutMs: 1000, signal: controller.signal
    });
    setTimeout(() => controller.abort(), 15);
    const cancelled = await cancelledPromise;

    const secondaryReport = {
      summary: 'Deterministic secondary provider fixture.',
      evidence: [{ text: 'Synthetic fixture only.', source: 'synthetic' }],
      hypotheses: [], risk: 'unknown',
      actions: [{ text: 'No real action.', risk: 'unknown', stopCondition: 'Stop this test.' }],
      limitations: ['Test-only provider.'], questions: []
    };
    AI.registerProvider({
      id: 'mock-secondary', source: 'mock', modelId: null,
      capabilities: { text: true, vision: true, chat: true },
      generate: async () => secondaryReport
    });
    const switched = await AI.runProviderRequest('mock-secondary', textRequest);

    AI.registerProvider({
      id: 'mock-text-only', source: 'mock', modelId: null,
      capabilities: { text: true, vision: false, chat: false },
      generate: async () => secondaryReport
    });
    const unsupported = await AI.runProviderRequest('mock-text-only', visionRequest);
    const fallback = await AI.runWithFallback('mock', textRequest, {
      primaryScenario: 'provider_error', fallbackProviderId: 'local-rules-mock'
    });

    return {
      contractVersion: AI.contractVersion,
      validRequests,
      invalidRequest,
      success,
      successSchema: AI.validateOutcome(success),
      providerError,
      malformed,
      timeout,
      cancelled,
      switched,
      unsupported,
      fallback,
      mockDidNotEchoInput: !JSON.stringify(success).includes('SYNTHETIC-PRIVATE-TEXT'),
      fetchCalls
    };
  } finally {
    window.fetch = originalFetch;
  }
}"""

async def check_page(browser, url):
    context = await browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    page = await context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    external_requests = []
    page.on("request", lambda request: external_requests.append(request.url)
            if request.url.startswith(("http://", "https://")) else None)
    await page.route("https://**/*", lambda route: route.abort())
    if url == SOURCE:
        # The source's Tailwind config expects its CDN global; no CDN is fetched in this test.
        await page.add_init_script("window.tailwind = window.tailwind || { config: {} };")
    await page.goto(url, wait_until="load")
    await page.wait_for_timeout(100)
    external_requests_at_load = len(external_requests)
    build_mode = await page.evaluate("isOfflinePreviewBuild()")
    assert build_mode is (url == PREVIEW), {"url": url, "offline": build_mode}
    result = await page.evaluate(JS_TEST)

    assert result["contractVersion"] == 1, result
    assert result["validRequests"] == [True, True, True], result["validRequests"]
    assert result["invalidRequest"]["ok"] is False, result["invalidRequest"]
    assert result["success"]["status"] == "success", result["success"]
    assert result["success"]["route"]["source"] == "mock", result["success"]["route"]
    assert result["successSchema"]["ok"] is True, result["successSchema"]
    assert result["providerError"]["status"] == "error", result["providerError"]
    assert result["providerError"]["error"]["code"] == "MOCK_PROVIDER_ERROR", result["providerError"]
    assert result["malformed"]["status"] == "invalid_response", result["malformed"]
    assert result["timeout"]["status"] == "timeout", result["timeout"]
    assert result["cancelled"]["status"] == "cancelled", result["cancelled"]
    assert result["switched"]["route"]["actualProviderId"] == "mock-secondary", result["switched"]
    assert "secondary provider fixture" in result["switched"]["report"]["summary"], result["switched"]
    assert result["unsupported"]["status"] == "unsupported", result["unsupported"]
    assert result["fallback"]["status"] == "fallback", result["fallback"]
    assert result["fallback"]["route"]["source"] == "local_rules", result["fallback"]
    assert result["fallback"]["route"]["actualProviderId"] == "local-rules-mock", result["fallback"]
    assert result["fallback"]["route"]["requestedProviderId"] == "mock", result["fallback"]
    assert result["mockDidNotEchoInput"] is True, result
    assert result["fetchCalls"] == 0, result
    assert len(external_requests) == external_requests_at_load, external_requests[external_requests_at_load:]

    if url == PREVIEW:
        offline_ocr = await page.evaluate("""async () => {
          window.Tesseract = { recognize: async () => ({ data: { text: 'SHOULD_NOT_RUN' } }) };
          let error = '';
          try { await loadTesseractOcr(); } catch (e) { error = e.message; }
          const scriptCount = document.querySelectorAll('script[src*="tesseract"]').length;
          callAiApi = async () => { throw new Error('MOCK_PROVIDER_UNAVAILABLE'); };
          selectedVisionBase64 = 'c2FtcGxl';
          selectedVisionMimeType = 'image/jpeg';
          document.getElementById('aiVisionNotes').value = '';
          await runAiVisionDiagnosis();
          return {
            error,
            scriptCount,
            title: document.getElementById('diagReportTitle').textContent,
            report: document.getElementById('diagReportDesc').innerText,
            badgeHidden: document.getElementById('aiGeneratedBadge').classList.contains('hidden'),
            service: latestAiRecommendedService,
            buttonEnabled: !document.getElementById('aiVisionSubmitBtn').disabled,
            spinnerHidden: document.getElementById('aiVisionSpinner').classList.contains('hidden')
          };
        }""")
        assert offline_ocr["error"] == "OCR_OFFLINE_UNAVAILABLE", offline_ocr
        assert offline_ocr["scriptCount"] == 0, offline_ocr
        assert "OCR در پیش‌نمایش آفلاین در دسترس نیست" in offline_ocr["report"], offline_ocr
        assert "تحلیل کامل تصویر انجام نشد" in offline_ocr["title"], offline_ocr
        assert offline_ocr["badgeHidden"] is True and offline_ocr["service"] == "other", offline_ocr
        assert offline_ocr["buttonEnabled"] and offline_ocr["spinnerHidden"], offline_ocr
    else:
        online_ocr = await page.evaluate("""async () => {
          window.Tesseract = { recognize: async () => ({ data: { text: 'MOCK_OCR' } }) };
          const tesseract = await loadTesseractOcr();
          const text = await extractVisibleTextFromImage('c2FtcGxl', 'image/jpeg');
          return { loaded: typeof tesseract.recognize === 'function', text };
        }""")
        assert online_ocr == {"loaded": True, "text": "MOCK_OCR"}, online_ocr
        local_ocr = await page.evaluate("""async () => {
          window.Tesseract = undefined;
          let error = '';
          try { await loadTesseractOcr(); } catch (e) { error = e.message; }
          const src = (document.querySelector('script[src*="tesseract"]') || {}).src || '';
          return { error, src, loaded: typeof (window.Tesseract || {}).recognize === 'function' };
        }""")
        assert local_ocr["src"].endswith("assets/vendor/tesseract-7.0.0/tesseract.min.js"), local_ocr
        assert "jsdelivr" not in local_ocr["src"] and local_ocr["error"] == "" and local_ocr["loaded"], local_ocr

    assert not errors, errors
    await context.close()
    return result

async def main():
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch()
        try:
            source_result = await check_page(browser, SOURCE)
            preview_result = await check_page(browser, PREVIEW)
        finally:
            await browser.close()
    print("PASS: provider-neutral request/result validation and deterministic mock scenarios.")
    print("      success, invalid request, provider error, timeout, cancellation, malformed response,")
    print("      capability rejection, provider switching, local fallback provenance; zero network calls.")
    print("      Source and offline-preview page contexts both exercised.")

if __name__ == "__main__":
    asyncio.run(main())
