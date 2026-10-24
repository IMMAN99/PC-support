"""AI1 (approved 2026-10-24): Gemini is no longer the base. The visitor picks the AI service (OpenAI, Claude, OpenRouter,
Gemini or any OpenAI-compatible https address), the model and their own key. Requests give up after 12 s, and the
messages say what really happened (key refused / service not reachable / model cannot read images).
Applies to the source at 89ec308; not idempotent.
Usage (repo root): python3 tools/patches/patch_ai1.py پشتیبان_رایانه.html assets/site.css"""
import sys
from pathlib import Path

SRC, CSS = Path(sys.argv[1]), Path(sys.argv[2])
s = SRC.read_text(encoding="utf-8")
css = CSS.read_text(encoding="utf-8")


def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n:
        raise SystemExit(f"expected {n} match(es), found {c}: {old[:90]!r}")
    s = s.replace(old, new)


def span(start, end, new):
    """Replace from `start` up to (not including) `end`; both markers must be unique."""
    global s
    for m in (start, end):
        if s.count(m) != 1:
            raise SystemExit(f"marker not unique ({s.count(m)}): {m[:90]!r}")
    i, j = s.index(start), s.index(end)
    if j <= i:
        raise SystemExit("markers out of order")
    s = s[:i] + new + s[j:]


FIELD = ("w-full bg-neutral-100 dark:bg-[#252528] border border-black/[0.08] dark:border-white/[0.08] rounded-xl px-3.5 py-2.5 "
         "text-xs text-brand-dark dark:text-white focus:outline-none focus:border-brand-blue transition")
LABEL = "block text-xs font-semibold text-neutral-800 dark:text-neutral-200 mb-1"
# the site's own dropdown (same markup as the remote form's «نرم‌افزار اتصال»); R2-08 keeps native <select> out of the page
TRIGGER = ("w-full flex items-center justify-between bg-neutral-100 dark:bg-[#252528] hover:bg-black/[0.03] dark:hover:bg-white/[0.04] "
           "border border-black/[0.08] dark:border-white/[0.08] rounded-xl px-4 py-2.5 text-xs text-brand-dark dark:text-white font-medium "
           "transition focus:outline-none focus:border-brand-blue")
OPT_ON = "bg-brand-blue/10 text-brand-blue font-bold"
OPT_OFF = "hover:bg-brand-blue/10 hover:text-brand-blue"
OPTIONS = "\n".join(
    f"""              <button type="button" role="option" aria-selected="{'true' if v == 'openai' else 'false'}" onclick="selectModalDropdownOption('aiProviderSelect', '{v}', '{t}'); onAiProviderChange()" class="aiProviderSelect-opt w-full text-right px-3 py-2 rounded-xl text-xs text-brand-dark dark:text-white transition flex items-center justify-between {OPT_ON if v == 'openai' else OPT_OFF}" data-value="{v}">
                <span>{t}</span>
                <span class="check-icon{'' if v == 'openai' else ' hidden'} text-brand-blue font-bold">✓</span>
              </button>"""
    for v, t in (("openai", "OpenAI"), ("anthropic", "Claude (Anthropic)"), ("openrouter", "OpenRouter"),
                 ("gemini", "Gemini (گوگل)"), ("custom", "سرویس دیگر (سازگار با OpenAI)")))

# ---------- settings window: service, address (custom only), model, key ----------
rep("""        اگر کلید Gemini API داری، اینجا واردش کن تا عکس‌ها و سؤال‌هایت کامل‌تر بررسی شوند. در این حالت، متن و عکست برای پردازش به گوگل فرستاده می‌شود؛ پس اطلاعات خصوصی نفرست. کلید فقط تا وقتی این صفحه باز است نگه داشته می‌شود و با بارگذاری دوباره پاک می‌شود. چون کلید در مرورگر استفاده می‌شود، افزونه‌های مرورگر هم ممکن است به آن دسترسی داشته باشند. بدون کلید هم راهنمای خود سایت جوابت را می‌دهد.""",
    """        اگر از یک سرویس هوش مصنوعی کلید داری، سرویس را انتخاب کن و کلیدت را وارد کن تا سؤال‌ها و عکس‌هایت کامل‌تر بررسی شوند. در این حالت متن و عکست برای همان سرویس فرستاده می‌شود؛ پس اطلاعات خصوصی نفرست. کلید فقط تا وقتی این صفحه باز است نگه داشته می‌شود و با بارگذاری دوباره پاک می‌شود. چون کلید در مرورگر استفاده می‌شود، افزونه‌های مرورگر هم ممکن است به آن دسترسی داشته باشند. بدون کلید، راهنمای خود سایت جواب می‌دهد.""")

