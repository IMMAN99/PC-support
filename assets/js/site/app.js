/* Poshtiban PC — page script (moved out of پشتیبان_رایانه.html in QA-1). Event handlers are data-on*="…" attributes
   run by actions.js. Classic script: top-level functions are globals the attributes and the tests call. */
    /* Selected Diagnostics & Vision State */
    let selectedDiagDeviceType = "لپ‌تاپ";
    let selectedVisionBase64 = null;
    let selectedVisionMimeType = null;
    let latestAiRecommendedService = "thermal";

    /* AI1: the visitor's own AI service and key; without a key the built-in guide answers */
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
    // The visitor's own AI key lives only in this closure: memory-only, never stored or logged, not a window property. Other scripts on this page can still reach it
    // (e.g. via getEffectiveApiKey), so third-party scripts must be pinned or self-hosted before going online (W1-18).
    const aiSessionKey = (() => { let key = ""; return { get: () => key, set: v => { key = v; } }; })();
    let legacyGeminiKeyPendingRemoval = false;
    let legacyGeminiKeyPromptDismissedThisPage = false;

    // Inspect only storage key names. Never retrieve or use the legacy value.
    function storageContainsLegacyGeminiKey() {
      try {
        for (let index = 0; index < localStorage.length; index++) {
          if (localStorage.key(index) === GEMINI_API_KEY_STORAGE_KEY) return true;
        }
      } catch (e) {}
      return false;
    }

    legacyGeminiKeyPendingRemoval = storageContainsLegacyGeminiKey();

    function getEffectiveApiKey() {
      return aiSessionKey.get();
    }

    // the service refused the key / could not be reached; both cleared when the settings are saved again
    let aiKeyRejected = false;
    let aiUnreachable = false;
    // One message for a failed AI call, plus the settings status. Returns true when it showed a message.
    function noteAiFailure(err, isVision = false) {
      const code = String((err && err.message) || "");
      if (code === "AUTH_NO_KEY" || code === "GUIDE_PICK" || !getEffectiveApiKey()) return false;
      if (code === "AI_ANSWER_REFUSED") {   // the service worked; its answer was not usable, so the key status stays as it is
        showToast("جواب سرویس هوش مصنوعی قابل استفاده نبود؛ راهنمای داخلی جواب داد.");
        return true;
      }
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

    // TH: the built-in guide answers instantly; a short pause reads as "thinking". Only the fallback paths call this,
    // so a live AI answer is never delayed. window.LOCAL_THINK_MS (a number) fixes the pause for tests.
    function localThinkPause(startedAt) {
      const fixed = window.LOCAL_THINK_MS;
      const ms = typeof fixed === "number" ? fixed
        : matchMedia("(prefers-reduced-motion: reduce)").matches ? 1000 : 1500 + Math.random() * 1000;
      const wait = ms - (performance.now() - startedAt);
      return wait > 0 ? new Promise(res => setTimeout(res, wait)) : Promise.resolve();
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
      const base = (aiConfig.provider === "custom" ? aiConfig.base : preset.base).replace(/\/+$/, "");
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
            ? (Array.isArray(data && data.content) ? data.content.filter(p => p.type === "text").map(p => p.text).join("\n") : "")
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

    /* Native Web Audio API Sound Generator */
    let hapticCtx = null;   // one shared context: Safari and iPhone limit how many can be open
    function playHapticSound(type = 'click') {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = hapticCtx || (hapticCtx = new AudioCtx());
        if (ctx.state !== 'running') ctx.resume();   // iOS can also report 'interrupted'
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        if (type === 'click') {
          osc.type = 'sine';
          osc.frequency.setValueAtTime(800, ctx.currentTime);
          osc.frequency.exponentialRampToValueAtTime(400, ctx.currentTime + 0.03);
          gain.gain.setValueAtTime(0.05, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.03);
          osc.start();
          osc.stop(ctx.currentTime + 0.03);
        } else if (type === 'success') {
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(440, ctx.currentTime);
          osc.frequency.setValueAtTime(880, ctx.currentTime + 0.08);
          gain.gain.setValueAtTime(0.06, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
          osc.start();
          osc.stop(ctx.currentTime + 0.2);
        }
      } catch (e) {}
    }

    function showToast(msg) {
      playHapticSound('click');
      const toast = document.getElementById("toastBox");
      if (!toast) return;
      toast.textContent = msg;
      toast.classList.remove("opacity-0", "pointer-events-none");
      // #toastBox is in <main>, which is inert under an open window or the drawer: the top layer's own status line says it too
      const said = layerTop()?.querySelector('[data-layer-status]');
      if (said) said.textContent = msg;
      setTimeout(() => {
        toast.classList.add("opacity-0", "pointer-events-none");
        if (said && said.textContent === msg) said.textContent = '';
      }, 3200);
    }

    /* Scroll Locking Helper */
    // Locks the page itself (the root element): with overflow on <body>, <body> became the sticky header's scroll box,
    // so a menu opened halfway down vanished with the header and the page still scrolled.
    function lockBodyScroll() {
      document.documentElement.style.overflow = 'hidden';
    }

    function unlockBodyScroll() {
      const anyModalOpen = 
        !document.getElementById('bookingModal')?.classList.contains('hidden') ||
        !document.getElementById('trackingModal')?.classList.contains('hidden') ||
        !document.getElementById('remoteModal')?.classList.contains('hidden') ||
        !document.getElementById('aiSettingsModal')?.classList.contains('hidden') ||
        !document.getElementById('mobileDrawer')?.classList.contains('hidden') ||
        !document.getElementById('aiChatDrawer')?.classList.contains('hidden') ||
        !document.getElementById('phoneCodeModal')?.classList.contains('hidden');
      
      if (!anyModalOpen) {
        document.documentElement.style.overflow = '';
      }
    }

    /* Helper: Format Markdown to HTML */
    /* AI2: answers from the guide or a visitor's AI service. Everything is escaped first; then paragraphs, lists,
       `code`, fenced code and https:// links (no other scheme becomes a link). */
    const mdEscape = t => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    function mdInline(t) {
      const parts = String(t).split('`');
      if (parts.length % 2 === 0) { const last = parts.pop(); parts.push(parts.pop() + '`' + last); }   // an unpaired ` stays text
      return parts.map((p, i) => i % 2 ? `<code dir="ltr" class="pp-md-code">${mdEscape(p)}</code>` : mdEscape(p)
        .replace(/\*\*(.+?)\*\*/g, '<strong class="font-bold text-brand-dark dark:text-white">$1</strong>')
        .replace(/https:\/\/(?:(?!&lt;|&gt;|&quot;|&#39;)[^\s«»()\[\]])+/g, u => {
          const [, url, tail] = u.match(/^(.*?)([.,،؛:!?؟]*)$/);
          return `<a href="${url}" target="_blank" rel="noopener noreferrer" dir="ltr" class="pp-md-a">${url}</a>${tail}`;
        })).join('');
    }
    function formatMarkdownToHtml(markdownText) {
      if (!markdownText) return "";
      const lines = String(markdownText).replace(/\r\n?/g, '\n').split('\n');
      const out = [];
      let para = [], list = null;
      const flushPara = () => { if (para.length) out.push(`<p class="pp-md-p">${para.join('<br>')}</p>`); para = []; };
      const flushList = () => { if (list) out.push(`<${list.tag}${list.start > 1 ? ` start="${list.start}"` : ''} class="pp-md-${list.tag}">${list.items.join('')}</${list.tag}>`); list = null; };
      const item = (tag, start, html) => {
        flushPara();
        if (!list || list.tag !== tag) { flushList(); list = { tag, start, items: [] }; }
        list.items.push(`<li>${html}</li>`);
      };
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let m;
        if (/^\s*```/.test(line)) {
          flushPara(); flushList();
          const code = [];
          for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
          out.push(`<pre dir="ltr" class="pp-md-pre"><code>${mdEscape(code.join('\n'))}</code></pre>`);
        } else if (!line.trim()) {
          flushPara(); flushList();
        } else if ((m = line.match(/^(#{2,3}) (.*)$/))) {
          flushPara(); flushList();
          out.push(m[1].length === 3
            ? `<h4 class="font-bold text-brand-dark dark:text-white mt-3 mb-1 text-sm">${mdInline(m[2])}</h4>`
            : `<h3 class="font-black text-brand-dark dark:text-white mt-3 mb-1 text-sm">${mdInline(m[2])}</h3>`);
        } else if ((m = line.match(/^\s*([0-9۰-۹]+)[.)] (.*)$/))) {
          item('ol', Number(m[1].replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))), mdInline(m[2]));
        } else if ((m = line.match(/^\s*[-*•] (.*)$/))) {
          item('ul', 1, mdInline(m[1]));
        } else {
          flushList();
          para.push(mdInline(line));
        }
      }
      flushPara(); flushList();
      return out.join('');
    }

    /* AI2: the built-in guide (assets/js/ai/local-guide.js) answers in the main tool and in the chat drawer. Each place
       keeps its own conversation in page memory; nothing is stored or sent anywhere. */
    let aiLangChoice = 'auto';                       // 'auto' | 'fa' | 'en'
    let aiMainCase = PoshtibanGuide.createCase();
    let aiDrawerCase = PoshtibanGuide.createCase();
    let aiMainChipList = [];                         // the main tool's chip row: { label, q }
    let aiLastLocalIntent = null;                    // the answered card's service (null: none, or a question)
    let aiLastReply = null;                          // the guide's last reply in the main tool
    // when the guide doesn't know, the main tool offers these common topics as the guide's own numbered choices
    const AI_STARTER_CARDS = ['hw.no_power', 'err.bsod', 'hw.overheat', 'perf.slow_pc', 'safety.liquid', 'net.no_internet'];
    const AI_SOURCE_LOCAL = { fa: 'راهنمای داخلی سایت (بدون هوش مصنوعی)', en: 'Site guide (no AI)' };
    const aiSourceLive = () => 'پاسخ هوش مصنوعی: ' + (AI_PROVIDERS[aiConfig.provider] || AI_PROVIDERS.openai).name;
    const aiCardTitle = (id, lang) => PoshtibanGuideKB.cards.find(c => c.id === id).body[lang].title;
    const aiDigit = (n, lang) => lang === 'fa' ? faNum(n) : String(n);
    // the language an answer should be in: the switch, or the question's own language
    const aiReplyLang = (kase, text) => aiLangChoice !== 'auto' ? aiLangChoice
      : PoshtibanGuide.detectLanguage(text, kase.lang) === 'en' ? 'en' : 'fa';
    // a reply to the guide's own numbered question goes to the guide, never to the AI service as a bare "۱"
    const aiIsGuidePick = (kase, text) => !!kase.pending && /^([1-9۱-۹]|بله|آره|اره|yes|ok)[.!؟?]*$/i.test(String(text).trim());
    // a live answer that fails PoshtibanGuide.checkLiveAnswer is not shown; the guide answers instead
    function aiCheckedAnswer(text, lang) {
      const check = PoshtibanGuide.checkLiveAnswer(text, lang);
      if (!check.ok) { const e = new Error("AI_ANSWER_REFUSED"); e.reason = check.reason; throw e; }
      return text;
    }

    // the answer's steps as numbered plain text (the guide shows steps in chunks: kase.step is where this chunk starts)
    const aiStepsText = (reply, kase) => reply.steps.map((st, i) => `${aiDigit((kase.step || 0) + i + 1, reply.lang)}. ${st}`).join('\n');
    function aiActionsHtml(reply, kase, where) {
      const en = reply.lang === 'en', out = [];
      if (reply.steps.length) out.push(`<button type="button" data-ai-copy data-onclick="copyAiSteps(this)" class="pp-ai-ctl">${en ? 'Copy steps' : 'کپی مراحل'}</button>`);
      if (reply.route === 'answer' && kase.cardId) out.push(`<button type="button" data-ai-handoff data-onclick="handoffAiCase('${where}')" class="pp-ai-ctl">${en ? 'Ask a technician with this summary' : 'درخواست ریموت با همین خلاصه'}</button>`);
      return out.join('');
    }
    async function copyAiSteps(btn) {
      const host = btn.closest('[data-ai-steps]');
      try {
        await navigator.clipboard.writeText(host ? host.dataset.aiSteps : '');
        showToast("مراحل کپی شد ✓");
      } catch (e) {
        showToast("کپی نشد؛ مراحل را دستی انتخاب کن");
      }
    }
    // opens the remote form with the conversation's summary (no passwords or keys: caseSummary keeps only facts and codes)
    function handoffAiCase(where) {
      const kase = where === 'main' ? aiMainCase : aiDrawerCase;
      const summary = PoshtibanGuide.caseSummary(kase, 'fa');
      if (where !== 'main') toggleAiDrawer(false);
      openRemoteModal();
      const field = document.getElementById('remoteProblemInput');
      if (field) field.value = summary.slice(0, field.maxLength > 0 ? field.maxLength : 1000);
    }
    function setAiLang(lang) {
      aiLangChoice = aiLangChoice === lang ? 'auto' : lang;
      ['fa', 'en'].forEach(l => {
        const b = document.getElementById(l === 'fa' ? 'aiLangFa' : 'aiLangEn');
        if (b) b.setAttribute('aria-pressed', String(aiLangChoice === l));
      });
    }
    function resetAiDrawerConversation() {
      aiDrawerCase = PoshtibanGuide.createCase();
      aiDrawerNextOpts = null;
      const H = document.getElementById('aiChatHistoryContainer');
      if (H) while (H.children.length > 1) H.lastElementChild.remove();   // the greeting stays
      const input = document.getElementById('aiChatDrawerInput');
      if (input) input.focus();
    }

    function faNum(n) { return Number(n).toLocaleString('fa-IR'); }

    function renderAiQuickChips(list) {
      // W1-10: the main tool's own row; the chat drawer's chips (#aiQuickChips) stay as they are
      // AI2: c.q is the choice's number, which the guide's open question understands
      const wrap = document.getElementById('aiTriageChips');
      if (!wrap) return;
      aiMainChipList = list || [];
      wrap.classList.toggle('hidden', !list);
      wrap.innerHTML = aiMainChipList.map((c, i) =>
        `<button type="button" data-onclick="pickAiTriageChip(${i})" class="whitespace-nowrap rounded-full bg-purple-500/10 dark:bg-purple-500/15 hover:bg-purple-500/20 font-semibold text-purple-600 dark:text-purple-400 transition">${c.label}</button>`
      ).join('');
    }

    function pickAiTriageChip(i) {
      const c = aiMainChipList[i], input = document.getElementById('aiProblemInput');
      if (!c || !input) return;
      input.value = c.q;
      input.focus({ preventScroll: true });   // the row hides itself once the answer is shown
      runAiTextDiagnosis();
    }

    // The main tool's local answer: one turn of the guide's conversation. Returns the answer's markdown.
    function runLocalIntelligentEngine(type, userQuery) {
      const r = PoshtibanGuide.respond(aiMainCase, userQuery, { lang: aiLangChoice });
      aiLastReply = r;
      aiLastLocalIntent = null;
      if (r.route === 'answer' && r.cardId) {
        const card = PoshtibanGuideKB.cards.find(c => c.id === r.cardId);
        aiLastLocalIntent = (card && card.service) || null;
      }
      let ids = r.route === 'clarify' ? r.candidates : [];
      if (r.route === 'unknown' && !aiMainCase.cardId) {
        ids = AI_STARTER_CARDS;
        aiMainCase.pending = { candidates: ids };   // the guide's own question shape: «۱» picks the first topic
      }
      renderAiQuickChips(ids.length ? ids.map((id, i) => ({ label: aiCardTitle(id, r.lang), q: aiDigit(i + 1, r.lang) })) : null);
      return r.markdown;
    }

    /* F-01 / W1-10: matching on a word's left edge (so «فنش»، «هاردش» still match) with lookaheads for the near
       misses. Used by aiLiveTextService on a live AI answer. */
    const AI_RX_L = (t) => new RegExp('(^|[^\\p{L}])' + t, 'u');

    /**
     * Optional free-text guidance from the visitor's chosen AI service, with a local-rule fallback.
     */
    /* W2 4.1 point 4: one request state for both submit buttons (#heroAskBtn, #aiAnalyzeBtn) and the answer region.
       Set and cleared together; while busy, a second submit from either place is ignored. */
    const aiRequest = { busy: false };
    function setAiBusy(on) {
      aiRequest.busy = on;
      ['heroAskBtn', 'aiAnalyzeBtn'].forEach(id => {
        const b = document.getElementById(id);
        if (!b) return;
        b.disabled = on;
        if (on) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy');
      });
      const region = document.getElementById('diagReportCard');
      if (region) { if (on) region.setAttribute('aria-busy', 'true'); else region.removeAttribute('aria-busy'); }
    }

    async function runAiTextDiagnosis() {
      const inputEl = document.getElementById("aiProblemInput");
      const userText = inputEl ? inputEl.value.trim() : "";

      if (!userText) {
        showToast("اول مشکلت را بنویس.");
        return;
      }

      if (aiRequest.busy) return;
      playHapticSound('click');
      const btnText = document.getElementById("aiBtnText");
      const spinner = document.getElementById("aiBtnSpinner");

      setAiBusy(true);
      if (btnText) btnText.textContent = "در حال بررسی…";
      if (spinner) spinner.classList.remove("hidden");

      const liveLang = aiReplyLang(aiMainCase, userText);
      const payload = PoshtibanGuide.buildPrompt(aiMainCase, userText, liveLang, 'text');
      const thinkStart = performance.now();

      try {
        if (aiIsGuidePick(aiMainCase, userText)) throw new Error("GUIDE_PICK");
        const aiResponse = aiCheckedAnswer(await callAiApi(payload), liveLang);
        playHapticSound('success');
        renderAiDiagnosticOutput(liveLang === 'en' ? "Guide for the problem you described" : "گزارش عیب‌یابی بر اساس شرح مشکل شما",
          aiResponse, true, { source: aiSourceLive(), lang: liveLang });
        showToast("نتیجهٔ بررسی آماده شد ✓");
      } catch (err) {
        await localThinkPause(thinkStart);
        const fallbackReport = runLocalIntelligentEngine('text', userText);
        const lang = aiLastReply.lang;
        playHapticSound('success');
        renderAiDiagnosticOutput(lang === 'en' ? "Guide for the problem you described" : "گزارش عیب‌یابی بر اساس شرح مشکل شما",
          fallbackReport, false, { service: aiLastLocalIntent, source: AI_SOURCE_LOCAL[lang], lang,
            actionsHtml: aiActionsHtml(aiLastReply, aiMainCase, 'main'), stepsText: aiStepsText(aiLastReply, aiMainCase) });
        if (!noteAiFailure(err)) showToast("نتیجهٔ بررسی آماده شد ✓");
      } finally {
        setAiBusy(false);
        if (btnText) btnText.textContent = "بررسی هوشمند مشکل ✦";
        if (spinner) spinner.classList.add("hidden");
      }
    }

    /* W2 4.1 point 3: the hero box hands its text, unchanged, to the tool's own submit path, then shows the answer.
       Empty or whitespace-only text sends nothing: the hint shows and focus stays in the box. */
    const HERO_EMPTY_HINT = "اول مشکلت را بنویس.";
    let heroHintTimer = 0;
    async function submitHeroAsk(event) {
      if (event && event.preventDefault) event.preventDefault();
      const box = document.getElementById('heroAskInput');
      const hint = document.getElementById('heroAskHint');
      if (!box) return;
      // the hint is a role=status region: clear then set, so a repeated empty Enter is announced again
      if (!box.value.trim()) { if (hint) { hint.textContent = ''; clearTimeout(heroHintTimer); heroHintTimer = setTimeout(() => { hint.textContent = HERO_EMPTY_HINT; }, 50); } box.focus(); return; }
      if (hint) hint.textContent = '';
      if (aiRequest.busy) return;
      const input = document.getElementById('aiProblemInput');
      if (input) input.value = box.value;
      const behavior = ppReduced() ? 'instant' : 'smooth';
      document.getElementById('aiTextDiagnosticCard')?.scrollIntoView({ behavior, block: 'start' });
      await runAiTextDiagnosis();
      const card = document.getElementById('diagReportCard');
      const title = document.getElementById('diagReportTitle');
      if (!card || card.classList.contains('hidden') || !title) return;
      card.scrollIntoView({ behavior, block: 'start' });
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
    }
    function heroAskKey(e) {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      const form = document.getElementById('heroAskForm');
      if (form) form.requestSubmit ? form.requestSubmit() : submitHeroAsk(e);
    }

    function setAiPromptSnippet(snippet) {
      playHapticSound('click');
      const inputEl = document.getElementById("aiProblemInput");
      if (inputEl) {
        inputEl.value = snippet;
        inputEl.focus();
      }
    }

    /**
     * AI Vision Multimodal Implementation with Client-side Canvas Compression
     * Downsamples 5-10MB mobile photos to lightweight 1200px JPEGs (~120KB) to prevent payload errors.
     */
    /* F-06: مسیر مشترک پردازش تصویر — برای انتخاب فایل و رها کردن (drag & drop) */
    /* U-1: JPG/PNG/WebP only, at most 10 MB before compression; SVG and anything else is rejected. */
    const VISION_UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp"];
    const VISION_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
    const VISION_PNG_MAX_BYTES = 1.5 * 1024 * 1024;
    // AI2: without a model the site cannot read a photo; the guide answers from the visitor's own words
    const AI_PHOTO_NO_KEY = "بدون کلید هوش مصنوعی، سایت نمی‌تواند عکس را بخواند. متن دقیق خطا را بنویس تا راهنمای داخلی کمکت کند.";
    const AI_PHOTO_NO_SERVICE = "سرویس هوش مصنوعی جواب قابل استفاده‌ای نداد و سایت خودش نمی‌تواند عکس را بخواند. متن دقیق خطا را بنویس تا راهنمای داخلی کمکت کند.";
    // the guide's card for text the visitor typed (or OCR read); '' when the guide has no answer for it
    function aiPhotoGuide(text) {
      const t = String(text || '').trim();
      if (!t) return '';
      const r = PoshtibanGuide.respond(aiMainCase, t, { lang: aiLangChoice });
      return r.route === 'answer' ? r.markdown : '';
    }
    function isAllowedVisionFile(file) {
      return !!file && VISION_UPLOAD_TYPES.includes(file.type) && file.size > 0 && file.size <= VISION_UPLOAD_MAX_BYTES;
    }

    function processVisionFile(file) {
      if (!file) return;
      if (!isAllowedVisionFile(file)) {
        showToast("فقط تصویر JPG، PNG یا WebP تا ۱۰ مگابایت قابل بارگذاری است.");
        const input = document.getElementById("aiImageFileInput");
        if (input) input.value = "";
        return;
      }
      const fileNameText = document.getElementById("imageFileNameText");
      if (fileNameText) fileNameText.textContent = "در حال آماده کردن عکس…";

      const reader = new FileReader();
      reader.onload = function(e) {
        const img = new Image();
        img.onload = function() {
          const MAX_WIDTH = 1200;
          const MAX_HEIGHT = 1200;
          let width = img.width;
          let height = img.height;

          if (width > height) {
            if (width > MAX_WIDTH) {
              height = Math.round((height * MAX_WIDTH) / width);
              width = MAX_WIDTH;
            }
          } else {
            if (height > MAX_HEIGHT) {
              width = Math.round((width * MAX_HEIGHT) / height);
              height = MAX_HEIGHT;
            }
          }

          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, width, height);

          // AI2 (H1): JPEG 0.82 blurs small screenshot text, so a PNG stays PNG when it is ≤ 1.5 MB after scaling
          let compressedDataUrl = null, mimeType = "image/jpeg";
          if (file.type === "image/png") {
            const png = canvas.toDataURL("image/png");
            if (png.length * 0.75 <= VISION_PNG_MAX_BYTES) { compressedDataUrl = png; mimeType = "image/png"; }
          }
          if (!compressedDataUrl) compressedDataUrl = canvas.toDataURL("image/jpeg", 0.82);
          selectedVisionBase64 = compressedDataUrl.split(',')[1];
          selectedVisionMimeType = mimeType;

          const previewImg = document.getElementById("imagePreviewElement");
          const placeholder = document.getElementById("dropZonePlaceholder");
          const previewWrap = document.getElementById("dropZonePreview");

          if (previewImg) previewImg.src = compressedDataUrl;
          if (placeholder) placeholder.classList.add("hidden");
          if (previewWrap) previewWrap.classList.remove("hidden");

          const approxKb = Math.round((selectedVisionBase64.length * 3/4) / 1024);
          if (fileNameText) fileNameText.textContent = `${file.name} — ${approxKb} کیلوبایت`;

          showToast("عکس آماده شد ✓");
        };
        img.onerror = function() {
          if (fileNameText) fileNameText.textContent = "";
          showToast("این عکس باز نشد؛ یک عکس دیگر امتحان کن.");
        };
        img.src = e.target.result;
      };
      reader.onerror = function() {
        if (fileNameText) fileNameText.textContent = "";
        showToast("این عکس باز نشد؛ یک عکس دیگر امتحان کن.");
      };
      reader.readAsDataURL(file);
    }

    function handleImageSelected(event) {
      const file = event.target.files?.[0];
      if (!file) return;
      processVisionFile(file);
    }

    /* drag & drop روی ناحیهٔ بارگذاری */
    function initDropZone() {
      const zone = document.getElementById("dropZoneArea");
      if (!zone) return;
      const highlight = (on) => zone.classList.toggle("border-purple-500", on);
      ["dragenter", "dragover"].forEach(ev => zone.addEventListener(ev, e => {
        e.preventDefault(); highlight(true);
      }));
      ["dragleave", "dragend"].forEach(ev => zone.addEventListener(ev, () => highlight(false)));
      zone.addEventListener("drop", e => {
        e.preventDefault(); highlight(false);
        const file = e.dataTransfer?.files?.[0];
        if (file) processVisionFile(file);
      });
    }

    function resetImageSelection() {
      selectedVisionBase64 = null;
      selectedVisionMimeType = null;
      const fileInput = document.getElementById("aiImageFileInput");
      if (fileInput) fileInput.value = "";
      const placeholder = document.getElementById("dropZonePlaceholder");
      const previewWrap = document.getElementById("dropZonePreview");
      if (placeholder) placeholder.classList.remove("hidden");
      if (previewWrap) previewWrap.classList.add("hidden");
    }

    let tesseractLoaderPromise = null;

    function isOfflinePreviewBuild() {
      return document.querySelector('meta[name="poshtiban-build-mode"]')?.content === "offline-preview";
    }

    function loadTesseractOcr() {
      if (isOfflinePreviewBuild()) {
        return Promise.reject(new Error("OCR_OFFLINE_UNAVAILABLE"));
      }
      // LA (W1-18): the real site loads no script from another site; photo text reading stays off there
      if (document.querySelector('meta[name="poshtiban-build-mode"]')?.content === "production") {
        return Promise.reject(new Error("OCR_DISABLED"));
      }
      if (window.Tesseract && typeof window.Tesseract.recognize === "function") {
        return Promise.resolve(window.Tesseract);
      }

      if (tesseractLoaderPromise) {
        return tesseractLoaderPromise;
      }

      const loadPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src =
          'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
        script.async = true;

        const cleanup = () => {
          script.onload = null;
          script.onerror = null;
        };

        const fail = (message) => {
          cleanup();
          if (script.parentNode) {
            script.parentNode.removeChild(script);
          }
          // A rejected promise must not be cached forever: a later attempt may recover.
          tesseractLoaderPromise = null;
          reject(new Error(message));
        };

        script.onload = () => {
          const Tesseract = window.Tesseract;
          if (Tesseract && typeof Tesseract.recognize === "function") {
            cleanup();
            resolve(Tesseract);
          } else {
            fail('OCR_LIBRARY_UNAVAILABLE');
          }
        };

        script.onerror = () => fail('OCR_LIBRARY_LOAD_FAILED');

        try {
          if (!document.head) {
            fail('OCR_LIBRARY_LOAD_FAILED');
            return;
          }
          document.head.appendChild(script);
        } catch (error) {
          fail('OCR_LIBRARY_LOAD_FAILED');
        }
      });

      tesseractLoaderPromise = loadPromise;
      // Also clear synchronous setup failures after the promise assignment above.
      loadPromise.catch(() => {
        if (tesseractLoaderPromise === loadPromise) {
          tesseractLoaderPromise = null;
        }
      });
      return loadPromise;
    }

    async function extractVisibleTextFromImage(base64, mimeType) {
      const Tesseract = await loadTesseractOcr();
      const imageDataUrl =
        `data:${mimeType || 'image/jpeg'};base64,${base64}`;

      const result = await Tesseract.recognize(
        imageDataUrl,
        'eng',
        {
          logger: (info) => {
            if (info.status === 'recognizing text') {
              const btnText =
                document.getElementById('aiVisionBtnText');

              if (btnText) {
                btnText.textContent =
                  `در حال خواندن متن تصویر (${Math.round(
                    (info.progress || 0) * 100
                  )}٪)...`;
              }
            }
          }
        }
      );

      return (result?.data?.text || '').trim();
    }

    function buildVisionOcrFallbackReport(
      ocrText,
      userNotes,
      modelError,
      ocrUnavailable = false,
      offlinePreview = false
    ) {
      const text = String(ocrText || '')
        .replace(/\s+/g, ' ')
        .trim();
      const notes = String(userNotes || '')
        .replace(/\s+/g, ' ')
        .trim();

      const knownCodes = [
        ['CRITICAL_PROCESS_DIED',
          /CRITICAL[_\s-]*PROCESS[_\s-]*DIED/i],
        ['MEMORY_MANAGEMENT',
          /MEMORY[_\s-]*MANAGEMENT/i],
        ['WHEA_UNCORRECTABLE_ERROR',
          /WHEA[_\s-]*UNCORRECTABLE[_\s-]*ERROR/i],
        ['SYSTEM_SERVICE_EXCEPTION',
          /SYSTEM[_\s-]*SERVICE[_\s-]*EXCEPTION/i],
        ['IRQL_NOT_LESS_OR_EQUAL',
          /IRQL[_\s-]*NOT[_\s-]*LESS[_\s-]*OR[_\s-]*EQUAL/i],
        ['PAGE_FAULT_IN_NONPAGED_AREA',
          /PAGE[_\s-]*FAULT[_\s-]*IN[_\s-]*NONPAGED[_\s-]*AREA/i],
        ['INACCESSIBLE_BOOT_DEVICE',
          /INACCESSIBLE[_\s-]*BOOT[_\s-]*DEVICE/i],
        ['SYSTEM_THREAD_EXCEPTION_NOT_HANDLED',
          /SYSTEM[_\s-]*THREAD[_\s-]*EXCEPTION[_\s-]*NOT[_\s-]*HANDLED/i],
        ['VIDEO_TDR_FAILURE',
          /VIDEO[_\s-]*TDR[_\s-]*FAILURE/i],
        ['KERNEL_SECURITY_CHECK_FAILURE',
          /KERNEL[_\s-]*SECURITY[_\s-]*CHECK[_\s-]*FAILURE/i]
      ];

      const findKnownCode = (value) =>
        knownCodes.find(([, regex]) => regex.test(value)) || null;
      const imageMatch = findKnownCode(text);
      const noteMatch = findKnownCode(notes);

      const safeText = (value) =>
        String(value || '')
          .replace(/[<>]/g, '')
          .slice(0, 1800);

      let report =
        `### نتیجهٔ بررسی تصویر (حالت جایگزین OCR)\n\n`;

      if (imageMatch) {
        report +=
          `**Stop Code خوانده‌شده از OCR (نیازمند تأیید):** \`${imageMatch[0]}\`\n\n`;
        report +=
          '**توضیح:** این فقط شناسایی متنِ قابل‌خواندن در تصویر است؛ ' +
          'علت اصلی از روی کد به‌تنهایی مشخص نمی‌شود و برای نتیجه‌گیری ' +
          'باید شرایط رخداد، لاگ‌ها و وضعیت سخت‌افزار بررسی شوند.\n\n';
        report +=
          '**گام‌های بعدی پیشنهادی:** تغییرات اخیر درایور یا ویندوز را ' +
          'یادداشت کنید و در صورت امکان گزارش خطا و وضعیت سلامت حافظه و ' +
          'درایو را بررسی کنید؛ پیش از تعویض قطعه، آزمون‌های تشخیصی انجام دهید.\n\n';
      } else if (noteMatch) {
        report +=
          `**Stop Code ذکرشده در توضیحات کاربر (از تصویر تأیید نشد):** \`${noteMatch[0]}\`\n\n`;
        report += ocrUnavailable
          ? '**توضیح:** این کد فقط در توضیحات واردشده دیده می‌شود؛ OCR اجرا نشد و تصویر آن را تأیید نکرده است. کد به‌تنهایی علت اصلی را مشخص نمی‌کند؛ شرایط رخداد، لاگ‌ها و وضعیت سخت‌افزار نیز باید بررسی شوند.\n\n'
          : '**توضیح:** این کد فقط در توضیحات واردشده دیده می‌شود و OCR آن را از تصویر تأیید نکرده است. کد به‌تنهایی علت اصلی را مشخص نمی‌کند؛ شرایط رخداد، لاگ‌ها و وضعیت سخت‌افزار نیز باید بررسی شوند.\n\n';
        report +=
          'در صورت امکان عکس واضح‌تر و مستقیم از صفحهٔ خطا بفرستید یا ' +
          'کد نمایش‌داده‌شده را دوباره بررسی کنید.\n\n';
      } else if (ocrUnavailable) {
        report +=
          '**Stop Code:** OCR اجرا نشد؛ بنابراین کد توقف از روی تصویر بررسی نشد.\n\n';
        report +=
          'لطفاً متن Stop Code را دستی در توضیحات بنویسید یا پس از ' +
          'برقراری اتصال به نسخهٔ آنلاین، تصویر واضح و مستقیم را دوباره بررسی کنید. این ' +
          'نتیجه به معنی تحلیل کامل تصویر یا تشخیص علت خرابی نیست.\n\n';
      } else {
        report +=
          '**Stop Code:** از متن OCR، کد توقف شناخته‌شده‌ای با اطمینان ' +
          'شناسایی نشد. OCR ممکن است به‌دلیل وضوح، زاویه، زبان یا ' +
          'فشرده‌سازی اشتباه کند.\n\n';
        report +=
          'لطفاً عکس واضح‌تر و مستقیم از صفحهٔ خطا بفرستید یا متن ' +
          'Stop Code را در کادر توضیحات بنویسید. این نتیجه به معنی ' +
          'تحلیل کامل تصویر یا تشخیص علت خرابی نیست.\n\n';
      }

      if (text) {
        report +=
          `**متن استخراج‌شده از تصویر:**\n\n> ${safeText(text)}\n\n`;
      } else if (ocrUnavailable) {
        report +=
          '**متن استخراج‌شده:** OCR اجرا نشد؛ از تصویر متنی استخراج نشد.\n\n';
      } else {
        report +=
          '**متن استخراج‌شده:** متنی قابل‌خواندن به دست نیامد.\n\n';
      }

      if (notes) {
        report +=
          `**توضیحات کاربر:** ${safeText(notes)}\n\n`;
      }

      report +=
        '**محدودیت این نتیجه:** مدل تحلیل تصویر در دسترس نبود. ' +
        'OCR فقط متن را می‌خواند و تصویر را مانند مدل چندوجهی تحلیل نمی‌کند.';

      return report;
    }

    async function runAiVisionDiagnosis() {
      // Snapshot the selected image so a later file change cannot mismatch the report.
      const imageBase64 = selectedVisionBase64;
      const imageMimeType = selectedVisionMimeType || "image/jpeg";
      if (!imageBase64) {
        showToast("اول عکس خطا یا صفحهٔ آبی را بفرست.");
        return;
      }

      playHapticSound('click');
      const btnText = document.getElementById("aiVisionBtnText");
      const spinner = document.getElementById("aiVisionSpinner");
      const btn = document.getElementById("aiVisionSubmitBtn");
      const userNotes = document.getElementById("aiVisionNotes")?.value || "";

      if (btn) btn.disabled = true;
      if (btnText) btnText.textContent = "در حال بررسی عکس…";
      if (spinner) spinner.classList.remove("hidden");

      // AI2: the instructions come from PoshtibanGuide.buildPrompt; the visitor's notes are data in the user message

      const liveLang = aiReplyLang(aiMainCase, userNotes);
      const payload = PoshtibanGuide.buildPrompt(aiMainCase, userNotes.trim() || (liveLang === 'en' ? 'No notes.' : 'توضیحی ننوشتم.'), liveLang, 'vision');
      payload.messages[0].image = { mimeType: imageMimeType, base64: imageBase64 };
      const thinkStart = performance.now();

      try {
        const aiResponse = aiCheckedAnswer(await callAiApi(payload), liveLang);
        playHapticSound('success');
        renderAiDiagnosticOutput("راهنمایی دربارهٔ نشانه‌های تصویر", aiResponse, true, { source: aiSourceLive(), lang: liveLang });
        showToast("بررسی عکس آماده شد ✓");
      } catch (err) {
        await localThinkPause(thinkStart);
        // Do not pretend the local text rules have analyzed the uploaded image.
        // Try OCR and label the limits of the result.
        let ocrText = '';
        let ocrError = null;

        try {
          if (btnText) {
            btnText.textContent =
              'مدل در دسترس نیست؛ تلاش برای خواندن متن تصویر...';
          }

          ocrText = await extractVisibleTextFromImage(
            imageBase64,
            imageMimeType
          );
        } catch (readErr) {
          ocrError = readErr;
        }

        const fallbackReport = buildVisionOcrFallbackReport(
          ocrText,
          userNotes,
          err,
          Boolean(ocrError),
          isOfflinePreviewBuild()
        );

        if (ocrError) {
          const detail =
            ocrError.message === 'OCR_OFFLINE_UNAVAILABLE'
              ? 'OCR در پیش‌نمایش آفلاین در دسترس نیست؛ متن Stop Code را دستی وارد کنید.'
              : ocrError.message === 'OCR_DISABLED'
              ? 'خواندن خودکار متن عکس در سایت فعال نیست؛ متن Stop Code را در توضیحات بنویس.'
              : ocrError.message === 'OCR_LIBRARY_LOAD_FAILED'
                ? 'کتابخانهٔ OCR بارگذاری نشد؛ اتصال اینترنت را بررسی کنید یا متن خطا را دستی وارد کنید.'
                : 'خواندن خودکار متن تصویر ممکن نشد؛ لطفاً متن Stop Code را در توضیحات بنویسید.';

          const noKey = !getEffectiveApiKey() || String((err && err.message) || "") === "AUTH_NO_KEY";
          renderAiDiagnosticOutput(
            "نتیجهٔ جایگزین؛ تحلیل کامل تصویر انجام نشد",
            [noKey ? AI_PHOTO_NO_KEY : AI_PHOTO_NO_SERVICE, aiPhotoGuide(userNotes), `**وضعیت OCR:** ${detail}`].filter(Boolean).join('\n\n'),
            false,
            { hideGeneratedBadge: true, neutralFallback: true }
          );

          if (!noteAiFailure(err, true)) showToast(
            'مدل و OCR در دسترس نیستند؛ متن خطا را وارد کنید.'
          );
        } else {
          renderAiDiagnosticOutput(
            "نتیجهٔ جایگزین مبتنی بر OCR؛ نه تحلیل کامل تصویر",
            [fallbackReport, aiPhotoGuide(`${ocrText} ${userNotes}`)].filter(Boolean).join('\n\n'),
            false,
            { hideGeneratedBadge: true, neutralFallback: true }
          );

          if (!noteAiFailure(err, true)) showToast(
            ocrText
              ? 'متن تصویر استخراج شد؛ نتیجه محدود است.'
              : 'متن قابل‌خواندن در تصویر پیدا نشد.'
          );
        }
      } finally {
        if (btn) btn.disabled = false;
        if (btnText) btnText.innerHTML = poshIcon('camera', 'w-3.5 h-3.5') + 'بررسی عکس';
        if (spinner) spinner.classList.add("hidden");
      }
    }

    function aiLiveTextService(t) {
      const w = re => AI_RX_L('(?:' + re + ')').test(t);
      if (w('بحرانی|سوختن')) return 'mobo';
      if (w('SSD|هارد')) return 'ssd';
      if (w('(?:رم|RAM)(?!\\p{L})')) return 'ram';
      if (w('داغ|حرارت')) return 'thermal';
      return null;
    }

    function renderAiDiagnosticOutput(headline, aiRawText, isLiveAi = false, options = {}) {
      if (isLiveAi) { aiMainCase.pending = null; renderAiQuickChips(null); }   // a live answer ends the local guide's question
      const reportTitle = document.getElementById("diagReportTitle");
      const reportDesc = document.getElementById("diagReportDesc");
      const badgeUrgency = document.getElementById("diagBadgeUrgency");
      const aiBadge = document.getElementById("aiGeneratedBadge");
      const checklistContainer = document.getElementById("checklistItemsContainer");

      if (aiBadge) {
        if (options.hideGeneratedBadge) {
          // OCR is text extraction, not a model analysis or the local rule engine.
          aiBadge.classList.add("hidden");
        } else {
          aiBadge.classList.remove("hidden");
          aiBadge.innerHTML = `
            <span class="w-1.5 h-1.5 rounded-full ${isLiveAi ? 'bg-purple-500 animate-pulse' : 'bg-blue-500'}"></span>
            <span>${options.source || (isLiveAi ? aiSourceLive() : AI_SOURCE_LOCAL.fa)}</span>
          `;
        }
      }
      if (reportTitle) reportTitle.textContent = headline;
      if (reportDesc) {
        reportDesc.innerHTML = formatMarkdownToHtml(aiRawText);
        reportDesc.setAttribute('dir', options.lang === 'en' ? 'ltr' : 'rtl');
      }
      const reportActions = document.getElementById("aiReportActions");
      if (reportActions) {
        reportActions.innerHTML = options.actionsHtml || '';
        reportActions.dataset.aiSteps = options.stepsText || '';
        reportActions.setAttribute('dir', options.lang === 'en' ? 'ltr' : 'rtl');
        reportActions.classList.toggle('hidden', !options.actionsHtml);
      }

      let urgencyText = "راهنمایی اولیه؛ نتیجه نیازمند بررسی است";
      let urgencyClass = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-purple-500/10 text-purple-600 dark:text-purple-400 mb-2 inline-block";

      // W1-9: a local answer carries its card's service (options.service); live model text is matched on whole
      // words (`includes("رم")` matched «نرم‌افزار» and «گرما»). OCR alone cannot support a recommendation.
      const service = options.neutralFallback ? null : isLiveAi ? aiLiveTextService(aiRawText) : (options.service || null);
      if (!service) {
        latestAiRecommendedService = "other";
      } else if (service === "mobo") {
        urgencyText = "بحرانی - توقف کامل عملکرد سیستم";
        urgencyClass = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-rose-500/10 text-rose-500 mb-2 inline-block";
        latestAiRecommendedService = "mobo";
      } else if (service === "ssd") {
        urgencyText = "گلوگاه ذخیره‌سازی و خطر از دست رفتن اطلاعات";
        urgencyClass = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-500 mb-2 inline-block";
        latestAiRecommendedService = "ssd";
      } else if (service === "ram") {
        urgencyText = "ناپایداری ماژول حافظهٔ رم";
        urgencyClass = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-blue-500/10 text-blue-500 mb-2 inline-block";
        latestAiRecommendedService = "ram";
      } else {
        urgencyText = "نیازمند سرویس دوره‌ای سیستم خنک‌کننده";
        urgencyClass = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-500 mb-2 inline-block";
        latestAiRecommendedService = "thermal";
      }

      if (badgeUrgency) {
        badgeUrgency.textContent = urgencyText;
        badgeUrgency.className = urgencyClass;
      }

      const reportCard = document.getElementById("diagReportCard");
      if (reportCard) {
        reportCard.classList.remove("hidden");
        reportCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      // W2 4.1 point 3: an always-rendered live region outside the (until now hidden) card; cleared, then set a frame later,
      // so the first answer and repeats are announced once
      const live = document.getElementById("diagReportLive");
      if (live) {
        live.textContent = '';
        requestAnimationFrame(() => { live.textContent = [reportTitle && reportTitle.textContent, reportDesc && reportDesc.textContent].filter(Boolean).join(' — ').trim(); });
      }
    }

    function toggleChecklistItem(checkbox) {
      playHapticSound('click');
      const span = checkbox.nextElementSibling;
      if (span) {
        if (checkbox.checked) {
          span.classList.add("line-through", "opacity-60");
        } else {
          span.classList.remove("line-through", "opacity-60");
        }
      }
      updateChecklistProgress();
    }

    function updateChecklistProgress() {
      const container = document.getElementById("checklistItemsContainer");
      if (!container) return;
      const checkboxes = container.querySelectorAll('input[type="checkbox"]');
      const checked = container.querySelectorAll('input[type="checkbox"]:checked');
      const total = checkboxes.length;
      const count = checked.length;

      const progressText = document.getElementById("checklistProgressText");
      const progressBar = document.getElementById("checklistProgressBar");

      if (progressText) {
        progressText.textContent = `${count.toLocaleString("fa-IR")} از ${total.toLocaleString("fa-IR")} مرحله`;
      }
      if (progressBar) {
        const percent = total > 0 ? (count / total) * 100 : 0;
        progressBar.style.width = `${percent}%`;
      }
    }

    /**
     * Floating AI Assistant Chat Drawer with Multi-Turn Conversation
     */

    let drawerTimer = null;   // the pending slide timer: a toggle within 300 ms cancels the other direction's
    function toggleAiDrawer(forceOpen) {
      playHapticSound('click');
      const drawer = document.getElementById("aiChatDrawer");
      if (!drawer) return;

      const isClosed = drawer.classList.contains("pp-drawer-closed") || drawer.classList.contains("hidden");
      const shouldOpen = forceOpen !== undefined ? forceOpen : isClosed;

      if (shouldOpen) {
        drawer.classList.remove("hidden");
        layerOpen(drawer, document.activeElement);
        lockBodyScroll();
        clearTimeout(drawerTimer);
        drawerTimer = setTimeout(() => {
          drawer.classList.remove("pp-drawer-closed");
          // F-08: فوکوس داخل فیلد پیام تا کاربر کیبورد بتواند فوراً بنویسد
          const input = document.getElementById("aiChatDrawerInput");
          if (input) input.focus();
        }, 320);
      } else {
        drawer.classList.add("pp-drawer-closed");
        layerClose(drawer);
        clearTimeout(drawerTimer);
        drawerTimer = setTimeout(() => {
          drawer.classList.add("hidden");
          unlockBodyScroll();
        }, 300);
      }
    }

    /* ================= ROUND-3: browser-only local credit simulator =================
       The per-phone allowance and session counters are local interface state only. There is no
       identity verification, payment processing, remote session, or published service policy here. */
    /* ROUND-3-CREDITS-FINAL — retained local simulator rules (expiry, note-window, balance alert, pause state). */
    const CREDITS = {
      ratePerMinute: 1,             // local units per simulated minute after setup
      firstSessionFreeMinutes: 60,  // internal one-time allowance value; not a free-service offer
      freeScope: 'phone',           // browser-local allowance is keyed by the supplied phone value
      setupGraceSeconds: 120,       // local counter setup interval
      sessionCapDefault: 120,       // default local-unit cap for the simulated session
      sessionCaps: [60, 120, 300],  // selectable local-unit caps
      expiryMonths: 12,             // local simulator data-retention/expiry rule; not a published term
      disputeWindowHours: 48,       // local note eligibility rule; review terms remain unannounced
      careMonthlyCredits: [300, 900, 3000], // retained local values; plan amounts/terms are undisclosed
      lowBalanceMinutes: 5,         // local interface alert threshold
      workshopDropGraceSeconds: 180,// retained local pause-state setting; not an outage policy
      // Local simulator ends only at its cap, zero local balance, or a manual end.
      demoMode: true,               // browser-only balances; no payment gateway is configured
      packs: [
        { id: 'p1', credits: 60,  title: 'مقدار محلی ۱', hint: 'واحد محلی', span: 'اعلام نشده' },
        { id: 'p2', credits: 300, title: 'مقدار محلی ۲', hint: 'واحد محلی', span: 'اعلام نشده' },
        { id: 'p3', credits: 900, title: 'مقدار محلی ۳', hint: 'واحد محلی', span: 'اعلام نشده' }
      ]
    };

    /* ROUND-3-F16: آیکون خطی به‌صورت رشتهٔ HTML — برای متن‌هایی که جاوااسکریپت می‌سازد */
    function poshIcon(name, cls) {
      return `<svg class="${cls || 'w-4 h-4'} shrink-0" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#ic-${name}"/></svg>`;
    }

    function creditFa(n) { return Number(n || 0).toLocaleString('fa-IR'); }

    /* شمارهٔ موبایل: ارقام فارسی/عربی → انگلیسی، فقط رقم‌ها (۰۹۱… → 091…) */
    function creditNormalizePhone(raw) {
      return String(raw || '')
        .replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
        .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
        .replace(/[^0-9]/g, '');
    }
    function creditMaskPhone(phone) {
      const p = creditNormalizePhone(phone);
      return p ? `${p.slice(0, 4)}***${p.slice(-4)}` : 'بدون شماره';
    }

    /* ---------- تاریخ شمسی (بدون وابستگی به ICU) — برای نمایش انقضای اعتبار ---------- */
    const CREDIT_JMONTHS = ['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
    function creditJalali(ms) {
      const d = new Date(ms);
      let gy = d.getFullYear(), gm = d.getMonth() + 1, gd = d.getDate();
      const gDays = [0,31,59,90,120,151,181,212,243,273,304,334];
      let jy = gy <= 1600 ? 0 : 979;
      gy -= gy <= 1600 ? 621 : 1600;
      const gy2 = gm > 2 ? gy + 1 : gy;
      let days = (365 * gy) + Math.floor((gy2 + 3) / 4) - Math.floor((gy2 + 99) / 100)
               + Math.floor((gy2 + 399) / 400) - 80 + gd + gDays[gm - 1];
      jy += 33 * Math.floor(days / 12053); days %= 12053;
      jy += 4 * Math.floor(days / 1461);   days %= 1461;
      if (days > 365) { jy += Math.floor((days - 1) / 365); days = (days - 1) % 365; }
      const jm = days < 186 ? 1 + Math.floor(days / 31) : 7 + Math.floor((days - 186) / 30);
      const jd = 1 + (days < 186 ? days % 31 : (days - 186) % 30);
      return { jy, jm, jd };
    }
    function creditJalaliLabel(ms) {
      const j = creditJalali(ms);
      return `${creditFa(j.jd)} ${CREDIT_JMONTHS[j.jm - 1]} ${creditFa(j.jy)}`;
    }
    /* انقضای هر بسته: همان روز، ۱۲ «ماه» بعد */
    function creditExpiryAt(atMs) {
      const d = new Date(atMs);
      const day = d.getDate();
      d.setMonth(d.getMonth() + (CREDITS.expiryMonths || 12));
      if (d.getDate() !== day) d.setDate(0);          // ۳۱ ماه‌های کوتاه → آخرین روز همان ماه
      return d.getTime();
    }
    function creditExpiryInfo() {
      const st = creditState();
      const lots = (st.lots || []).filter(l => (l.left || 0) > 0);
      if (!lots.length) return { hasLot: false, label: '', left: 0, at: null };
      lots.sort((a, b) => new Date(a.at) - new Date(b.at));
      const lot = lots[0];
      const at = new Date(lot.at).getTime();
      return { hasLot: true, left: lot.left, at, label: creditJalaliLabel(creditExpiryAt(at)), lot };
    }
    /* سوخت اعتبارِ منقضی‌شده — موجودی هیچ‌وقت منفی نمی‌شود */
    let creditSweeping = false;
    function creditSweepExpired(nowMs) {
      const now = typeof nowMs === 'number' ? nowMs : creditNow();
      const st = creditState();
      if (!Array.isArray(st.lots) || !st.lots.length) return 0;
      let expired = 0;
      st.lots.forEach(lot => {
        if ((lot.left || 0) > 0 && creditExpiryAt(new Date(lot.at).getTime()) <= now) {
          expired += lot.left;
          lot.left = 0;
        }
      });
      if (expired > 0 && !creditSweeping) {
        creditSweeping = true;
        st.balance = Math.max(0, st.balance - expired);
        creditLog(st, 'expiry', -expired,
          `انقضای اعتبار: ${creditFa(expired)} اعتبار پس از ${creditFa(CREDITS.expiryMonths)} ماه سوخت شد`);
        creditSave(st);
        creditSweeping = false;
      }
      return expired;
    }
    /* مصرف بسته‌ها به‌ترتیب قدیمی‌ترین (FIFO) — برای درست‌ماندن تاریخ انقضا */
    function creditConsumeLots(st, amount) {
      let left = Math.max(0, Number(amount) || 0);
      if (!Array.isArray(st.lots) || !left) return left;
      [...st.lots].sort((a, b) => new Date(a.at) - new Date(b.at)).forEach(lot => {
        if (left <= 0) return;
        const take = Math.min(lot.left || 0, left);
        lot.left = (lot.left || 0) - take;
        left -= take;
      });
      return left;
    }

    function creditState() {
      let st = null;
      try { st = JSON.parse(localStorage.getItem('poshtiban_credits') || 'null'); } catch (e) {}
      if (!st || typeof st !== 'object') st = {};
      if (typeof st.balance !== 'number') st.balance = 0;
      if (!st.freeByPhone || typeof st.freeByPhone !== 'object') st.freeByPhone = {};
      if (!st.grants || typeof st.grants !== 'object') st.grants = {};
      // مهاجرت از نسخهٔ قبلی (دورهٔ بدون کسر اعتبارِ سراسری) → به آخرین شمارهٔ شناخته‌شده نسبت داده می‌شود
      if (typeof st.freeMinutesLeft === 'number') {
        const last = creditNormalizePhone(st.lastPhone || '');
        if (last && !(last in st.freeByPhone)) {
          st.freeByPhone[last] = st.freeMinutesLeft;
          if (!st.grants[last]) st.grants[last] = new Date().toISOString();
        }
        delete st.freeMinutesLeft;
      }
      if (!Array.isArray(st.history)) st.history = [];
      if (typeof st.spentTotal !== 'number') st.spentTotal = 0;
      if (!st.sessions) st.sessions = [];
      if (!Array.isArray(st.lots)) st.lots = [];
      if (!Array.isArray(st.disputes)) st.disputes = [];
      // مهاجرت: موجودیِ قدیمی که بستهٔ متناظر ندارد، یک بستهٔ فرضی می‌گیرد تا تاریخ انقضا نمایش داده شود
      if (!st.lots.length && st.balance > 0) {
        const lastTop = (st.history || []).find(h => (h.amount || 0) > 0);
        st.lots.push({ at: (lastTop && lastTop.t) || new Date().toISOString(),
                       credits: st.balance, left: st.balance, pack: 'شارژ پیشین' });
      }
      return st;
    }
    function creditSave(st) {
      try { localStorage.setItem('poshtiban_credits', JSON.stringify(st)); } catch (e) {}
      renderCreditUI();
    }
    function creditLog(st, kind, amount, note) {
      st.history.unshift({ t: new Date().toISOString(), kind, amount, note });
      st.history = st.history.slice(0, 40);
    }

    /* موجودی ساعت خوش‌آمد برای یک شماره: ثبت‌نشده ⇒ ۶۰ دقیقه در انتظار، ثبت‌شده ⇒ ماندهٔ همان شماره */
    function creditFreeRemaining(phone) {
      const st = creditState();
      const p = creditNormalizePhone(phone);
      if (!p) return { phone: '', known: false, left: CREDITS.firstSessionFreeMinutes };
      const known = Object.prototype.hasOwnProperty.call(st.grants, p);
      return { phone: p, known, left: known ? Number(st.freeByPhone[p] || 0) : CREDITS.firstSessionFreeMinutes };
    }

    /* ثبت ساعت خوش‌آمد برای یک شماره — فقط یک بار در عمر آن شماره */
    function creditGrantFreeHour(phone) {
      const p = creditNormalizePhone(phone);
      if (!p) return false;
      const st = creditState();
      if (Object.prototype.hasOwnProperty.call(st.grants, p)) {
        st.lastPhone = p;
        creditSave(st);
        return false;
      }
      st.grants[p] = new Date().toISOString();
      st.freeByPhone[p] = CREDITS.firstSessionFreeMinutes;
      st.lastPhone = p;
      creditLog(st, 'welcome-hour', CREDITS.firstSessionFreeMinutes,
        `سهمیهٔ محلی اولیه برای شمارهٔ ${creditMaskPhone(p)} ثبت شد`);
      creditSave(st);
      return true;
    }

    /* محاسبهٔ خالص: چند دقیقه از دورهٔ بدون کسر اعتبارِ این شماره، چند دقیقه پرداختی، چند اعتبار */
    function computeCharge(minutesElapsed, freeLeft, phone) {
      const mins = Math.max(0, Math.floor(minutesElapsed));
      const freeUsed = Math.min(mins, Math.max(0, Number(freeLeft) || 0));
      const chargeable = mins - freeUsed;
      return { minutes: mins, freeUsed, chargeable, freeLeftAfter: Math.max(0, (Number(freeLeft) || 0) - freeUsed),
               cost: chargeable * CREDITS.ratePerMinute, phone: creditNormalizePhone(phone) };
    }

    /* ساعت جلسه — در آزمون‌ها می‌توان با window.__creditNowOverride جابه‌جا کرد */
    function creditNow() { return typeof window.__creditNowOverride === 'number' ? window.__creditNowOverride : Date.now(); }
    let creditSession = null;     // { code, phone, startedAt, timer }

    function creditLastPhone() {
      let p = '';
      try { p = localStorage.getItem('poshtiban_last_phone') || ''; } catch (e) {}
      if (!p) p = (document.getElementById('remotePhoneInput') || {}).value || '';
      return creditNormalizePhone(p);
    }

    function startChargeSession(ticketCode, phone, sessionCap) {
      creditSweepExpired();                     // تصمیم ۱: اعتبار منقضی پیش از جلسه سوخته می‌شود
      const p = creditNormalizePhone(phone) || creditLastPhone();
      // اگر شماره هنوز ساعت خوش‌آمد نگرفته، همین‌جا برایش ثبت می‌شود (بار اول)
      if (p) creditGrantFreeHour(p);
      const free = creditFreeRemaining(p);
      const cap = Number(sessionCap) || Number(CREDITS.sessionCapDefault) || 0;
      creditSession = {
        code: ticketCode || 'بدون کد',
        phone: p,
        freeLeft: free.left,
        cap: cap,
        startedAt: creditNow(),
        pausedTotalMs: 0,
        pauseStart: null,
        dropTotalMs: 0,          // accumulated local pause time excluded from the simulator counter
        dropStart: null,
        warnedLow: false,        // تصمیم ۴: تا یک بار اعلان کم‌موجودی
        timer: null
      };
      const bar = document.getElementById('creditSessionBar');
      if (bar) bar.classList.remove('hidden');
      if (creditSession.timer) clearInterval(creditSession.timer);
      creditSession.timer = setInterval(tickChargeSession, 1000);
      tickChargeSession();
      const graceMinutes = Math.round((CREDITS.setupGraceSeconds || 0) / 60);
      showToast('شمارندهٔ محلی آغاز شد؛ اتصال واقعی یا پرداخت انجام نمی‌شود.');
      return creditSession;
    }
    /* زمان قابل محاسبه = کل زمان − مهلت راه‌اندازی − توقف‌های موقت */
    function creditBillableMs(sess) {
      const now = creditNow();
      const graceMs = (CREDITS.setupGraceSeconds || 0) * 1000;
      const pausedNow = sess.pauseStart ? (now - sess.pauseStart) : 0;
      const dropNow = sess.dropStart ? (now - sess.dropStart) : 0;      // تصمیم ۵
      return Math.max(0, (now - sess.startedAt) - graceMs - sess.pausedTotalMs - pausedNow
                          - (sess.dropTotalMs || 0) - dropNow);
    }
    function creditPhase(sess) {
      if (sess.dropStart) return 'drop';                               // تصمیم ۵: وقفهٔ محلی
      if (sess.pauseStart) return 'paused';
      if ((creditNow() - sess.startedAt) < (CREDITS.setupGraceSeconds || 0) * 1000) return 'grace';
      return 'billing';
    }

    function tickChargeSession() {
      if (!creditSession) return;
      const st = creditState();
      const phase = creditPhase(creditSession);
      const charge = computeCharge(creditBillableMs(creditSession) / 60000, creditSession.freeLeft, creditSession.phone);

      const dropMs = (creditSession.dropTotalMs || 0)
        + (creditSession.dropStart ? (creditNow() - creditSession.dropStart) : 0);   // تصمیم ۵
      const totalMinutes = Math.floor((creditNow() - creditSession.startedAt) / 60000);
      const clock = document.getElementById('creditSessionClock');
      if (clock) clock.textContent = `${String(Math.floor(totalMinutes / 60)).padStart(2, '۰')}:${String(totalMinutes % 60).padStart(2, '۰')}`.replace(/[0-9]/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);

      const phaseEl = document.getElementById('creditSessionPhase');
      if (phaseEl) {
        phaseEl.textContent = phase === 'grace' ? 'شمارندهٔ محلی آماده است'
          : phase === 'paused' ? 'شمارنده متوقف است'
          : phase === 'drop' ? 'وقفهٔ محلی ثبت شده است'
          : 'محاسبهٔ محلی در حال اجراست';
      }
      const pauseBtn = document.getElementById('creditSessionPauseBtn');
      if (pauseBtn) pauseBtn.textContent = phase === 'paused' ? 'ادامهٔ جلسه' : 'توقف موقت';
      const dropBtn = document.getElementById('creditSessionDropBtn');
      if (dropBtn) {
        dropBtn.textContent = phase === 'drop' ? 'اتصال برگشت' : 'وقفهٔ محلی';
        dropBtn.setAttribute('aria-pressed', phase === 'drop' ? 'true' : 'false');
      }

      const freeEl = document.getElementById('creditSessionFree');
      if (freeEl) freeEl.textContent = `اعتبار محلی: ${creditFa(charge.freeLeftAfter)} دقیقه`;
      const burnEl = document.getElementById('creditSessionBurn');
      if (burnEl) burnEl.textContent = `${creditFa(charge.cost)} / سقف ${creditFa(creditSession.cap)} واحد محلی`;

      // تصمیم ۴: اعلان کم‌موجودی — «N دقیقه تا اتمام اعتبار» + تغییر اعتبار
      const remainingMinutes = Math.max(0, charge.freeLeftAfter) + Math.max(0, st.balance - charge.cost);
      const low = (CREDITS.lowBalanceMinutes || 0) > 0 && remainingMinutes <= CREDITS.lowBalanceMinutes;
      const alertEl = document.getElementById('creditSessionAlert');
      const alertTextEl = document.getElementById('creditSessionAlertText');
      if (alertTextEl) alertTextEl.textContent = 'اعتبار محلی رو به پایان است';
      if (alertEl) { alertEl.classList.toggle('hidden', !low); alertEl.classList.toggle('flex', low); }
      if (low && !creditSession.warnedLow) {
        creditSession.warnedLow = true;
        showToast('اعتبار محلی رو به پایان است؛ هزینه و شرایط استفاده اعلام نشده است.');
      }
      if (!low) creditSession.warnedLow = false;

      // سقف مصرف این جلسه (تصمیم نسخهٔ ۱: فقط سقف، اعتبار صفر، یا پایان دستی)
      if (creditSession.cap > 0 && charge.cost >= creditSession.cap) {
        stopChargeSession('cap');
        showToast('سقف شمارندهٔ محلی تکمیل شد.');
        return;
      }
      if (charge.cost > st.balance) {
        stopChargeSession('out-of-credit');
        showToast('اعتبار محلی کافی نیست؛ شمارنده متوقف شد.');
      }
    }
    function stopChargeSession(reason) {
      if (!creditSession) return null;
      const st = creditState();
      const totalMs = creditNow() - creditSession.startedAt;
      const charge = computeCharge(creditBillableMs(creditSession) / 60000, creditSession.freeLeft, creditSession.phone);
      const affordable = Math.min(charge.cost, st.balance);
      const charged = (reason === 'cap') ? Math.min(charge.cost, creditSession.cap) : affordable;
      if (charge.phone) {
        st.freeByPhone[charge.phone] = charge.freeLeftAfter;   // ماندهٔ همین شماره به‌روز می‌شود
        st.lastPhone = charge.phone;
      }
      const deducted = Math.max(0, Math.min(charged, st.balance));
      st.balance = st.balance - deducted;
      st.spentTotal += deducted;
      creditConsumeLots(st, deducted);          // تصمیم ۱: مصرف FIFO برای درست‌ماندن تاریخ انقضا
      const summary = {
        code: creditSession.code,
        phone: charge.phone,
        phoneMasked: creditMaskPhone(charge.phone),
        minutes: charge.minutes,                       // دقیقهٔ محاسبه‌شده (پس از راه‌اندازی و توقف‌ها)
        totalMinutes: Math.floor(totalMs / 60000),     // کل زمان جلسه
        graceMinutes: Math.round((CREDITS.setupGraceSeconds || 0) / 60),
        pausedMinutes: Math.floor(creditSession.pausedTotalMs / 60000),
        dropMinutes: Math.floor(((creditSession.dropTotalMs || 0)
          + (creditSession.dropStart ? (creditNow() - creditSession.dropStart) : 0)) / 60000),
        freeMinutes: charge.freeUsed,
        chargedMinutes: charge.chargeable,
        cost: deducted,
        wanted: charge.cost,
        cap: creditSession.cap,
        balanceAfter: st.balance,
        freeMinutesLeft: charge.freeLeftAfter,
        reason: reason || 'user',
        endedAt: new Date().toISOString()
      };
      st.sessions.unshift(summary);
      st.sessions = st.sessions.slice(0, 20);
      creditLog(st, 'session', -summary.cost,
        `جلسهٔ ${creditSession.code} (${summary.phoneMasked}): ${creditFa(summary.minutes)} دقیقه محاسبه — ${creditFa(charge.freeUsed)} دقیقه از سهمیهٔ محلی${summary.cap ? ` · سقف ${creditFa(summary.cap)}` : ''}${summary.dropMinutes ? ` · قطعی ${creditFa(summary.dropMinutes)} دقیقه (بدون محاسبه)` : ''}`);
      if (creditSession.timer) clearInterval(creditSession.timer);
      creditSession = null;
      creditSave(st);
      const bar = document.getElementById('creditSessionBar');
      if (bar) bar.classList.add('hidden');
      // The local session record is also stored in the browser ticket for the tracking UI.
      try {
        const tickets = JSON.parse(localStorage.getItem('poshtiban_tickets') || '{}');
        const t = tickets[summary.code];
        if (t) {
          t.credits = { minutes: summary.minutes, totalMinutes: summary.totalMinutes, freeMinutes: summary.freeMinutes,
                        cost: summary.cost, cap: summary.cap, phone: summary.phone, freeMinutesLeft: summary.freeMinutesLeft };
          t.creditsText = `${summary.phoneMasked} · شمارندهٔ محلی: ${creditFa(summary.totalMinutes)} دقیقه · ${creditFa(summary.cost)} واحد محلی`;
          localStorage.setItem('poshtiban_tickets', JSON.stringify(tickets));
        }
      } catch (e) {}
      return summary;
    }

    /* Local simulator controls: pause/resume; paused time is excluded from its counter. */
    function pauseChargeSession() {
      if (!creditSession) return null;
      if (creditSession.pauseStart) {                      // ادامه
        creditSession.pausedTotalMs += creditNow() - creditSession.pauseStart;
        creditSession.pauseStart = null;
        showToast('شمارندهٔ محلی ادامه یافت.');
      } else {                                             // توقف موقت
        creditSession.pauseStart = creditNow();
        showToast('شمارندهٔ محلی متوقف شد.');
      }
      tickChargeSession();
      return creditSession;
    }

    /* Local pause simulation: time in this state is excluded from the local counter; no remote connection or staff response is implied. */
    function toggleWorkshopDrop() {
      if (!creditSession) return null;
      if (creditSession.dropStart) {
        creditSession.dropTotalMs = (creditSession.dropTotalMs || 0) + (creditNow() - creditSession.dropStart);
        creditSession.dropStart = null;
        showToast('وقفهٔ محلی پایان یافت؛ شمارنده ادامه دارد.');
      } else {
        if (creditSession.pauseStart) pauseChargeSession();          // توقف موقت و قطعی هم‌زمان معنا ندارد
        creditSession.dropStart = creditNow();
        showToast('وقفهٔ محلی ثبت شد؛ اتصال راه دور برقرار نیست.');
      }
      tickChargeSession();
      return creditSession;
    }

    /* تصمیم ۲: پنجرهٔ ۴۸ ساعتهٔ اعتراض به مصرف جلسه */
    function creditDisputeState(code) {
      const st = creditState();
      const c = String(code || '').trim().toUpperCase();
      const session = (st.sessions || []).find(x => String(x.code).toUpperCase() === c) || null;
      const dispute = (st.disputes || []).find(d => String(d.code).toUpperCase() === c) || null;
      const endedAt = session && session.endedAt ? new Date(session.endedAt).getTime() : null;
      const now = creditNow();
      const withinWindow = !!(endedAt && !dispute && now <= endedAt + (CREDITS.disputeWindowHours || 48) * 3600000);
      return { code: c, session, dispute, endedAt, withinWindow, windowHours: CREDITS.disputeWindowHours || 48 };
    }
    function toggleDisputeForm() {
      const form = document.getElementById('trackDisputeForm');
      if (!form) return;
      form.classList.toggle('hidden');
      if (!form.classList.contains('hidden')) {
        const ta = document.getElementById('trackDisputeReason');
        if (ta) ta.focus();
      }
    }
    function submitCreditDispute() {
      const ta = document.getElementById('trackDisputeReason');
      const reason = (ta && ta.value || '').trim();
      const code = ((document.getElementById('trackingSearchInput') || {}).value || '').trim().toUpperCase();
      if (reason.length < 3) { showToast('لطفاً در یک جمله بنویسید چه چیزی حل نشد.'); return null; }
      const st = creditState();
      const d = creditDisputeState(code);
      if (!d.session) { showToast('برای این کد جلسهٔ محاسبه‌شده‌ای ثبت نشده است.'); return null; }
      if (d.dispute) { showToast('اعتراض این جلسه قبلاً ثبت شده است.'); return d.dispute; }
      if (!d.withinWindow) { showToast('شرایط زمانی ثبت اعتراض اعلام نشده است.'); return null; }
      const rec = { code: d.code, at: new Date().toISOString(), reason, status: 'open',
                    phoneMasked: d.session.phoneMasked, cost: d.session.cost };
      st.disputes.unshift(rec);
      st.disputes = st.disputes.slice(0, 20);
      creditLog(st, 'dispute', 0, `یادداشت محلی برای جلسهٔ ${d.code}؛ شرایط بررسی اعلام نشده است.`);
      creditSave(st);
      if (ta) ta.value = '';
      renderTrackDispute(d.code);
      showToast('یادداشت محلی ذخیره شد؛ بررسی یا تغییر اعتبار بیرونی انجام نمی‌شود.');
      return rec;
    }
    function renderTrackDispute(code) {
      const row = document.getElementById('trackDisputeRow');
      const btn = document.getElementById('trackDisputeBtn');
      const form = document.getElementById('trackDisputeForm');
      const statusEl = document.getElementById('trackDisputeStatus');
      if (!row) return;
      const d = creditDisputeState(code);
      if (!d.session) { row.classList.add('hidden'); row.classList.remove('flex'); return; }
      row.classList.remove('hidden');
      row.classList.add('flex');
      if (form) { form.classList.add('hidden'); }
      if (d.dispute) {
        if (statusEl) statusEl.textContent = 'یادداشت محلی ذخیره شده است؛ بررسی بیرونی متصل نیست.';
        if (btn) { btn.classList.add('hidden'); btn.classList.remove('inline-block'); }
        return;
      }
      if (d.withinWindow) {
        if (statusEl) statusEl.textContent = 'شرایط و روش بررسی اعتراض اعلام نشده است.';
        if (btn) { btn.classList.remove('hidden'); btn.classList.add('inline-block'); btn.textContent = 'ثبت یادداشت محلی'; }
        return;
      }
      if (statusEl) statusEl.textContent = 'شرایط زمانی ثبت اعتراض اعلام نشده است.';
      if (btn) { btn.classList.add('hidden'); btn.classList.remove('inline-block'); }
    }
    function sessionCapChip(cap) { return creditFa(cap); }
    function topUpCredits(packId) {
      const pack = CREDITS.packs.find(p => p.id === packId);
      if (!pack) return null;
      const st = creditState();
      st.balance += pack.credits;
      if (!Array.isArray(st.lots)) st.lots = [];
      st.lots.push({ at: new Date().toISOString(), credits: pack.credits, left: pack.credits, pack: pack.title });
      creditLog(st, CREDITS.demoMode ? 'demo-topup' : 'topup', pack.credits,
        `تغییر محلی اعتبار · ${pack.title}`);
      creditSave(st);
      showToast(`مقدار محلی اعتبار به‌روز شد: ${pack.title}`);
      return st.balance;
    }

    function resetCreditDemo() {
      const st = creditState();
      st.balance = 0; st.freeByPhone = {}; st.grants = {}; st.lastPhone = '';
      st.history = []; st.spentTotal = 0; st.sessions = []; st.lots = []; st.disputes = [];
      try { localStorage.removeItem('poshtiban_last_phone'); } catch (e) {}
      creditSave(st);
      showToast('کیف پول نمایشی بازنشانی شد.');
    }

    /* چیپ اعتبار داخل مودال ریموت — با هر کاراکتری که در فیلد شماره تایپ می‌شود به‌روز می‌شود */
    function updateRemoteCreditChip() {
      const st = creditState();
      const balanceEl = document.getElementById('remoteCreditBalance');
      if (balanceEl) balanceEl.textContent = creditFa(st.balance);
      const noteEl = document.getElementById('remoteCreditNote');
      if (!noteEl) return;
      const typed = creditNormalizePhone((document.getElementById('remotePhoneInput') || {}).value || '');
      if (typed.length !== 11) {
        noteEl.textContent = 'هزینه و شرایط استفاده اعلام نشده است';
        return;
      }
      const free = creditFreeRemaining(typed);
      noteEl.textContent = !free.known
        ? 'اعتبار محلی برای این شماره ثبت نشده است؛ هزینه و شرایط اعلام نشده.'
        : free.left > 0
          ? `اعتبار محلی: ${creditFa(free.left)} دقیقه؛ شرایط استفاده اعلام نشده.`
          : 'اعتبار محلی این شماره باقی نمانده است.';
    }

    function renderCreditUI() {
      const st = creditState();
      const bal = document.getElementById('walletBalance');
      if (bal) bal.textContent = creditFa(st.balance);

      // تصمیم ۱: تاریخ انقضای اعتبار + تصمیم ۳: اعتبار ماهانهٔ اطلاعات خدمات دوره‌ای
      const expEl = document.getElementById('walletExpiryNote');
      if (expEl) {
        const info = creditExpiryInfo();
        expEl.textContent = info.hasLot
          ? 'مدت اعتبار و شرایط استفاده اعلام نشده است.'
          : 'مدت اعتبار و شرایط استفاده اعلام نشده است.';
      }
      const careEl = document.getElementById('walletCareNote');
      if (careEl) {
        careEl.textContent = 'میزان اعتبار و شرایط خدمات دوره‌ای اعلام نشده است.';
      }

      const freeList = Object.keys(st.grants).sort((a, b) => (st.freeByPhone[b] || 0) - (st.freeByPhone[a] || 0));
      const lastFree = creditFreeRemaining(st.lastPhone || '');
      const free = document.getElementById('walletFreeMinutes');
      if (free) free.textContent = lastFree.phone && lastFree.known
        ? `${creditFa(lastFree.left)} دقیقهٔ محلی`
        : 'اعلام نشده';
      const listEl = document.getElementById('walletFreeList');
      if (listEl) {
        listEl.innerHTML = freeList.length
          ? freeList.map(p => `<div class="flex items-center justify-between gap-2 py-1 border-b border-black/[0.04] dark:border-white/[0.04]">
              <span class="text-brand-gray font-mono" dir="ltr">${creditMaskPhone(p)}</span>
              <b class="${(st.freeByPhone[p] || 0) > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-brand-gray'} whitespace-nowrap">
                ${(st.freeByPhone[p] || 0) > 0 ? `${creditFa(st.freeByPhone[p])} دقیقهٔ محلی` : 'مقدار محلی باقی نمانده است'}
              </b>
            </div>`).join('')
          : '<span class="text-brand-gray">اعتبار فقط در همین مرورگر ذخیره می‌شود؛ هزینه و شرایط استفاده اعلام نشده است.</span>';
      }

      updateRemoteCreditChip();

      const packsEl = document.getElementById('walletPacks');
      if (packsEl && !packsEl.children.length) {
        packsEl.innerHTML = CREDITS.packs.map(p => `
          <button type="button" data-onclick="topUpCredits('${p.id}')" class="text-right p-3 rounded-2xl border border-black/[0.08] dark:border-white/[0.08] hover:border-brand-blue transition">
            <b class="block text-sm font-black text-brand-blue">${creditFa(p.credits)}</b>
            <span class="block text-[10px] text-brand-gray">${p.hint} — ${p.span}</span>
            <span class="block text-[10px] font-bold text-brand-dark dark:text-white mt-1">${p.title}</span>
            <span class="block text-[10px] text-brand-gray">قیمت یا پرداختی از این صفحه انجام نمی‌شود</span>
          </button>`).join('');
      }
      const noteEl = document.getElementById('walletDemoNote');
      if (noteEl) noteEl.textContent = CREDITS.demoMode
        ? 'مقادیر این بخش فقط در همین مرورگر ذخیره می‌شوند؛ درگاه پرداخت یا خدمت پشتیبانی متصل نیست.'
        : 'درگاه پرداخت به این صفحه متصل نیست.';
      const histEl = document.getElementById('walletHistory');
      if (histEl) {
        histEl.innerHTML = st.history.length
          ? st.history.map(h => `<div class="flex items-center justify-between gap-2 py-1 border-b border-black/[0.04] dark:border-white/[0.04]">
              <span class="text-brand-gray truncate">${h.note || h.kind}</span>
              <b class="${h.amount < 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'} whitespace-nowrap">${h.amount > 0 ? '+' : ''}${creditFa(h.amount)}</b>
            </div>`).join('')
          : '<span class="text-brand-gray">هنوز گردشی ثبت نشده است.</span>';
      }
      renderSessionCapChoices();
      const sumEl = document.getElementById('remoteSuccessCredit');
      if (sumEl) {
        if (creditSession) {
          sumEl.textContent = `شمارندهٔ محلی فعال است — ${creditFa(creditSession.freeLeft)} دقیقه اعتبار محلی`;
        } else {
          const last = creditFreeRemaining(creditLastPhone());
          sumEl.textContent = !last.phone
            ? 'هزینه و شرایط استفاده اعلام نشده است'
            : last.known && last.left > 0
              ? `اعتبار محلی برای ${creditMaskPhone(last.phone)}: ${creditFa(last.left)} دقیقه`
              : `اعتبار محلی برای ${creditMaskPhone(last.phone)}: ${creditFa(last.left)} دقیقه`;
        }
      }
    }

    /* انتخاب سقف مصرف جلسه — پیش از شروع، با تأیید کاربر (قاعدهٔ قفل‌شدهٔ نسخهٔ ۱) */
    let chosenSessionCap = null;
    function renderSessionCapChoices() {
      const wrap = document.getElementById('sessionCapChoices');
      if (!wrap) return;
      if (chosenSessionCap === null) chosenSessionCap = CREDITS.sessionCapDefault;
      wrap.innerHTML = CREDITS.sessionCaps.map(c => `
        <button type="button" data-onclick="chooseSessionCap(${c})" aria-pressed="${c === chosenSessionCap}"
                class="px-2.5 py-1 rounded-full text-[10px] font-bold border transition ${c === chosenSessionCap
                  ? 'bg-brand-blue text-white border-brand-blue'
                  : 'bg-white/60 dark:bg-white/5 text-brand-dark dark:text-white border-black/[0.08] dark:border-white/[0.08] hover:border-brand-blue'}">
          ${creditFa(c)} اعتبار
        </button>`).join('');
    }
    function chooseSessionCap(cap) {
      chosenSessionCap = Number(cap) || CREDITS.sessionCapDefault;
      renderSessionCapChoices();
    }
    function startSessionFromSuccess() {
      const code = (document.getElementById('remoteSuccessCode') || {}).textContent || '';
      const phone = (document.getElementById('remotePhoneInput') || {}).value || '';
      startChargeSession(code.trim(), phone, chosenSessionCap || CREDITS.sessionCapDefault);
      closeRemoteModal();
    }

    function openWalletModal() {
      playHapticSound('click');
      const modal = document.getElementById('walletModal');
      if (!modal) return;
      renderCreditUI();
      modal.classList.remove('hidden');
      modal.classList.add('grid');
      layerOpen(modal, document.activeElement);
      lockBodyScroll();
    }
    function closeWalletModal() {
      const modal = document.getElementById('walletModal');
      if (modal) { modal.classList.add('hidden'); modal.classList.remove('grid'); layerClose(modal); }
      unlockBodyScroll();
    }

    function sendQuickAiQuery(query) {
      const input = document.getElementById("aiChatDrawerInput");
      if (input) {
        input.value = query;
        handleAiChatSubmit(new Event('submit'));
      }
    }

    let aiDrawerNextOpts = null;
    async function handleAiChatSubmit(e) {
      if (e) e.preventDefault();
      const input = document.getElementById("aiChatDrawerInput");
      const userMsg = input ? input.value.trim() : "";
      if (!userMsg) return;
      const guideOpts = aiDrawerNextOpts || { lang: aiLangChoice };   // the bottleneck button passes the simulator's choices
      aiDrawerNextOpts = null;

      playHapticSound('click');
      input.value = "";

      const historyContainer = document.getElementById("aiChatHistoryContainer");
      if (!historyContainer) return;

      // Render User bubble
      const userBubble = document.createElement("div");
      userBubble.className = "p-3 rounded-2xl bg-brand-blue text-white text-xs leading-relaxed max-w-[85%] self-end mr-auto shadow-sm";
      userBubble.textContent = userMsg;
      historyContainer.appendChild(userBubble);
      historyContainer.scrollTop = historyContainer.scrollHeight;


      // Loading bubble
      const loadingBubble = document.createElement("div");
      loadingBubble.className = "p-3 rounded-2xl bg-brand-lightGray dark:bg-[#1a1a1c] text-brand-gray text-xs flex items-center gap-2 border border-black/[0.04] dark:border-white/[0.04]";
      loadingBubble.innerHTML = `
        <span class="pp-think text-purple-500" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="ai-gradient-text font-bold" aria-hidden="true" data-think-text>در حال بررسی…</span>
        <span class="sr-only">در حال بررسی…</span>
      `;
      const THINK_STEPS = ["در حال بررسی…", "در حال مقایسهٔ قطعه‌ها…", "در حال آماده‌کردن جواب…"];
      let thinkStep = 0;
      const thinkText = loadingBubble.querySelector("[data-think-text]");
      const thinkTimer = setInterval(() => {
        thinkStep = Math.min(thinkStep + 1, THINK_STEPS.length - 1);
        thinkText.textContent = THINK_STEPS[thinkStep];
      }, 700);
      historyContainer.appendChild(loadingBubble);
      historyContainer.scrollTop = historyContainer.scrollHeight;

      // the visitor's questions and earlier live answers only; the guide's own replies are never sent
      const liveLang = guideOpts.lang && guideOpts.lang !== 'auto' ? guideOpts.lang : aiReplyLang(aiDrawerCase, userMsg);
      const payload = PoshtibanGuide.buildPrompt(aiDrawerCase, userMsg, liveLang, 'chat');
      const thinkStart = performance.now();

      try {
        if (aiIsGuidePick(aiDrawerCase, userMsg)) throw new Error("GUIDE_PICK");
        const replyText = aiCheckedAnswer(await callAiApi(payload), liveLang);
        clearInterval(thinkTimer);
        loadingBubble.remove();
        playHapticSound('success');

        PoshtibanGuide.noteLive(aiDrawerCase, userMsg, replyText);

        const aiBubble = document.createElement("div");
        aiBubble.className = "p-3.5 rounded-2xl bg-brand-lightGray dark:bg-[#1a1a1c] border border-black/[0.06] dark:border-white/[0.06] text-brand-dark dark:text-white leading-relaxed";
        aiBubble.setAttribute('dir', liveLang === 'en' ? 'ltr' : 'rtl');
        aiBubble.innerHTML = `
          <div class="flex items-center justify-between mb-1.5">
            <div class="flex items-center gap-1.5 text-purple-600 dark:text-purple-400 font-bold text-[11px]">
              <span class="w-2 h-2 rounded-full bg-purple-500 animate-pulse"></span>
              <span>${aiSourceLive()}</span>
            </div>
          </div>
          ${formatMarkdownToHtml(replyText)}
          <div class="mt-3 pt-2 border-t border-black/[0.04] dark:border-white/[0.04] flex justify-between items-center">
            <button data-onclick="openBookingModal(); toggleAiDrawer(false);" class="text-[10px] text-brand-blue font-bold hover:underline">
              رزرو نوبت حضوری ←
            </button>
          </div>
        `;
        historyContainer.appendChild(aiBubble);
        historyContainer.scrollTop = historyContainer.scrollHeight;
      } catch (err) {
        await localThinkPause(thinkStart);
        clearInterval(thinkTimer);
        loadingBubble.remove();
        playHapticSound('success');

        const guide = PoshtibanGuide.respond(aiDrawerCase, userMsg, guideOpts);
        const fallbackReply = guide.markdown, en = guide.lang === 'en';
        noteAiFailure(err);

        const aiBubble = document.createElement("div");
        aiBubble.className = "p-3.5 rounded-2xl bg-brand-lightGray dark:bg-[#1a1a1c] border border-black/[0.06] dark:border-white/[0.06] text-brand-dark dark:text-white leading-relaxed";
        aiBubble.setAttribute('dir', en ? 'ltr' : 'rtl');
        aiBubble.dataset.aiSteps = aiStepsText(guide, aiDrawerCase);
        aiBubble.innerHTML = `
          <div class="flex items-center gap-1.5 text-brand-blue font-bold mb-1.5 text-[11px]">
            <span>${AI_SOURCE_LOCAL[guide.lang]}</span>
          </div>
          ${formatMarkdownToHtml(fallbackReply)}
          <div class="mt-3 pt-2 border-t border-black/[0.04] dark:border-white/[0.04] flex flex-wrap gap-2 justify-between items-center">
            <button data-onclick="openBookingModal(); toggleAiDrawer(false);" class="text-[10px] text-brand-blue font-bold hover:underline">
              ${en ? 'Book an in-person visit →' : 'رزرو نوبت حضوری ←'}
            </button>
            ${aiActionsHtml(guide, aiDrawerCase, 'drawer')}
          </div>
        `;
        historyContainer.appendChild(aiBubble);
        historyContainer.scrollTop = historyContainer.scrollHeight;
      }
    }

    /**
     * Smart Bottleneck Consultation with dynamic context-aware prompt generation
     */
    function askAiAboutBottleneck() {
      playHapticSound('click');
      const cpuLabel = document.getElementById("simCpu-label")?.textContent.trim() || "";
      const ramLabel = document.getElementById("simRam-label")?.textContent.trim() || "";
      const storageLabel = document.getElementById("simStorage-label")?.textContent.trim() || "";

      const context = { cpu: cpuLabel, ram: ramLabel, storage: storageLabel };
      const en = aiLangChoice === 'en' || (aiLangChoice === 'auto' && aiDrawerCase.lang === 'en');
      const question = en
        ? `For a PC with ${cpuLabel}, ${ramLabel} and ${storageLabel}, which upgrade would help the most?`
        : `برای سیستمی با ${cpuLabel}، ${ramLabel} و ${storageLabel}، ارتقای کدام قطعه اثر بیشتری دارد؟`;
      aiDrawerNextOpts = { lang: en ? 'en' : aiLangChoice, context };
      toggleAiDrawer(true);
      sendQuickAiQuery(question);
    }

    /**
     * Modern Frosted Glass Dropdown Handlers
     */
    /* ROUND-2: dropdown سفارشی مودال — همان رفتار «برآورد محدودیت‌های احتمالی قطعات»
       (toggle / select / close) ولی بدون فراخوانی شبیه‌ساز گلوگاه. */
    const MODAL_DROPDOWNS = ['remoteOsSelect', 'remoteCategorySelect', 'remoteToolSelect', 'remoteChannelSelect', 'aiProviderSelect'];

    function toggleModalDropdown(key) {
      playHapticSound('click');
      MODAL_DROPDOWNS.forEach(k => { if (k !== key) closeModalDropdown(k); });
      const menu = document.getElementById(key + '-menu');
      const trigger = document.getElementById(key + '-trigger');
      const arrow = document.getElementById(key + '-arrow');
      if (!menu) return;
      const willOpen = menu.classList.contains('hidden');
      menu.classList.toggle('hidden', !willOpen);
      if (arrow) arrow.classList.toggle('rotate-180', willOpen);
      if (trigger) trigger.setAttribute('aria-expanded', String(willOpen));
    }

    function closeModalDropdown(key) {
      const menu = document.getElementById(key + '-menu');
      const trigger = document.getElementById(key + '-trigger');
      const arrow = document.getElementById(key + '-arrow');
      if (menu) menu.classList.add('hidden');
      if (arrow) arrow.classList.remove('rotate-180');
      if (trigger) trigger.setAttribute('aria-expanded', 'false');
    }

    function selectModalDropdownOption(key, value, label, silent = false) {
      if (!silent) playHapticSound('click');
      const input = document.getElementById(key);
      const labelEl = document.getElementById(key + '-label');
      if (input) input.value = value;
      if (labelEl) labelEl.textContent = label;

      document.querySelectorAll('.' + key + '-opt').forEach(opt => {
        const active = opt.getAttribute('data-value') === value;
        opt.className = key + '-opt w-full text-right px-3 py-2 rounded-xl text-xs text-brand-dark dark:text-white transition flex items-center justify-between '
          + (active ? 'bg-brand-blue/10 text-brand-blue font-bold' : 'hover:bg-brand-blue/10 hover:text-brand-blue');
        opt.setAttribute('aria-selected', String(active));
        const check = opt.querySelector('.check-icon');
        if (check) check.classList.toggle('hidden', !active);
      });

      closeModalDropdown(key);
    }

    function toggleCustomDropdown(type) {
      playHapticSound('click');
      const allMenus = ['cpu', 'ram', 'storage'];
      allMenus.forEach(t => {
        if (t !== type) {
          closeCustomDropdown(t);
        }
      });

      const cap = capitalize(type);
      const menu = document.getElementById(`sim${cap}-menu`);
      const arrow = document.getElementById(`sim${cap}-arrow`);
      const trigger = document.getElementById(`sim${cap}-trigger`);
      if (!menu) return;

      const isHidden = menu.classList.contains("hidden");
      if (isHidden) {
        menu.classList.remove("hidden");
        if (arrow) arrow.classList.add("rotate-180");
        if (trigger) trigger.setAttribute("aria-expanded", "true");
      } else {
        closeCustomDropdown(type);
      }
    }

    function closeCustomDropdown(type) {
      const cap = capitalize(type);
      const menu = document.getElementById(`sim${cap}-menu`);
      const arrow = document.getElementById(`sim${cap}-arrow`);
      const trigger = document.getElementById(`sim${cap}-trigger`);
      if (menu) menu.classList.add("hidden");
      if (arrow) arrow.classList.remove("rotate-180");
      if (trigger) trigger.setAttribute("aria-expanded", "false");
    }

    function selectCustomDropdownOption(type, value, label) {
      playHapticSound('click');
      const cap = capitalize(type);
      const input = document.getElementById(`sim${cap}`);
      const labelEl = document.getElementById(`sim${cap}-label`);
      if (input) input.value = value;
      if (labelEl) labelEl.textContent = label;

      // Update active option styling and checkmarks
      const options = document.querySelectorAll(`.sim${cap}-opt`);
      options.forEach(opt => {
        const check = opt.querySelector(".check-icon");
        if (opt.getAttribute("data-value") === value) {
          opt.className = `sim${cap}-opt w-full text-right px-3 py-2 rounded-xl text-xs text-brand-dark dark:text-white bg-brand-blue/10 text-brand-blue font-bold transition flex items-center justify-between`;
          if (check) check.classList.remove("hidden");
        } else {
          opt.className = `sim${cap}-opt w-full text-right px-3 py-2 rounded-xl text-xs text-brand-dark dark:text-white hover:bg-brand-blue/10 hover:text-brand-blue transition flex items-center justify-between`;
          if (check) check.classList.add("hidden");
        }
      });

      closeCustomDropdown(type);
      runBottleneckSimulation();
    }

    function capitalize(s) {
      return s.charAt(0).toUpperCase() + s.slice(1);
    }

    function switchDiagMode(mode) {
      playHapticSound('click');
      const textCard = document.getElementById("aiTextDiagnosticCard");
      const visionCard = document.getElementById("aiVisionDiagnosticCard");
      const standardCard = document.getElementById("standardSymptomsCard");
      const reportCard = document.getElementById("diagReportCard");

      const btnText = document.getElementById("aiTabPromptBtn");
      const btnVision = document.getElementById("aiTabVisionBtn");
      const btnStandard = document.getElementById("aiTabStandardBtn");

      // M1: the look comes from .pp-seg [aria-selected]; here only the state is kept in step.
      const active = mode === 'ai-text' ? btnText : mode === 'ai-vision' ? btnVision : btnStandard;
      [btnText, btnVision, btnStandard].forEach(t => {
        if (!t) return;
        t.setAttribute('aria-selected', String(t === active));
        t.tabIndex = t === active ? 0 : -1;
      });

      if (textCard) textCard.classList.add("hidden");
      if (visionCard) visionCard.classList.add("hidden");
      if (standardCard) standardCard.classList.add("hidden");

      if (mode === 'ai-text') {
        if (textCard) textCard.classList.remove("hidden");
        if (reportCard) reportCard.classList.add("hidden");
      } else if (mode === 'ai-vision') {
        if (visionCard) visionCard.classList.remove("hidden");
        if (reportCard) reportCard.classList.add("hidden");
      } else {
        // Option 3: نشانه‌های متداول پیش‌فرض (Show bottom box report card)
        if (standardCard) standardCard.classList.remove("hidden");
        if (reportCard) reportCard.classList.remove("hidden");
        updateDiagnosticReport();
      }
    }

    /* R1 — theme: auto follows the device setting; the switch cycles auto → light → dark
       and the choice is remembered in this browser (localStorage 'poshtiban_theme') when the visitor allows it
       (QA-3: consent.js); otherwise it lasts until the page is closed. */
    let themeTransitionTimer = null;
    const THEME_NAMES = { auto: 'خودکار', light: 'روشن', dark: 'تیره' };
    const THEME_NEXT = { auto: 'light', light: 'dark', dark: 'auto' };
    const THEME_ICON = { auto: 'ic-auto', light: 'ic-sun', dark: 'ic-moon' };

    function getThemeMode() {
      // the theme boot reads the saved choice (only with consent); after that the choice lives in memory
      const mode = window.__poshtibanThemeMode;
      return (mode === 'light' || mode === 'dark' || mode === 'auto') ? mode : 'auto';
    }
    function deviceIsDark() { return !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches); }
    function isNightByThemeRule(mode = getThemeMode()) { return mode === 'dark' || (mode === 'auto' && deviceIsDark()); }

    function updateThemeUI() {
      const mode = getThemeMode();
      const label = 'حالت نمایش: ' + THEME_NAMES[mode];
      document.querySelectorAll('[data-theme-cycle]').forEach(btn => {
        btn.dataset.mode = mode;
        btn.setAttribute('aria-label', label);
        btn.title = label;
        const use = btn.querySelector('use');
        if (use) use.setAttribute('href', '#' + THEME_ICON[mode]);
        const text = btn.querySelector('[data-theme-label]');
        if (text) text.textContent = label;
      });
    }

    function applyThemePreference(animate = true) {
      const root = document.documentElement;
      const dark = isNightByThemeRule();
      const changed = root.classList.contains('dark') !== dark;
      window.__poshtibanThemeDark = dark;
      const commit = () => { root.classList.toggle('dark', dark); updateThemeUI(); };
      if (changed && animate && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
        root.classList.add('theme-transitioning');
        requestAnimationFrame(() => requestAnimationFrame(commit));
        if (themeTransitionTimer) clearTimeout(themeTransitionTimer);
        themeTransitionTimer = setTimeout(() => root.classList.remove('theme-transitioning'), 650);
      } else {
        commit();
      }
    }

    function initializeTheme() {
      window.__poshtibanThemeMode = getThemeMode();
      applyThemePreference(false);
      const mq = window.matchMedia && matchMedia('(prefers-color-scheme: dark)');
      if (mq && mq.addEventListener) mq.addEventListener('change', () => { if (getThemeMode() === 'auto') applyThemePreference(true); });
    }

    function setThemeMode(mode) {
      if (!['auto', 'light', 'dark'].includes(mode)) return;
      window.__poshtibanThemeMode = mode;
      consentStore('poshtiban_theme', mode);   // QA-3: saved only when the visitor allows preferences
      applyThemePreference(true);
      if (typeof playHapticSound === 'function') playHapticSound('click');
      if (typeof showToast === 'function') {
        const title = mode === 'auto' ? 'حالت خودکار روشن شد.' : (mode === 'dark' ? 'حالت تیره فعال شد.' : 'حالت روشن فعال شد.');
        showToast(title);
      }
    }
    function cycleThemeMode() { setThemeMode(THEME_NEXT[getThemeMode()]); }

    function toggleMobileMenu() {
      const drawer = document.getElementById("mobileDrawer");
      if (!drawer) return;
      if (!drawer.classList.contains("hidden")) return closeMobileMenu();
      playHapticSound('click');
      drawer.classList.remove("hidden");
      document.getElementById('mobileMenuBtn')?.setAttribute('aria-expanded', 'true');
      lockBodyScroll();
    }
    function closeMobileMenu() {
      const drawer = document.getElementById("mobileDrawer");
      if (!drawer || drawer.classList.contains("hidden")) return;
      drawer.classList.add("hidden");
      document.getElementById('mobileMenuBtn')?.setAttribute('aria-expanded', 'false');
      unlockBodyScroll();
    }

    /* Legacy local schedule/indicator logic; not a verified public schedule. */
    /* مقادیر قدیمیِ زمان‌بندی فقط برای رفتار نشانگرهای محلی حفظ شده‌اند؛
       ساعت پذیرش یا ارائهٔ خدمت در متن صفحه اعلام نمی‌شود. */
    const SHOP_HOURS = {
      weekdays: [0, 1, 2, 3, 4],            // legacy local calendar mask; not shown as a public schedule
      intake:  { from: 10, to: 17 },       // local calendar gating value
      support: { from: 10, to: 20.5 }      // retained legacy local value
    };

    /* PACKAGE-2 (a11y) applied — see tools/patch_package2.py */
    /* T-17 / A-22: number of technicians online, from GET /api/presence (see refreshPresence).
       null = unknown (server not reachable, or the page was opened as a file): the badge is grey. */
    let PRESENCE_ONLINE = null;
    function setPresenceOnline(n) {
      PRESENCE_ONLINE = (Number.isInteger(n) && n >= 0) ? n : null;
      return renderPresence();
    }
    function getPresenceState(n = PRESENCE_ONLINE) {
      return (Number.isInteger(n) && n >= 0) ? (n > 0 ? 'online' : 'offline') : 'unknown';
    }

    /* پیوندهای اختیاریِ حساب پیام‌رسان؛ فقط پس از پیکربندی نمایش داده می‌شوند و
       با انتخاب کاربر به برنامه/وبگاه مربوط می‌روند. فرم به‌تنهایی چیزی ارسال نمی‌کند.
       مثال: whatsapp: '98XXXXXXXXXX' , telegram: 'your_username' */
    const SITE_CONTACT = { whatsapp: '', telegram: '' };

    function getTehranNow() {
      const n = new Date();
      const utc = n.getTime() + n.getTimezoneOffset() * 60000;
      return new Date(utc + 3.5 * 3600000);
    }
    function getTehranIndex(d) { return (d.getDay() + 1) % 7; }   // 0=شنبه … 6=جمعه
    function faNum(n) { return Number(n).toLocaleString('fa-IR'); }


    function isIntakeOpenNow(d = getTehranNow()) {
      const h = d.getHours() + d.getMinutes() / 60;
      return SHOP_HOURS.weekdays.includes(getTehranIndex(d)) && h >= SHOP_HOURS.intake.from && h < SHOP_HOURS.intake.to;
    }

    /* یک تابع، همهٔ نقاط نمایش وضعیت را پر می‌کند (سه حالت: online / offline / unknown) */
    function renderPresence() {
      const state = getPresenceState();
      const n = state === 'unknown' ? null : PRESENCE_ONLINE;
      const online = state === 'online';
      window.__presence = { state, count: n };

      const shortText = { online: `${faNum(n)} آنلاین`, offline: '۰ آنلاین', unknown: 'وضعیت در دسترس نیست' }[state];
      const longText = {
        online: `${faNum(n)} کارشناس الان آنلاین است`,
        offline: 'الان کارشناسی آنلاین نیست؛ درخواستت در صف می‌ماند',
        unknown: 'وضعیت کارشناس‌ها فعلاً معلوم نیست'
      }[state];

      const badge = document.getElementById('liveWorkStatusBadge');
      if (badge) {
        document.getElementById('shopHoursStatusText').textContent = shortText;
        document.getElementById('shopHoursStatusCount').textContent = state === 'unknown' ? '—' : faNum(n);
        document.getElementById('shopHoursStatusDot').dataset.state = state;
        // the pill is compact on phones, so the full sentence lives on the control itself
        badge.setAttribute('title', longText);
        badge.setAttribute('aria-label', `${shortText} — ${longText}`);
        badge.dataset.state = state;
      }
      const drawerDot = document.getElementById('drawerPresenceDot');
      if (drawerDot) {
        drawerDot.dataset.state = state;
        document.getElementById('drawerPresenceLine').textContent = longText;
      }
      const tile = document.getElementById('stripPresenceIc');
      if (tile) {
        tile.dataset.state = state;
        document.getElementById('stripPresenceDot').dataset.state = state;
        document.getElementById('stripPresenceTitle').textContent = { online: `${faNum(n)} کارشناس آنلاین`, offline: 'الان کارشناسی آنلاین نیست', unknown: 'وضعیت کارشناس‌ها فعلاً معلوم نیست' }[state];
        document.getElementById('stripPresenceSub').textContent = { online: 'هر وقت کارشناس آنلاین باشد، درخواستت را برمی‌دارد', offline: 'درخواستت در صف می‌ماند', unknown: 'هر ساعت می‌توانی درخواست بدهی' }[state];
        if (typeof ppCountTo === 'function') ppCountTo(document.getElementById('stripPresenceCount'), state === 'unknown' ? null : n);
      }

      const footDot = document.getElementById('footerPresenceDot');
      if (footDot) {
        footDot.dataset.state = state;
        footDot.parentElement.dataset.state = state;
        document.getElementById('footerPresenceLine').textContent = longText;
      }

      const modalPresence = document.getElementById('remoteModalPresence');
      if (modalPresence) {
        modalPresence.textContent = {
          online: `${faNum(n)} کارشناس آنلاین است — درخواستت را ثبت کن`,
          offline: '۰ کارشناس آنلاین — درخواستت در صف می‌ماند',
          unknown: 'وضعیت کارشناس‌ها فعلاً معلوم نیست'
        }[state];
        modalPresence.className = 'mt-2 text-[11px] font-semibold ' + {
          online: 'text-emerald-600 dark:text-emerald-400', offline: 'text-rose-500 dark:text-rose-400', unknown: 'text-brand-gray'
        }[state];
      }

      return { count: n, online, state };
    }

    /* S5: the server API. apiBase comes from window.POSHTIBAN_CONFIG (set at build time) or defaults to this
       page's own origin over http(s) (run-preview.sh forwards /api to the backend). Opened as a file: no API and
       no network request at all. B: same-origin calls carry the customer's session cookie (run-preview.sh forwards
       /api/auth); a cross-origin apiBase sends none. */
    const API_BASE = (function () {
      const c = window.POSHTIBAN_CONFIG;
      if (c && typeof c.apiBase === 'string') return c.apiBase.replace(/\/$/, '');
      return /^https?:$/.test(location.protocol) ? '' : null;
    })();
    /* L: the portal's address, computed like API_BASE. portalBase from window.POSHTIBAN_CONFIG (set at build time), else
       the local portal when this page runs from 127.0.0.1 / localhost, else null: then no login item is shown at all
       (no dead links). */
    const PORTAL_BASE = (function () {
      const c = window.POSHTIBAN_CONFIG;
      if (c && typeof c.portalBase === 'string') {
        const v = c.portalBase.replace(/\/$/, '');   // only http(s) addresses; '' = same site, meaningless on file://
        return /^https?:\/\//.test(v) || (v === '' && /^https?:$/.test(location.protocol)) ? v : null;
      }
      return /^https?:$/.test(location.protocol) && /^(127\.0\.0\.1|localhost)$/.test(location.hostname) ? 'http://127.0.0.1:5173' : null;
    })();
    async function apiCall(path, body) {
      if (API_BASE === null) throw new Error('NO_API');
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      try {
        const res = await fetch(API_BASE + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal
        });
        let data = null;
        try { data = await res.json(); } catch (_) {}
        return { status: res.status, data };
      } finally { clearTimeout(timer); }
    }
    async function refreshPresence() {
      if (API_BASE === null) return setPresenceOnline(null);
      let n = null;
      try {
        const r = await apiCall('/api/presence');
        if (r.status === 200 && r.data) n = r.data.online;
      } catch (_) {}
      return setPresenceOnline(n);
    }
    function startPresencePolling() {
      refreshPresence();
      setInterval(() => { if (!document.hidden) refreshPresence(); }, 30000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshPresence(); });
    }

    /* Requests go to the server only; nothing is kept in the browser. On failure the form keeps what was typed. */
    const SUBMIT_ERRORS = {
      unreachable: 'الان نمی‌توانیم درخواستت را ثبت کنیم؛ چیزهایی که نوشتی سر جایش است. کمی بعد دوباره امتحان کن.',
      invalid: 'بعضی از اطلاعات درست نیست؛ یک بار دیگر بررسی کن.',
      busy: 'چند درخواست پشت‌سرهم فرستادی؛ چند دقیقه بعد دوباره امتحان کن.'
    };
    /* B: a customer signs in once with an SMS code; after that this browser sends requests without a code and the
       server files them under the signed-in number. customerSession is { phone, name } or null. */
    let customerSession = null;
    const faDigits = v => String(v).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
    const CUSTOMER_FIELDS = [['remotePhoneInput', 'remoteCustomerLine'], ['bookPhoneInput', 'bookCustomerLine']];
    function renderCustomerSession() {
      renderPortalLinks();
      CUSTOMER_FIELDS.forEach(([fieldId, lineId]) => {
        const field = document.getElementById(fieldId), line = document.getElementById(lineId);
        if (!field || !line) return;
        field.readOnly = !!customerSession;
        line.classList.toggle('hidden', !customerSession);
        if (!customerSession) return;
        field.value = faDigits(customerSession.phone);
        line.querySelector('span').textContent = `با شمارهٔ ${faDigits(customerSession.phone)} وارد شده‌ای ·`;
      });
      // W1-7: the name fills empty name fields (still editable); the server's temporary name is the number itself
      const fullName = customerSession && customerSession.name;
      if (fullName && fullName !== customerSession.phone)
        ['remoteNameInput', 'bookNameInput'].forEach(id => { const e = document.getElementById(id); if (e && !e.value.trim()) e.value = fullName; });
    }
    /* L: login items. A signed-in customer's header button shows their name (or «پنل من») and its menu holds «پنل من» and «خروج»
       instead of the login entries; in the phone menu «همکاری با ما» stays. The menu is a light disclosure (not a dialog):
       Esc, an outside click or choosing an item closes it; with a mouse it also opens on hover and closes shortly after the pointer leaves. */
    const PORTAL_LINKS = { loginCustomer: '/customer/signin', drawerLoginCustomer: '/customer/signin', loginTech: '/signin',
      drawerLoginTech: '/signin', loginJoin: '/signup', drawerJoin: '/signup', footJoin: '/signup', menuPanel: '/customer', drawerPanel: '/customer' };
    let loginHoverOpen = false, loginHoverTimer = 0;   // opened by hover (so a click keeps it open) / pending hover close
    function renderPortalLinks() {
      const on = PORTAL_BASE !== null, user = on && !!customerSession;
      const given = user ? String(customerSession.name || '').trim() : '';
      const name = given && given !== customerSession.phone ? given : '';   // the server's temporary name is the number itself
      const label = user ? name || 'پنل من' : 'ورود';
      const btn = document.getElementById('loginBtn');
      if (btn) { btn.setAttribute('aria-label', label); btn.querySelector('.pp-hdr-label').textContent = label; }
      const menuEl = document.getElementById('loginMenu');
      if (menuEl) menuEl.setAttribute('aria-label', label);
      const dn = document.getElementById('drawerName');
      if (dn) dn.textContent = name;
      const show = { loginWrap: on, loginBtn: on, loginCustomer: !user, loginTech: !user, loginJoin: !user, menuPanel: user, menuSignOut: user,
        drawerName: !!name, drawerLoginCustomer: !user, drawerLoginTech: !user, drawerPanel: user, drawerSignOut: user, drawerJoin: on, footJoin: on };
      for (const id in show) { const el = document.getElementById(id); if (el) el.hidden = !(on && show[id]); }
      // W2 5.6: portal links carry the shown language (?lang=fa|en); the portal validates it on its own (P2)
      const I = window.PoshtibanI18n, lang = I && typeof I.shown === 'function' && I.shown() === 'en' ? 'en' : 'fa';
      if (on) for (const id in PORTAL_LINKS) { const a = document.getElementById(id); if (a) a.href = PORTAL_BASE + PORTAL_LINKS[id] + '?lang=' + lang; }
      closeLoginMenu();
    }
    function closeLoginMenu(focusBack) {
      const btn = document.getElementById('loginBtn'), menu = document.getElementById('loginMenu');
      clearTimeout(loginHoverTimer);
      loginHoverOpen = false;
      if (!btn || !menu || menu.hidden) return;
      menu.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      if (focusBack === true) btn.focus();
    }
    function openLoginMenu() {
      document.getElementById('loginMenu').hidden = false;
      document.getElementById('loginBtn').setAttribute('aria-expanded', 'true');
    }
    function toggleLoginMenu() {
      const menu = document.getElementById('loginMenu');
      if (!menu.hidden) {
        if (loginHoverOpen) { loginHoverOpen = false; clearTimeout(loginHoverTimer); return; }   // the hover already opened it: the click keeps it
        return closeLoginMenu();
      }
      openLoginMenu();
    }
    function initLoginMenu() {
      renderPortalLinks();
      const wrap = document.getElementById('loginWrap');
      if (!wrap) return;
      document.addEventListener('click', e => { if (!wrap.contains(e.target)) closeLoginMenu(); });
      wrap.addEventListener('click', e => { const it = e.target.closest('#loginMenu a, #loginMenu button'); if (it) closeLoginMenu(it.tagName === 'BUTTON'); });   // «خروج» hides itself: focus goes back to the button
      const fine = matchMedia('(hover: hover) and (pointer: fine)');
      wrap.addEventListener('mouseenter', () => {
        clearTimeout(loginHoverTimer);
        if (!fine.matches || !document.getElementById('loginMenu').hidden) return;
        openLoginMenu();
        loginHoverOpen = true;
      });
      wrap.addEventListener('mouseleave', () => {
        clearTimeout(loginHoverTimer);
        if (loginHoverOpen) loginHoverTimer = setTimeout(() => closeLoginMenu(), 250);
      });
      wrap.addEventListener('focusout', e => { if (e.relatedTarget && !wrap.contains(e.relatedTarget)) closeLoginMenu(); });
      document.addEventListener('keydown', e => { if (e.key === 'Escape') closeLoginMenu(true); });
    }
    async function loadCustomerSession() {
      if (API_BASE === null) return;
      let user = null;
      try { const r = await apiCall('/api/auth/get-session'); if (r.status === 200 && r.data) user = r.data.user; } catch (_) {}
      customerSession = user && user.role === 'customer' ? { phone: user.phoneNumber, name: user.name || '' } : null;
      renderCustomerSession();
    }
    async function signOutCustomer() {
      let r = null;
      try { r = await apiCall('/api/auth/sign-out', {}); } catch (_) {}
      if (!r || r.status !== 200) return;   // still signed in on the server: keep showing it
      const was = customerSession;
      customerSession = null;
      renderCustomerSession();
      // F-a: the next person on a shared computer must not see the number and name the session filled in;
      // anything the visitor typed themselves (a different name) stays
      if (was) {
        const clear = (id, same) => { const e = document.getElementById(id); if (e && same(e.value.trim())) e.value = ''; };
        CUSTOMER_FIELDS.forEach(([id]) => clear(id, v => normalizeFaDigits(v) === was.phone));
        ['remoteNameInput', 'bookNameInput'].forEach(id => clear(id, v => !!was.name && v === was.name));
      }
    }

    /* The code popup: sends the code to the form's number; resolves true once the code signs the customer in,
       false when closed. Everything typed stays in the form underneath. */
    const PHONE_CODE_COPY = {
      wrong: 'کد درست نیست یا وقتش تمام شده؛ دوباره امتحان کن.',
      tooMany: 'تعداد درخواست کد زیاد شد؛ کمی بعد دوباره امتحان کن.'
    };
    let phoneCodeState = null;   // { phone, field, done, timer } while the popup is open
    function requirePhoneCode(phone) {
      return new Promise(done => {
        const field = CUSTOMER_FIELDS.map(([id]) => document.getElementById(id)).find(e => e && e.offsetParent !== null);
        phoneCodeState = { phone, field, done, timer: null };
        document.getElementById('phoneCodeText').textContent =
          `کد ۶ رقمی را که به ${faDigits(phone)} پیامک شد بنویس تا درخواستت برای کارشناس‌ها فرستاده شود.`;
        const input = document.getElementById('phoneCodeInput');
        input.value = '';
        const modal = document.getElementById('phoneCodeModal');
        modal.classList.remove('hidden');
        modal.classList.add('grid');
        layerOpen(modal, document.activeElement);
        input.focus();   // the code field first: phones offer the SMS code there (one-time-code)
        sendPhoneCode();
      });
    }
    async function sendPhoneCode() {
      const st = phoneCodeState;
      if (!st) return;
      const btn = document.getElementById('phoneCodeResend');
      const until = Date.now() + 60000;
      const tick = () => {
        const left = Math.ceil((until - Date.now()) / 1000);
        btn.disabled = left > 0;
        btn.textContent = left > 0 ? `ارسال دوباره (${faDigits(left)})` : 'ارسال دوباره';
        if (left <= 0) clearInterval(st.timer);
      };
      clearInterval(st.timer);
      tick();
      st.timer = setInterval(tick, 1000);
      showFormError('phoneCodeError', '');
      let r = null;
      try { r = await apiCall('/api/auth/phone-number/send-otp', { phoneNumber: st.phone }); } catch (_) {}
      if (phoneCodeState !== st || (r && r.status === 200)) return;
      showFormError('phoneCodeError', r && r.status === 429 ? PHONE_CODE_COPY.tooMany : SUBMIT_ERRORS.unreachable);
    }
    async function verifyPhoneCode() {
      const st = phoneCodeState;
      if (!st) return;
      const code = normalizeFaDigits(document.getElementById('phoneCodeInput').value.trim());
      showFormError('phoneCodeError', '');
      if (!/^[0-9]{6}$/.test(code)) return showFormError('phoneCodeError', PHONE_CODE_COPY.wrong);
      const btn = document.getElementById('phoneCodeSubmit');
      btn.disabled = true;
      let r = null;
      try { r = await apiCall('/api/auth/phone-number/verify', { phoneNumber: st.phone, code }); } catch (_) {}
      btn.disabled = false;
      if (phoneCodeState !== st) return;
      if (r && r.status === 200) {
        customerSession = { phone: st.phone, name: (r.data && r.data.user && r.data.user.name) || '' };
        renderCustomerSession();
        return closePhoneCode('new');
      }
      if (r && r.status === 403) {
        // W1-1: the server also refuses a sign-in code when this browser is already signed in (another tab)
        await loadCustomerSession();
        if (phoneCodeState !== st) return;
        if (customerSession) return closePhoneCode(true);
        // too many attempts: this code is spent, so a new one may be asked for at once
        clearInterval(st.timer);
        const resend = document.getElementById('phoneCodeResend');
        resend.disabled = false;
        resend.textContent = 'ارسال دوباره';
        return showFormError('phoneCodeError', PHONE_CODE_COPY.tooMany);
      }
      showFormError('phoneCodeError', !r || r.status >= 500 ? SUBMIT_ERRORS.unreachable
        : r.status === 429 ? PHONE_CODE_COPY.tooMany : PHONE_CODE_COPY.wrong);
    }
    function closePhoneCode(ok, editNumber) {
      const st = phoneCodeState;
      if (!st) return;
      phoneCodeState = null;
      clearInterval(st.timer);
      const modal = document.getElementById('phoneCodeModal');
      modal.classList.add('hidden');
      modal.classList.remove('grid');
      layerClose(modal);
      st.done(ok);
      if (ok || !st.field) return;
      // The dialog helper hands focus back to the send button, which is disabled while the request waits:
      // «شماره را اشتباه زدم» goes to the phone field; any other close goes to the re-enabled send button.
      if (editNumber) queueMicrotask(() => st.field.focus());
      else setTimeout(() => { const b = st.field.form && st.field.form.querySelector('[type="submit"]'); if (b) b.focus(); });
    }

    let lastSubmittedLast4 = '';
    // The same form content sent again after a failure keeps its key, so the server returns the request it already
    // made (the answer may have been lost on a slow line); a new form fill gets a new key.
    let pendingRequestKey = null;
    const newRequestKey = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
      : 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    async function submitServiceRequest(body) {
      if (API_BASE === null) return { ok: false, message: SUBMIT_ERRORS.unreachable };
      const sig = JSON.stringify(body);
      if (!pendingRequestKey || pendingRequestKey.sig !== sig) pendingRequestKey = { sig, key: newRequestKey() };
      body = Object.assign({}, body, { clientKey: pendingRequestKey.key });
      let newPanel = false;
      try {
        // W1-1: post first; the server asks for a code (401) only when this browser is not signed in. The page's own
        // idea of the session can be stale (signed in on another tab, or the first session check failed).
        let r = await apiCall('/api/requests', body);
        if (r.status === 401 && r.data && r.data.message === 'PHONE_CODE_REQUIRED') {   // not signed in (or the session ended)
          customerSession = null;
          renderCustomerSession();
          const signedIn = await requirePhoneCode(body.phone);
          if (!signedIn) return { ok: false, message: '' };
          newPanel = signedIn === 'new';   // only a verify 200 in this submit made the account; a 403 meant a session already existed
          r = await apiCall('/api/requests', body);
        }
        if (r.status === 201 && r.data && /^PC-[A-Z0-9]{6}$/.test(r.data.code)) {
          pendingRequestKey = null;
          if (!customerSession) await loadCustomerSession();   // signed in elsewhere: the server filed it under that number
          lastSubmittedLast4 = (customerSession ? customerSession.phone : body.phone).slice(-4);
          return { ok: true, code: r.data.code, newPanel };
        }
        if (r.status === 429) return { ok: false, message: SUBMIT_ERRORS.busy };
        if (r.status >= 400 && r.status < 500) return { ok: false, message: SUBMIT_ERRORS.invalid };
      } catch (_) {}
      return { ok: false, message: SUBMIT_ERRORS.unreachable };
    }
    function showFormError(id, message) {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = message || '';
      el.classList.toggle('hidden', !message);
    }

    function renderIntakeHours() {
      const text = document.getElementById('intakeHoursText');
      const dot = document.getElementById('intakeHoursDot');
      if (text) text.textContent = 'شنبه تا چهارشنبه، ۱۰:۰۰ تا ۱۷:۰۰';
      if (dot) dot.className = isIntakeOpenNow()
        ? 'w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse'
        : 'w-1.5 h-1.5 rounded-full bg-neutral-400';
    }

    function initShopHours() {   // legacy initializer retained for existing callers
      renderPresence();
      startPresencePolling();
      // S5: requests now live on the server; remove customer data older versions stored in this browser.
      // W1-8: also the old local credits (phones and request codes). Only 'poshtiban_theme' and 'poshtiban_consent' (QA-3) stay in this browser.
      try { localStorage.removeItem('poshtiban_tickets'); localStorage.removeItem('poshtiban_last_phone'); localStorage.removeItem('poshtiban_credits'); } catch (_) {}
      renderIntakeHours();
    }

    /* R1 — homepage behaviour: office open-now, hero scan card, help tabs, count-up.
       Everything here only reads the clock and the page; nothing is stored or sent. */
    const ppReduced = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);

    /* Office "open now" from the weekly hours (Sat–Wed 10:00–17:00, Tehran time).
       OFFICE_HOLIDAYS: optional closed days from the owner, Persian-calendar dates as 'YYYY-MM-DD'
       with Latin digits, e.g. ['1405-01-01', '1405-01-02']. Empty = weekly hours only. */
    const OFFICE_HOLIDAYS = [];
    const OFFICE_DAYS = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed'];
    const OFFICE_DAY_FA = { Sat: 'شنبه', Sun: 'یکشنبه', Mon: 'دوشنبه', Tue: 'سه‌شنبه', Wed: 'چهارشنبه', Thu: 'پنجشنبه', Fri: 'جمعه' };
    const OFFICE_HOURS_TEXT = { open: false, title: 'ساعت کاری دفتر', sub: 'شنبه تا چهارشنبه، ۱۰:۰۰ تا ۱۷:۰۰' };
    function tehranParts(date) {
      const parts = fmt => Object.fromEntries(fmt.formatToParts(date).map(p => [p.type, p.value]));
      const t = parts(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tehran', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }));
      const j = parts(new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' }));
      return { day: t.weekday, mins: (Number(t.hour) % 24) * 60 + Number(t.minute), jalali: j.year + '-' + j.month + '-' + j.day };
    }
    function officeIsWorkday(p) { return OFFICE_DAYS.includes(p.day) && !OFFICE_HOLIDAYS.includes(p.jalali); }
    function officeStatus(now = new Date()) {
      try {
        const p = tehranParts(now);
        if (officeIsWorkday(p) && p.mins >= 600 && p.mins < 1020) return { open: true, title: 'دفتر الان باز است', sub: 'تا ساعت ۱۷:۰۰ · شنبه تا چهارشنبه' };
        if (officeIsWorkday(p) && p.mins < 600) return { open: false, title: 'دفتر الان بسته است', sub: 'امروز ساعت ۱۰:۰۰ باز می‌شود' };
        for (let k = 1; k <= 30; k++) {
          const q = tehranParts(new Date(now.getTime() + k * 86400000));
          if (officeIsWorkday(q)) return { open: false, title: 'دفتر الان بسته است', sub: OFFICE_DAY_FA[q.day] + ' ساعت ۱۰:۰۰ باز می‌شود' };
        }
      } catch (_) {}
      return OFFICE_HOURS_TEXT;
    }
    function renderOfficeNow() {
      const s = officeStatus();
      const ic = document.getElementById('stripOfficeIc');
      if (!ic) return s;
      ic.dataset.open = String(s.open);
      document.getElementById('stripOfficeTitle').textContent = s.title;
      document.getElementById('stripOfficeSub').textContent = s.sub;
      return s;
    }

    /* Count-up for the online number: only upwards, one step every 220 ms; instant with reduced motion. */
    function ppCountTo(el, n) {
      if (!el) return;
      clearInterval(el._ppTimer);
      if (n === null) { el.textContent = '—'; delete el.dataset.n; return; }
      let k = Number(el.dataset.n || 0);
      el.dataset.n = String(n);
      if (ppReduced() || n <= k) { el.textContent = faNum(n); return; }
      el._ppTimer = setInterval(() => { k += 1; el.textContent = faNum(k); if (k >= n) clearInterval(el._ppTimer); }, 220);
    }

    /* Hero: the four sample answers (approved copy) and where each "next step" leads. */
    const HERO_PROBLEMS = {
      bsod: { label: 'صفحهٔ آبی', causes: 'درایوری که بعد از آپدیت ناسازگار شده، یا خطای رم یا هارد.', self: 'آخرین برنامه یا درایوری را که نصب کردی حذف کن.', next: 'باز تکرار شد؟ درخواست پشتیبانی ریموت', go: () => openRemoteModal() },
      slow: { label: 'سیستم کند شده', causes: 'هارد مکانیکی قدیمی یا برنامه‌های زیادی موقع روشن شدن.', self: 'در Task Manager، برنامه‌های Startup را کم کن.', next: 'ارتقای SSD: رزرو نوبت حضوری', go: () => openBookingModal('ssd') },
      wifi: { label: 'اینترنت وصل نمی‌شود', causes: 'تنظیمات شبکه، درایور کارت شبکه یا مودم.', self: 'مودم و سیستم را یک بار خاموش و روشن کن.', next: 'بدون اینترنت ریموت ممکن نیست: بررسی حضوری', go: () => openBookingModal() },
      fan: { label: 'صدای زیاد فن', causes: 'گرد و خاک یا خمیر حرارتی خشک‌شده.', self: 'دریچه‌های هوا را باز نگه دار.', next: 'سرویس فن: رزرو نوبت حضوری', go: () => openBookingModal('thermal') }
    };
    let heroTimers = [];
    let heroCurrent = null;
    function heroPick(id, byUser) {
      const P = HERO_PROBLEMS[id];
      const card = document.getElementById('heroScan');
      if (!P || !card) return;
      heroTimers.forEach(clearTimeout); heroTimers = [];
      heroCurrent = id;
      if (byUser) {
        heroUserPicked = true; card.querySelector('.pp-scan-body').setAttribute('aria-live', 'polite');
        const box = document.getElementById('heroAskInput');   // W2 4.1 point 7: fills the box; no submit, no scroll
        const hint = document.getElementById('heroAskHint');
        if (box && !aiRequest.busy) { box.value = P.label; if (hint) hint.textContent = ''; }
      }
      document.querySelectorAll('.pp-chip[data-problem]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.problem === id)));
      const screen = document.getElementById('heroScreen');
      screen.dataset.problem = id;
      screen.querySelectorAll('[data-scr]').forEach(s => { s.hidden = s.dataset.scr !== id; });
      ['causes', 'self', 'next'].forEach(k => { card.querySelector('[data-fill="' + k + '"]').textContent = P[k]; });
      const show = step => {
        document.getElementById('heroScanHead').textContent = step < 4 ? 'در حال بررسی: ' + P.label + '…' : 'نتیجه: ' + P.label;
        document.getElementById('heroScanBar').hidden = step >= 4;
        document.getElementById('heroCauses').hidden = step < 2;
        document.getElementById('heroSelf').hidden = step < 3;
        document.getElementById('heroNext').hidden = step < 4;
      };
      if (ppReduced()) { show(4); return; }
      show(1);
      [2, 3, 4].forEach((s, i) => heroTimers.push(setTimeout(() => show(s), 650 * (i + 1))));
    }
    let heroUserPicked = false;
    function heroNextStep() { const P = HERO_PROBLEMS[heroCurrent]; if (P) P.go(); }

    /* Tabs (help cards, "is your PC slow?", office switch, legal): click, arrow keys in the reading direction
       (RTL: ArrowLeft = next), Home / End; Enter / Space are the buttons' own click.
       selectTab is the only place that sets aria-selected, the roving tabindex and the panels' hidden (spec 7.1).
       Each tab names its panel with aria-controls; a 'pp-tab' event tells the section which tab is on. */
    function selectTab(list, tab, { focus = false } = {}) {
      const all = [...list.querySelectorAll('[role="tab"]')];
      all.forEach(t => {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(t.getAttribute('aria-controls'));
        if (panel) panel.hidden = !on;
      });
      list.parentElement.querySelectorAll('.pp-tab-dot').forEach((d, k) => d.classList.toggle('is-on', all[k] === tab));
      if (focus) tab.focus({ preventScroll: true });
      // the phone swipe row: bring the tab into the row's view (no scrollLeft maths: RTL scroll origins differ, spec 5.5)
      if (list.scrollWidth > list.clientWidth + 1) tab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: ppReduced() ? 'auto' : 'smooth' });
      list.dispatchEvent(new CustomEvent('pp-tab', { detail: tab }));
    }
    function tabSelect(tab, focus) { selectTab(tab.closest('[role="tablist"]'), tab, { focus }); }
    function initTabs(list) {
      if (!list) return;
      list.addEventListener('click', e => { const t = e.target.closest('[role="tab"]'); if (t) tabSelect(t, false); });
      list.addEventListener('keydown', e => {
        const all = [...list.querySelectorAll('[role="tab"]')];
        const i = all.indexOf(document.activeElement);
        if (i < 0) return;
        const fwd = getComputedStyle(list).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
        const back = fwd === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
        const to = { [fwd]: i + 1, [back]: i - 1, Home: 0, End: all.length - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        tabSelect(all[(to + all.length) % all.length], true);
      });
      // previous / next buttons (shown <= 768 px only while the row overflows): step in reading order
      const wrap = list.parentElement;
      wrap.querySelectorAll('.pp-tabs-nav').forEach(b => b.addEventListener('click', () => {
        const all = [...list.querySelectorAll('[role="tab"]')];
        const i = all.findIndex(t => t.getAttribute('aria-selected') === 'true');
        tabSelect(all[Math.min(all.length - 1, Math.max(0, i + Number(b.dataset.step)))], false);
      }));
      if (wrap.querySelector('.pp-tabs-nav') && 'ResizeObserver' in window)
        new ResizeObserver(() => { wrap.dataset.overflow = String(list.scrollWidth > list.clientWidth + 1); }).observe(list);
    }
    function helpSelect(id, focus) { const t = document.getElementById('helpTab-' + id); if (t) tabSelect(t, focus); }

    /* Remote steps: walk 1 → 2 → 3 every 2.6 s until the visitor clicks or focuses a step; no auto-walk with reduced motion. */
    let stepsAuto = true;
    let stepsIndex = 0;
    function stepsShow(i) {
      stepsIndex = i;
      document.querySelectorAll('#remoteSteps .pp-step').forEach((b, k) => b.setAttribute('aria-current', k === i ? 'step' : 'false'));
      document.querySelectorAll('.pp-steps-dot').forEach((d, k) => d.classList.toggle('is-on', k <= i));
      const fill = document.getElementById('stepsFill');
      if (fill) fill.style.width = (i * 50) + '%';
      const hint = document.getElementById('stepsHint');
      if (hint) hint.textContent = stepsAuto ? 'قدم‌ها خودشان جلو می‌روند؛ روی هر کدام بزن' : 'قدم ' + faNum(i + 1) + ' از ۳';
    }
    function initSteps() {
      const box = document.getElementById('remoteSteps');
      if (!box) return;
      const stop = b => { stepsAuto = false; stepsShow(Number(b.dataset.step)); };
      box.addEventListener('click', e => { const b = e.target.closest('.pp-step'); if (b) stop(b); });
      box.addEventListener('focusin', e => { const b = e.target.closest('.pp-step'); if (b && stepsAuto) stop(b); });
      if (ppReduced()) stepsAuto = false;
      stepsShow(0);
      setInterval(() => { if (stepsAuto && !document.hidden) stepsShow((stepsIndex + 1) % 3); }, 2600);
    }

    /* FAQ category filter; visible questions are renumbered. */
    function faqFilter(cat) {
      document.querySelectorAll('#faqFilters .pp-filter').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cat === cat)));
      let n = 0;
      document.querySelectorAll('#faqList .pp-faq-item').forEach(item => {
        const show = cat === 'all' || item.dataset.cat === cat;
        item.hidden = !show;
        if (show) item.querySelector('.pp-faq-num').textContent = faNum(++n);
      });
    }

    /* Office section: the booking window opens with the same office / visit choice as the switch. */
    function bookFromOffice() {
      const visit = document.getElementById('officeTab-visit')?.getAttribute('aria-selected') === 'true';
      openBookingModal();
      const r = document.querySelector(`input[name="bookVisitChoice"][value="${visit ? 'visit' : 'office'}"]`);
      if (r && !r.checked) { r.checked = true; updateBookVisitChoice(); }
    }

    /* W2 task 13 (spec 9): the focus stack. Every window and the drawer is a layer root, a direct child of <body>.
       Opening pushes {root, opener}; only the top layer is interactive (every other child of <body> is inert);
       closing focuses the opener, else an ancestor's opener that is still shown, else <main>. Esc closes only the top. */
    const DIALOG_IDS = ['remoteModal', 'bookingModal', 'trackingModal', 'walletModal', 'aiSettingsModal', 'aiChatDrawer', 'phoneCodeModal', 'legalModal'];
    const LAYER_CLOSE = { remoteModal: () => closeRemoteModal(), bookingModal: () => closeBookingModal(), trackingModal: () => closeTrackingModal(),
      walletModal: () => closeWalletModal(), aiSettingsModal: () => closeAiSettingsModal(), aiChatDrawer: () => toggleAiDrawer(false),
      phoneCodeModal: () => closePhoneCode(false), legalModal: () => closeLegalModal() };
    const layers = [];   // {root, openers}: openers[0] is the layer's own; a parent closed under it adds its own after it
    const dialogFocusables = el => [...el.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')]
      .filter(e => e.offsetParent !== null);
    function layerTop() { return layers.length ? layers[layers.length - 1].root : null; }
    function layerInert() {
      const top = layerTop();
      for (const el of document.body.children) el.inert = !!top && el !== top;
    }
    function layerTryFocus(el) {   // shown, not in a closed or closing layer, and actually focusable
      if (!el || !el.isConnected || !el.getClientRects().length || el.closest('.hidden, .pp-drawer-closed')) return false;
      el.focus({ preventScroll: true });
      return document.activeElement === el;
    }
    function layerFocusInto(root) {
      const title = [...root.querySelectorAll('h3')].find(h => h.offsetParent !== null);
      (title || dialogFocusables(root)[0])?.focus({ preventScroll: true });
    }
    function layerOpen(root, opener) {
      if (!root || layers.some(l => l.root === root)) return;
      if (opener && opener.closest('#mobileDrawer')) opener = document.getElementById('mobileMenuBtn');   // the phone menu closes first
      layers.push({ root, openers: [opener && opener !== document.body && !root.contains(opener) ? opener : null] });
      layerInert();
      requestAnimationFrame(() => { if (layerTop() === root && !root.contains(document.activeElement)) layerFocusInto(root); });
    }
    function layerClose(root) {
      const i = layers.findIndex(l => l.root === root);
      if (i < 0) return;
      const gone = layers.splice(i, 1)[0];
      if (i < layers.length) { layers[i].openers.push(...gone.openers); return layerInert(); }   // closed under its child: the child stays on top
      layerInert();
      if (gone.openers.some(layerTryFocus)) return;
      const top = layerTop();
      if (top) return layerFocusInto(top);
      // last resort only: a static tabindex on <main> would make every click on text focus it, and the next Tab restart at the top
      const main = document.getElementById('main');
      main.tabIndex = -1;
      main.addEventListener('blur', () => main.removeAttribute('tabindex'), { once: true });
      if (!layerTryFocus(main)) main.removeAttribute('tabindex');
    }
    function layerCloseAll() {
      for (let n = layers.length; n > 0 && layerTop(); n--) LAYER_CLOSE[layerTop().id]();
    }
    function initDialogs() {
      DIALOG_IDS.forEach(id => {
        const root = document.getElementById(id);
        if (!root) return;
        root.querySelectorAll('h3').forEach(h => { h.tabIndex = -1; });
        const st = document.createElement('p');   // present from load, so a change is announced (showToast)
        st.className = 'sr-only'; st.setAttribute('role', 'status'); st.dataset.layerStatus = '';
        root.appendChild(st);
      });
      document.addEventListener('keydown', e => {
        const top = layerTop();
        if (e.key !== 'Tab' || !top) return;
        const items = dialogFocusables(top);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1], at = document.activeElement;
        if (!top.contains(at)) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
      });
      /* Chromium scrolls a focused control only when its box is out of view; scroll-margin then sets the gap. A box in view whose
         4 px focus ring is cut off at the viewport edge (or under the sticky header) is left as is, and so is it by block 'nearest';
         aligning the clipped edge ('end' / 'start') applies scroll-margin (8 px; 84 px at the top) and brings the whole ring in. */
      document.addEventListener('focusin', e => {
        const el = e.target;
        if (!(el instanceof Element) || !el.matches(':focus-visible') || getComputedStyle(el).position === 'fixed') return;
        const r = el.getBoundingClientRect(), hdr = layerTop() || el.closest('#mainHeader') ? null : document.getElementById('mainHeader');
        const top = hdr && getComputedStyle(hdr).position === 'sticky' ? hdr.getBoundingClientRect().bottom : 0;
        if (r.top - 4 < top || r.bottom + 4 > document.documentElement.clientHeight)
          el.scrollIntoView({ block: r.bottom + 4 > document.documentElement.clientHeight ? 'end' : 'start', behavior: ppReduced() ? 'instant' : 'smooth' });
      });
    }

    /* QA-4 (U-01): prices — the one place to change them. creditToman is the value of one credit (about one minute of a
       technician's work); every Toman figure on the page is computed from it.
       Research 2026-10-29 (Iran first): the 1405 national ICT tariff base is 595,000 Toman per person-hour before role
       coefficients; Tehran market remote support 350–500k Toman for the first hour; software install 100–300k, driver fixes
       200–500k, Windows install 400–850k, on-site visit and diagnosis 360k (tariff); home support subscriptions 1.2–3.5M and
       office support 3–20M Toman a month. Abroad, remote help is roughly $50–200 an hour. At 7,000 Toman a credit, an hour of
       remote work is 420,000 Toman: inside the market range and below the tariff base, so the free diagnosis + fixed price
       per job stays competitive. Job sizes in credits are the approved examples of the money rules (Part A). */
    const PRICING = {
      creditToman: 7000,
      freeDiagnosisMinutes: 15,
      custom: { min: 30, max: 3000 },
      volumeDiscount: [{ from: 900, off: 10 }, { from: 300, off: 5 }],   // percent off bought credits, largest first
      packs: [60, 300, 900],
      planDiscount: 15,                                                   // monthly plans: percent off their credits
      plans: [
        { name: 'خانگی', credits: 300, who: 'تا ۲ رایانه در خانه' },
        { name: 'دفتر', credits: 900, who: 'تا ۱۰ رایانه، یک حساب', featured: true },
        { name: 'دفتر پیشرفته', credits: 3000, who: 'تا ۱۰ رایانه، کار بیشتر هر ماه' }
      ],
      planPerks: ['بررسی اولیهٔ رایگان در هر درخواست برای رایانه‌های ثبت‌شده', 'نوبت جلوتر در صف درخواست‌ها'],
      jobs: [
        ['نصب یا راه‌اندازی یک نرم‌افزار', 30],
        ['رفع مشکل درایور یا چاپگر', 30],
        ['ویروس‌زدایی و پاک‌سازی سیستم', 60],
        ['نصب ویندوز و درایورها (در دفتر)', 90],
        ['آمدن کارشناس به محل تو (جدا از هزینهٔ کار)', 50]
      ]   // the urgent option (Part C) is not built yet, so it has no price here
    };
    const roundToman = t => Math.round(t / 1000) * 1000;
    function creditsPrice(credits) {
      const tier = PRICING.volumeDiscount.find(d => credits >= d.from);
      const off = tier ? tier.off : 0;
      return { toman: roundToman(credits * PRICING.creditToman * (100 - off) / 100), off };
    }
    const planPrice = credits => roundToman(credits * PRICING.creditToman * (100 - PRICING.planDiscount) / 100);
    const latinDigits = s => String(s).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));

    function updateCreditCalc() {
      const input = document.getElementById('creditCalcInput');
      const out = document.getElementById('creditCalcOut');
      if (!input || !out) return;
      const n = parseInt(latinDigits(input.value).replace(/[^0-9]/g, ''), 10);
      const { min, max } = PRICING.custom;
      if (!n || n < min || n > max) {
        out.textContent = `عددی بین ${faNum(min)} و ${faNum(max)} بنویس`;
        out.dataset.state = 'error';
        return;
      }
      const p = creditsPrice(n);
      out.textContent = `${faNum(p.toman)} تومان` + (p.off ? ` (${faNum(p.off)}٪ تخفیف)` : '');
      out.dataset.state = 'ok';
    }

    function renderPricing() {
      const P = PRICING;
      document.querySelectorAll('[data-price="creditToman"]').forEach(el => { el.textContent = faNum(P.creditToman); });
      document.querySelectorAll('[data-price="freeMinutes"]').forEach(el => { el.textContent = faNum(P.freeDiagnosisMinutes); });
      document.querySelectorAll('[data-price="customRange"]').forEach(el => { el.textContent = `${faNum(P.custom.min)} تا ${faNum(P.custom.max)}`; });
      const jobs = document.getElementById('priceJobs');
      if (jobs) jobs.innerHTML = P.jobs.map(([name, c]) =>
        `<tr><th scope="row">${mdEscape(name)}</th><td>${faNum(c)}</td><td>${faNum(roundToman(c * P.creditToman))}</td></tr>`).join('');
      const packs = document.getElementById('pricePacks');
      if (packs) packs.innerHTML = P.packs.map(c => {
        const p = creditsPrice(c);
        return `<div class="pp-pack"><b>${faNum(c)} اعتبار</b><span class="pp-price">${faNum(p.toman)} <small>تومان</small></span>`
          + (p.off ? `<span class="pp-off">${faNum(p.off)}٪ تخفیف</span>` : '<span class="pp-off pp-off-none">بدون تخفیف</span>') + '</div>';
      }).join('');
      const plans = document.getElementById('pricePlans');
      if (plans) plans.innerHTML = P.plans.map(pl =>
        `<div class="pp-plan${pl.featured ? ' is-featured' : ''}"><span class="pp-plan-name">طرح ${mdEscape(pl.name)}</span>`
        + `<span class="pp-price">${faNum(planPrice(pl.credits))} <small>تومان در ماه</small></span>`
        + `<ul><li>${faNum(pl.credits)} اعتبار در ماه (حدود ${faNum(Math.round(pl.credits / 60))} ساعت کار)</li><li>${mdEscape(pl.who)}</li>`
        + P.planPerks.map(x => `<li>${mdEscape(x)}</li>`).join('') + '</ul></div>').join('');
      updateCreditCalc();
    }

    function initR1Home() {
      renderPricing();
      initDialogs();
      initTabs(document.getElementById('legalTabs'));
      legalFromHash();
      window.addEventListener('hashchange', legalFromHash);
      renderOfficeNow();
      setInterval(() => { if (!document.hidden) renderOfficeNow(); }, 60000);
      ['helpTabs', 'slowTabs', 'officeTabs'].forEach(id => initTabs(document.getElementById(id)));
      document.getElementById('officeTabs')?.addEventListener('pp-tab', e => { document.getElementById('officeMap').dataset.mode = e.detail.id === 'officeTab-visit' ? 'visit' : 'office'; });
      document.getElementById('aiTabs')?.addEventListener('keydown', e => {
        const all = [...e.currentTarget.querySelectorAll('[role="tab"]')];
        const i = all.indexOf(document.activeElement);
        const to = { ArrowLeft: i + 1, ArrowRight: i - 1, Home: 0, End: all.length - 1 }[e.key];
        if (i < 0 || to === undefined) return;
        e.preventDefault();
        const t = all[(to + all.length) % all.length];
        t.click();   // switchDiagMode() keeps aria-selected / tabindex and shows the panel
        t.focus();
      });
      initSteps();
      document.getElementById('heroAskInput')?.addEventListener('keydown', heroAskKey);
      document.getElementById('heroAskInput')?.addEventListener('input', () => { clearTimeout(heroHintTimer); const h = document.getElementById('heroAskHint'); if (h) h.textContent = ''; });
      setTimeout(() => { if (!heroUserPicked) heroPick('bsod', false); }, ppReduced() ? 0 : 900);
      if (window.matchMedia) {
        const wide = matchMedia('(min-width: 901px)');
        if (wide.addEventListener) wide.addEventListener('change', e => { if (e.matches) closeMobileMenu(); else closeLoginMenu(); });
      }
    }


    /* Diagnostic Symptoms for Standard Tab */
    function updateDiagnosticReport() {
      const selected = document.querySelector('input[name="diagSymptom"]:checked');
      if (!selected) return;
      const val = selected.value;

      const titleEl = document.getElementById("diagReportTitle");
      const descEl = document.getElementById("diagReportDesc");
      const badgeEl = document.getElementById("diagBadgeUrgency");
      const aiBadge = document.getElementById("aiGeneratedBadge");

      if (aiBadge) aiBadge.classList.add("hidden");

      if (val === "thermal") {
        if (titleEl) titleEl.textContent = `داغ شدن یا کند شدن ${selectedDiagDeviceType}`;
        if (descEl) descEl.textContent = "داغ شدن می‌تواند از گرد و خاک، خشک شدن خمیر حرارتی یا تهویهٔ ضعیف باشد. اول دریچه‌های هوا را تمیز کن؛ اگر درست نشد، تعویض خمیر حرارتی و سرویس فن کمک می‌کند.";
        if (badgeEl) {
          badgeEl.textContent = "راهنمایی اولیه";
          badgeEl.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-500 mb-2 inline-block";
        }
        latestAiRecommendedService = "thermal";
      } else if (val === "display") {
        if (titleEl) titleEl.textContent = `تصویر نمی‌دهد یا تصویر به‌هم می‌ریزد`;
        if (descEl) descEl.textContent = "ممکن است از کابل، مانیتور، رم یا کارت گرافیک باشد. اول کابل و مانیتور را امتحان کن؛ اگر درست نشد، دستگاه باید حضوری بررسی شود.";
        if (badgeEl) {
          badgeEl.textContent = "احتمالاً بررسی حضوری لازم است";
          badgeEl.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-rose-500/10 text-rose-500 mb-2 inline-block";
        }
        latestAiRecommendedService = "mobo";
      } else if (val === "slow") {
        if (titleEl) titleEl.textContent = `ویندوز کند شده`;
        if (descEl) descEl.textContent = "کندی می‌تواند از هارد قدیمی، رم کم، برنامه‌های اضافه یا ویروس باشد. اگر ویندوز بالا می‌آید، معمولاً از راه دور بررسی‌اش می‌کنیم.";
        if (badgeEl) {
          badgeEl.textContent = "معمولاً از راه دور قابل بررسی است";
          badgeEl.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-brand-blue/10 text-brand-blue mb-2 inline-block";
        }
        latestAiRecommendedService = "ssd";
      } else if (val === "bsod") {
        if (titleEl) titleEl.textContent = `صفحهٔ آبی یا کرش‌های پشت‌سرهم`;
        if (descEl) descEl.textContent = "کد خطای روی صفحهٔ آبی را یادداشت کن و از فایل‌های مهمت نسخهٔ پشتیبان بگیر. اگر ویندوز هنوز بالا می‌آید، از راه دور بررسی‌اش می‌کنیم؛ اگر نه، بررسی حضوری لازم است.";
        if (badgeEl) {
          badgeEl.textContent = "راهنمایی اولیه";
          badgeEl.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-purple-500/10 text-purple-600 dark:text-purple-400 mb-2 inline-block";
        }
        latestAiRecommendedService = "ram";
      }
    }

    const SERVICES_CATALOG = {
      ssd: { name: "ارتقای SSD", type: "خدمت" },
      thermal: { name: "تعویض خمیر حرارتی و سرویس فن", type: "خدمت" },
      ram: { name: "ارتقای رم", type: "خدمت" },
      mobo: { name: "تعمیر مادربرد و مدار تغذیه", type: "خدمت" },
other: { name: "کار دیگر", type: "توضیح تو" }
    };

    let selectedBookingServiceIds = new Set();
    let selectedBookingDateStr = "";
    let selectedBookingTimeStr = "۱۰:۰۰ الی ۱۳:۰۰";

    function openBookingModal(preselectedServiceKey) {
      playHapticSound('click');
      const modal = document.getElementById("bookingModal");
      if (!modal) return;
      modal.classList.remove("hidden");
      modal.classList.add("grid");
      layerOpen(modal, document.activeElement);
      lockBodyScroll();

      // Ensure intake checkboxes start unchecked
      const c1 = document.getElementById("checkIntakeCharger");
      const c2 = document.getElementById("checkIntakeBackup");
      const c3 = document.getElementById("checkIntakePassword");
      if (c1) c1.checked = false;
      if (c2) c2.checked = false;
      if (c3) c3.checked = false;
      updateIntakeCheckboxesState();

      initBookingCalendar();
      goToBookingStep(1, true);

      // W1-11: without a service (hero Wi-Fi step, general «رزرو نوبت حضوری» buttons) nothing is preselected
      selectedBookingServiceIds = preselectedServiceKey && SERVICES_CATALOG[preselectedServiceKey]
        ? new Set([preselectedServiceKey]) : new Set();
      syncOtherServiceField();
      updateBookingServiceCardsUI();
    }

    /* ROUND-3: گزینهٔ «سایر خدمات» فیلد توضیح را باز/بسته می‌کند */
    function syncOtherServiceField() {
      const wrap = document.getElementById('bookOtherServiceWrap');
      if (!wrap) return;
      const on = selectedBookingServiceIds.has('other');
      wrap.classList.toggle('hidden', !on);
      if (on) {
        const ta = document.getElementById('bookOtherServiceInput');
        if (ta && !ta.value) ta.focus();
      }
    }

    function closeBookingModal() {
      const modal = document.getElementById("bookingModal");
      if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("grid");
        layerClose(modal);
      }
      unlockBodyScroll();
    }

    function toggleBookingService(serviceId) {
      playHapticSound('click');
      if (selectedBookingServiceIds.has(serviceId)) {
        if (selectedBookingServiceIds.size > 1) {
          selectedBookingServiceIds.delete(serviceId);
        } else {
          showToast("حداقل یک مورد را انتخاب کن.");
          return;
        }
      } else {
        selectedBookingServiceIds.add(serviceId);
      }
      syncOtherServiceField();
      updateBookingServiceCardsUI();
    }

    function updateBookingServiceCardsUI() {
      
      Object.keys(SERVICES_CATALOG).forEach(id => {
        const card = document.getElementById(`serviceCard_${id}`);
        if (!card) return;
        const isSelected = selectedBookingServiceIds.has(id);
        const chk = card.querySelector(".check-box");

        if (card.tagName === "BUTTON") card.setAttribute("aria-pressed", String(isSelected));
        if (isSelected) {
          
          card.classList.add("border-brand-blue", "bg-brand-blue/5", "dark:bg-brand-blue/10");
          card.classList.remove("border-black/[0.08]", "dark:border-white/[0.08]");
          if (chk) {
            chk.textContent = "✓";
            chk.className = "check-box w-5 h-5 rounded-lg bg-brand-blue text-white flex items-center justify-center text-xs font-bold shadow-sm transition-all";
          }
        } else {
          card.classList.remove("border-brand-blue", "bg-brand-blue/5", "dark:bg-brand-blue/10");
          card.classList.add("border-black/[0.08]", "dark:border-white/[0.08]");
          if (chk) {
            chk.textContent = "";
            chk.className = "check-box w-5 h-5 rounded-lg border border-black/20 dark:border-white/20 flex items-center justify-center text-xs font-bold transition-all";
          }
        }
      });

      const countText = document.getElementById("bookSelectedCountText");
      
      if (countText) countText.textContent = selectedBookingServiceIds.size === 0
        ? "بدون موضوع"
        : `${selectedBookingServiceIds.size.toLocaleString("fa-IR")} مورد`;
      
    }

    function bookDiagnosedIssue() {
      openBookingModal(latestAiRecommendedService);
    }

    // --- Persian (Jalali) Calendar Utilities for Booking System ---
    function toJalaali(gy, gm, gd) {
      var g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
      var jy = (gy <= 1600) ? 0 : 979;
      gy -= (gy <= 1600) ? 621 : 1600;
      var gy2 = (gm > 2) ? (gy + 1) : gy;
      var days = (365 * gy) + parseInt((gy2 + 3) / 4) - parseInt((gy2 + 99) / 100)
        + parseInt((gy2 + 399) / 400) - 80 + gd + g_d_m[gm - 1];
      jy += 33 * parseInt(days / 12053);
      days %= 12053;
      jy += 4 * parseInt(days / 1461);
      days %= 1461;
      if (days > 365) { jy += parseInt((days - 1) / 365); days = (days - 1) % 365; }
      var jm, jd;
      if (days < 186) {
        jm = 1 + parseInt(days / 31);
        jd = 1 + (days % 31);
      } else {
        jm = 7 + parseInt((days - 186) / 30);
        jd = 1 + ((days - 186) % 30);
      }
      return { jy: jy, jm: jm, jd: jd };
    }

    function toGregorian(jy, jm, jd) {
      var gy = (jy <= 979) ? 621 : 1600;
      jy -= (jy <= 979) ? 0 : 979;
      var days = (365 * jy) + ((parseInt(jy / 33)) * 8) + (parseInt(((jy % 33) + 3) / 4))
        + 78 + jd + ((jm < 7) ? (jm - 1) * 31 : ((jm - 7) * 30) + 186);
      gy += 400 * parseInt(days / 146097);
      days %= 146097;
      if (days > 36524) {
        gy += 100 * parseInt(--days / 36524);
        days %= 36524;
        if (days >= 365) days++;
      }
      gy += 4 * parseInt(days / 1461);
      days %= 1461;
      if (days > 365) { gy += parseInt((days - 1) / 365); days = (days - 1) % 365; }
      var gd = days + 1;
      var sal_a = [0, 31, ((gy % 4 === 0 && gy % 100 !== 0) || (gy % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      var gm;
      for (gm = 0; gm < 13; gm++) {
        var v = sal_a[gm];
        if (gd <= v) break;
        gd -= v;
      }
      return { gy: gy, gm: gm, gd: gd };
    }

    function isJalaaliLeapYear(jy) {
      var g = toGregorian(jy, 12, 30);
      var j = toJalaali(g.gy, g.gm, g.gd);
      return j.jd === 30;
    }

    function jalaaliMonthLength(jy, jm) {
      if (jm <= 6) return 31;
      if (jm <= 11) return 30;
      return isJalaaliLeapYear(jy) ? 30 : 29;
    }

    const JALAALI_MONTH_NAMES = ["", "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
    const JALAALI_WEEKDAYS = ["شنبه", "یک‌شنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنج‌شنبه", "جمعه"];

    let calVisibleYear = 1405;
    let calVisibleMonth = 7;
    let selectedBookingDateObj = null; // { jy, jm, jd, weekday }

    function getNowTehranDate() {
      const now = new Date();
      const utcTime = now.getTime() + now.getTimezoneOffset() * 60000;
      return new Date(utcTime + 3.5 * 3600000);
    }
    // W1-4: bookings end at 17:00 Tehran time, so after that today counts as past (noon of the first bookable day)
    function bookingFirstDay() {
      const t = getNowTehranDate();
      return new Date(t.getFullYear(), t.getMonth(), t.getDate() + (tehranParts(new Date()).mins >= 1020 ? 1 : 0), 12, 0, 0, 0);
    }
    // W1-4: after 13:00 Tehran time the 10–13 slot is gone for today; the afternoon slot is chosen instead
    function syncBookingSlots() {
      const [am, pm] = document.querySelectorAll('.book-time-btn');
      const sel = selectedBookingDateObj;
      if (!am || !pm || !sel) return;
      const t = getNowTehranDate(), g = toGregorian(sel.jy, sel.jm, sel.jd);
      am.disabled = g.gy === t.getFullYear() && g.gm === t.getMonth() + 1 && g.gd === t.getDate() && tehranParts(new Date()).mins >= 780;
      if (am.disabled && selectedBookingTimeStr === '۱۰:۰۰ الی ۱۳:۰۰') selectBookingTime(pm, '۱۴:۰۰ الی ۱۷:۰۰', true);
    }

    function initBookingCalendar() {
      const tehranNow = getNowTehranDate();
      const todayJ = toJalaali(tehranNow.getFullYear(), tehranNow.getMonth() + 1, tehranNow.getDate());

      // W1-4: a kept choice that has become past is picked again
      const firstDay = bookingFirstDay();
      if (selectedBookingDateObj) {
        const g = toGregorian(selectedBookingDateObj.jy, selectedBookingDateObj.jm, selectedBookingDateObj.jd);
        if (new Date(g.gy, g.gm - 1, g.gd, 12, 0, 0, 0) < firstDay) selectedBookingDateObj = null;
      }
      // If not yet selected or needs reset, pick first available working day (Sat to Wed)
      if (!selectedBookingDateObj) {
        for (let offset = 0; offset < 7; offset++) {
          const testD = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate() + offset, 12, 0, 0);
          const w = (testD.getDay() + 1) % 7;
          if (w <= 4) { // Saturday (0) through Wednesday (4)
            const j = toJalaali(testD.getFullYear(), testD.getMonth() + 1, testD.getDate());
            selectedBookingDateObj = { jy: j.jy, jm: j.jm, jd: j.jd, weekday: JALAALI_WEEKDAYS[w] };
            break;
          }
        }
      }

      if (selectedBookingDateObj) {
        calVisibleYear = selectedBookingDateObj.jy;
        calVisibleMonth = selectedBookingDateObj.jm;
        selectedBookingDateStr = `${selectedBookingDateObj.weekday}، ${selectedBookingDateObj.jd.toLocaleString('fa-IR')} ${JALAALI_MONTH_NAMES[selectedBookingDateObj.jm]} ${selectedBookingDateObj.jy.toLocaleString('fa-IR').replace(/٬/g, '')}`;
        const badge = document.getElementById("calSelectedDateBadge");
        if (badge) badge.textContent = selectedBookingDateStr;
        const todayTag = document.getElementById("calTodayTag");
        if (todayTag) {
          const isToday = (selectedBookingDateObj.jy === todayJ.jy && selectedBookingDateObj.jm === todayJ.jm && selectedBookingDateObj.jd === todayJ.jd);
          todayTag.style.display = isToday ? "inline-block" : "none";
        }
      }

      renderCalendarDays();
    }

    function changeCalMonth(direction) {
      playHapticSound('click');
      let newM = calVisibleMonth + direction;
      let newY = calVisibleYear;
      if (newM > 12) {
        newM = 1;
        newY++;
      } else if (newM < 1) {
        newM = 12;
        newY--;
      }
      calVisibleMonth = newM;
      calVisibleYear = newY;
      renderCalendarDays();
    }

    function renderCalendarDays() {
      syncBookingSlots();
      const tehranNow = getNowTehranDate();
      const todayJ = toJalaali(tehranNow.getFullYear(), tehranNow.getMonth() + 1, tehranNow.getDate());
      const maxDateG = new Date(tehranNow.getTime() + 60 * 86400000);
      const maxDateJ = toJalaali(maxDateG.getFullYear(), maxDateG.getMonth() + 1, maxDateG.getDate());

      const monthTitle = document.getElementById("calCurrentMonthYear");
      if (monthTitle) {
        monthTitle.textContent = `${JALAALI_MONTH_NAMES[calVisibleMonth]} ${calVisibleYear.toLocaleString('fa-IR').replace(/٬/g, '')}`;
      }

      const prevBtn = document.getElementById("calPrevMonthBtn");
      const nextBtn = document.getElementById("calNextMonthBtn");

      // Prev button disabled if at or before today's month
      if (prevBtn) {
        const isCurrentOrPastMonth = (calVisibleYear < todayJ.jy) || (calVisibleYear === todayJ.jy && calVisibleMonth <= todayJ.jm);
        prevBtn.disabled = isCurrentOrPastMonth;
      }
      // Next button disabled if at or after max date's month
      if (nextBtn) {
        const isMaxOrBeyondMonth = (calVisibleYear > maxDateJ.jy) || (calVisibleYear === maxDateJ.jy && calVisibleMonth >= maxDateJ.jm);
        nextBtn.disabled = isMaxOrBeyondMonth;
      }

      const container = document.getElementById("calDaysGrid");
      if (!container) return;
      container.innerHTML = "";

      // First day of visible month
      const gFirst = toGregorian(calVisibleYear, calVisibleMonth, 1);
      const dFirst = new Date(gFirst.gy, gFirst.gm - 1, gFirst.gd);
      const startDayIndex = (dFirst.getDay() + 1) % 7; // 0=Sat, 1=Sun, ..., 6=Fri
      const monthLen = jalaaliMonthLength(calVisibleYear, calVisibleMonth);

      // Empty padding cells before 1st of month
      for (let i = 0; i < startDayIndex; i++) {
        const emptyCell = document.createElement("div");
        emptyCell.className = "h-8 sm:h-9";
        container.appendChild(emptyCell);
      }

      const nowNorm = bookingFirstDay();   // W1-4: after 17:00 today counts as past
      const maxNorm = new Date(maxDateG.getFullYear(), maxDateG.getMonth(), maxDateG.getDate(), 12, 0, 0, 0);

      for (let d = 1; d <= monthLen; d++) {
        const gCur = toGregorian(calVisibleYear, calVisibleMonth, d);
        const dCur = new Date(gCur.gy, gCur.gm - 1, gCur.gd, 12, 0, 0, 0);
        const weekdayIdx = (dCur.getDay() + 1) % 7;
        const weekdayName = JALAALI_WEEKDAYS[weekdayIdx];

        const isPast = dCur < nowNorm;
        const isBeyondMax = dCur > maxNorm;
        const isWeekend = (weekdayIdx === 5 || weekdayIdx === 6); // Thu or Fri
        const isToday = (calVisibleYear === todayJ.jy && calVisibleMonth === todayJ.jm && d === todayJ.jd);
        const isSelected = selectedBookingDateObj &&
                           (selectedBookingDateObj.jy === calVisibleYear &&
                            selectedBookingDateObj.jm === calVisibleMonth &&
                            selectedBookingDateObj.jd === d);

        const cell = document.createElement("div");

        if (isWeekend) {
          // Thursday / Friday (Off)
          cell.className = "cal-day-cell-off h-8 sm:h-9 rounded-xl flex items-center justify-center text-[11px] font-normal";
          cell.title = "این روز را نمی‌شود انتخاب کرد";
          cell.innerHTML = `<span>${d.toLocaleString('fa-IR')}</span>`;
        } else if (isPast || isBeyondMax) {
          // Past or outside 60-day limit
          cell.className = "cal-day-cell-disabled h-8 sm:h-9 rounded-xl flex items-center justify-center text-[11px] font-normal";
          cell.title = isPast ? "تاریخ گذشته" : "فراتر از سقف ۲ ماه آینده";
          cell.innerHTML = `<span>${d.toLocaleString('fa-IR')}</span>`;
        } else {
          // Available working day (Saturday to Wednesday within 30 days)
          const btn = document.createElement("button");
          btn.type = "button";
          btn.setAttribute("aria-label", `${weekdayName}، ${d.toLocaleString('fa-IR')} ${JALAALI_MONTH_NAMES[calVisibleMonth]} ${calVisibleYear.toLocaleString('fa-IR').replace(/٬/g, '')}`);
          btn.setAttribute("aria-pressed", String(!!isSelected));
          btn.onclick = () => selectCalendarDate(calVisibleYear, calVisibleMonth, d, weekdayName);

          if (isSelected) {
            btn.className = "cal-day-cell selected w-full h-8 sm:h-9 rounded-xl flex flex-col items-center justify-center text-xs font-bold transition bg-brand-blue text-white shadow-sm shadow-brand-blue/30 ring-2 ring-brand-blue/30";
          } else {
            btn.className = "cal-day-cell w-full h-8 sm:h-9 rounded-xl flex flex-col items-center justify-center text-xs font-semibold transition bg-white/70 dark:bg-white/5 border border-black/[0.04] dark:border-white/[0.06] text-brand-dark dark:text-white";
          }

          let inner = `<span>${d.toLocaleString('fa-IR')}</span>`;
          if (isToday && !isSelected) {
            inner += `<span class="w-1 h-1 rounded-full bg-brand-blue -mt-0.5"></span>`;
          }
          btn.innerHTML = inner;
          cell.appendChild(btn);
        }

        container.appendChild(cell);
      }
    }

    function selectCalendarDate(jy, jm, jd, weekday) {
      playHapticSound('click');
      selectedBookingDateObj = { jy, jm, jd, weekday };
      selectedBookingDateStr = `${weekday}، ${jd.toLocaleString('fa-IR')} ${JALAALI_MONTH_NAMES[jm]} ${jy.toLocaleString('fa-IR').replace(/٬/g, '')}`;

      const tehranNow = getNowTehranDate();
      const todayJ = toJalaali(tehranNow.getFullYear(), tehranNow.getMonth() + 1, tehranNow.getDate());
      const isToday = (jy === todayJ.jy && jm === todayJ.jm && jd === todayJ.jd);

      const badge = document.getElementById("calSelectedDateBadge");
      if (badge) badge.textContent = selectedBookingDateStr;

      const todayTag = document.getElementById("calTodayTag");
      if (todayTag) {
        todayTag.style.display = isToday ? "inline-block" : "none";
      }

      renderCalendarDays();
      document.querySelector('#calDaysGrid button[aria-pressed="true"]')?.focus();   // the grid was rebuilt: keep focus on the chosen day
    }

    function selectBookingTime(btn, timeStr, quiet) {
      if (!quiet) playHapticSound('click');
      selectedBookingTimeStr = timeStr;
      document.querySelectorAll(".book-time-btn").forEach(el => {
        el.className = "book-time-btn p-3 rounded-2xl border border-black/[0.08] dark:border-white/[0.08] text-xs font-semibold text-brand-dark dark:text-white hover:border-brand-blue flex items-center justify-center gap-2 transition";
      });
      btn.className = "book-time-btn p-3 rounded-2xl border border-brand-blue bg-brand-blue/10 text-brand-blue text-xs font-semibold flex items-center justify-center gap-2 transition";
    }

    function goToBookingStep(step, keepFocus) {
      playHapticSound('click');
      document.getElementById("bookingStep1").classList.add("hidden");
      document.getElementById("bookingStep2").classList.add("hidden");
      document.getElementById("bookingStep3").classList.add("hidden");
      document.getElementById("bookingStep4").classList.add("hidden");

      const target = document.getElementById(`bookingStep${step}`);
      if (target) target.classList.remove("hidden");

      if (step === 2) {
        initBookingCalendar();
      }

      if (step === 3) {
        updateIntakeCheckboxesState();
        const timeSummary = document.getElementById("bookSummaryTime");
        const countSummary = document.getElementById("bookSummaryServiceCount");
        const priceSummary = document.getElementById("bookSummaryPriceText");
        const otherRow = document.getElementById('bookSummaryOtherRow');
        const otherText = document.getElementById('bookSummaryOtherText');
        const otherVal = ((document.getElementById('bookOtherServiceInput') || {}).value || '').trim();
        if (otherRow) otherRow.classList.toggle('hidden', !selectedBookingServiceIds.has('other'));
        if (otherText) otherText.textContent = otherVal || 'بدون توضیح';

        
        selectedBookingServiceIds.forEach(id => {
          
        });

        if (timeSummary) timeSummary.textContent = `${selectedBookingDateStr} — زمان پیشنهادی؛ نیازمند هماهنگی`;
        if (countSummary) countSummary.textContent = `${selectedBookingServiceIds.size.toLocaleString("fa-IR")} مورد`;
        if (priceSummary) priceSummary.textContent = "بعد از بررسی دستگاه با تو هماهنگ می‌شود";
      }

      // W1-14: keyboard and screen-reader focus follows the step change (opening the window leaves it to the dialog helper)
      if (!keepFocus && target) target.querySelector('h3')?.focus();
    }

    function getBookVisitChoice() {
      const el = document.querySelector('input[name="bookVisitChoice"]:checked');
      return el ? el.value : 'office';
    }
    function updateBookVisitChoice() {
      const wrap = document.getElementById('bookAddressWrap');
      const visit = getBookVisitChoice() === 'visit';
      if (wrap) wrap.classList.toggle('hidden', !visit);
      // Q-S6-3: the checklist speaks to a technician visit instead of bringing the device
      const title = document.getElementById('intakeChecklistTitle');
      const charger = document.getElementById('intakeChargerText');
      if (title) title.textContent = visit ? 'قبل از آمدن کارشناس:' : 'قبل از آوردن دستگاه:';
      if (charger) charger.textContent = visit ? 'شارژر دستگاه را آماده می‌گذارم.' : 'شارژر دستگاه را هم همراهم می‌آورم.';
    }

    function updateIntakeCheckboxesState() {
      const c1 = document.getElementById("checkIntakeCharger");
      const c2 = document.getElementById("checkIntakeBackup");
      const c3 = document.getElementById("checkIntakePassword");
      const btn = document.getElementById("bookSubmitBtn");
      const countText = document.getElementById("intakeCheckCountText");
      if (!btn) return;

      const count = (c1?.checked ? 1 : 0) + (c2?.checked ? 1 : 0) + (c3?.checked ? 1 : 0);
      if (countText) {
        countText.textContent = `${count.toLocaleString('fa-IR')} از ۳`;
      }

      const allChecked = count === 3;
      btn.disabled = !allChecked;
      if (allChecked) {
        btn.className = "w-2/3 py-3 rounded-full text-xs font-bold transition-all book-submit-btn-active";
      } else {
        btn.className = "w-2/3 py-3 rounded-full text-xs font-bold transition-all book-submit-btn-disabled";
      }
    }

    async function confirmBooking(e) {
      e.preventDefault();
      showFormError('bookSubmitError', '');

      const c1 = document.getElementById("checkIntakeCharger")?.checked;
      const c2 = document.getElementById("checkIntakeBackup")?.checked;
      const c3 = document.getElementById("checkIntakePassword")?.checked;
      if (!c1 || !c2 || !c3) {
        showToast("قبل از ثبت، هر ۳ مورد را تیک بزن.");
        return;
      }

      if (selectedBookingServiceIds.has('other')) {
        const otherVal = (document.getElementById('bookOtherServiceInput') || {}).value || '';
        if (otherVal.trim().length < 4) {
          goToBookingStep(1);
          showToast("برای «کار دیگر»، مشکلت را کوتاه بنویس.");
          const ta = document.getElementById('bookOtherServiceInput');
          if (ta) ta.focus();
          return;
        }
      }
      const visitChoice = getBookVisitChoice();
      const addressEl = document.getElementById('bookAddressInput');
      const address = addressEl ? addressEl.value.trim() : '';
      if (visitChoice === 'visit' && address.length < 5) {
        goToBookingStep(1);
        showToast("نشانی‌ات را کامل بنویس.");
        if (addressEl) addressEl.focus();
        return;
      }
      const nameInput = document.getElementById("bookNameInput");
      const clientName = nameInput ? nameInput.value.trim() : "";
      const modelInput = document.getElementById("bookModelInput");
      const deviceModel = modelInput ? modelInput.value.trim() : "";
      const phoneInput = document.getElementById("bookPhoneInput");
      const clientPhone = normalizeFaDigits(phoneInput ? phoneInput.value.trim() : "");

      const phoneRegex = /^09[0-9]{9}$/;
      if (!phoneRegex.test(clientPhone)) {
        showToast("شماره موبایلت را درست وارد کن؛ ۱۱ رقم، مثلاً ۰۹۱۲XXXXXXX");
        if (phoneInput) phoneInput.focus();
        return;
      }

      const SERVICE_NAMES = { ssd: 'ارتقای SSD', thermal: 'تعویض خمیر حرارتی و سرویس فن', ram: 'ارتقای رم', mobo: 'تعمیر مادربرد و مدار تغذیه', other: 'کار دیگر' };
      const otherText = ((document.getElementById('bookOtherServiceInput') || {}).value || '').trim();
      const description = [deviceModel && `دستگاه: ${deviceModel}`, selectedBookingServiceIds.has('other') && otherText && `توضیح: ${otherText}`]
        .filter(Boolean).join('\n').slice(0, 1000);
      const btn = document.getElementById("bookSubmitBtn");
      if (btn) btn.disabled = true;
      const result = await submitServiceRequest({
        type: 'onsite', name: clientName, phone: clientPhone,
        category: Array.from(selectedBookingServiceIds).map(id => SERVICE_NAMES[id] || id).join('، ').slice(0, 200),
        description, preferredDate: selectedBookingDateStr, preferredSlot: selectedBookingTimeStr,
        visitChoice, address: visitChoice === 'visit' ? address : undefined
      });
      updateIntakeCheckboxesState();
      if (!result.ok) {
        showFormError('bookSubmitError', result.message);   // F-01: shown once, under the form (a toast covered the button on phones)
        return;
      }
      playHapticSound('success');

      const successCode = document.getElementById("bookSuccessCode");
      const successName = document.getElementById("bookSuccessName");
      const successCount = document.getElementById("bookSuccessServicesCount");
      const successTime = document.getElementById("bookSuccessTime");
      const successLine = document.getElementById("bookSuccessLine");
      const officeRow = document.getElementById("bookSuccessOfficeRow");

      if (successCode) successCode.textContent = result.code;
      document.getElementById('bookSuccessPanel').classList.toggle('hidden', !result.newPanel);
      if (successName) successName.textContent = clientName;
      if (successCount) successCount.textContent = `${faNum(selectedBookingServiceIds.size)} مورد`;
      if (successTime) successTime.textContent = `${selectedBookingDateStr} — زمان پیشنهادی`;
      if (successLine) successLine.textContent = visitChoice === 'visit'
        ? 'کارشناس برای قطعی کردن زمان و نشانی با تو تماس می‌گیرد.'
        : 'کارشناس برای قطعی کردن زمان با تو تماس می‌گیرد؛ تا آن موقع لطفاً به دفتر نیا.';
      if (officeRow) officeRow.classList.toggle('hidden', visitChoice === 'visit');

      goToBookingStep(4);
      showToast("درخواستت ثبت شد ✓");
    }

    function updateAiKeySettingsStatus() {
      const input = document.getElementById("userCustomApiKeyInput");
      const migrationNotice = document.getElementById("legacyApiKeyMigrationNotice");
      if (input) input.value = "";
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
      if (/\s/.test(value)) return false;   // the URL parser quietly accepts "https:// a b"
      try { const u = new URL(value); return u.protocol === "https:" && !!u.hostname; } catch (_) { return false; }
    }

    function renderAiKeyStatus() {
      const statusText = document.getElementById("apiKeyStatusText");
      if (!statusText) return;

      if (getEffectiveApiKey() && aiKeyRejected) {
        statusText.textContent = "کلید پذیرفته نشد";
        statusText.className = "text-rose-500 dark:text-rose-400 font-bold";
      } else if (getEffectiveApiKey() && aiUnreachable) {
        statusText.textContent = "سرویس در دسترس نیست";
        statusText.className = "text-rose-500 dark:text-rose-400 font-bold";
      } else if (getEffectiveApiKey()) {
        statusText.textContent = `کلید فعال است: ${(AI_PROVIDERS[aiConfig.provider] || AI_PROVIDERS.openai).name} (تا بستن صفحه)`;
        statusText.className = "text-brand-blue font-bold";
      } else if (legacyGeminiKeyPendingRemoval) {
        statusText.textContent = "کلید قدیمی ذخیره‌شده استفاده نمی‌شود";
        statusText.className = "text-brand-blue font-bold";
      } else {
        statusText.textContent = "راهنمای خود سایت فعال است";
        statusText.className = "text-emerald-700 dark:text-emerald-400 font-bold";
      }
    }

    function openAiSettingsModal(silent = false) {
      if (!silent) playHapticSound('click');
      const modal = document.getElementById("aiSettingsModal");
      if (!modal) return;
      modal.classList.remove("hidden");
      modal.classList.add("grid");
      layerOpen(modal, document.activeElement);
      lockBodyScroll();
      updateAiKeySettingsStatus();
    }

    function closeAiSettingsModal() {
      const modal = document.getElementById("aiSettingsModal");
      const input = document.getElementById("userCustomApiKeyInput");
      if (input) input.value = "";
      if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("grid");
        layerClose(modal);
      }
      unlockBodyScroll();
    }

    function saveCustomApiKey() {
      const input = document.getElementById("userCustomApiKeyInput");
      const val = input ? input.value.trim() : "";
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
      aiUnreachable = false;
      updateAiKeySettingsStatus();
      if (val) {
        showToast("کلید ذخیره شد؛ با بستن یا بارگذاری دوبارهٔ صفحه پاک می‌شود.");
      } else {
        showToast("کلید پاک شد. کلید قدیمی هم استفاده نمی‌شود.");
      }
      closeAiSettingsModal();
    }

    function removeLegacyGeminiKeyAfterConfirmation() {
      try {
        localStorage.removeItem(GEMINI_API_KEY_STORAGE_KEY);
      } catch (e) {}
      legacyGeminiKeyPendingRemoval = storageContainsLegacyGeminiKey();
      updateAiKeySettingsStatus();
      return !legacyGeminiKeyPendingRemoval;
    }

    function confirmLegacyApiKeyRemoval() {
      if (removeLegacyGeminiKeyAfterConfirmation()) {
        showToast("کلید قدیمی پاک شد.");
        closeAiSettingsModal();
      } else {
        showToast("کلید قدیمی پاک نشد؛ نگران نباش، سایت از آن استفاده نمی‌کند.");
      }
    }

    function dismissLegacyApiKeyMigration() {
      legacyGeminiKeyPromptDismissedThisPage = true;
      closeAiSettingsModal();
    }

    function clearCustomApiKey() {
      aiSessionKey.set("");
      const removed = removeLegacyGeminiKeyAfterConfirmation();
      const input = document.getElementById("userCustomApiKeyInput");
      if (input) input.value = "";
      showToast(removed ? "کلیدها پاک شدند." : "کلید پاک شد. کلید قدیمی پاک نشد، ولی سایت از آن استفاده نمی‌کند.");
      closeAiSettingsModal();
    }

    function openTrackingModal() {
      playHapticSound('click');
      const modal = document.getElementById("trackingModal");
      if (!modal) return;
      modal.classList.remove("hidden");
      modal.classList.add("grid");
      layerOpen(modal, document.activeElement);
      lockBodyScroll();
    }

    /* QA-3 (G-01): privacy notice, terms and cookie policy in one dialog; #privacy, #terms and #cookies open it. */
    const LEGAL_TABS = ['privacy', 'terms', 'cookies'];
    function openLegalModal(tab) {
      const modal = document.getElementById('legalModal');
      if (!modal) return;
      const t = document.getElementById('legalTab-' + (LEGAL_TABS.includes(tab) ? tab : 'privacy'));
      if (t) tabSelect(t, false);
      modal.classList.remove('hidden');
      modal.classList.add('grid');
      layerOpen(modal, document.activeElement);
      lockBodyScroll();
    }
    function closeLegalModal() {
      const modal = document.getElementById('legalModal');
      if (!modal || modal.classList.contains('hidden')) return;
      modal.classList.add('hidden');
      modal.classList.remove('grid');
      layerClose(modal);
      if (LEGAL_TABS.includes(location.hash.slice(1))) history.replaceState(null, '', location.pathname + location.search);
      unlockBodyScroll();
    }
    function legalFromHash() {
      const tab = location.hash.slice(1);
      if (LEGAL_TABS.includes(tab)) openLegalModal(tab);
    }

    function openTrackingModalWithCode(code, last4) {
      closeBookingModal();
      openTrackingModal();
      const input = document.getElementById("trackingSearchInput");
      const last4Input = document.getElementById("trackingLast4Input");
      if (input) input.value = code || '';
      if (last4Input) last4Input.value = last4 || '';
      if (code && last4) searchTrackingTicket();
    }

    function closeTrackingModal() {
      const modal = document.getElementById("trackingModal");
      if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("grid");
        layerClose(modal);
      }
      unlockBodyScroll();
    }

    // C-1208 / C-1209: server status → customer wording and progress step (ثبت · کارشناس · در حال انجام · تمام)
    const TRACK_STATUS = {
      new: ['ثبت شد؛ منتظر کارشناس', 1], assigned: ['کارشناس درخواستت را برداشت', 2], in_progress: ['در حال انجام', 3],
      waiting_customer: ['منتظر تو هستیم', 3], escalated: ['به کارشناس ارشد سپرده شد', 2],
      appointment_scheduled: ['نوبت حضوری هماهنگ شد', 3], resolved: ['تمام شد', 4], cancelled: ['لغو شد', 0]
    };
    const APPOINTMENT_KIND = { office: 'آوردن دستگاه به دفتر', onsite: 'مراجعهٔ کارشناس' };
    let trackingBusy = false;

    async function searchTrackingTicket() {
      if (trackingBusy) return;
      playHapticSound('click');
      const input = document.getElementById("trackingSearchInput");
      const last4Input = document.getElementById("trackingLast4Input");
      const val = normalizeFaDigits(input ? input.value : "").trim().toUpperCase();
      const last4 = normalizeFaDigits(last4Input ? last4Input.value : "").trim();

      if (!val) {
        showToast("کد پیگیری را وارد کن.");
        return;
      }
      if (!/^\d{4}$/.test(last4)) {
        showToast("۴ رقم آخر موبایلت را وارد کن.");
        if (last4Input) last4Input.focus();
        return;
      }

      const card = document.getElementById("trackingResultCard");
      const deviceTitle = document.getElementById("trackDeviceTitle");
      const statusBadge = document.getElementById("trackStatusBadge");
      const techNotes = document.getElementById("trackTechnicianNotes");
      const apptRow = document.getElementById("trackAppointmentRow");
      const apptText = document.getElementById("trackAppointmentText");
      const progressBar = document.getElementById("trackProgressBar");
      const labels = [1, 2, 3, 4].map(i => document.getElementById(`stepLabel${i}`));

      let r = null;
      trackingBusy = true;
      try { r = await apiCall('/api/requests/track', { code: val, last4 }); } catch (_) {}
      trackingBusy = false;

      if (!r || (r.status !== 200 && r.status !== 404)) {
        if (card) card.classList.add("hidden");
        showToast("الان نمی‌توانیم وضعیت را ببینیم؛ کمی بعد دوباره امتحان کن.");
        return;
      }
      if (card) card.classList.remove("hidden");
      if (deviceTitle) deviceTitle.textContent = `درخواست ${val}`;
      if (apptRow) apptRow.classList.add("hidden");
      // W1-8: the old local dispute row (browser credits) is not read here any more; Part D replaces it

      if (r.status === 404 || !r.data || !TRACK_STATUS[r.data.status]) {
        if (statusBadge) statusBadge.textContent = "درخواستی پیدا نشد";
        if (techNotes) techNotes.textContent = "با این کد و شماره درخواستی پیدا نکردیم؛ یک بار دیگر بررسی کن.";
        if (progressBar) progressBar.style.width = "0%";
        labels.forEach(el => { if (el) el.className = "text-brand-gray"; });
        return;
      }

      const [statusText, step] = TRACK_STATUS[r.data.status];
      if (statusBadge) statusBadge.textContent = statusText;
      if (techNotes) techNotes.textContent = r.data.publicNote || '—';
      if (r.data.appointment && r.data.appointment.at && apptRow && apptText) {
        const when = new Date(r.data.appointment.at).toLocaleString('fa-IR', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Tehran' });
        apptText.textContent = [APPOINTMENT_KIND[r.data.appointment.kind], when].filter(Boolean).join(' · ');
        apptRow.classList.remove("hidden");
      }
      if (progressBar) progressBar.style.width = `${step * 25}%`;
      labels.forEach((el, i) => {
        if (el) el.className = i + 1 < step || step === 4 ? "text-emerald-500 font-bold" : i + 1 === step ? "text-brand-blue font-bold" : "text-brand-gray";
      });
      showToast(`وضعیت درخواست ${val} ✓`);
    }

    /* SSD Speed Booster Benchmark Logic */
    function setStorageBenchmark(type) {
      playHapticSound('click');
      const btnHdd = document.getElementById("benchBtnHdd");
      const btnSata = document.getElementById("benchBtnSata");
      const btnNvme = document.getElementById("benchBtnNvme");

      const activeClass = "px-4 py-1.5 rounded-full text-xs font-bold transition bg-white dark:bg-brand-dark text-brand-blue shadow-sm";
      const inactiveClass = "px-4 py-1.5 rounded-full text-xs font-bold transition text-brand-gray hover:text-brand-dark dark:hover:text-white";

      btnHdd.className = inactiveClass;
      btnSata.className = inactiveClass;
      btnNvme.className = inactiveClass;

      const bootEl = document.getElementById("benchBootTime");
      const appEl = document.getElementById("benchAppTime");
      const readEl = document.getElementById("benchReadSpeed");

      const bootBar = document.getElementById("benchBootBar");
      const appBar = document.getElementById("benchAppBar");
      const readBar = document.getElementById("benchReadBar");

      const bootDiff = document.getElementById("benchBootDiff");
      const appDiff = document.getElementById("benchAppDiff");
      const readDiff = document.getElementById("benchReadDiff");

      if (type === 'hdd') {
        btnHdd.className = activeClass;
        bootEl.textContent = "۵۵ ثانیه";
        appEl.textContent = "۱۸.۵ ثانیه";
        readEl.textContent = "۱۱۰ MB/s";
        bootBar.style.width = "18%";
        appBar.style.width = "15%";
        readBar.style.width = "8%";
        bootDiff.textContent = "مبنای مقایسه";
        appDiff.textContent = "مبنای مقایسه";
        readDiff.textContent = "مبنای مقایسه";
      } else if (type === 'sata') {
        btnSata.className = activeClass;
        bootEl.textContent = "۱۴ ثانیه";
        appEl.textContent = "۴.۲ ثانیه";
        readEl.textContent = "۵۵۰ MB/s";
        bootBar.style.width = "75%";
        appBar.style.width = "72%";
        readBar.style.width = "40%";
        bootDiff.textContent = "حدود ۴ برابر سریع‌تر از هارد معمولی";
        appDiff.textContent = "حدود ۴ برابر سریع‌تر";
        readDiff.textContent = "۵ برابر سریع‌تر";
      } else {
        btnNvme.className = activeClass;
        bootEl.textContent = "۷ ثانیه";
        appEl.textContent = "۲.۴ ثانیه";
        readEl.textContent = "۵,۰۰۰ MB/s";
        bootBar.style.width = "95%";
        appBar.style.width = "90%";
        readBar.style.width = "95%";
        bootDiff.textContent = "حدود ۸ برابر سریع‌تر از هارد معمولی";
        appDiff.textContent = "حدود ۸ برابر سریع‌تر";
        readDiff.textContent = "حدود ۴۵ برابر سریع‌تر";
      }
    }

    function runBottleneckSimulation() {
      const cpu = document.getElementById("simCpu") ? document.getElementById("simCpu").value : "mid";
      const ram = document.getElementById("simRam") ? document.getElementById("simRam").value : "8";
      const storage = document.getElementById("simStorage") ? document.getElementById("simStorage").value : "hdd";

      const scoreEl = document.getElementById("simScoreVal");
      const pillEl = document.getElementById("simStatusPill");
      const titleEl = document.getElementById("simBottleneckTitle");
      const descEl = document.getElementById("simBottleneckDesc");
      const projEl = document.getElementById("simUpgradeProjectedScore");
      const projLabelEl = document.getElementById("simUpgradeLabel");

      const { score, bottleneckType } = bottleneckScore(cpu, ram, storage);
      if (scoreEl) scoreEl.textContent = `${score.toLocaleString("fa-IR")}٪`;

      const TEXT = {
        storage: ["هارد مکانیکی احتمالاً سیستمت را کند کرده", "با عوض کردن هارد مکانیکی با SSD، معمولاً بالا آمدن ویندوز و باز شدن برنامه‌ها خیلی سریع‌تر می‌شود.", "bg-amber-500/10 text-amber-500"],
        ram: ["رم کم احتمالاً سیستمت را کند کرده", "با ۴ گیگابایت رم، باز بودن چند برنامه با هم سیستم را کند می‌کند؛ رم بیشتر معمولاً کمک می‌کند.", "bg-amber-500/10 text-amber-500"],
        cpu: ["پردازندهٔ قدیمی احتمالاً سیستمت را کند کرده", "پردازنده‌های نسل‌های قدیمی برای ویندوز و برنامه‌های جدید کند هستند؛ گاهی ارتقای پردازنده یا خود سیستم لازم است.", "bg-blue-500/10 text-blue-500"],
        balanced: ["قطعه‌های سیستمت با هم هماهنگ‌اند", "در این ترکیب، قطعهٔ مشخصی جلوی سرعت را نگرفته. اگر باز هم کندی داری، شاید مشکل نرم‌افزاری باشد؛ عیب‌یاب هوشمند را امتحان کن.", "bg-emerald-500/10 text-emerald-500"]
      }[bottleneckType];
      if (titleEl) titleEl.textContent = TEXT[0];
      if (descEl) descEl.textContent = TEXT[1];
      if (pillEl) {
        pillEl.textContent = "امتیاز تقریبی سیستم";
        pillEl.className = `text-[10px] font-bold px-2.5 py-0.5 rounded-full ${TEXT[2]} mb-1 inline-block`;
      }
      const projected = bottleneckProjectedScore(cpu, ram, storage);
      if (projLabelEl) projLabelEl.textContent = projected === null ? "ارتقای ضروری لازم نیست" : "اگر این قطعه را ارتقا بدهی، تقریباً:";
      if (projEl) {
        projEl.textContent = projected === null ? "" : `${projected.toLocaleString("fa-IR")}٪`;
        projEl.hidden = projected === null;
      }
    }

    /* Illustrative formula only (not a measurement). Returns score 25..98 and the first weak part found. */
    function bottleneckScore(cpu, ram, storage) {
      let score = 90;
      let bottleneckType = "balanced";
      if (storage === "hdd") { score -= 45; bottleneckType = "storage"; }
      else if (storage === "sata") { score -= 15; }
      if (ram === "4") { score -= 30; if (bottleneckType === "balanced") bottleneckType = "ram"; }
      else if (ram === "8") { score -= 10; }
      if (cpu === "old") { score -= 20; if (bottleneckType === "balanced") bottleneckType = "cpu"; }
      else if (cpu === "mid") { score -= 5; }
      return { score: Math.max(25, Math.min(98, score)), bottleneckType };
    }

    /* D-06: same formula with only the detected bottleneck upgraded to the best option; null when balanced. */
    function bottleneckProjectedScore(cpu, ram, storage) {
      const { bottleneckType } = bottleneckScore(cpu, ram, storage);
      if (bottleneckType === "storage") return bottleneckScore(cpu, ram, "nvme").score;
      if (bottleneckType === "ram") return bottleneckScore(cpu, "16", storage).score;
      if (bottleneckType === "cpu") return bottleneckScore("new", ram, storage).score;
      return null;
    }

    /* Remote Modal Handlers */
    function openRemoteModal() {
      playHapticSound('click');
      const modal = document.getElementById("remoteModal");
      if (!modal) return;
      const formView = document.getElementById("remoteFormView");
      const successView = document.getElementById("remoteSuccessView");
      if (formView) formView.classList.remove("hidden");
      if (successView) successView.classList.add("hidden");
      renderPresence();
      modal.classList.remove("hidden");
      modal.classList.add("grid");
      layerOpen(modal, document.activeElement);
      lockBodyScroll();
    }

    function closeRemoteModal() {
      const modal = document.getElementById("remoteModal");
      if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("grid");
        layerClose(modal);
      }
      unlockBodyScroll();
    }

    function normalizeFaDigits(str) {
      return (str || "")
        .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
        .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
    }

    async function handleRemoteSubmit(e) {
      e.preventDefault();
      showFormError('remoteSubmitError', '');

      const nameEl = document.getElementById("remoteNameInput");
      const phoneEl = document.getElementById("remotePhoneInput");
      const osEl = document.getElementById("remoteOsSelect");
      const catEl = document.getElementById("remoteCategorySelect");
      const toolEl = document.getElementById("remoteToolSelect");
      const problemEl = document.getElementById("remoteProblemInput");
      const channelEl = document.getElementById("remoteChannelSelect");
      const consentEl = document.getElementById("remoteConsentCheck");

      const clientName = nameEl ? nameEl.value.trim() : "";
      const phone = normalizeFaDigits(phoneEl ? phoneEl.value.trim() : "");
      const osLabel = osEl ? osEl.value : "سایر / نمی‌دانم";
      const category = catEl ? catEl.value : "سایر";
      const tool = toolEl ? toolEl.value : "";
      const problem = problemEl ? problemEl.value.trim() : "";
      const channel = channelEl ? channelEl.value : "تماس تلفنی";

      if (!/^09[0-9]{9}$/.test(phone)) {
        showToast("شماره موبایلت را درست وارد کن؛ ۱۱ رقم، مثلاً ۰۹۱۲XXXXXXX");
        if (phoneEl) phoneEl.focus();
        return;
      }
      if (!consentEl || !consentEl.checked) {
        showToast("برای ثبت درخواست، تیک اجازهٔ اتصال را بزن.");
        return;
      }

      const TOOL_KEYS = { 'AnyDesk': 'anydesk', 'درسان‌دسک (DorsanDesk)': 'dorsandesk' };
      const CONTACT_KEYS = { 'تماس تلفنی': 'phone', 'واتساپ': 'whatsapp', 'تلگرام': 'telegram', 'بله': 'bale' };
      const btn = document.getElementById("remoteSubmitBtn");
      if (btn) btn.disabled = true;
      const result = await submitServiceRequest({
        type: 'remote', name: clientName, phone, os: osLabel, category, tool: TOOL_KEYS[tool] || 'unknown',
        contactMethod: CONTACT_KEYS[channel] || 'phone', consent: true, description: problem
      });
      if (btn) btn.disabled = false;
      if (!result.ok) {
        showFormError('remoteSubmitError', result.message);   // F-01: shown once, under the form (a toast covered the button on phones)
        return;
      }
      const code = result.code;

      const codeEl = document.getElementById("remoteSuccessCode");
      const nextEl = document.getElementById("remoteSuccessNext");
      const handoffEl = document.getElementById("remoteSuccessHandoff");
      if (codeEl) codeEl.textContent = code;
      document.getElementById('remoteSuccessPanel').classList.toggle('hidden', !result.newPanel);

      if (nextEl) {
        nextEl.textContent = 'هر وقت کارشناسی آنلاین باشد، از راهی که انتخاب کردی با تو در ارتباط می‌شود. این کد را نگه دار.';
      }

      // DL: where to get the remote app the customer chose (both apps when they chose «نمی‌دانم»)
      const REMOTE_APPS = {
        'AnyDesk': { name: 'AnyDesk', url: 'https://anydesk.com/en/all-platforms', line: 'وقتی کارشناس تماس گرفت، AnyDesk را از سایت رسمی‌اش نصب کن.' },
        'درسان‌دسک (DorsanDesk)': { name: 'درسان‌دسک', url: 'https://dorsandesk.ir/', line: 'وقتی کارشناس تماس گرفت، درسان‌دسک را از سایت رسمی‌اش نصب کن.' }
      };
      const toolLine = document.getElementById("remoteSuccessTool");
      const downloads = document.getElementById("remoteSuccessDownloads");
      if (toolLine && downloads) {
        const chosen = REMOTE_APPS[tool];
        toolLine.textContent = chosen ? chosen.line : 'وقتی کارشناس تماس گرفت، برنامه‌ای را که می‌گوید از سایت رسمی‌اش نصب کن.';
        downloads.innerHTML = (chosen ? [chosen] : Object.values(REMOTE_APPS))
          .map(a => `<a class="pp-dl" href="${a.url}" target="_blank" rel="noopener noreferrer">دانلود ${a.name}<span class="sr-only"> (در صفحهٔ تازه باز می‌شود)</span></a>`).join('');
      }

      if (handoffEl) {
        const summary = `درخواست پشتیبانی ریموت ${code}%0Aنام: ${encodeURIComponent(clientName)}%0Aموبایل: ${phone}%0Aسیستم: ${encodeURIComponent(osLabel)}%0Aمشکل: ${encodeURIComponent(category)} — ${encodeURIComponent(problem)}%0Aابزار: ${encodeURIComponent(tool)}`;
        let html = "";
        if (SITE_CONTACT.whatsapp) {
          html += `<a href="https://wa.me/${SITE_CONTACT.whatsapp}?text=${summary}" target="_blank" rel="noopener noreferrer" class="px-3.5 py-2 rounded-full bg-green-500/10 text-green-600 dark:text-green-400 text-[11px] font-bold hover:bg-green-500/20 transition">ارسال همین درخواست در واتساپ</a>`;
        }
        if (SITE_CONTACT.telegram) {
          html += `<a href="https://t.me/${SITE_CONTACT.telegram}" target="_blank" rel="noopener noreferrer" class="px-3.5 py-2 rounded-full bg-sky-500/10 text-sky-600 dark:text-sky-400 text-[11px] font-bold hover:bg-sky-500/20 transition">ادامه در تلگرام</a>`;
        }
        handoffEl.innerHTML = html;
      }

      const formView = document.getElementById("remoteFormView");
      const successView = document.getElementById("remoteSuccessView");
      if (formView) formView.classList.add("hidden");
      if (successView) successView.classList.remove("hidden");
      if (successView) successView.querySelector('h3')?.focus();   // W1-14: the form is gone, focus moves to the success heading
      playHapticSound("success");
      showToast("درخواستت ثبت شد ✓");
    }

    /* FAQ Accordion Toggle */
    /* F-13: آکاردئون پرسش‌های متداول — وضعیت اعلام‌شده به صفحه‌خوان + باز/بستهٔ نرم */
    function toggleFaq(btn) {
      playHapticSound('click');
      const answer = btn.nextElementSibling;
      const icon = btn.querySelector(".faq-icon");
      if (!answer) return;
      // W1-16: a toggle during the previous animation would let that animation's finish handler hide the answer again
      if (answer._faqAnim) { answer._faqAnim.cancel(); answer._faqAnim = null; answer.style.overflow = ""; answer.style.height = ""; }

      const isOpen = btn.getAttribute("aria-expanded") === "true";
      const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const setState = (open) => {
        btn.setAttribute("aria-expanded", String(open));
        if (icon) icon.classList.toggle("rotate-180", open);
      };

      if (!isOpen) {
        answer.classList.remove("hidden");
        if (reduceMotion || typeof answer.animate !== "function") { setState(true); return; }
        answer.style.overflow = "hidden";
        const target = answer.scrollHeight;
        const anim = answer.animate(
          [{ height: "0px" }, { height: target + "px" }],
          { duration: 220, easing: "ease-out" }
        );
        answer._faqAnim = anim;
        anim.onfinish = () => { answer._faqAnim = null; answer.style.overflow = ""; answer.style.height = ""; };
        setState(true);
      } else {
        if (reduceMotion || typeof answer.animate !== "function") {
          answer.classList.add("hidden"); setState(false); return;
        }
        answer.style.overflow = "hidden";
        const current = answer.getBoundingClientRect().height;
        const anim = answer.animate(
          [{ height: current + "px" }, { height: "0px" }],
          { duration: 180, easing: "ease-in" }
        );
        answer._faqAnim = anim;
        anim.onfinish = () => {
          answer._faqAnim = null;
          answer.classList.add("hidden");
          answer.style.overflow = ""; answer.style.height = "";
        };
        setState(false);
      }
    }

    /* Initialization on Page Load */
    window.addEventListener("DOMContentLoaded", () => {
      // Header Dynamic Glass Effect on Scroll
      window.addEventListener("scroll", () => {
        const header = document.getElementById("mainHeader");
        if (!header) return;
        if (window.scrollY > 15) {
          header.classList.add("frosted-glass-scrolled");
        } else {
          header.classList.remove("frosted-glass-scrolled");
        }
      }, { passive: true });

      initShopHours();
      loadCustomerSession();   // B
      initLoginMenu();         // L
      initR1Home();
      renderPresence();
      initDropZone();            // F-06: drag & drop روی ناحیهٔ بارگذاری تصویر
      // W1-8: the old local credits code (browser storage) no longer runs on load; Part D replaces it
      setInterval(renderPresence, 60000);   // S5: refreshed from the presence API
      runBottleneckSimulation();
      updateDiagnosticReport();
      updateBookingServiceCardsUI();

      // R1: saved theme, or auto = the device setting
      initializeTheme();

      // Close modals when clicking backdrop
      [
        { id: "remoteModal", close: closeRemoteModal },
        { id: "bookingModal", close: closeBookingModal },
        { id: "trackingModal", close: closeTrackingModal },
        { id: "aiSettingsModal", close: closeAiSettingsModal },
        { id: "legalModal", close: closeLegalModal }
      ].forEach(({ id, close }) => {
        const el = document.getElementById(id);
        if (el) {
          el.addEventListener("click", (e) => {
            if (e.target === el) close();
          });
        }
      });

      // Escape key listener
      window.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          // W1-15: an open dropdown in the remote form closes first; the form stays
          const openDrop = MODAL_DROPDOWNS.find(k => { const m = document.getElementById(k + '-menu'); return m && !m.classList.contains('hidden'); });
          if (openDrop) { closeModalDropdown(openDrop); document.getElementById(openDrop + '-trigger')?.focus(); return; }
          // W2 task 13: only the top layer closes (W1-2 and QA-3: the code popup and the legal window over a form are top layers)
          const top = layerTop();
          if (top) return LAYER_CLOSE[top.id]();
          ['cpu', 'ram', 'storage'].forEach(closeCustomDropdown);
          closeMobileMenu();
        }
      });

      // Click outside to close custom dropdowns (bottleneck + remote modal)
      document.addEventListener("click", (e) => {
        ['cpu', 'ram', 'storage'].forEach(t => {
          const cap = capitalize(t);
          const container = document.getElementById(`customDrop${cap}Container`);
          if (container && !container.contains(e.target)) {
            closeCustomDropdown(t);
          }
        });
        (typeof MODAL_DROPDOWNS !== 'undefined' ? MODAL_DROPDOWNS : []).forEach(key => {
          const container = document.getElementById(key + 'Container');
          if (container && !container.contains(e.target)) closeModalDropdown(key);
        });
      });
      // W2 5.6: the portal links follow the shown language (added last, so the P2/P3 call order before it is unchanged)
      window.addEventListener('pp:languagechange', renderPortalLinks);
    });

    if (legacyGeminiKeyPendingRemoval) {
      document.addEventListener("DOMContentLoaded", () => {
        if (legacyGeminiKeyPendingRemoval && !legacyGeminiKeyPromptDismissedThisPage) {
          openAiSettingsModal(true);
        }
      }, { once: true });
    }

    /* QA-1: former inline handlers with code of their own (CSP without 'unsafe-inline'). */
    function aiImageDropKeydown(event) {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); document.getElementById('aiImageFileInput').click(); }
    }
    function trackFromRemoteSuccess() {
      const c = document.getElementById('remoteSuccessCode').textContent;
      closeRemoteModal(); openTrackingModalWithCode(c, lastSubmittedLast4);
    }
    function trackFromBookingSuccess() {
      openTrackingModalWithCode(document.getElementById('bookSuccessCode').textContent, lastSubmittedLast4);
    }
    function bookingStep1Next() {
      if (selectedBookingServiceIds.size) goToBookingStep(2); else showToast('حداقل یک مورد را انتخاب کن.');
    }
    function dimLabelWhenUnchecked(input) {
      input.closest('label').classList.toggle('opacity-60', !input.checked);
    }
    // stopImmediatePropagation: the page's own Escape listener sits on document too (after actions.js's).
    function phoneCodeKeydown(event) {
      if (event.key === 'Escape') { event.stopImmediatePropagation(); closePhoneCode(false); }
    }