rep(f"""        <div>
          <label for="userCustomApiKeyInput" class="{LABEL}">کلید Gemini API (اختیاری):</label>
          <input type="password" id="userCustomApiKeyInput" autocomplete="off" spellcheck="false" placeholder="AIzaSy..." dir="ltr" class="{FIELD.replace('text-xs text-brand-dark dark:text-white', 'text-xs text-brand-dark dark:text-white font-mono')}">
        </div>""",
    f"""        <div>
          <label for="aiProviderSelect-trigger" class="{LABEL}">سرویس</label>
          <div class="relative" id="aiProviderSelectContainer">
            <input type="hidden" id="aiProviderSelect" value="openai">
            <button type="button" onclick="toggleModalDropdown('aiProviderSelect')" id="aiProviderSelect-trigger" aria-haspopup="listbox" aria-expanded="false" aria-controls="aiProviderSelect-menu" class="{TRIGGER}">
              <span id="aiProviderSelect-label">OpenAI</span>
              <svg id="aiProviderSelect-arrow" class="w-4 h-4 text-brand-gray transition-transform duration-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>
              </svg>
            </button>
            <div id="aiProviderSelect-menu" role="listbox" class="hidden absolute left-0 right-0 top-full mt-1.5 z-40 bg-white/95 dark:bg-[#1c1c1e]/95 backdrop-blur-xl border border-black/[0.08] dark:border-white/[0.1] rounded-2xl shadow-xl p-1.5 space-y-1">
{OPTIONS}
            </div>
          </div>
        </div>
        <div id="aiBaseUrlRow" class="hidden">
          <label for="aiBaseUrlInput" class="{LABEL}">نشانی سرویس</label>
          <input type="url" id="aiBaseUrlInput" autocomplete="off" spellcheck="false" placeholder="https://…/v1" dir="ltr" class="{FIELD} font-mono">
        </div>
        <div>
          <label for="aiModelInput" class="{LABEL}">مدل</label>
          <input type="text" id="aiModelInput" autocomplete="off" spellcheck="false" dir="ltr" class="{FIELD} font-mono">
        </div>
        <div>
          <label for="userCustomApiKeyInput" class="{LABEL}">کلید API (اختیاری):</label>
          <input type="password" id="userCustomApiKeyInput" autocomplete="off" spellcheck="false" dir="ltr" class="{FIELD} font-mono">
        </div>
        <p class="text-[11px] text-brand-gray leading-relaxed">بعضی سرویس‌ها از ایران فقط با فیلترشکن کار می‌کنند.</p>""")

# ---------- the AI client ----------
rep("""    /* Gemini API Client with Fail-Fast Local Switching */
    const GEMINI_API_KEY_STORAGE_KEY = "poshtiban_custom_api_key";
    const GEMINI_MODEL = "gemini-3-flash-preview";
""", """    /* AI1: the visitor's own AI service and key; without a key the built-in guide answers */
    const GEMINI_API_KEY_STORAGE_KEY = "poshtiban_custom_api_key";   // name of the old saved key that is only ever deleted
    // Model names are from each company's official docs (checked 2026-10-24); the visitor can change them.
    const AI_PROVIDERS = {
      openai:     { name: "OpenAI",      format: "openai",    base: "https://api.openai.com/v1",                               model: "gpt-6-luna" },
      anthropic:  { name: "Claude",      format: "anthropic", base: "https://api.anthropic.com/v1",                            model: "claude-haiku-5-5" },
      openrouter: { name: "OpenRouter",  format: "openai",    base: "https://openrouter.ai/api/v1",                            model: "~openai/gpt-sol-latest" },
      gemini:     { name: "Gemini",      format: "openai",    base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.8-flash" },
      custom:     { name: "سرویس دیگر", format: "openai",    base: "",                                                        model: "" }
    };
    const AI_TIMEOUT_MS = 12000;   // a filtered connection can stall for minutes; after this the built-in guide answers
    // service, address and model are not secret, but like the key they live only in page memory
    const aiConfig = { provider: "openai", base: "", model: AI_PROVIDERS.openai.model };
""")

span("    // W1-13: the visitor's own key was refused (AUTH_HTTP_*); cleared when a new key is saved\n",
     "    /* Native Web Audio API Sound Generator */",
     """    // the service refused the key / could not be reached; both cleared when the settings are saved again
    let aiKeyRejected = false;
    let aiUnreachable = false;
    // One message for a failed AI call, plus the settings status. Returns true when it showed a message.
    function noteAiFailure(err, isVision = false) {
      const code = String((err && err.message) || "");
      if (code === "AUTH_NO_KEY" || !getEffectiveApiKey()) return false;
      if (code === "AI_KEY_REJECTED") {
        aiKeyRejected = true;
        renderAiKeyStatus();
        showToast("کلید هوش مصنوعی پذیرفته نشد؛ فعلاً راهنمای داخلی جواب می‌دهد.");
        return true;
      }
      if (isVision && code === "AI_REQUEST_REFUSED") {
        showToast("این مدل عکس را نمی‌خواند؛ راهنمای داخلی جواب داد.");
        return true;
      }
      aiUnreachable = true;
      renderAiKeyStatus();
      showToast("سرویس هوش مصنوعی در دسترس نیست؛ فعلاً راهنمای داخلی جواب می‌دهد.");
      return true;
    }

    // req = { system, messages: [{ role: "user" | "assistant", text, image?: { mimeType, base64 } }] }; returns the answer text.
    // Errors: AUTH_NO_KEY, AI_KEY_REJECTED, AI_REQUEST_REFUSED (other 4xx from the service), AI_UNREACHABLE.
    async function callAiApi(req, maxRetries = 1) {
      const currentKey = getEffectiveApiKey();
      if (!currentKey || currentKey.trim() === "" || !navigator.onLine) {
        throw new Error("AUTH_NO_KEY");
      }
      const preset = AI_PROVIDERS[aiConfig.provider] || AI_PROVIDERS.openai;
      const isClaude = preset.format === "anthropic";
      const base = (aiConfig.provider === "custom" ? aiConfig.base : preset.base).replace(/\\/+$/, "");
      const url = base + (isClaude ? "/messages" : "/chat/completions");
      const headers = isClaude
        ? { "Content-Type": "application/json", "x-api-key": currentKey, "anthropic-version": "2023-06-01",
            "anthropic-dangerous-direct-browser-access": "true" }   // Anthropic answers browser calls only with this header
        : { "Content-Type": "application/json", "Authorization": "Bearer " + currentKey };
      const content = m => !m.image ? m.text : isClaude
        ? [{ type: "image", source: { type: "base64", media_type: m.image.mimeType, data: m.image.base64 } }, { type: "text", text: m.text }]
        : [{ type: "text", text: m.text }, { type: "image_url", image_url: { url: `data:${m.image.mimeType};base64,${m.image.base64}` } }];
      const messages = req.messages.map(m => ({ role: m.role, content: content(m) }));
      const body = JSON.stringify(isClaude
        ? { model: aiConfig.model, max_tokens: 1500, system: req.system, messages }
        : { model: aiConfig.model, messages: [{ role: "system", content: req.system }, ...messages] });

      for (let attempt = 0; ; attempt++) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);
        let response, data = null;
        try {
          response = await fetch(url, { method: "POST", headers, body, signal: ctrl.signal });
          try { data = await response.json(); } catch (_) {}
        } catch (_) {
          throw new Error("AI_UNREACHABLE");   // blocked, offline or stalled: no second try
        } finally {
          clearTimeout(timer);
        }

        if (response.ok) {
          const text = isClaude
            ? (Array.isArray(data && data.content) ? data.content.filter(p => p.type === "text").map(p => p.text).join("\\n") : "")
            : (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content);
          if (typeof text !== "string" || !text.trim()) throw new Error("AI_UNREACHABLE");
          aiUnreachable = false;
          return text;
        }
        const status = response.status;
        const said = data !== null && typeof data === "object" ? JSON.stringify(data) : "";
        // a block page (not JSON) or "not available in your country/location" is about reaching the service, not the key
        if (!said || /country|region|territory|location/i.test(said)) throw new Error("AI_UNREACHABLE");
        if (status === 401 || status === 403 || (status === 400 && said.includes("API_KEY_INVALID"))) throw new Error("AI_KEY_REJECTED");
        if ((status === 429 || status >= 500) && attempt < maxRetries) {
          await new Promise(res => setTimeout(res, 1000));
          continue;
        }
        throw new Error(status >= 400 && status < 500 && status !== 429 ? "AI_REQUEST_REFUSED" : "AI_UNREACHABLE");
      }
    }

""")

# ---------- the three places that ask the AI ----------
rep("""     * Optional Gemini free-text guidance with a local-rule fallback.""",
    """     * Optional free-text guidance from the visitor's chosen AI service, with a local-rule fallback.""")
rep("""      const payload = {
        contents: [
          {
            role: "user",
            parts: [{ text: userText }]
          }
        ],
        systemInstruction: {
          parts: [{ text: systemPrompt }]
        }
      };""", """      const payload = { system: systemPrompt, messages: [{ role: "user", text: userText }] };""")
rep("""        const aiResponse = await callGeminiApi(payload);""", """        const aiResponse = await callAiApi(payload);""", 2)
rep("""        if (!noteAiKeyRejected(err)) showToast("نتیجهٔ بررسی آماده شد ✓");""", """        if (!noteAiFailure(err)) showToast("نتیجهٔ بررسی آماده شد ✓");""")
rep("""      const payload = {
        contents: [
          {
            role: "user",
            parts: [
              { text: userContextText },
              {
                inlineData: {
                  mimeType: imageMimeType,
                  data: imageBase64
                }
              }
            ]
          }
        ],
        systemInstruction: {
          parts: [{ text: promptText }]
        }
      };""", """      const payload = {
        system: promptText,
        messages: [{ role: "user", text: userContextText, image: { mimeType: imageMimeType, base64: imageBase64 } }]
      };""")
rep("""          if (!noteAiKeyRejected(err)) showToast(""", """          if (!noteAiFailure(err, true)) showToast(""", 2)
rep("""      aiChatHistory.push({
        role: "user",
        parts: [{ text: userMsg }]
      });""", """      aiChatHistory.push({ role: "user", text: userMsg });""")
rep("""      // Ensure the first message in conversation history is always from user (Gemini API spec)""",
    """      // The first message must come from the user (Claude and other services require it)""")
rep("""      const payload = {
        contents: aiChatHistory,
        systemInstruction: {
          parts: [{ text: drawerSystemPrompt }]
        }
      };""", """      const payload = { system: drawerSystemPrompt, messages: aiChatHistory };""")
rep("""        const replyText = await callGeminiApi(payload);""", """        const replyText = await callAiApi(payload);""")
rep("""        aiChatHistory.push({
          role: "model",
          parts: [{ text: replyText }]
        });""", """        aiChatHistory.push({ role: "assistant", text: replyText });""")
rep("""        noteAiKeyRejected(err);""", """        noteAiFailure(err);""")
rep("""        aiChatHistory.push({
          role: "model",
          parts: [{ text: fallbackReply }]
        });""", """        aiChatHistory.push({ role: "assistant", text: fallbackReply });""")

# ---------- settings status and saving ----------
rep("""      if (input) input.value = "";
      if (migrationNotice) migrationNotice.classList.toggle("hidden", !legacyGeminiKeyPendingRemoval);
      renderAiKeyStatus();
    }""", """      if (input) input.value = "";
      if (migrationNotice) migrationNotice.classList.toggle("hidden", !legacyGeminiKeyPendingRemoval);
      const opt = document.querySelector(`.aiProviderSelect-opt[data-value="${aiConfig.provider}"]`);
      if (opt) selectModalDropdownOption("aiProviderSelect", aiConfig.provider, opt.querySelector("span").textContent, true);
      const model = document.getElementById("aiModelInput");
      const baseInput = document.getElementById("aiBaseUrlInput");
      if (model) model.value = aiConfig.model;
      if (baseInput) baseInput.value = aiConfig.base;
      document.getElementById("aiBaseUrlRow")?.classList.toggle("hidden", aiConfig.provider !== "custom");
      renderAiKeyStatus();
    }

    function onAiProviderChange() {
      const provider = document.getElementById("aiProviderSelect").value;
      document.getElementById("aiModelInput").value = (AI_PROVIDERS[provider] || AI_PROVIDERS.openai).model;
      document.getElementById("aiBaseUrlRow").classList.toggle("hidden", provider !== "custom");
    }

    function isHttpsUrl(value) {
      if (/\\s/.test(value)) return false;   // the URL parser quietly accepts "https:// a b"
      try { const u = new URL(value); return u.protocol === "https:" && !!u.hostname; } catch (_) { return false; }
    }""")
rep("""      } else if (getEffectiveApiKey()) {
        statusText.textContent = "کلید Gemini فعال است (تا بستن صفحه)";""", """      } else if (getEffectiveApiKey() && aiUnreachable) {
        statusText.textContent = "سرویس در دسترس نیست";
        statusText.className = "text-rose-500 dark:text-rose-400 font-bold";
      } else if (getEffectiveApiKey()) {
        statusText.textContent = `کلید فعال است: ${(AI_PROVIDERS[aiConfig.provider] || AI_PROVIDERS.openai).name} (تا بستن صفحه)`;""")
rep("""      const val = input ? input.value.trim() : "";
      aiSessionKey.set(val);
      aiKeyRejected = false;""", """      const val = input ? input.value.trim() : "";
      const provider = document.getElementById("aiProviderSelect")?.value || "openai";
      const model = (document.getElementById("aiModelInput")?.value || "").trim();
      const base = (document.getElementById("aiBaseUrlInput")?.value || "").trim();
      if (val && provider === "custom" && !isHttpsUrl(base)) { showToast("نشانی سرویس باید با https:// شروع شود."); return; }
      if (val && !model) { showToast("نام مدل را بنویس."); return; }
      aiConfig.provider = AI_PROVIDERS[provider] ? provider : "openai";
      aiConfig.model = model || AI_PROVIDERS[aiConfig.provider].model;
      aiConfig.base = base;
      aiSessionKey.set(val);
      aiKeyRejected = false;
      aiUnreachable = false;""")

rep("""    const MODAL_DROPDOWNS = ['remoteOsSelect', 'remoteCategorySelect', 'remoteToolSelect', 'remoteChannelSelect'];""",
    """    const MODAL_DROPDOWNS = ['remoteOsSelect', 'remoteCategorySelect', 'remoteToolSelect', 'remoteChannelSelect', 'aiProviderSelect'];""")
rep("""    function selectModalDropdownOption(key, value, label) {
      playHapticSound('click');""", """    function selectModalDropdownOption(key, value, label, silent = false) {
      if (!silent) playHapticSound('click');""")

# «راهنمای خود سایت فعال است» was 2.26:1 on the light status box (axe); emerald-700 passes, dark mode keeps a light green
rep("""          <b id="apiKeyStatusText" class="text-emerald-500">""", """          <b id="apiKeyStatusText" class="text-emerald-700 dark:text-emerald-400">""")
rep("""        statusText.className = "text-emerald-500 font-bold";""", """        statusText.className = "text-emerald-700 dark:text-emerald-400 font-bold";""")

CSS_ADD = """
/* ---------- AI1: AI settings fields are 44 px touch targets ---------- */
#aiSettingsModal input, #aiProviderSelect-trigger { min-height: 44px; }
/* address, model and key are Latin-only: the page's Vazirmatn shows "gpt-6" as "gpt-۶", so they get a real monospace font */
#aiBaseUrlInput, #aiModelInput, #userCustomApiKeyInput { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace !important; }
"""
if "#aiSettingsModal input, #aiProviderSelect-trigger" in css:
    raise SystemExit("CSS already applied")
if "callGeminiApi" in s or "noteAiKeyRejected" in s or "GEMINI_MODEL" in s:
    raise SystemExit("leftover Gemini-only code")

SRC.write_text(s, encoding="utf-8")
CSS.write_text(css.rstrip("\n") + "\n" + CSS_ADD, encoding="utf-8")
print("patched", SRC, CSS)
