/* Poshtiban PC — page script (moved out of پشتیبان_رایانه.html in QA-1). Event handlers are data-on*="…" attributes
   run by actions.js. Classic script: top-level functions are globals the attributes and the tests call. */
    /* w2:helpers:start (tools/test_site_i18n.mjs runs this block on its own) */
    /* W2 5.1/5.7: interface text comes from fa.js / en.js through the guarded accessor: a missing i18n.js or fa.js gives '' and
       never throws. Keys and their Persian live in assets/i18n/fa.js; English in assets/i18n/en.js. */
    function K(key) { return key; }
    function T(key, params) {
      const I = window.PoshtibanI18n;
      try { return I && typeof I.t === 'function' ? I.t(key, params) : ''; } catch (_) { return ''; }
    }
    // the language shown now ('fa' unless an English attempt was applied)
    function curLang() {
      const I = window.PoshtibanI18n;
      try { return I && typeof I.shown === 'function' && I.shown() === 'en' ? 'en' : 'fa'; } catch (_) { return 'fa'; }
    }
    // W2 5.5: one number helper (replaces both faNum definitions). fmtNum's lang picks the digits; fmtToman and fmtHours take no lang:
    // the words around a number (Toman, hours) always come from the shown language's table.
    function fmtNum(n, lang) { return Number(n).toLocaleString((lang || curLang()) === 'en' ? 'en-US' : 'fa-IR'); }
    function fmtToman(n) { return T('unit.toman', { n: fmtNum(n) }); }
    function fmtHours() { return T('office.hours.text'); }
    // W2 5.8: codes the site already handles. Only these may pick a message or flow; any other code counts as none.
    // CUSTOMERS_ONLY (403, a signed-in staff browser) has its own key; its Persian text equals the old «invalid» text (audit:W1A-01).
    const API_CODE_KEYS = { PHONE_CODE_REQUIRED: K('api.error.auth'), NOT_FOUND: K('api.error.notfound'), CUSTOMERS_ONLY: K('api.error.customersOnly'), PHONE_NEEDED: K('api.error.phoneNeeded'), NOT_ENOUGH_CREDITS: K('api.error.notEnoughCredits'), INVALID_SERVICES: K('svc.changed'),
      HUMAN_CHECK_FAILED: K('humancheck.failed') };
    // W2 5.8 outcome table: result = {status, code, timedOut, aborted, networkError, offlineHint}; null = silent (our own cancellation).
    // navigator.onLine is only a hint here: it picks the wording after a request has really failed, never stops one.
    function apiErrorMessageKey(result) {
      const r = result || {};
      if (r.timedOut) return K('api.error.timeout');
      if (r.aborted) return null;
      if (r.networkError) return r.offlineHint ? K('api.error.offline') : K('api.error.connection');
      if (typeof r.code === 'string' && Object.prototype.hasOwnProperty.call(API_CODE_KEYS, r.code)) return API_CODE_KEYS[r.code];
      const s = r.status;
      if (s === 408 || s === 504) return K('api.error.timeout');
      if (s === 400 || s === 422) return K('api.error.invalid');
      if (s === 401) return K('api.error.auth');
      if (s === 403) return K('api.error.forbidden');
      if (s === 404) return K('api.error.notfound');
      if (s === 409) return K('api.error.conflict');
      if (s === 413) return K('api.error.toolarge');
      if (s === 429) return K('api.error.busy');
      if (s >= 500 && s <= 599) return K('api.error.unavailable');
      return K('api.error.generic');   // 1xx/3xx, other 4xx, a 2xx that isn't the expected answer, malformed JSON, anything else
    }
    // A failed apiCall (thrown) or a response, as the table's input. The server's message is read only as a whitelisted code.
    function apiResult(r, err) {
      if (err) return { timedOut: !!err.timedOut, aborted: !!err.aborted, networkError: !!err.networkError, offlineHint: !!err.offlineHint };
      const code = r && r.data && typeof r.data === 'object' ? r.data.message : undefined;
      return { status: r ? r.status : undefined, code: typeof code === 'string' ? code : undefined };
    }
    /* w2:helpers:end */
    /* Selected Diagnostics & Vision State */
    let selectedDiagDeviceType = K('diag.device.laptop');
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
      custom:     { name: "", key: K('ai.provider.custom'), format: "openai",    base: "",                                                        model: "" }
    };
    const AI_TIMEOUT_MS = 20000;   // overall deadline per question, the one retry included; a filtered connection can stall for minutes, then the built-in guide answers
    // service, address and model are not secret, but like the key they live only in page memory
    // IRAN-01: no service is preselected (OpenAI is the one most often unreachable from Iran); the visitor picks one
    const aiConfig = { provider: "", base: "", model: "" };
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
    // Memory for TEXT calls only (the photo call has no guide answer, so it always tries): '' | 'unreachable' | 'rejected'.
    // Page memory only; cleared by "try again" and when the AI settings are saved.
    let aiTextSkip = '';
    // After 3 s without an answer onTrying() runs (the "trying the AI" line). skip() abandons the call: signal aborts, onTrying never runs.
    function aiTrying(onTrying) {
      const ctrl = new AbortController();
      const fire = () => { if (guideReady()) onTrying(); else timer = setTimeout(fire, 500); };   // still loading the guide: no AI is being tried yet
      let timer = setTimeout(fire, 3000);
      return { signal: ctrl.signal, skip: () => { clearTimeout(timer); ctrl.abort(); }, done: () => clearTimeout(timer) };
    }
    // The line under a guide answer that follows a remembered "unreachable" failure, with the link that clears the memory.
    function aiNoteHtml() {
      if (aiTextSkip !== 'unreachable') return '';
      return `<p class="mt-3 text-xs text-brand-gray" data-ai-note>${mdEscape(T('ai.note.unreachable'))} <button type="button" class="pp-tap px-1 underline font-bold text-brand-blue" data-onclick="aiRetryLive()">${mdEscape(T('ai.note.retry'))}</button></p>`;
    }
    function aiRetryLive() {
      if (aiTextSkip !== 'unreachable') return;   // an old link must not clear a rejection: the rejected key is not sent again until the settings are saved
      aiTextSkip = '';
      document.querySelectorAll('[data-ai-note] [data-onclick="aiRetryLive()"]').forEach(b => b.remove());
      (document.getElementById('aiChatDrawerInput')?.offsetParent ? document.getElementById('aiChatDrawerInput') : document.getElementById('aiProblemInput'))?.focus();
    }
    // One message for a failed AI call, plus the settings status. Returns true when it showed a message.
    function noteAiFailure(err, isVision = false) {
      const code = String((err && err.message) || "");
      if (code === "AI_SKIPPED" || code === "AI_REMEMBERED") return true;   // the visitor skipped it, or it is not asked again: nothing to say
      if (code === "AUTH_NO_KEY" || code === "GUIDE_PICK" || !getEffectiveApiKey()) return false;
      if (code === "AI_ANSWER_REFUSED") {   // the service worked; its answer was not usable, so the key status stays as it is
        showToast(T('ai.toast.answer.refused'));
        return true;
      }
      if (code === "AI_KEY_REJECTED") {
        aiKeyRejected = true;
        aiTextSkip = 'rejected';   // the photo call too: one rejection stops every call
        renderAiKeyStatus();
        showToast(T('ai.toast.key.rejected'));
        return true;
      }
      if (isVision && code === "AI_REQUEST_REFUSED") {
        showToast(T('ai.toast.vision.refused'));
        return true;
      }
      aiUnreachable = true;
      if (!isVision && code === "AI_UNREACHABLE") aiTextSkip = 'unreachable';
      renderAiKeyStatus();
      showToast(T(err && err.offlineHint ? K('ai.toast.offline') : K('ai.toast.unreachable')));   // navigator.onLine only picks the wording after a real failure (5.8)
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
    // Errors: AUTH_NO_KEY, AI_KEY_REJECTED, AI_REQUEST_REFUSED (other 4xx from the service), AI_UNREACHABLE (offlineHint: the browser said it was
    // offline), AI_SAFETY_WITHHELD (the provider's documented safety signal: never retried, never answered by the guide).
    // opts.signal: the visitor skipped the wait (AI_SKIPPED, nothing else happens). opts.text: a text question; after a remembered
    // failure no request is made (AI_REMEMBERED). The 20 s deadline starts at the first attempt and covers the retry.
    async function callAiApi(req, maxRetries = 1, opts = {}) {
      const currentKey = getEffectiveApiKey();
      if (!currentKey || currentKey.trim() === "") {
        throw new Error("AUTH_NO_KEY");
      }
      if (opts.text && aiTextSkip) throw new Error("AI_REMEMBERED");
      if (aiTextSkip === 'rejected') throw new Error("AI_KEY_REJECTED");   // the photo call too: a rejected key is not sent again until the settings are saved
      // W2 6.3: without the classifier a refusal could not be told from a failure, so no request is made
      const PR = window.PoshtibanProviderResponse;
      if (!PR || typeof PR.classify !== 'function') throw new Error("AI_UNREACHABLE");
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

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);
      if (opts.signal) opts.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
      try {
        for (let attempt = 0; ; attempt++) {
          let response, data = null;
          try {
            if (opts.signal && opts.signal.aborted) throw new Error("aborted");
            response = await fetch(url, { method: "POST", headers, body, signal: ctrl.signal });
            try { data = await response.json(); } catch (_) {}
          } catch (_) {
            if (opts.signal && opts.signal.aborted) throw new Error("AI_SKIPPED");
            const e = new Error("AI_UNREACHABLE");   // blocked, offline or stalled: no second try
            e.offlineHint = navigator.onLine === false;
            throw e;
          }

          // normalise first (W2 6.3), before checkLiveAnswer and before any retry or fallback decision
          const outcome = PR.classify(aiConfig.provider, response.status, data, {});
          if (outcome.kind === "safety") { const e = new Error("AI_SAFETY_WITHHELD"); e.reason = outcome.reason; throw e; }
          if (response.ok) {
            if (outcome.kind !== "answer") throw new Error("AI_UNREACHABLE");
            aiUnreachable = false;
            return outcome.text;
          }
          const status = response.status;
          const said = data !== null && typeof data === "object" ? JSON.stringify(data) : "";
          // a block page (not JSON) or "not available in your country/location" is about reaching the service, not the key
          if (!said || /country|region|territory|location/i.test(said)) throw new Error("AI_UNREACHABLE");
          if (status === 401 || status === 403 || (status === 400 && said.includes("API_KEY_INVALID"))) throw new Error("AI_KEY_REJECTED");
          if ((status === 429 || status >= 500) && attempt < maxRetries) {
            await new Promise(res => { const t = setTimeout(res, 1000); ctrl.signal.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true }); });   // a skip or the deadline ends the wait at once
            continue;
          }
          throw new Error(status >= 400 && status < 500 && status !== 429 ? "AI_REQUEST_REFUSED" : "AI_UNREACHABLE");
        }
      } finally {
        clearTimeout(timer);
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

    let toastTimer = 0;
    function showToast(msg) {
      playHapticSound('click');
      const toast = document.getElementById("toastBox");
      if (!toast) return;
      toast.textContent = msg;
      toast.classList.remove("opacity-0", "pointer-events-none");
      // #toastBox is in <main>, which is inert under an open window or the drawer: the top layer's own status line says it too
      const said = layerTop()?.querySelector('[data-layer-status]');
      if (said) said.textContent = msg;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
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
        .replace(/https:\/\/(?:(?!&lt;|&gt;|&quot;|&#39;)[^\s«»()\[\]<>])+/g, u => {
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
      return aiIsolateLatin(out.join(''), markdownText);
    }
    // Persian text: every run of Latin text ("Task Manager", "Ctrl+Shift+Esc") sits in <bdi>, so punctuation and order stay right.
    // Only text between tags is touched (never inside <a>, <code>, <pre>); entities such as &amp; are skipped.
    function aiIsolateLatin(html, source) {
      if (!/[\u0600-\u06FF]/.test(source)) return html;
      let skip = 0;
      return html.split(/(<[^>]*>)/).map(part => {
        if (part[0] === '<') { const m = part.match(/^<(\/?)(a|code|pre)[\s>]/i); if (m) skip += m[1] ? -1 : 1; return part; }
        return skip > 0 ? part : part.replace(/&#?\w+;|[A-Za-z0-9]+(?:[ .+\-_/:'’][A-Za-z0-9]+)*/g, t => t[0] === '&' || !/[A-Za-z]/.test(t) ? t : `<bdi>${t}</bdi>`);
      }).join('');
    }

    /* AI2: the built-in guide (assets/js/ai/local-guide.js) answers in the main tool and in the chat drawer. Each place
       keeps its own conversation in page memory; nothing is stored or sent anywhere, except what saveGuideQuestion sends. */
    let aiLangChoice = 'auto';                       // 'auto' | 'fa' | 'en'
    // W2 12 (owner decision 8 (a)): a missing PoshtibanGuide or PoshtibanGuideKB (script blocked or failed) must not stop the rest of this file.
    // Without the guide the AI tool and the drawer show the phone and remote-support fallback (aiGuideDownNode). The guide also builds the live
    // prompt and checks the live answer, so no live request is made without it.
    function guideReady() {
      try {
        return typeof PoshtibanGuide === 'object' && PoshtibanGuide !== null && typeof PoshtibanGuide.createCase === 'function'
          && typeof PoshtibanGuideKB === 'object' && PoshtibanGuideKB !== null && Array.isArray(PoshtibanGuideKB.cards);
      } catch (_) { return false; }
    }
    let aiMainCase = guideReady() ? PoshtibanGuide.createCase() : {};
    let aiDrawerCase = guideReady() ? PoshtibanGuide.createCase() : {};
    // The guide's two files are not page scripts (they would hold up every button on a slow line): the first opened chat or question loads
    // them. Production names them in the config; the offline file has them inline, so there it is ready at once. True when the guide can
    // answer; a failed load is not kept, so the next question tries again.
    let guideLoading = null;
    function loadGuide() {
      if (guideReady()) return Promise.resolve(true);
      if (guideLoading) return guideLoading;
      const cfg = window.POSHTIBAN_CONFIG;
      const files = cfg && Array.isArray(cfg.guide) ? cfg.guide : ['assets/js/ai/guide-knowledge.js', 'assets/js/ai/local-guide.js'];
      const loads = files.map(src => new Promise((resolve, reject) => {
        const el = document.createElement('script');
        el.src = src;
        el.async = false;   // fetched together, run in this order
        el.onload = resolve;
        el.onerror = () => { el.remove(); reject(new Error('GUIDE_LOAD_FAILED')); };
        document.head.appendChild(el);
      }));
      const loaded = Promise.all(loads).then(() => {   // also when it lands after the deadline
        if (!guideReady() || aiMainCase.facts) return;
        aiMainCase = PoshtibanGuide.createCase();
        aiDrawerCase = PoshtibanGuide.createCase();
      });
      const deadline = new Promise(resolve => setTimeout(resolve, AI_TIMEOUT_MS));
      guideLoading = Promise.race([loaded, deadline]).catch(() => {}).then(() => { guideLoading = null; return guideReady(); });
      return guideLoading;
    }
    let aiMainChipList = [];                         // the main tool's chip row: { label, q }
    let aiLastLocalIntent = null;                    // the answered card's service (null: none, or a question)
    let aiLastReply = null;                          // the guide's last reply in the main tool
    // when the guide doesn't know, the main tool offers these common topics as the guide's own numbered choices
    const AI_STARTER_CARDS = ['hw.no_power', 'err.bsod', 'hw.overheat', 'perf.slow_pc', 'safety.liquid', 'net.no_internet'];
    const AI_SOURCE_LOCAL = { fa: 'راهنمای داخلی سایت (بدون هوش مصنوعی)', en: 'Site guide (no AI)' };
    const aiProviderName = () => { const p = AI_PROVIDERS[aiConfig.provider] || AI_PROVIDERS.openai; return p.key ? T(p.key) : p.name; };
    const aiSourceLive = () => T('ai.source.live', { name: aiProviderName() });
    const aiCardTitle = (id, lang) => PoshtibanGuideKB.cards.find(c => c.id === id).body[lang].title;
    const aiDigit = (n, lang) => fmtNum(n, lang === 'fa' ? 'fa' : 'en');
    // the language an answer should be in: the switch, or the question's own language
    // W2 6.2: the button, then the question's own language, then the page language (a question with no letters keeps the case's language)
    const aiReplyLang = (kase, text) => aiLangChoice !== 'auto' ? aiLangChoice
      : PoshtibanGuide.detectLanguage(text, kase.lang || curLang()) === 'en' ? 'en' : 'fa';
    // a reply to the guide's own numbered question goes to the guide, never to the AI service as a bare "۱"
    const aiIsGuidePick = (kase, text) => !!kase.pending && /^([1-9۱-۹]|بله|آره|اره|yes|ok)[.!؟?]*$/i.test(String(text).trim());
    // a live answer that fails PoshtibanGuide.checkLiveAnswer is not shown; the guide answers instead
    function aiCheckedAnswer(text, lang) {
      const check = PoshtibanGuide.checkLiveAnswer(text, lang);
      // W2 6.3: our own secret check is a safety outcome: the live answer is discarded and the guide does not answer in its place
      if (!check.ok) { const e = new Error(check.reason === 'secret' ? "AI_SAFETY_WITHHELD" : "AI_ANSWER_REFUSED"); e.reason = check.reason; throw e; }
      return text;
    }
    const aiIsWithheld = err => !!err && err.message === "AI_SAFETY_WITHHELD";

    // The two ways to get help, for a withheld answer and for a missing guide: a call link and the remote-support button.
    // Built with textContent (translated text never goes through innerHTML).
    function aiHelpNode(inDrawer) {
      const box = document.createElement('div');
      box.className = 'flex flex-wrap gap-2 items-center';
      const call = document.createElement('a');
      call.className = 'pp-ai-ctl';
      call.href = 'tel:+982188972211';
      call.textContent = T('ai.help.call');
      const remote = document.createElement('button');
      remote.type = 'button';
      remote.className = 'pp-ai-ctl';
      remote.setAttribute('data-onclick', inDrawer ? 'toggleAiDrawer(false); openRemoteModal();' : 'openRemoteModal()');
      remote.textContent = T('ai.help.remote');
      box.append(call, remote);
      return box;
    }

    // the answer's steps as numbered plain text (the guide shows steps in chunks: kase.step is where this chunk starts)
    const aiStepsText = (reply, kase) => reply.steps.map((st, i) => `${aiDigit((kase.step || 0) + i + 1, reply.lang)}. ${st}`).join('\n');
    // W2 5.5: arrows are SVG (the font has no arrow glyphs); site.css flips [data-arrow] in LTR. Drawn pointing at the reading end of RTL text.
    const ARROW_NEXT = '<svg class="pp-arw" data-arrow="next" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M19 12H5M11 6l-6 6 6 6"></path></svg>';
    function aiActionsHtml(reply, kase, where) {
      const en = reply.lang === 'en', out = [];
      if (reply.steps.length) out.push(`<button type="button" data-ai-copy data-onclick="copyAiSteps(this)" class="pp-ai-ctl">${en ? 'Copy steps' : 'کپی مراحل'}</button>`);
      if (reply.route === 'answer' && kase.cardId) out.push(`<button type="button" data-ai-handoff data-onclick="handoffAiCase('${where}')" class="pp-ai-ctl">${en ? 'Request remote support with this summary' : 'درخواست ریموت با همین خلاصه'}</button>`);
      return out.join('');
    }
    async function copyAiSteps(btn) {
      const host = btn.closest('[data-ai-steps]');
      try {
        await navigator.clipboard.writeText(host ? host.dataset.aiSteps : '');
        showToast(T('ai.toast.steps.copied'));
      } catch (e) {
        showToast(T('ai.toast.copy.failed'));
      }
    }
    // opens the remote form with the conversation's summary (no passwords or keys: caseSummary keeps only facts and codes)
    // prefill: the case summary, else the visitor's own question for that answer (drawer); never an empty string over existing text
    function handoffAiCase(where, btn) {
      const kase = where === 'main' ? aiMainCase : aiDrawerCase;
      const q = btn && btn.closest('[data-ai-q]') ? btn.closest('[data-ai-q]').dataset.aiQ : '';
      const text = (guideReady() ? PoshtibanGuide.caseSummary(kase, 'fa') : '') || q;
      if (where !== 'main') toggleAiDrawer(false);
      openRemoteModal();
      const field = document.getElementById('remoteProblemInput');
      if (field && text) field.value = text.slice(0, field.maxLength > 0 ? field.maxLength : 1000);
    }
    function setAiLang(lang) {
      aiLangChoice = lang;   // 'fa' | 'en' | 'auto' (auto is a visible, default option now)
      [['fa', 'aiLangFa'], ['en', 'aiLangEn'], ['auto', 'aiLangAuto']].forEach(([l, id]) => {
        document.getElementById(id)?.setAttribute('aria-checked', String(aiLangChoice === l));
      });
    }
    /* ---- options menu (⋯): arrows/Home/End move, Esc closes the menu first, Tab or an outside click closes it ---- */
    const aiMenuItems = () => [...document.querySelectorAll('#aiDrawerMenu [role^="menuitem"]')];
    function toggleAiDrawerMenu(open) {
      const m = document.getElementById('aiDrawerMenu'), b = document.getElementById('aiDrawerOptionsBtn');
      if (!m || !b) return;
      const want = open === undefined ? m.hidden : !!open;
      if (want === !m.hidden) return;
      m.hidden = !want; b.setAttribute('aria-expanded', String(want));
      if (want) aiMenuItems()[0]?.focus();
    }
    function aiDrawerMenuReset() { toggleAiDrawerMenu(false); resetAiDrawerConversation(); }
    function aiDrawerMenuSettings() { toggleAiDrawerMenu(false); document.getElementById('aiDrawerOptionsBtn').focus(); openAiSettingsModal(); }   // focus «⋯» first: the closed menu item cannot be the settings window's return target
    (function initAiDrawerMenu() {
      const wrap = document.getElementById('aiDrawerMenuWrap');
      if (!wrap) return;
      wrap.addEventListener('keydown', e => {
        const m = document.getElementById('aiDrawerMenu');
        if (m.hidden) return;
        const items = aiMenuItems(), i = items.indexOf(document.activeElement), n = items.length;
        const to = { ArrowDown: items[(i + 1) % n], ArrowUp: items[(i - 1 + n) % n], Home: items[0], End: items[n - 1] }[e.key];
        if (to) { e.preventDefault(); to.focus(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); toggleAiDrawerMenu(false); document.getElementById('aiDrawerOptionsBtn').focus(); }   // the window Esc handler (drawer) never sees it
        else if (e.key === 'Tab') toggleAiDrawerMenu(false);
      });
      document.addEventListener('click', e => { if (!wrap.contains(e.target)) toggleAiDrawerMenu(false); });
    })();
    let aiDrawerGen = 0, aiDrawerAbort = null;   // a reset ends the message in flight: its late result is dropped
    function resetAiDrawerConversation() {
      aiDrawerGen++;
      if (aiDrawerAbort) aiDrawerAbort();
      aiDrawerBusy(false);
      aiDrawerCase = guideReady() ? PoshtibanGuide.createCase() : {};
      aiDrawerNextOpts = null;
      const H = document.getElementById('aiChatHistoryContainer');
      if (H) { [...H.children].forEach(c => { if (!c.hasAttribute('data-keep')) c.remove(); }); H.scrollTop = 0; }   // the greeting and the start block stay
      const start = document.getElementById('aiDrawerStart'); if (start) start.hidden = false;   // chips and the remote button come back
      const input = document.getElementById('aiChatDrawerInput');
      if (input) input.focus();
    }

    // Persian digits always (the old name; audit.py calls it); interface code uses fmtNum, which follows the shown language
    function faNum(n) { return fmtNum(n, 'fa'); }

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

    // W2 6.3 / 12: the main tool's message when no guide answer may or can be given: a withheld answer, or a missing guide.
    // No guide reply, no retry, no OCR; the visitor gets the message and the two ways to reach us.
    function renderAiNoGuide(textKey, titleKey) {
      renderAiQuickChips(null);
      renderAiDiagnosticOutput(T(titleKey), T(textKey), false,
        { hideGeneratedBadge: true, neutralFallback: true, lang: curLang(), actionsNode: aiHelpNode(false) });
    }

    let aiTextTrying = null;   // the running main-tool question's aiTrying handle, for the skip button
    function aiSkipLive() { if (aiTextTrying) aiTextTrying.skip(); }
    const aiSilentSkip = err => !!err && (err.message === "AI_SKIPPED" || err.message === "AI_REMEMBERED");   // the guide answers at once, no thinking pause

    /* The visitor's question, only after they tick «ذخیره کنید». The tick is shown only when the page config says guideQuestions: true,
       covers both message boxes and is off again after a reload. The answer never waits for this, and a failure is not shown. */
    let guideSave = false;
    const guideSaveRows = () => document.querySelectorAll('[data-guide-save]');
    if (window.POSHTIBAN_CONFIG && window.POSHTIBAN_CONFIG.guideQuestions === true) guideSaveRows().forEach(row => { row.hidden = false; });
    function setGuideSave(box) {
      guideSave = box.checked;
      guideSaveRows().forEach(row => { row.querySelector('input').checked = guideSave; });
    }
    function saveGuideQuestion(text) {
      if (!guideSave || API_BASE === null || text.length < 3) return;   // «۱» only picks a choice
      fetch(API_BASE + '/api/guide-questions', { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.slice(0, 2000) }) }).catch(() => {});
    }

    async function runAiTextDiagnosis() {
      const inputEl = document.getElementById("aiProblemInput");
      const userText = inputEl ? inputEl.value.trim() : "";

      if (!userText) {
        showToast(T('ai.hint.empty'));
        return;
      }

      if (aiRequest.busy) return;
      saveGuideQuestion(userText);
      playHapticSound('click');
      const btnText = document.getElementById("aiBtnText");
      const spinner = document.getElementById("aiBtnSpinner");

      setAiBusy(true);
      if (btnText) btnText.textContent = T('ai.btn.busy');
      if (spinner) spinner.classList.remove("hidden");

      const thinkStart = performance.now();
      const tryingLine = document.getElementById("aiTryingLine");
      const trying = aiTrying(() => {   // the live region is always in the page; its text appears now, so it is announced
        if (!tryingLine) return;
        document.getElementById("aiTryingText").textContent = T('ai.trying');
        tryingLine.classList.remove("hidden");
      });
      aiTextTrying = trying;
      try {
        if (!guideReady() && !await loadGuide()) {   // decision 8 (a): the guide scripts failed; the rest of the page works
          renderAiNoGuide(K('ai.guide.unavailable'), K('ai.guide.unavailable.title'));
          return;
        }
        const liveLang = aiReplyLang(aiMainCase, userText);
        const payload = PoshtibanGuide.buildPrompt(aiMainCase, userText, liveLang, 'text');
        if (aiIsGuidePick(aiMainCase, userText)) throw new Error("GUIDE_PICK");
        const aiResponse = aiCheckedAnswer(await callAiApi(payload, 1, { signal: trying.signal, text: true }), liveLang);
        playHapticSound('success');
        renderAiDiagnosticOutput(liveLang === 'en' ? "Guide for the problem you described" : "گزارش عیب‌یابی بر اساس شرح مشکل شما",
          aiResponse, true, { source: aiSourceLive(), lang: liveLang });
        showToast(T('ai.toast.ready'));
      } catch (err) {
        if (aiIsWithheld(err)) { renderAiNoGuide(K('ai.safety.text'), K('ai.safety.title')); return; }
        if (!aiSilentSkip(err)) await localThinkPause(thinkStart);
        const handled = noteAiFailure(err);   // before the render: it sets the memory the note line reads
        const fallbackReport = runLocalIntelligentEngine('text', userText);
        const lang = aiLastReply.lang;
        playHapticSound('success');
        renderAiDiagnosticOutput(lang === 'en' ? "Guide for the problem you described" : "گزارش عیب‌یابی بر اساس شرح مشکل شما",
          fallbackReport, false, { service: aiLastLocalIntent, source: AI_SOURCE_LOCAL[lang], lang,
            actionsHtml: aiActionsHtml(aiLastReply, aiMainCase, 'main'), stepsText: aiStepsText(aiLastReply, aiMainCase) });
        document.getElementById("diagReportDesc")?.insertAdjacentHTML("beforeend", aiNoteHtml());
        if (!handled) showToast(T('ai.toast.ready'));
      } finally {
        trying.done();
        if (aiTextTrying === trying) aiTextTrying = null;
        if (tryingLine) { tryingLine.classList.add("hidden"); document.getElementById("aiTryingText").textContent = ''; }
        setAiBusy(false);
        if (btnText) btnText.textContent = T('ai.btn.label');
        if (spinner) spinner.classList.add("hidden");
      }
    }

    /* W2 4.1 point 3: the hero box hands its text, unchanged, to the tool's own submit path, then shows the answer.
       Empty or whitespace-only text sends nothing: the hint shows and focus stays in the box. */
    const HERO_EMPTY_HINT = K('ai.hint.empty');   // a key: read when shown, in the shown language
    let heroHintTimer = 0;
    async function submitHeroAsk(event) {
      if (event && event.preventDefault) event.preventDefault();
      const box = document.getElementById('heroAskInput');
      const hint = document.getElementById('heroAskHint');
      if (!box) return;
      // the hint is a role=status region: clear then set, so a repeated empty Enter is announced again
      if (!box.value.trim()) { if (hint) { hint.textContent = ''; clearTimeout(heroHintTimer); heroHintTimer = setTimeout(() => { hint.textContent = T(HERO_EMPTY_HINT); }, 50); } box.focus(); return; }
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

    function setAiPromptSnippet(btn) {   // the example's question in the language shown now
      playHapticSound('click');
      const inputEl = document.getElementById("aiProblemInput");
      if (inputEl) {
        inputEl.value = T(btn.dataset.askKey);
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
    const AI_PHOTO_NO_KEY = K('ai.photo.nokey');
    const AI_PHOTO_NO_SERVICE = K('ai.photo.noservice');
    // the guide's card for text the visitor typed (or OCR read); '' when the guide has no answer for it
    function aiPhotoGuide(text) {
      const t = String(text || '').trim();
      if (!t || !guideReady()) return '';
      const r = PoshtibanGuide.respond(aiMainCase, t, { lang: aiLangChoice });
      return r.route === 'answer' ? r.markdown : '';
    }
    function isAllowedVisionFile(file) {
      return !!file && VISION_UPLOAD_TYPES.includes(file.type) && file.size > 0 && file.size <= VISION_UPLOAD_MAX_BYTES;
    }

    function processVisionFile(file) {
      if (!file) return;
      if (!isAllowedVisionFile(file)) {
        showToast(T('ai.photo.type'));
        const input = document.getElementById("aiImageFileInput");
        if (input) input.value = "";
        return;
      }
      const fileNameText = document.getElementById("imageFileNameText");
      if (fileNameText) fileNameText.textContent = T('ai.photo.preparing');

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
          if (fileNameText) fileNameText.textContent = T('ai.photo.file', { name: file.name, kb: fmtNum(approxKb) });

          showToast(T('ai.photo.ready'));
        };
        img.onerror = function() {
          if (fileNameText) fileNameText.textContent = "";
          showToast(T('ai.photo.failed'));
        };
        img.src = e.target.result;
      };
      reader.onerror = function() {
        if (fileNameText) fileNameText.textContent = "";
        showToast(T('ai.photo.failed'));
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

    // AI-01: Tesseract is served from our own site (the real site's CSP allows no script from another site)
    const TESSERACT_DIR = (window.POSHTIBAN_CONFIG && window.POSHTIBAN_CONFIG.i18n ? '/' : '') + 'assets/vendor/tesseract-7.0.0/';   // the built site also has /en/
    const tesseractUrl = (name) => new URL(TESSERACT_DIR + name, document.baseURI).href;

    function isOfflinePreviewBuild() {
      return document.querySelector('meta[name="poshtiban-build-mode"]')?.content === "offline-preview";
    }

    function loadTesseractOcr() {
      if (isOfflinePreviewBuild()) {
        return Promise.reject(new Error("OCR_OFFLINE_UNAVAILABLE"));
      }
      if (window.Tesseract && typeof window.Tesseract.recognize === "function") {
        return Promise.resolve(window.Tesseract);
      }

      if (tesseractLoaderPromise) {
        return tesseractLoaderPromise;
      }

      const loadPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = tesseractUrl('tesseract.min.js');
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
          workerPath: tesseractUrl('worker.min.js'),
          corePath: tesseractUrl(''),
          langPath: tesseractUrl(''),
          workerBlobURL: false,
          cacheMethod: 'none',   // else its 5 MB language file stays in the visitor's browser (IndexedDB), also after «فقط ضروری»
          logger: (info) => {
            if (info.status === 'recognizing text') {
              const btnText =
                document.getElementById('aiVisionBtnText');

              if (btnText) {
                btnText.textContent =
                  T('ai.ocr.progress', { p: fmtNum(Math.round((info.progress || 0) * 100)) });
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

      let report = T('ai.ocr.r.title');

      if (imageMatch) {
        report += T('ai.ocr.r.image.code', { code: imageMatch[0] });
        report += T('ai.ocr.r.image.note');
        report += T('ai.ocr.r.image.next');
      } else if (noteMatch) {
        report += T('ai.ocr.r.notes.code', { code: noteMatch[0] });
        report += ocrUnavailable ? T('ai.ocr.r.notes.note.noocr') : T('ai.ocr.r.notes.note');
        report += T('ai.ocr.r.notes.next');
      } else if (ocrUnavailable) {
        report += T('ai.ocr.r.noocr.code');
        report += T('ai.ocr.r.noocr.next');
      } else {
        report += T('ai.ocr.r.none.code');
        report += T('ai.ocr.r.none.next');
      }

      if (text) {
        report += T('ai.ocr.r.text', { text: safeText(text) });
      } else if (ocrUnavailable) {
        report += T('ai.ocr.r.text.noocr');
      } else {
        report += T('ai.ocr.r.text.none');
      }

      if (notes) {
        report += T('ai.ocr.r.notes', { notes: safeText(notes) });
      }

      report += T('ai.ocr.r.limit');

      return report;
    }

    async function runAiVisionDiagnosis() {
      // Snapshot the selected image so a later file change cannot mismatch the report.
      const imageBase64 = selectedVisionBase64;
      const imageMimeType = selectedVisionMimeType || "image/jpeg";
      if (!imageBase64) {
        showToast(T('ai.photo.first'));
        return;
      }

      playHapticSound('click');
      const btnText = document.getElementById("aiVisionBtnText");
      const spinner = document.getElementById("aiVisionSpinner");
      const btn = document.getElementById("aiVisionSubmitBtn");
      const userNotes = document.getElementById("aiVisionNotes")?.value || "";

      if (btn) btn.disabled = true;
      if (btnText) btnText.textContent = T('ai.photo.busy');
      if (spinner) spinner.classList.remove("hidden");

      // AI2: the instructions come from PoshtibanGuide.buildPrompt; the visitor's notes are data in the user message

      const thinkStart = performance.now();

      try {
        if (!guideReady() && !await loadGuide()) {   // decision 8 (a): no guide, no prompt builder and no answer check: the phone and remote-support fallback
          renderAiNoGuide(K('ai.guide.unavailable'), K('ai.guide.unavailable.title'));
          return;
        }
        const liveLang = aiReplyLang(aiMainCase, userNotes);
        // the empty-notes stand-in is part of the prompt, in the reply language (an API payload, not interface text)
        const payload = PoshtibanGuide.buildPrompt(aiMainCase, userNotes.trim() || (liveLang === 'en' ? 'No notes.' : 'توضیحی ننوشتم.'), liveLang, 'vision');
        payload.messages[0].image = { mimeType: imageMimeType, base64: imageBase64 };
        const aiResponse = aiCheckedAnswer(await callAiApi(payload), liveLang);
        playHapticSound('success');
        renderAiDiagnosticOutput(T('ai.photo.title'), aiResponse, true, { source: aiSourceLive(), lang: liveLang });
        showToast(T('ai.photo.toast.ready'));
      } catch (err) {
        if (aiIsWithheld(err)) { renderAiNoGuide(K('ai.safety.text'), K('ai.safety.title')); return; }   // no OCR fallback either
        await localThinkPause(thinkStart);
        // Do not pretend the local text rules have analyzed the uploaded image.
        // Try OCR and label the limits of the result.
        let ocrText = '';
        let ocrError = null;

        try {
          if (btnText) {
            btnText.textContent =
              T('ai.ocr.trying');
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
              ? T('ai.ocr.offline')
              : ocrError.message === 'OCR_DISABLED'
              ? T('ai.ocr.disabled')
              : ocrError.message === 'OCR_LIBRARY_LOAD_FAILED'
                ? T('ai.ocr.loadfailed')
                : T('ai.ocr.failed');

          const noKey = !getEffectiveApiKey() || String((err && err.message) || "") === "AUTH_NO_KEY";
          renderAiDiagnosticOutput(
            T('ai.ocr.title.fallback'),
            [T(noKey ? AI_PHOTO_NO_KEY : AI_PHOTO_NO_SERVICE), aiPhotoGuide(userNotes), T('ai.ocr.status', { detail: detail })].filter(Boolean).join('\n\n'),
            false,
            { hideGeneratedBadge: true, neutralFallback: true }
          );

          if (!noteAiFailure(err, true)) showToast(
            T('ai.ocr.toast.none')
          );
        } else {
          renderAiDiagnosticOutput(
            T('ai.ocr.title.ocr'),
            [fallbackReport, aiPhotoGuide(`${ocrText} ${userNotes}`)].filter(Boolean).join('\n\n'),
            false,
            { hideGeneratedBadge: true, neutralFallback: true }
          );

          if (!noteAiFailure(err, true)) showToast(
            ocrText
              ? T('ai.ocr.toast.extracted')
              : T('ai.ocr.toast.notext')
          );
        }
      } finally {
        if (btn) btn.disabled = false;
        if (btnText) { btnText.innerHTML = poshIcon('camera', 'w-3.5 h-3.5'); btnText.append(T('ai.photo.btn')); }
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

    let diagStandard = true;   // the card shows updateDiagnosticReport's standard text, not an answer
    function renderAiDiagnosticOutput(headline, aiRawText, isLiveAi = false, options = {}) {
      diagStandard = false;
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
            <span>${mdEscape(options.source || (isLiveAi ? aiSourceLive() : AI_SOURCE_LOCAL.fa))}</span>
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
        if (options.actionsNode) reportActions.replaceChildren(options.actionsNode); else reportActions.innerHTML = options.actionsHtml || '';
        reportActions.dataset.aiSteps = options.stepsText || '';
        reportActions.setAttribute('dir', options.lang === 'en' ? 'ltr' : 'rtl');
        reportActions.classList.toggle('hidden', !(options.actionsHtml || options.actionsNode));
      }

      let urgencyText = T('ai.urgency.default');
      let urgencyClass = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-purple-500/10 text-purple-600 dark:text-purple-400 mb-2 inline-block";

      // W1-9: a local answer carries its card's service (options.service); live model text is matched on whole
      // words (`includes("رم")` matched «نرم‌افزار» and «گرما»). OCR alone cannot support a recommendation.
      const service = options.neutralFallback ? null : isLiveAi ? aiLiveTextService(aiRawText) : (options.service || null);
      if (!service) {
        latestAiRecommendedService = "other";
      } else if (service === "mobo") {
        urgencyText = T('ai.urgency.mobo');
        urgencyClass = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-rose-500/10 text-rose-500 mb-2 inline-block";
        latestAiRecommendedService = "mobo";
      } else if (service === "ssd") {
        urgencyText = T('ai.urgency.ssd');
        urgencyClass = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-500 mb-2 inline-block";
        latestAiRecommendedService = "ssd";
      } else if (service === "ram") {
        urgencyText = T('ai.urgency.ram');
        urgencyClass = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-blue-500/10 text-blue-500 mb-2 inline-block";
        latestAiRecommendedService = "ram";
      } else {
        urgencyText = T('ai.urgency.thermal');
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
        reportCard.scrollIntoView({ behavior: ppReduced() ? 'auto' : 'smooth', block: 'nearest' });
      }
      // W2 4.1 point 3: an always-rendered live region outside the (until now hidden) card; cleared, then set a frame later,
      // so the first answer and repeats are announced once
      const live = document.getElementById("diagReportLive");
      if (live) {
        live.textContent = '';
        requestAnimationFrame(() => { live.textContent = [reportTitle && reportTitle.textContent, reportDesc && reportDesc.textContent].filter(Boolean).join(' — ').trim(); });
      }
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
        progressText.textContent = T('checklist.progress', { done: fmtNum(count), total: fmtNum(total) });
      }
      if (progressBar) {
        const percent = total > 0 ? (count / total) * 100 : 0;
        progressBar.style.width = `${percent}%`;
      }
    }

    /**
     * Floating AI Assistant Chat Drawer with Multi-Turn Conversation
     */

    let drawerTimer = null;   // the pending hide: a re-open within 310 ms cancels it
    function toggleAiDrawer(forceOpen) {
      playHapticSound('click');
      const drawer = document.getElementById("aiChatDrawer");
      if (!drawer) return;
      const scrim = document.getElementById("aiDrawerScrim");
      const isClosed = drawer.classList.contains("pp-drawer-closed") || drawer.classList.contains("hidden");
      const shouldOpen = forceOpen !== undefined ? forceOpen : isClosed;
      clearTimeout(drawerTimer);
      if (shouldOpen) {
        loadGuide();
        drawer.classList.remove("hidden");
        scrim?.classList.remove("pp-ai-scrim-out", "hidden");
        layerOpen(drawer, document.activeElement);
        lockBodyScroll();
        void drawer.offsetWidth;   // laid out at its closed position first, so it slides in with no delay
        drawer.classList.remove("pp-drawer-closed");
        document.documentElement.classList.add('pp-drawer-open');
        document.getElementById("aiChatDrawerInput")?.focus({ preventScroll: true });   // the one focus move
      } else {
        toggleAiDrawerMenu(false);
        drawer.classList.add("pp-drawer-closed");
        scrim?.classList.add("pp-ai-scrim-out");   // fades with the slide; hidden in done()
        document.documentElement.classList.remove('pp-drawer-open');
        layerClose(drawer);
        const done = () => { drawer.classList.add("hidden"); scrim?.classList.add("hidden"); scrim?.classList.remove("pp-ai-scrim-out"); unlockBodyScroll(); };
        if (ppReduced()) done(); else drawerTimer = setTimeout(done, 310);
      }
    }

    /* ROUND-3-F16: آیکون خطی به‌صورت رشتهٔ HTML — برای متن‌هایی که جاوااسکریپت می‌سازد */
    function poshIcon(name, cls) {
      return `<svg class="${cls || 'w-4 h-4'} shrink-0" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#ic-${name}"/></svg>`;
    }

    function sendQuickAiQuery(query) {
      if (aiBusy) { aiDrawerNextOpts = null; return; }
      const input = document.getElementById("aiChatDrawerInput");
      if (input) {
        input.value = query;
        handleAiChatSubmit(new Event('submit'));
      }
    }
    // a chip sends its question in the language shown now (the chip's label is only the short name)
    function sendQuickAiChip(btn) { sendQuickAiQuery(T(btn.dataset.askKey)); }

    let aiDrawerNextOpts = null;
    let aiBusy = false;
    // one message at a time: no second send while one is in progress (send disabled, log aria-busy)
    function aiDrawerBusy(on) {
      aiBusy = on;
      document.getElementById('aiChatHistoryContainer')?.setAttribute('aria-busy', String(on));
      const b = document.getElementById('aiChatDrawerSendBtn'); if (b) b.disabled = on;
    }
    // the one action row under every answer; arrows follow the bubble's own direction (site.css), not the page's
    function aiDrawerActionsHtml(en, hasSteps) {
      return `<div class="pp-ai-acts">`
        + (hasSteps ? `<button type="button" data-ai-copy data-onclick="copyAiSteps(this)" class="pp-ai-act">${en ? 'Copy steps' : 'کپی مراحل'}</button>` : '')
        + `<button type="button" data-ai-handoff data-onclick="handoffAiCase('drawer', this)" class="pp-ai-act">${en ? 'Request remote support with this summary' : 'درخواست ریموت با همین خلاصه'}${ARROW_NEXT}</button>`
        + `<button type="button" data-onclick="openBookingModal(); toggleAiDrawer(false);" class="pp-ai-act">${en ? 'Book an in-person visit' : 'رزرو نوبت حضوری'}${ARROW_NEXT}</button>`
        + `</div>`;
    }
    // the box that scrolls: the history, or the whole drawer on a short screen (CSS makes it one column there)
    const aiScroller = () => matchMedia('(max-height: 559.98px)').matches ? document.getElementById('aiChatDrawer') : document.getElementById('aiChatHistoryContainer');
    function aiScrollToStart(el) {   // the start of a new answer goes to the top, so the visitor reads it from its first line
      const sc = aiScroller();
      sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - 8;
    }
    function aiScrollToEnd() {   // the visitor's own message and the waiting bubble stay in view
      const sc = aiScroller(), last = document.getElementById('aiChatHistoryContainer').lastElementChild;
      sc.scrollTop += last.getBoundingClientRect().bottom - sc.getBoundingClientRect().bottom + 12;
    }
    // numbered lines of a live answer, for «کپی مراحل»
    const aiLiveSteps = md => String(md).split('\n').filter(l => /^\s*(\d+|[۰-۹]+)[.)]\s+\S/.test(l)).map(l => l.trim()).join('\n');

    async function handleAiChatSubmit(e) {
      if (e) e.preventDefault();
      if (aiBusy) return;
      const input = document.getElementById("aiChatDrawerInput");
      const userMsg = input ? input.value.trim() : "";
      if (!userMsg) return;
      const guideOpts = aiDrawerNextOpts || { lang: aiLangChoice };   // the bottleneck button passes the simulator's choices
      aiDrawerNextOpts = null;

      playHapticSound('click');
      saveGuideQuestion(userMsg);
      input.value = "";

      const historyContainer = document.getElementById("aiChatHistoryContainer");
      if (!historyContainer) return;
      const gen = aiDrawerGen;
      let kase = aiDrawerCase;
      aiDrawerBusy(true);
      document.getElementById('aiDrawerStart')?.setAttribute('hidden', '');

      const userBubble = document.createElement("div");
      userBubble.className = "pp-ai-me";
      userBubble.textContent = userMsg;
      userBubble.setAttribute('dir', 'auto');
      userBubble.setAttribute('data-i18n-skip', '');   // the visitor's own text (5.4)
      historyContainer.appendChild(userBubble);

      // Thinking bubble. After 3 s without a live answer it says the AI is being tried and offers the guide at once.
      const loadingBubble = document.createElement("div");
      loadingBubble.className = "pp-ai-bub pp-ai-think";
      loadingBubble.innerHTML = `
        <span class="pp-think" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="pp-ai-thinktext" aria-hidden="true" data-think-text>${mdEscape(T('chat.think.1'))}</span>
`;
      loadingBubble.setAttribute('data-i18n-skip', '');
      const THINK_STEPS = [K('chat.think.1'), K('chat.think.2'), K('chat.think.3')].map(T);
      let thinkStep = 0;
      const thinkText = loadingBubble.querySelector("[data-think-text]");
      { const st = document.getElementById('aiDrawerStatus'); if (st) st.textContent = THINK_STEPS[0]; }   // announce once; the step texts are visual only
      const thinkTimer = setInterval(() => {
        thinkStep = Math.min(thinkStep + 1, THINK_STEPS.length - 1);
        thinkText.textContent = THINK_STEPS[thinkStep];
      }, 700);
      const trying = aiTrying(() => {
        clearInterval(thinkTimer);
        thinkText.textContent = T('ai.trying');
        const st = document.getElementById('aiDrawerStatus'); if (st) st.textContent = T('ai.trying');   // outside the busy log, so it is read at once
        const skip = document.createElement('button');
        skip.type = 'button'; skip.className = 'pp-ai-act pp-ai-skipbtn'; skip.textContent = T('ai.trying.skip');
        skip.addEventListener('click', () => trying.skip());
        loadingBubble.appendChild(skip);
        aiScrollToEnd();
      });
      aiDrawerAbort = () => trying.skip();
      historyContainer.appendChild(loadingBubble);
      aiScrollToEnd();
      const stopThinking = () => { clearInterval(thinkTimer); trying.done(); loadingBubble.remove(); const st = document.getElementById('aiDrawerStatus'); if (st) st.textContent = ''; };

      // W2 6.3 / 12: a bubble with only a message and the two ways to get help (a withheld answer, or a missing guide)
      const noGuideBubble = textKey => {
        stopThinking();
        const bubble = document.createElement("div");
        bubble.className = "pp-ai-bub";
        bubble.setAttribute('dir', curLang() === 'en' ? 'ltr' : 'rtl');
        bubble.setAttribute('data-i18n-skip', '');
        const msg = document.createElement("p");
        msg.className = "mb-3";
        msg.textContent = T(textKey);
        bubble.append(msg, aiHelpNode(true));
        historyContainer.appendChild(bubble);
        aiScrollToStart(bubble);
      };
      // one answer bubble, guide or live: its own lang and dir, the source line, the answer, the failure note, the action row
      const showAnswer = ({ lang, source, md, steps, note }) => {
        stopThinking();
        const en = lang === 'en', b = document.createElement("div");
        b.className = "pp-ai-bub";
        b.setAttribute('dir', en ? 'ltr' : 'rtl');
        b.setAttribute('lang', en ? 'en' : 'fa');
        b.setAttribute('data-i18n-skip', '');   // an answer keeps the language it was written in (5.4)
        b.dataset.aiSteps = steps || '';
        b.dataset.aiQ = userMsg;
        b.innerHTML = `<div class="pp-ai-src"><span>${mdEscape(source)}</span></div>${formatMarkdownToHtml(md)}`
          + (note ? `<div lang="${curLang()}" dir="${curLang() === 'en' ? 'ltr' : 'rtl'}">${note}</div>` : '')
          + aiDrawerActionsHtml(en, !!steps);
        historyContainer.appendChild(b);
        aiScrollToStart(b);
      };
      const thinkStart = performance.now();

      try {
        if (!guideReady()) {
          const ready = await loadGuide();
          if (gen !== aiDrawerGen) return;
          if (!ready) { noGuideBubble(K('ai.guide.unavailable')); return; }   // decision 8 (a)
          kase = aiDrawerCase;
        }
        // the visitor's questions and earlier live answers only; the guide's own replies are never sent
        const liveLang = guideOpts.lang && guideOpts.lang !== 'auto' ? guideOpts.lang : aiReplyLang(kase, userMsg);
        const payload = PoshtibanGuide.buildPrompt(kase, userMsg, liveLang, 'chat');
        if (aiIsGuidePick(kase, userMsg)) throw new Error("GUIDE_PICK");
        const replyText = aiCheckedAnswer(await callAiApi(payload, 1, { signal: trying.signal, text: true }), liveLang);
        if (gen !== aiDrawerGen) return;
        playHapticSound('success');
        PoshtibanGuide.noteLive(kase, userMsg, replyText);
        showAnswer({ lang: liveLang, source: aiSourceLive(), md: replyText, steps: aiLiveSteps(replyText) });
      } catch (err) {
        if (gen !== aiDrawerGen) return;
        if (aiIsWithheld(err)) { noGuideBubble(K('ai.safety.text')); return; }
        if (!aiSilentSkip(err)) await localThinkPause(thinkStart);
        if (gen !== aiDrawerGen) return;
        noteAiFailure(err);   // before the render: it sets the memory the note line reads
        playHapticSound('success');
        const guide = PoshtibanGuide.respond(kase, userMsg, guideOpts);
        showAnswer({ lang: guide.lang, source: AI_SOURCE_LOCAL[guide.lang], md: guide.markdown, steps: guide.steps.length ? aiStepsText(guide, kase) : '', note: aiNoteHtml() });
      } finally {
        stopThinking();
        if (gen === aiDrawerGen) {
          aiDrawerAbort = null; aiDrawerBusy(false);
          // the chip or the skip button that had focus is gone: keep focus in the drawer, on the input
          const a = document.activeElement, dr = document.getElementById('aiChatDrawer');
          if (layerTop() === dr && (!a || a === document.body || !a.isConnected || !a.getClientRects().length)) input.focus({ preventScroll: true });
        }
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
        : T('chat.bottleneck.question', { cpu: cpuLabel, ram: ramLabel, storage: storageLabel });
      aiDrawerNextOpts = { lang: en ? 'en' : aiLangChoice, context };
      toggleAiDrawer(true);
      sendQuickAiQuery(question);
    }

    /**
     * Modern Frosted Glass Dropdown Handlers
     */
    /* ROUND-2: dropdown سفارشی مودال — همان رفتار «برآورد محدودیت‌های احتمالی قطعات»
       (toggle / select / close) ولی بدون فراخوانی شبیه‌ساز گلوگاه. */
    const MODAL_DROPDOWNS = ['remoteOsSelect', 'remoteToolSelect', 'aiProviderSelect'];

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

    // the shown text of a custom select's option (its first span, which the page keys); the value itself is data
    function dropOptionText(key, value) {
      const o = [...document.querySelectorAll('.' + key + '-opt')].find(x => x.getAttribute('data-value') === value);
      const sp = o && o.querySelector('span');
      return sp ? sp.textContent.trim() : '';
    }
    const DROP_KEYS = ['remoteOsSelect', 'remoteToolSelect', 'aiProviderSelect'];
    function syncDropLabels() {
      DROP_KEYS.forEach(key => {
        const input = document.getElementById(key), labelEl = document.getElementById(key + '-label');
        const text = input && labelEl && dropOptionText(key, input.value);
        if (text) labelEl.textContent = labelEl.title = text;   // the title helps when a small phone cuts the text
      });
    }
    function selectModalDropdownOption(key, value, label, silent = false) {
      if (!silent) playHapticSound('click');
      const input = document.getElementById(key);
      const labelEl = document.getElementById(key + '-label');
      if (input) input.value = value;
      if (labelEl) labelEl.textContent = labelEl.title = dropOptionText(key, value) || label;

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

    /* Bottleneck parts (phase 5): option chips from 768 px, part cards with ‹ › below; both show the hidden simCpu/simRam/simStorage
       value, which runBottleneckSimulation() and askAiAboutBottleneck() read. Option order = weak, middle, strong. */
    const BN_PARTS = { cpu: 'simCpu', ram: 'simRam', storage: 'simStorage' };
    const BN_LEVEL = [['weak', K('slow.level.weak')], ['ok', K('slow.level.ok')], ['good', K('slow.level.good')]];
    const bnOpts = type => [...document.querySelectorAll(`.pp-bn-field[data-part="${type}"] .pp-bn-chip`)];
    function selectCustomDropdownOption(type, value, focus) {
      playHapticSound('click');
      const input = document.getElementById(BN_PARTS[type]);
      if (!input || !bnOpts(type).some(o => o.dataset.value === value)) return;
      input.value = value;
      bnOpts(type).forEach(o => { const on = o.dataset.value === value; o.setAttribute('aria-checked', on); o.tabIndex = on ? 0 : -1; if (on && focus) o.focus(); });
      runBottleneckSimulation();
    }
    function stepBottleneckPart(type, d) {
      const opts = bnOpts(type), i = opts.findIndex(o => o.dataset.value === document.getElementById(BN_PARTS[type])?.value);
      const n = Math.max(0, Math.min(opts.length - 1, i + d));
      if (n !== i) selectCustomDropdownOption(type, opts[n].dataset.value);
    }
    // the chosen option of each part: chips, card text, level badge and the «گلوگاه» badge on the part the formula names
    function bottleneckPartsShow(neck) {
      Object.keys(BN_PARTS).forEach(type => {
        const opts = bnOpts(type), i = opts.findIndex(o => o.dataset.value === document.getElementById(BN_PARTS[type])?.value);
        if (i < 0) return;
        const main = opts[i].querySelector('b').textContent.trim(), sub = opts[i].querySelector('span').textContent.trim();
        const label = document.getElementById(BN_PARTS[type] + '-label'); if (label) label.textContent = `${main} (${sub})`;
        opts.forEach((o, k) => { o.setAttribute('aria-checked', k === i); o.tabIndex = k === i ? 0 : -1; });
        document.querySelectorAll(`#bottleneck [data-part="${type}"]`).forEach(box => {
          box.toggleAttribute('data-neck', neck === type);
          box.querySelectorAll('[data-lv]').forEach(lv => { lv.dataset.lv = BN_LEVEL[i][0]; lv.textContent = T(BN_LEVEL[i][1]); });
          const m = box.querySelector('[data-main]'); if (m) m.textContent = main;
          const sb = box.querySelector('[data-sub]'); if (sb) sb.textContent = sub;
          box.querySelectorAll('.pp-bn-dots i').forEach((d, k) => d.toggleAttribute('data-on', k <= i));
          box.querySelectorAll('.pp-bn-step').forEach(b => { b.disabled = (i + Number(b.dataset.step)) < 0 || (i + Number(b.dataset.step)) >= opts.length; });
        });
      });
    }
    // arrow keys inside one radio group move and choose (RTL: left = next); the drive list and the part chips
    function initRadioArrows(root) {
      root?.addEventListener('keydown', e => {
        const g = e.target.closest('[role="radiogroup"]'); if (!g) return;
        const opts = [...g.querySelectorAll('[role="radio"]')], i = opts.indexOf(e.target);
        const ltr = getComputedStyle(g).direction === 'ltr';   // English: the row runs left to right, so ArrowRight = next
        const d = { ArrowLeft: ltr ? -1 : 1, ArrowDown: 1, ArrowRight: ltr ? 1 : -1, ArrowUp: -1 }[e.key];
        if (i < 0 || d === undefined) return;
        e.preventDefault();
        const o = opts[(i + d + opts.length) % opts.length];
        if (o.id.startsWith('benchBtn')) setStorageBenchmark(o.id.slice(8).toLowerCase(), true);
        else if (o.id.startsWith('ramAmt')) setRamAmount(o.dataset.value, true);
        else if (o.id.startsWith('ramType')) setRamType(o.dataset.value, true);
        else selectCustomDropdownOption(g.closest('[data-part]').dataset.part, o.dataset.value, true);
      });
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
    const THEME_NAMES = { auto: K('theme.auto'), light: K('theme.light'), dark: K('theme.dark') };   // keys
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
      const label = T('theme.label', { mode: T(THEME_NAMES[mode]) });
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
      if (typeof window.consentStore === 'function') window.consentStore('poshtiban_theme', mode);   // QA-3: saved only with consent; S-08: guarded
      applyThemePreference(true);
      if (typeof playHapticSound === 'function') playHapticSound('click');
      if (typeof showToast === 'function') {
        const title = mode === 'auto' ? K('theme.toast.auto') : (mode === 'dark' ? K('theme.toast.dark') : K('theme.toast.light'));
        showToast(T(title));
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


    function isIntakeOpenNow(d = getTehranNow()) {
      const h = d.getHours() + d.getMinutes() / 60;
      return SHOP_HOURS.weekdays.includes(getTehranIndex(d)) && h >= SHOP_HOURS.intake.from && h < SHOP_HOURS.intake.to;
    }

    /* Urgent option: the last presence answer ({ freeNow, urgentFeeCredits, urgentMinutes }), or null. The switch shows only while
       a technician is free to answer and the option is on; once ticked it stays, so the choice is never dropped silently and a retry
       sends the same body (same clientKey). A subscriber's free use is decided by the server. */
    let URGENT_OFFER = null;
    let VISIT_FEE = 0;   // credits, from the same answer; the last known fee stays through a failed poll
    function renderUrgentOffer() {
      const row = document.getElementById('remoteUrgentRow'), o = URGENT_OFFER;
      if (!row) return;
      const on = document.getElementById('remoteUrgentCheck').checked || (!!o && o.freeNow > 0 && o.urgentFeeCredits > 0);
      row.classList.toggle('hidden', !on);
      if (on && o) document.getElementById('remoteUrgentText').textContent = T('rform.urgent', { fee: fmtNum(o.urgentFeeCredits), minutes: fmtNum(o.urgentMinutes) });
    }
    function urgentAsked() {
      const row = document.getElementById('remoteUrgentRow');
      return !!row && !row.classList.contains('hidden') && document.getElementById('remoteUrgentCheck').checked;
    }
    /* Credit check: one routine for every option that holds credits when the request is sent (home visit, urgent). The customer signs in,
       hears whether the credit is enough, buys or takes the free choice, and goes on. Only an early answer: the server checks again and
       holds the credits when the request is sent, so a check that fails or is slow never stops anyone.
       step: 'wait' | 'signin' | 'ok' | 'free' | 'short'; none = nothing to say. */
    const CREDIT_KINDS = {
      visit: { box: 'bookCredit', phone: 'bookPhoneInput', fee: () => VISIT_FEE, free: K('credit.other.visit'),
        other: () => { document.querySelector('input[name="bookVisitChoice"][value="office"]').checked = true; updateBookVisitChoice(); goToBookingStep(2); } },
      urgent: { box: 'remoteCredit', phone: 'remotePhoneInput', fee: () => (URGENT_OFFER && URGENT_OFFER.urgentFeeCredits) || 0, free: K('credit.other.urgent'),
        other: () => { const c = document.getElementById('remoteUrgentCheck'); c.checked = false; urgentChanged(); document.getElementById('remoteSubmitBtn').focus(); } }
    };
    const creditState = {};   // kind -> { step, have, paying, phone, asked }
    let signedInEarly = false;   // the check made this customer's account: the "sent" page still says the panel is ready
    function setCredit(kind, st) { creditState[kind] = st; renderCredit(kind); }
    function renderCredit(kind) {
      const k = CREDIT_KINDS[kind], box = document.getElementById(k.box), st = creditState[kind], fee = k.fee() && ((st && st.fee) || k.fee());
      const had = box.contains(document.activeElement);
      const key = st && fee > 0 ? [st.step, st.have, st.paying, fee, curLang(), PORTAL_BASE].join('|') : '';
      if (box.dataset.key === key) return;   // the presence answer comes every 30 seconds: what is being typed or focused stays
      box.dataset.key = key;
      box.replaceChildren();
      box.hidden = !key;
      if (!key) return;
      const add = (parent, tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; parent.append(e); return e; };
      const nums = { fee: fmtNum(fee), have: fmtNum(st.have || 0), missing: fmtNum(fee - (st.have || 0)) };
      box.dataset.step = st.step;
      if (st.step === 'wait') add(box, 'p', T('credit.wait'));
      if (st.step === 'ok') add(box, 'p', T('credit.ok', nums));
      if (st.step === 'free') add(box, 'p', T('credit.free'));
      if (st.step === 'signin') {
        add(box, 'b', T('credit.signin.title'));
        add(box, 'p', T('credit.signin.text', nums));
        const label = add(box, 'label', T('credit.signin.phone')), input = document.createElement('input'), err = document.createElement('p');
        Object.assign(input, { type: 'tel', id: k.box + 'Phone', value: st.phone, maxLength: 11, dir: 'ltr', inputMode: 'numeric', autocomplete: 'tel' });
        label.htmlFor = input.id;
        Object.assign(err, { id: k.box + 'PhoneError', className: 'pp-field-error', hidden: true });
        input.addEventListener('input', () => { st.phone = input.value; });
        input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); creditSignIn(kind); } });   // the remote window is one form: Enter must not send it
        box.append(input, err);
        const b = add(add(box, 'div', '', 'pp-credit-acts'), 'button', T('credit.signin.send'));
        b.type = 'button';
        b.addEventListener('click', () => creditSignIn(kind));
      }
      if (st.step === 'short') {
        add(box, 'b', T('credit.short', nums));
        if (st.paying) add(box, 'p', T('credit.paying'));
        const acts = document.createElement('div');
        acts.className = 'pp-credit-acts';
        if (PORTAL_BASE !== null) {
          add(box, 'p', T('credit.short.hint'));
          const a = add(acts, 'a', T('credit.buy'));
          Object.assign(a, { href: `${PORTAL_BASE}/dashboard/my/credits?lang=${curLang()}&need=${fee - st.have}`, target: '_blank', rel: 'noopener noreferrer' });
          add(a, 'span', ' ' + T('link.newtab'), 'sr-only');
        }
        const other = add(acts, 'button', T(k.free));
        other.type = 'button';
        other.addEventListener('click', k.other);
        box.append(acts);
      }
      if (had) creditFocus(kind);   // the focused control was redrawn: the keyboard stays in the box
    }
    const creditFocus = kind => { const b = document.getElementById(CREDIT_KINDS[kind].box); (b.querySelector('input, a, button') || b).focus(); };
    /* true: go on. quiet: the customer came back to the tab, so nothing moves and an unanswered check leaves the box as it is. */
    async function creditGate(kind, quiet) {
      const k = CREDIT_KINDS[kind], was = creditState[kind], fee = k.fee(), from = document.activeElement;
      const calm = () => { const e = document.activeElement; return e === from || e === document.body || document.getElementById(k.box).contains(e); };   // nobody is typing elsewhere
      if (!(fee > 0) || API_BASE === null) { setCredit(kind, null); return true; }
      const mine = { step: 'wait', asked: performance.now() };
      if (quiet) Object.assign(mine, was, { asked: mine.asked });
      setCredit(kind, mine);
      let r = null;
      try { r = await apiCall('/api/customer/credit-check', undefined, { timeout: 5000 }); } catch (_) {}
      if (creditState[kind] !== mine) return false;   // another choice or a newer check meanwhile
      const d = r && r.status === 200 ? r.data : null, put = st => setCredit(kind, Object.assign({ asked: mine.asked, fee: k.fee() }, st));
      if (r && r.status === 401) {
        customerSession = null;
        renderCustomerSession();
        put({ step: 'signin', phone: document.getElementById(k.phone).value });
        if (!quiet && calm()) creditFocus(kind);
        return false;
      }
      if (!d || !Number.isInteger(d.available)) {   // no answer, or staff: the server decides when the request is sent
        if (!quiet) setCredit(kind, null);
        return !quiet;
      }
      if (!customerSession) loadCustomerSession();   // signed in on another tab
      if (kind === 'urgent' && d.freeUrgent) { put({ step: 'free' }); return true; }
      if (d.available >= k.fee()) { put({ step: 'ok', have: d.available }); return true; }
      put({ step: 'short', have: d.available, paying: d.paying === true });
      if (!quiet && calm()) creditFocus(kind);
      return false;
    }
    async function creditSignIn(kind) {
      const k = CREDIT_KINDS[kind], input = document.getElementById(k.box + 'Phone'), phone = normalizeFaDigits(input.value.trim());
      const ok = /^09[0-9]{9}$/.test(phone);
      setFieldError(input, k.box + 'PhoneError', ok ? null : K('form.phone.invalid'));
      if (!ok) return input.focus();
      document.getElementById(k.phone).value = input.value.trim();   // the form below needs the same number
      const signedIn = await requirePhoneCode(phone, input);
      if (!signedIn) return;
      if (signedIn === 'new') signedInEarly = true;
      if (kind === 'visit') bookingWhereNext(); else creditGate(kind);
    }
    function urgentChanged() {
      renderUrgentOffer();
      if (urgentAsked()) creditGate('urgent'); else setCredit('urgent', null);
    }
    // back from the buy page: look again, for a box in sight that said "not enough", at most once in 3 seconds
    function creditRecheck() {
      if (document.hidden) return;
      for (const kind in CREDIT_KINDS) {
        const st = creditState[kind];
        if (st && st.step === 'short' && performance.now() - st.asked >= 3000 && document.getElementById(CREDIT_KINDS[kind].box).offsetParent) creditGate(kind, true);
      }
    }
    window.addEventListener('focus', creditRecheck);
    document.addEventListener('visibilitychange', creditRecheck);

    /* یک تابع، همهٔ نقاط نمایش وضعیت را پر می‌کند (سه حالت: online / offline / unknown) */
    function renderPresence() {
      renderUrgentOffer();
      renderVisitFee();
      for (const kind in CREDIT_KINDS) {
        renderCredit(kind);
        const st = creditState[kind];
        if (st && st.fee !== undefined && st.step !== 'signin' && CREDIT_KINDS[kind].fee() > 0 && st.fee !== CREDIT_KINDS[kind].fee()) creditGate(kind, true);   // the fee was changed: the numbers are old
      }
      const state = getPresenceState();
      const n = state === 'unknown' ? null : PRESENCE_ONLINE;
      const online = state === 'online';
      window.__presence = { state, count: n };

      const count = (one, many) => T(n === 1 && curLang() === 'en' ? one : many, { n: fmtNum(n) });   // English only: Persian has no plural
      const shortText = { online: T('presence.short.online', { n: fmtNum(n) }), offline: T('presence.short.offline'), unknown: T('presence.short.unknown') }[state];
      const longText = {
        online: count(K('presence.long.online.one'), K('presence.long.online')),
        offline: T('presence.long.offline'),
        unknown: T('presence.long.unknown')
      }[state];

      const badge = document.getElementById('liveWorkStatusBadge');
      if (badge) {
        document.getElementById('shopHoursStatusText').textContent = shortText;
        document.getElementById('shopHoursStatusCount').textContent = state === 'unknown' ? '—' : fmtNum(n);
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
        document.getElementById('stripPresenceTitle').textContent = { online: count(K('presence.tile.online.one'), K('presence.tile.online')), offline: T('presence.tile.offline'), unknown: T('presence.long.unknown') }[state];
        document.getElementById('stripPresenceSub').textContent = { online: T('presence.sub.online'), offline: T('presence.sub.offline'), unknown: T('presence.sub.unknown') }[state];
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
          online: count(K('presence.modal.online.one'), K('presence.modal.online')),
          offline: T('presence.modal.offline'),
          unknown: T('presence.long.unknown')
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
    /* Human check: apiCall(path, body, { humanCheck: true }) solves the puzzle first, sends it as x-human-check, and retries once
       with a fresh puzzle on HUMAN_CHECK_FAILED. The status line sits after the pressed button (aria-live polite). A puzzle that
       cannot be fetched or solved ends as HUMAN_CHECK_FAILED, which shows the «security check failed» text. */
    async function apiCallWithHumanCheck(path, body) {
      const ae = document.activeElement;
      // the pressed button; on Enter-submit the focus is in a field, so the form's submit button, else a line at the form's end
      let btn = ae && ae.closest ? ae.closest('button') : null;
      const form = !btn && ae && ae.form ? ae.form : null;
      if (form) btn = form.querySelector('button[type=submit], button:not([type])');
      // no pressed button and no form (focus left on a window title after the code window closed): the open window's own button
      if (!btn && !form && ae && ae.closest) { const dlg = ae.closest('[role=dialog]'); btn = dlg && dlg.querySelector('button[type=submit], button:not([type])'); }
      let line = null;
      const host = btn ? btn.parentNode : form;
      if (host) {
        line = document.createElement('span');
        line.setAttribute('aria-live', 'polite');
        line.className = 'text-xs text-brand-gray';
        line.style.marginInlineStart = '8px';
        host.insertBefore(line, btn ? btn.nextSibling : null);
        Promise.resolve().then(() => { line.textContent = T('humancheck.status'); });
      }
      try {
        return await window.humanCheckedCall(API_BASE, header => apiCall(path, body, { headers: { 'x-human-check': header } }));
      } finally { if (line && line.parentNode) line.parentNode.removeChild(line); }
    }
    async function apiCall(path, body, opts) {
      if (opts && opts.humanCheck && API_BASE !== null && typeof window.humanCheckedCall === 'function') return apiCallWithHumanCheck(path, body);
      if (API_BASE === null) throw Object.assign(new Error('NO_API'), { networkError: true });   // no server configured: a connection failure
      const ctrl = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, (opts && opts.timeout) || 10000);   // 5.8: the flag is set just before abort()
      try {
        const res = await fetch(API_BASE + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: Object.assign(body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' }, opts && opts.headers),
          body: body === undefined ? undefined : JSON.stringify(body),
          credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal
        });
        let data = null;
        try { data = await res.json(); } catch (_) {}
        return { status: res.status, data };
      } catch (e) {
        const aborted = !!e && e.name === 'AbortError';
        // only a TypeError is a connection failure (5.8); any other error falls to the generic message
        // navigator.onLine only picks the wording (5.8): it never stops a request, and true doesn't prove the server is reachable
        throw Object.assign(new Error(timedOut ? 'TIMEOUT' : aborted ? 'ABORTED' : 'NETWORK'),
          { timedOut, aborted: aborted && !timedOut, networkError: !aborted && e instanceof TypeError, offlineHint: navigator.onLine === false });
      } finally { clearTimeout(timer); }
    }
    // the 5.8 message for a failed call, in the shown language; '' for our own silent cancellation
    const apiErrorText = (r, err) => { const key = apiErrorMessageKey(apiResult(r, err)); return key ? T(key) : ''; };
    async function refreshPresence() {
      if (API_BASE === null) return setPresenceOnline(null);
      loadServices();   // until it has answered once
      let n = null;
      if (!urgentAsked()) URGENT_OFFER = null;   // a ticked offer keeps its text through a failed poll
      try {
        const r = await apiCall('/api/presence');
        if (r.status === 200 && r.data) { n = r.data.online; URGENT_OFFER = r.data; VISIT_FEE = r.data.visitFeeCredits || 0; setVisitPrice(r.data); setOfficeClosed(r.data.officeClosedDays, r.data.officeClosesEarly || {}); }
      } catch (_) {}
      return setPresenceOnline(n);
    }
    /* Days the owner closed the office (portal, overview page): the strip and an open booking calendar follow at once; a failed poll keeps the last answer. */
    function setOfficeClosed(days, early) {
      if (!Array.isArray(days) || JSON.stringify([days, early]) === JSON.stringify([OFFICE_CLOSED, OFFICE_EARLY])) return;
      OFFICE_CLOSED = days;
      OFFICE_EARLY = early;
      renderOfficeNow();
      // only a calendar in sight picks again: the confirm step keeps the day it shows (confirmBooking checks it), and so does the success page
      if (!document.getElementById('bookingStep2').classList.contains('hidden')) initBookingCalendar();
    }
    function startPresencePolling() {
      refreshPresence();
      setInterval(() => { if (!document.hidden) refreshPresence(); }, 30000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshPresence(); });
    }

    /* Requests go to the server only; nothing is kept in the browser. On failure the form keeps what was typed. */
    /* B: a customer signs in once with an SMS code; after that this browser sends requests without a code and the
       server files them under the signed-in number. customerSession is { phone, name } or null. */
    let customerSession = null;
    const faDigits = v => String(v).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
    function fmtDigits(v) { return curLang() === 'en' ? String(v) : faDigits(v); }   // digits of the shown language
    const CUSTOMER_FIELDS = [['remotePhoneInput', 'remoteCustomerLine'], ['bookPhoneInput', 'bookCustomerLine']];
    function renderCustomerSession() {
      renderPortalLinks();
      CUSTOMER_FIELDS.forEach(([fieldId, lineId]) => {
        const field = document.getElementById(fieldId), line = document.getElementById(lineId);
        if (!field || !line) return;
        field.readOnly = !!customerSession;
        line.classList.toggle('hidden', !customerSession);
        if (!customerSession) return;
        field.value = fmtDigits(customerSession.phone);
        line.querySelector('span').textContent = T('session.signedin', { phone: fmtDigits(customerSession.phone) });
      });
      // W1-7: the name fills empty name fields (still editable); the server's temporary name is the number itself
      const fullName = customerSession && customerSession.name;
      if (fullName && fullName !== customerSession.phone)
        ['remoteNameInput', 'bookNameInput'].forEach(id => { const e = document.getElementById(id); if (e && !e.value.trim()) e.value = fullName; });
    }
    /* L: login items. A signed-in customer's header button shows their name (or «داشبورد») and its menu holds «داشبورد» and «خروج»
       instead of the login entries; in the phone menu «همکاری با ما» stays. The menu is a light disclosure (not a dialog):
       Esc, an outside click or choosing an item closes it; with a mouse it also opens on hover and closes shortly after the pointer leaves. */
    const PORTAL_LINKS = { loginCustomer: '/login', drawerLoginCustomer: '/login', loginTech: '/signin',
      drawerLoginTech: '/signin', loginJoin: '/dashboard/apply', drawerJoin: '/dashboard/apply', footJoin: '/dashboard/apply', menuPanel: '/dashboard/my', drawerPanel: '/dashboard/my', buyCredits: '/dashboard/my/credits', bookVisitBuy: '/dashboard/my/credits', bookSummaryBuy: '/dashboard/my/credits' };
    let loginHoverOpen = false, loginHoverTimer = 0;   // opened by hover (so a click keeps it open) / pending hover close
    function renderPortalLinks() {
      const on = PORTAL_BASE !== null, user = on && !!customerSession;
      const given = user ? String(customerSession.name || '').trim() : '';
      const name = given && given !== customerSession.phone ? given : '';   // the server's temporary name is the number itself
      const label = user ? name || T('login.panel') : T('login.label');
      const btn = document.getElementById('loginBtn');
      if (btn) { btn.setAttribute('aria-label', label); btn.querySelector('.pp-hdr-label').textContent = label; }
      const menuEl = document.getElementById('loginMenu');
      if (menuEl) menuEl.setAttribute('aria-label', label);
      const dn = document.getElementById('drawerName');
      if (dn) dn.textContent = name;
      const show = { loginWrap: on, loginBtn: on, loginCustomer: !user, loginTech: !user, loginJoin: !user, menuPanel: user, menuSignOut: user,
        drawerName: !!name, drawerLoginCustomer: !user, drawerLoginTech: !user, drawerPanel: user, drawerSignOut: user, drawerJoin: on, drawerPanelNote: on, footJoin: on, buyCredits: on, bookVisitBuy: on, bookSummaryBuy: on };
      for (const id in show) { const el = document.getElementById(id); if (el) el.hidden = !(on && show[id]); }
      // W2 5.6: portal links carry the shown language (?lang=fa|en); the portal validates it on its own (P2)
      const I = window.PoshtibanI18n, lang = I && typeof I.shown === 'function' && I.shown() === 'en' ? 'en' : 'fa';
      if (on) for (const id in PORTAL_LINKS) { const a = document.getElementById(id); if (a) a.href = PORTAL_BASE + PORTAL_LINKS[id] + '?lang=' + lang; }
      for (const a of document.querySelectorAll("a[data-plan]")) a.href = planBuyHref(a.dataset.plan);
      closeLoginMenu();
    }
    /* A signed-in customer's links to the portal say so for this press (#from-site): the portal then gets the sign-in from our server
       and asks for no second SMS code. The link itself keeps the plain address (to copy or to open in another way). */
    function openSignedIn(e) {
      const a = e.button !== 2 && e.target.closest && e.target.closest('a[href]');
      if (!a || !customerSession || !PORTAL_BASE || !a.href.startsWith(PORTAL_BASE + '/dashboard/my') || a.hash) return;
      const plain = a.href;
      a.href = plain + '#from-site';
      setTimeout(() => { a.href = plain; }, 0);
    }
    document.addEventListener('click', openSignedIn, true);
    document.addEventListener('auxclick', openSignedIn, true);   // the middle button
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
      customerSession = user && user.phoneNumber ?   // workers too: everybody is a customer here
         { phone: user.phoneNumber, name: user.name || '' } : null;
      renderCustomerSession();
    }
    async function signOutCustomer() {
      let r = null;
      try { r = await apiCall('/api/auth/sign-out', {}); } catch (_) {}
      if (!r || r.status !== 200) return;   // still signed in on the server: keep showing it
      const was = customerSession;
      customerSession = null;
      signedInEarly = false;
      for (const kind in CREDIT_KINDS) setCredit(kind, null);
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
    const PHONE_CODE_COPY = { wrong: K('phonecode.wrong'), tooMany: K('phonecode.toomany') };   // keys
    let phoneCodeState = null;   // { phone, field, done, timer } while the popup is open
    /* back: the field of a credit check. Nothing is sent after that code, so the window says so, and a close goes back to the field. */
    function requirePhoneCode(phone, back) {
      return new Promise(done => {
        const field = back || CUSTOMER_FIELDS.map(([id]) => document.getElementById(id)).find(e => e && e.offsetParent !== null);
        phoneCodeState = { phone, field, back, done, timer: null };
        document.getElementById('phoneCodeText').textContent =
          T(back ? K('phonecode.text.credit') : K('phonecode.text'), { phone: fmtDigits(phone) });
        document.getElementById('phoneCodeSubmit').textContent = T(back ? K('phonecode.submit.credit') : K('phonecode.submit'));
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
        btn.textContent = left > 0 ? T('phonecode.resend.wait', { n: fmtDigits(left) }) : T('phonecode.resend');
        if (left <= 0) clearInterval(st.timer);
      };
      clearInterval(st.timer);
      tick();
      st.timer = setInterval(tick, 1000);
      showFormError('phoneCodeError', '');
      let r = null, err = null;
      try { r = await apiCall('/api/auth/phone-number/send-otp', { phoneNumber: st.phone }, { humanCheck: true }); } catch (e) { err = e; }
      if (phoneCodeState !== st || (r && r.status === 200)) return;
      showFormError('phoneCodeError', r && r.status === 429 ? T(PHONE_CODE_COPY.tooMany) : apiErrorText(r, err));
    }
    async function verifyPhoneCode() {
      const st = phoneCodeState;
      if (!st) return;
      const code = normalizeFaDigits(document.getElementById('phoneCodeInput').value.trim());
      showFormError('phoneCodeError', '');
      if (!/^[0-9]{6}$/.test(code)) return showFormError('phoneCodeError', T(PHONE_CODE_COPY.wrong));
      const btn = document.getElementById('phoneCodeSubmit');
      btn.disabled = true;
      let r = null, err = null;
      try { r = await apiCall('/api/auth/phone-number/verify', { phoneNumber: st.phone, code }); } catch (e) { err = e; } finally { btn.disabled = false; }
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
        resend.textContent = T('phonecode.resend');
        return showFormError('phoneCodeError', T(PHONE_CODE_COPY.tooMany));
      }
      // the code's own flow keeps its messages (wrong code, too many); a failed call or a server error gets the 5.8 message
      showFormError('phoneCodeError', !r || r.status >= 500 ? apiErrorText(r, err)
        : r.status === 429 ? T(PHONE_CODE_COPY.tooMany) : T(PHONE_CODE_COPY.wrong));
      // the send button was disabled while the request waited, which drops focus to the page: keep it in the window (9, focus trap)
      const modal = document.getElementById('phoneCodeModal'), input = document.getElementById('phoneCodeInput');
      if (modal && input && !modal.contains(document.activeElement)) input.focus();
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
      if (editNumber || st.back) queueMicrotask(() => st.field.focus());
      else setTimeout(() => { const b = st.field.form && st.field.form.querySelector('[type="submit"]'); if (b) b.focus(); });
    }

    let lastSubmittedLast4 = '';
    // The same form content sent again after a failure keeps its key, so the server returns the request it already
    // made (the answer may have been lost on a slow line); a new form fill gets a new key.
    let pendingRequestKey = null;
    const newRequestKey = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
      : 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    async function submitServiceRequest(body) {
      if (API_BASE === null) return { ok: false, message: T('api.error.connection') };
      const sig = JSON.stringify(body);
      if (!pendingRequestKey || pendingRequestKey.sig !== sig) pendingRequestKey = { sig, key: newRequestKey() };
      body = Object.assign({}, body, { clientKey: pendingRequestKey.key });
      let newPanel = signedInEarly;
      try {
        // W1-1: post first; the server asks for a code (401) only when this browser is not signed in. The page's own
        // idea of the session can be stale (signed in on another tab, or the first session check failed).
        let r = await apiCall('/api/requests', body, { humanCheck: true });
        if (r.status === 401 && r.data && r.data.message === 'PHONE_CODE_REQUIRED') {   // not signed in (or the session ended)
          customerSession = null;
          renderCustomerSession();
          const signedIn = await requirePhoneCode(body.phone);
          if (!signedIn) return { ok: false, message: '' };
          newPanel = signedIn === 'new';   // only a verify 200 in this submit made the account; a 403 meant a session already existed
          r = await apiCall('/api/requests', body, { humanCheck: true });
        }
        if (r.status === 201 && r.data && /^PC-[A-Z0-9]{6}$/.test(r.data.code)) {
          pendingRequestKey = null;
          signedInEarly = false;
          if (!customerSession) await loadCustomerSession();   // signed in elsewhere: the server filed it under that number
          lastSubmittedLast4 = (customerSession ? customerSession.phone : body.phone).slice(-4);
          return { ok: true, code: r.data.code, newPanel };
        }
        if (apiResult(r).code === 'INVALID_SERVICES') { servicesAt = 0; await loadServices(); }   // a service was changed or withdrawn meanwhile
        // 5.8: the status row decides; the server's own text is never shown (only a whitelisted code may pick a flow)
        return { ok: false, message: apiErrorText(r), code: apiResult(r).code };
      } catch (e) {
        return { ok: false, message: apiErrorText(null, e || {}) };
      }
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
      if (text) text.textContent = fmtHours();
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
       OFFICE_HOLIDAYS: public holidays, Persian-calendar dates as 'YYYY-MM-DD' with Latin digits, from time.ir (read 2026-12-23).
       Add the next year before each Nowruz, and check the lunar ones again then: they can move by a day.
       The server has the same list (backend/src/reservations/office-days.ts); tools/test_site_office.mjs keeps them equal.
       OFFICE_CLOSED: other days the owner closes in the portal, from GET /api/presence. OFFICE_EARLY: days that close from a time on, { '1405-10-05': '14:00' }. */
    const OFFICE_HOLIDAYS = [
      '1405-10-02', '1405-10-16', '1405-11-04', '1405-11-22', '1405-12-09', '1405-12-19', '1405-12-20', '1405-12-29',
      '1406-01-01', '1406-01-02', '1406-01-03', '1406-01-04', '1406-01-12', '1406-01-13', '1406-01-14', '1406-02-27',
      '1406-03-04', '1406-03-14', '1406-03-15', '1406-03-24', '1406-03-25', '1406-05-03', '1406-05-11', '1406-05-12',
      '1406-05-20', '1406-05-29', '1406-08-11', '1406-09-21', '1406-10-05', '1406-10-23', '1406-11-22', '1406-11-28',
      '1406-12-08', '1406-12-09', '1406-12-29'
    ];
    let OFFICE_CLOSED = [], OFFICE_EARLY = {};
    const OFFICE_DAYS = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed'];
    const OFFICE_DAY_FA = { Sat: K('office.day.sat'), Sun: K('office.day.sun'), Mon: K('office.day.mon'), Tue: K('office.day.tue'), Wed: K('office.day.wed'), Thu: K('office.day.thu'), Fri: K('office.day.fri') };
    const OFFICE_HOURS_TEXT = { open: false, title: K('office.status.hours'), sub: K('office.hours.text') };   // keys
    function tehranParts(date) {
      const parts = fmt => Object.fromEntries(fmt.formatToParts(date).map(p => [p.type, p.value]));
      const t = parts(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tehran', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }));
      const j = parts(new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' }));
      return { day: t.weekday, mins: (Number(t.hour) % 24) * 60 + Number(t.minute), jalali: j.year + '-' + j.month + '-' + j.day };
    }
    function officeIsWorkday(p) { return OFFICE_DAYS.includes(p.day) && !officeDayOff(p.jalali); }
    function officeDayOff(jalali) { return OFFICE_HOLIDAYS.includes(jalali) || OFFICE_CLOSED.includes(jalali); }
    const officeKey = (jy, jm, jd) => `${jy}-${String(jm).padStart(2, '0')}-${String(jd).padStart(2, '0')}`;
    function officeCloses(jalali) { const t = OFFICE_EARLY[jalali]; return t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : 1020; }   // minutes since midnight
    // slot 0 = 10-13, 1 = 14-17: it can be chosen only if it ends before the office closes
    function officeSlotOpen(jy, jm, jd, slot) { const key = officeKey(jy, jm, jd); return !officeDayOff(key) && [780, 1020][slot] <= officeCloses(key); }
    function officeClosedOn(jy, jm, jd) { return !officeSlotOpen(jy, jm, jd, 0); }
    function officeStatus(now = new Date()) {
      try {
        const p = tehranParts(now);
        const closes = officeCloses(p.jalali);
        if (officeIsWorkday(p) && p.mins >= 600 && p.mins < closes) return { open: true, title: T('office.status.open'), sub: closes < 1020 ? T('office.status.until.early', { time: OFFICE_EARLY[p.jalali].replace(/\d/g, c => fmtNum(c)) }) : T('office.status.until') };
        if (officeIsWorkday(p) && p.mins < 600) return { open: false, title: T('office.status.closed'), sub: T('office.status.today') };
        for (let k = 1; k <= 60; k++) {
          const q = tehranParts(new Date(now.getTime() + k * 86400000));
          if (!officeIsWorkday(q)) continue;
          const [, m, d] = q.jalali.split('-').map(Number);
          const day = T(OFFICE_DAY_FA[q.day]) + (k > 6 ? ` ${fmtNum(d)} ${T(CAL_MONTH_KEYS[m - 1])}` : '');   // a week or more away: the weekday alone would name the wrong day
          return { open: false, title: T('office.status.closed'), sub: T('office.status.day', { day }) };
        }
      } catch (_) {}
      return { open: false, title: T(OFFICE_HOURS_TEXT.title), sub: T(OFFICE_HOURS_TEXT.sub) };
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
      if (ppReduced() || n <= k) { el.textContent = fmtNum(n); return; }
      el._ppTimer = setInterval(() => { k += 1; el.textContent = fmtNum(k); if (k >= n) clearInterval(el._ppTimer); }, 220);
    }

    /* Hero: the four sample answers (approved copy) and where each "next step" leads. */
    const HERO_PROBLEMS = {
      bsod: { label: K('hero.p.bsod.label'), causes: K('hero.p.bsod.causes'), self: K('hero.p.bsod.self'), next: K('hero.p.bsod.next'), go: () => openRemoteModal('bsod') },
      slow: { label: K('hero.p.slow.label'), causes: K('hero.p.slow.causes'), self: K('hero.p.slow.self'), next: K('hero.p.slow.next'), go: () => openBookingModal('ssd') },
      wifi: { label: K('hero.p.wifi.label'), causes: K('hero.p.wifi.causes'), self: K('hero.p.wifi.self'), next: K('hero.p.wifi.next'), go: () => openBookingModal() },
      fan: { label: K('hero.p.fan.label'), causes: K('hero.p.fan.causes'), self: K('hero.p.fan.self'), next: K('hero.p.fan.next'), go: () => openBookingModal('thermal') }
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
        if (box && !aiRequest.busy) { box.value = T(P.label); if (hint) hint.textContent = ''; }
      }
      document.querySelectorAll('.pp-chip[data-problem]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.problem === id)));
      const screen = document.getElementById('heroScreen');
      screen.dataset.problem = id;
      screen.querySelectorAll('[data-scr]').forEach(s => { s.hidden = s.dataset.scr !== id; });
      ['causes', 'self', 'next'].forEach(k => { card.querySelector('[data-fill="' + k + '"]').textContent = T(P[k]); });
      heroSwap([screen.querySelector('[data-scr="' + id + '"]'), card.querySelector('.pp-scan-body')]);
      const show = step => {
        heroStep = step;
        card.dataset.step = step; card.dataset.state = step < 4 ? 'checking' : 'done';   // drives the checklist ticks (CSS)
        document.getElementById('heroScanHead').textContent = (step < 4 ? T('hero.scan.checking', { label: T(P.label) }) : T('hero.scan.result', { label: T(P.label) }));
        document.getElementById('heroCauses').hidden = step < 2;
        document.getElementById('heroSelf').hidden = step < 3;
        document.getElementById('heroNext').hidden = step < 4;
      };
      // the orange bar fills once with the checklist: a third per item, full as the result lands, then bar and track fade; a new pick restarts it from empty
      const bar = document.getElementById('heroScanBar'), STEP = 650, E = 'cubic-bezier(.23, 1, .32, 1)';
      [bar, bar.parentNode].forEach(el => el.getAnimations().forEach(a => a.cancel()));
      if (ppReduced()) { show(4); return; }   // reduced motion: every item at once, no bar (CSS hides it)
      show(1);
      [2, 3, 4].forEach((s, i) => heroTimers.push(setTimeout(() => show(s), STEP * (i + 1))));
      bar.animate([{ transform: 'scaleX(0)', easing: E }, { transform: 'scaleX(.34)', easing: E, offset: 1 / 3 }, { transform: 'scaleX(.67)', easing: E, offset: 2 / 3 }, { transform: 'scaleX(1)' }],
        { duration: STEP * 3, fill: 'forwards' });
      bar.parentNode.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 250, delay: STEP * 3 + 250, easing: 'ease-out', fill: 'forwards' });   // bar and its pale track fade together
    }
    /* Chip switch choreography: the laptop screen and the card body arrive together (one 200 ms ease-out beat, same start),
       so the picture and its answer read as one swap. The box height is fixed (heroLayout), so nothing below moves.
       A fast second tap retargets from the current opacity instead of restarting; reduced motion swaps with no movement. */
    function heroSwap(els) {
      if (ppReduced()) return;
      els.forEach((el, i) => {
        if (!el) return;
        const live = el._ppSwap && el._ppSwap.playState === 'running';
        const from = live ? Math.min(1, Number(getComputedStyle(el).opacity)) : 0;
        if (live) el._ppSwap.cancel();
        el._ppSwap = el.animate([{ opacity: from, transform: i ? 'translateY(' + ((1 - from) * 6).toFixed(1) + 'px)' : 'none' }, { opacity: 1, transform: 'none' }],
          { duration: 200, easing: 'cubic-bezier(.23, 1, .32, 1)' });
      });
    }
    let heroUserPicked = false;
    let heroStep = 4;
    // pp:languagechange: the scan card's texts in the shown language, at the step it is on (no new animation)
    function heroRelabel() {
      const P = HERO_PROBLEMS[heroCurrent], card = document.getElementById('heroScan');
      if (!P || !card) { heroLayout(); return; }
      ['causes', 'self', 'next'].forEach(k => { const el = card.querySelector('[data-fill="' + k + '"]'); if (el) el.textContent = T(P[k]); });
      const head = document.getElementById('heroScanHead');
      if (head) head.textContent = (heroStep < 4 ? T('hero.scan.checking', { label: T(P.label) }) : T('hero.scan.result', { label: T(P.label) }));
      heroLayout();
    }
    /* Hero result card geometry (owner's pick): one box height for all four answers (the longest step-4 copy, measured offscreen),
       the box bottom on the bottom edge of the remote-support button, a fixed laptop-to-box gap, the «slow» chip lifted clear of the box.
       Below 1280 the hero stacks and only the stage height follows the box. */
    const HERO_GAP = 16;
    function heroMeasure() {
      const real = document.getElementById('heroScan'), host = real.parentNode, w = real.getBoundingClientRect().width;
      let max = 0;
      Object.keys(HERO_PROBLEMS).forEach(id => {
        const P = HERO_PROBLEMS[id], c = real.cloneNode(true);
        c.removeAttribute('id'); c.querySelectorAll('[id]').forEach(e => e.removeAttribute('id'));
        c.classList.add('pp-measure'); c.style.width = w + 'px'; c.dataset.step = 4;
        c.querySelectorAll('[hidden]').forEach(e => e.removeAttribute('hidden'));
        ['causes', 'self', 'next'].forEach(k => { c.querySelector('[data-fill="' + k + '"]').textContent = T(P[k]); });
        c.querySelector('.pp-scan-head b').textContent = T('hero.scan.result', { label: T(P.label) });
        host.appendChild(c); max = Math.max(max, c.getBoundingClientRect().height); c.remove();
      });
      return Math.ceil(max);
    }
    function heroLayout() {
      const hero = document.getElementById('overview'), stage = hero && hero.querySelector('.pp-stage'), wrap = hero && hero.querySelector('.pp-laptop-wrap');
      if (!stage || !wrap || !document.getElementById('heroScan')) return;
      const vars = ['--hero-h', '--hero-bottom', '--hero-laptop-top', '--hero-lift', '--hero-stage-h', '--hero-slow-top'], set = (k, v) => hero.style.setProperty(k, v);
      vars.forEach(v => hero.style.removeProperty(v));
      const H = heroMeasure(), wh = wrap.getBoundingClientRect().height, btn = hero.querySelector('.pp-hero-alt button');
      set('--hero-h', H + 'px');
      if (matchMedia('(min-width: 1280px)').matches && btn) {
        const sr = stage.getBoundingClientRect(), off = sr.bottom - btn.getBoundingClientRect().bottom, boxTop = sr.height - off - H;
        set('--hero-bottom', off + 'px');
        const lapTop = Math.round(boxTop - HERO_GAP - wh);
        set('--hero-laptop-top', lapTop + 'px');
        set('--hero-lift', Math.max(0, 40 - lapTop) + 'px');   // 40 px = the laptop's resting top (site.css)
        const slow = hero.querySelector('.pp-chip[data-problem="slow"]'), ch = slow.offsetHeight, st = parseFloat(getComputedStyle(slow).top);
        if (st + ch > boxTop - 10) set('--hero-slow-top', Math.round(boxTop - 10 - ch) + 'px');
      } else {
        set('--hero-stage-h', Math.ceil((parseFloat(getComputedStyle(wrap).top) || 40) + wh + 20 + H) + 'px');
      }
    }
    {
      let raf = 0;
      const relayout = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(heroLayout); };
      window.addEventListener('resize', relayout);
      new MutationObserver(relayout).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });   // theme (html.dark)
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(relayout);
      window.addEventListener('load', relayout);
      relayout();
    }
    function heroNextStep() { const P = HERO_PROBLEMS[heroCurrent]; if (P) P.go(); }

    /* Tabs (help cards, "is your PC slow?", office switch, legal): click, arrow keys in the reading direction
       (RTL: ArrowLeft = next; a vertical list also takes ArrowDown / ArrowUp), Home / End; Enter / Space are the buttons' own click.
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
        const keys = { [fwd]: i + 1, [back]: i - 1, Home: 0, End: all.length - 1 };
        if (list.getAttribute('aria-orientation') === 'vertical') Object.assign(keys, { ArrowDown: i + 1, ArrowUp: i - 1 });   // «از کجا شروع کنم؟» cards stand in a column
        const to = keys[e.key];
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

    /* Remote steps: walk 1 → 2 → 3 every 5 s. Hover or focus on the steps pauses the walk (and the countdown bar) where it is;
       a click, Enter or an arrow key picks a step and stops it. No auto-walk with reduced motion. The rail fill, number, frame
       and bar all change in stepsShow(), so one CSS timing (--pp-step-t) moves them together and a new pick retargets mid-change. */
    const STEPS_MS = 5000;
    let stepsAuto = true;
    let stepsIndex = 0;
    let stepsTimer = 0, stepsLeft = STEPS_MS, stepsStarted = 0, stepsHold = false;
    function stepsShow(i) {
      stepsIndex = i;
      const btns = [...document.querySelectorAll('#remoteSteps .pp-step')];
      btns.forEach((b, k) => { b.setAttribute('aria-current', k === i ? 'step' : 'false'); b.toggleAttribute('data-done', k < i); });
      document.getElementById('remoteSteps')?.toggleAttribute('data-auto', stepsAuto);
      const fill = document.getElementById('stepsFill');   // rail fill reaches the current step's number
      if (fill && btns[i]) fill.style.height = (btns[i].offsetTop - btns[0].offsetTop) + 'px';
      if (btns.length) document.getElementById('remoteSteps')?.style.setProperty('--pp-rail', (btns[btns.length - 1].offsetTop - btns[0].offsetTop) + 'px');   // no rail under the last step
      const hint = document.getElementById('stepsHint');
      if (hint) hint.textContent = stepsAuto ? T('steps.hint.auto') : T('steps.hint.manual', { n: fmtNum(i + 1) });
    }
    function stepsRun() {   // (re)start the wait for the next step from whatever time is left
      clearTimeout(stepsTimer);
      if (!stepsAuto || stepsHold || document.hidden) return;
      stepsStarted = Date.now();
      stepsTimer = setTimeout(() => { stepsLeft = STEPS_MS; stepsShow((stepsIndex + 1) % 3); stepsRun(); }, stepsLeft);
    }
    function stepsPause(on) {
      const box = document.getElementById('remoteSteps');
      if (!stepsAuto || stepsHold === on) return;
      stepsHold = on;
      box.toggleAttribute('data-paused', on);
      if (on) { clearTimeout(stepsTimer); stepsLeft = Math.max(0, stepsLeft - (Date.now() - stepsStarted)); } else stepsRun();
    }
    function initSteps() {
      const box = document.getElementById('remoteSteps');
      if (!box) return;
      const btns = [...box.querySelectorAll('.pp-step')];
      const pick = (i, focus) => { stepsAuto = false; clearTimeout(stepsTimer); box.removeAttribute('data-paused'); stepsShow(i); if (focus) btns[i].focus(); };
      box.addEventListener('click', e => { const b = e.target.closest('.pp-step'); if (b) pick(Number(b.dataset.step)); });
      box.addEventListener('keydown', e => {   // RTL: left = next; up/down follow the vertical rail
        const step = { ArrowLeft: 1, ArrowDown: 1, ArrowRight: -1, ArrowUp: -1 }[e.key];
        const ltr = document.documentElement.dir === 'ltr' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') ? -1 : 1;
        const i = step ? (stepsIndex + step * ltr + 3) % 3 : e.key === 'Home' ? 0 : e.key === 'End' ? 2 : -1;
        if (i < 0 || !e.target.closest('.pp-step')) return;
        e.preventDefault(); pick(i, true);
      });
      const over = () => stepsPause(box.matches(':hover') || box.contains(document.activeElement));
      box.addEventListener('pointerenter', over); box.addEventListener('pointerleave', over);
      box.addEventListener('focusin', over); box.addEventListener('focusout', () => setTimeout(over));
      document.addEventListener('visibilitychange', () => {   // back on the tab: restart the wait and the countdown bar together
        if (document.hidden) { clearTimeout(stepsTimer); stepsLeft = STEPS_MS; return; }
        if (stepsAuto) { box.removeAttribute('data-auto'); void box.offsetWidth; stepsShow(stepsIndex); }
        stepsRun();
      });
      if (ppReduced()) stepsAuto = false;
      box.style.setProperty('--pp-step-ms', STEPS_MS + 'ms');
      stepsShow(0);
      window.addEventListener('resize', () => stepsShow(stepsIndex));   // step text rewraps, so the rail fill is measured again
      stepsRun();
    }

    /* FAQ category filter; visible questions are renumbered. */
    function faqFilter(cat) {
      document.querySelectorAll('#faqFilters .pp-filter').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cat === cat)));
      let n = 0;
      document.querySelectorAll('#faqList .pp-faq-item').forEach(item => {
        const show = cat === 'all' || item.dataset.cat === cat;
        item.hidden = !show;
        if (show) item.querySelector('.pp-faq-num').textContent = fmtNum(++n);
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
    const DIALOG_IDS = ['remoteModal', 'bookingModal', 'trackingModal', 'aiSettingsModal', 'aiChatDrawer', 'phoneCodeModal', 'legalModal', 'langLeaveModal'];
    const LAYER_CLOSE = { remoteModal: () => closeRemoteModal(), bookingModal: () => closeBookingModal(), trackingModal: () => closeTrackingModal(),
      aiSettingsModal: () => closeAiSettingsModal(), aiChatDrawer: () => toggleAiDrawer(false),
      phoneCodeModal: () => closePhoneCode(false), legalModal: () => closeLegalModal(), langLeaveModal: () => closeLangLeave() };
    const layers = [];   // {root, openers}: openers[0] is the layer's own; a parent closed under it adds its own after it
    const dialogFocusables = el => [...el.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')]
      .filter(e => e.offsetParent !== null);
    function layerTop() { return layers.length ? layers[layers.length - 1].root : null; }
    function layerInert() {
      const top = layerTop();
      for (const el of document.body.children) el.inert = !!top && el !== top && el.id !== 'aiDrawerScrim';   // the scrim takes its own click (closes the drawer)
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
        const drawer = document.getElementById('mobileDrawer');   // the phone menu is not a layer: it trails its own button inside the header
        const top = layerTop() || (drawer && !drawer.classList.contains('hidden') ? drawer : null);
        if (e.key !== 'Tab' || !top) return;
        const items = dialogFocusables(top);
        if (top === drawer) items.unshift(document.getElementById('mobileMenuBtn'));
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1], at = document.activeElement;
        const inside = top.contains(at) || (top === drawer && at === first);   // the menu button is part of the open menu
        if (!inside) { e.preventDefault(); first.focus(); }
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
        const top = hdr && /^(sticky|fixed)$/.test(getComputedStyle(hdr).position) ? hdr.getBoundingClientRect().bottom : 0;
        const vh = document.documentElement.clientHeight, low = r.bottom + 8 > vh;
        const block = !low && r.top - 4 >= top ? 'nearest' : low && r.height + 40 <= vh - top ? 'end' : 'start';   // (almost) as tall as the view: its start, or the header covers it
        // rows that scroll sideways on phones: a control half out of its row is left there by the browser too
        const row = el.parentElement?.closest('.pp-seg, #pricePlans')?.getBoundingClientRect();
        const inline = row && (r.left - 4 < Math.max(0, row.left) || r.right + 4 > Math.min(document.documentElement.clientWidth, row.right)) ? 'center' : 'nearest';
        if (block !== 'nearest' || inline !== 'nearest') el.scrollIntoView({ block, inline, behavior: ppReduced() ? 'instant' : 'smooth' });
      });
    }

    /* QA-4 (U-01): prices. The credit price and the services come from the server (loadServices below); the numbers here are its defaults,
       shown when the page is opened as a file (backend/test/pricing.test.ts keeps them in step). creditToman is the value of one credit (about one minute of a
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
      // monthly plans, percent off their credits (business plan approved 2026-12-10: Home 5%, Office 10%)
      plans: [
        { key: 'home', name: K('plans.home.name'), credits: 300, off: 5, who: K('plans.home.who') },
        { key: 'office', name: K('plans.office.name'), credits: 900, off: 10, who: K('plans.office.who'), featured: true }
      ],
      planPerks: [K('plans.perk.free'), K('plans.perk.queue')],
      groups: [['windows', K('plans.group.windows')], ['software', K('plans.group.software')], ['network', K('plans.group.network')], ['security', K('plans.group.security')], ['files', K('plans.group.files')], ['hardware', K('plans.group.hardware')], ['printers', K('plans.group.printers')]],
      places: { in_person: K('plans.place.in_person'), office: K('plans.place.office') },
      services: [   // group, name, credits (null: priced after the check), place
        ['windows', K('plans.job.windows'), 90, 'in_person'],
        ['windows', K('plans.job.bsod'), 45, 'any'],
        ['windows', K('plans.job.slow'), 45, 'any'],
        ['windows', K('plans.job.boot'), 60, 'in_person'],
        ['software', K('plans.job.software'), 30, 'any'],
        ['software', K('plans.job.msoffice'), 30, 'any'],
        ['software', K('plans.job.email'), 30, 'any'],
        ['network', K('plans.job.internet'), 45, 'any'],
        ['network', K('plans.job.router'), 45, 'in_person'],
        ['network', K('plans.job.share'), 45, 'any'],
        ['security', K('plans.job.virus'), 60, 'any'],
        ['security', K('plans.job.antivirus'), 30, 'any'],
        ['files', K('plans.job.backup'), 45, 'any'],
        ['files', K('plans.job.transfer'), 60, 'any'],
        ['files', K('plans.job.recovery'), null, 'office'],
        ['hardware', K('plans.job.ssd'), 60, 'in_person'],
        ['hardware', K('plans.job.ram'), 30, 'in_person'],
        ['hardware', K('plans.job.paste'), 60, 'in_person'],
        ['hardware', K('plans.job.board'), null, 'office'],
        ['printers', K('plans.job.driver'), 30, 'any'],
        ['printers', K('plans.job.printer'), 30, 'any']
      ],
      visitCredits: 50   // the urgent fee is a server setting; the request form shows it
    };
    /* 'wait': the server was asked, 'ok': it answered, 'fail': no answer. priceState is the credit price (from either answer below), listState the services.
       A Toman amount shows only when both its credits and the credit price came from the server: never an old one. */
    let priceState = API_BASE === null ? 'ok' : 'wait', listState = priceState, visitKnown = API_BASE === null;
    let SERVICES = null, servicesAt = 0;   // the server's list; null: the built-in one
    const tomanNum = (n, state = 'ok') => { const s = priceState === 'ok' ? state : priceState; return s === 'ok' ? fmtNum(n) : s === 'wait' ? '…' : '—'; };
    function setCreditToman(v) {
      if (!(v > 0) || (priceState === 'ok' && v === PRICING.creditToman)) return;
      PRICING.creditToman = v; priceState = 'ok';
      renderPricing(); renderVisitFee();
    }
    // the presence answer carries the visit cost and the credit price too: a tab left open follows a change
    function setVisitPrice(d) {
      if (Number.isInteger(d.visitFeeCredits) && !(visitKnown && d.visitFeeCredits === PRICING.visitCredits)) { visitKnown = true; PRICING.visitCredits = d.visitFeeCredits; renderPricing(); }
      setCreditToman(d.creditToman);
    }
    // asked with every presence poll until it answers, then every 5 minutes
    async function loadServices() {
      if (API_BASE === null || (SERVICES && Date.now() - servicesAt < 300000)) return;
      try {
        const r = await apiCall('/api/services');
        if (r.status === 200 && r.data && Array.isArray(r.data.services)) { SERVICES = r.data.services; servicesAt = Date.now(); listState = 'ok'; setCreditToman(r.data.creditToman); renderServicePicks(); return renderPricing(); }
      } catch (_) {}
      if (listState !== 'wait') return;   // an older answer stays
      listState = 'fail';
      if (priceState === 'wait') priceState = 'fail';
      renderServicePicks();
      renderPricing();
    }
    const roundToman = t => Math.round(t / 1000) * 1000;
    function creditsPrice(credits) {
      const tier = PRICING.volumeDiscount.find(d => credits >= d.from);
      const off = tier ? tier.off : 0;
      return { toman: roundToman(credits * PRICING.creditToman * (100 - off) / 100), off };
    }
    const planPrice = pl => roundToman(pl.credits * PRICING.creditToman * (100 - pl.off) / 100);
    const latinDigits = s => String(s).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));

    function updateCreditCalc() {
      const input = document.getElementById('creditCalcInput');
      const out = document.getElementById('creditCalcOut');
      if (!input || !out) return;
      if (document.activeElement !== input && latinDigits(input.value) === '120') input.value = fmtNum(120, curLang());   // the default follows the language (never while typing)
      const n = parseInt(latinDigits(input.value).replace(/[^0-9]/g, ''), 10);
      const { min, max } = PRICING.custom;
      if (!n || n < min || n > max) {
        out.textContent = T('calc.range', { min: fmtNum(min), max: fmtNum(max) });
        out.dataset.state = 'error';
        return;
      }
      out.dataset.state = 'ok';
      if (priceState !== 'ok') { out.textContent = priceState === 'wait' ? '…' : T('plans.price.failed'); return; }
      const p = creditsPrice(n);
      out.textContent = T('unit.toman', { n: fmtNum(p.toman) }) + (p.off ? T('calc.off', { n: fmtNum(p.off) }) : '');
    }

    /** money project 3: a monthly plan's button opens «اعتبار من» with that plan picked, in the shown language. */
    function planBuyHref(key) {
      const I = window.PoshtibanI18n, lang = I && typeof I.shown === 'function' && I.shown() === 'en' ? 'en' : 'fa';
      return PORTAL_BASE + '/dashboard/my/credits?plan=' + key + '&lang=' + lang;
    }

    function renderPricing() {
      const P = PRICING;
      document.querySelectorAll('[data-price="creditToman"]').forEach(el => { el.textContent = tomanNum(P.creditToman); });
      document.getElementById('priceNote')?.toggleAttribute('hidden', listState !== 'fail');
      document.querySelectorAll('[data-price="freeMinutes"]').forEach(el => { el.textContent = fmtNum(P.freeDiagnosisMinutes); });
      document.querySelectorAll('[data-price="customRange"]').forEach(el => { el.textContent = T('calc.range.short', { min: fmtNum(P.custom.min), max: fmtNum(P.custom.max) }); });
      const jobs = document.getElementById('priceJobs');
      if (jobs) {
        const en = curLang() === 'en', list = SERVICES ? SERVICES.map(x => [x.group, (en && x.nameEn) || x.name, x.credits, x.place, (en && x.aboutEn) || x.about]) : P.services.map(([g, name, ...x]) => [g, T(name), ...x]);
        const row = (name, c, small, state) => `<tr><th scope="row">${mdEscape(name)}${small.filter(Boolean).map(x => `<small>${mdEscape(x)}</small>`).join('')}</th>`
          + (c === null ? `<td colspan="2">${mdEscape(T('plans.job.later'))}</td>` : `<td>${fmtNum(c)}</td><td>${tomanNum(c * P.creditToman, state)}</td>`) + '</tr>';
        const table = (label, rows) => `<table class="pp-price-table"><caption class="sr-only">${mdEscape(label)} – ${mdEscape(T('plans.jobs.caption'))}</caption><thead><tr><th scope="col">${mdEscape(T('plans.jobs.col.job'))}</th>`
          + `<th scope="col">${mdEscape(T('plans.jobs.col.credits'))}</th><th scope="col">${mdEscape(T('plans.jobs.col.toman'))}</th></tr></thead><tbody>${rows}</tbody></table>`;
        // a new answer or language draws the list again: the open group and the keyboard stay where they were
        const drawn = jobs.children.length > 0, open = jobs.querySelector('details[open]')?.dataset.group, at = document.activeElement?.closest?.('#priceJobs details')?.dataset.group;
        const groups = P.groups.map(([g, label]) => [g, T(label), list.filter(x => x[0] === g)]).filter(x => x[2].length);
        jobs.innerHTML = groups.map(([g, label, rows], i) => `<details class="pp-price-group" name="price-group" data-group="${g}"${(drawn ? g === open : i === 0) ? ' open' : ''}><summary>${mdEscape(label)}</summary>`
          + table(label, rows.map(([, name, c, place, about]) => row(name, c, [about, P.places[place] && T(P.places[place])], listState)).join('')) + '</details>').join('')
          + (P.visitCredits > 0 ? table(T('plans.job.visit'), row(T('plans.job.visit'), P.visitCredits, [], visitKnown ? 'ok' : 'wait')).replace('<thead>', '<thead class="sr-only">') : '');
        if (at) jobs.querySelector(`details[data-group="${at}"] summary`)?.focus();
      }
      const packs = document.getElementById('pricePacks');
      if (packs) packs.innerHTML = P.packs.map(c => {
        const p = creditsPrice(c);
        return `<div class="pp-pack"><b>${mdEscape(T('credit.cap.chip', { n: fmtNum(c) }))}</b><span class="pp-price">${tomanNum(p.toman)} <small>${mdEscape(T('unit.toman.word'))}</small></span>`
          + (p.off ? `<span class="pp-off">${mdEscape(T('price.off', { n: fmtNum(p.off) }))}</span>` : `<span class="pp-off pp-off-none">${mdEscape(T('price.off.none'))}</span>`) + '</div>';
      }).join('');
      const plans = document.getElementById('pricePlans');
      if (plans) plans.innerHTML = P.plans.map(pl =>
        `<div class="pp-plan${pl.featured ? ' is-featured' : ''}">${pl.featured ? `<span class="pp-plan-tag">${mdEscape(T('plans.popular'))}</span>` : ''}<span class="pp-plan-name">${mdEscape(T('plans.name', { name: T(pl.name) }))}</span>`
        + `<span class="pp-price">${tomanNum(planPrice(pl))} <small>${mdEscape(T('plans.permonth'))}</small></span>`
        + `<ul><li>${mdEscape(T('plans.credits', { n: fmtNum(pl.credits), hours: fmtNum(Math.round(pl.credits / 60)) }))}</li><li>${mdEscape(T(pl.who))}</li>`
        + P.planPerks.map(x => `<li>${mdEscape(T(x))}</li>`).join('') + '</ul>'
        + (PORTAL_BASE === null ? '' : `<a class="pp-btn" data-plan="${pl.key}" data-portal href="${mdEscape(planBuyHref(pl.key))}">${mdEscape(T('plans.buy.plan'))}</a>`) + '</div>').join('');
      updateCreditCalc();
    }

    /* Choosing services in both request windows (portal: ServicePicker.tsx). One choice for both, so moving from remote to in-person keeps it.
       Without the server's list there is only the first option: the technician looks first. */
    const SVC_MAX = 10, SVC_COUNT = 20;
    // problems chosen elsewhere on the page, by the list's own names
    const SVC_NAMES = { ssd: 'ارتقای SSD', thermal: 'تعویض خمیر حرارتی و سرویس فن', ram: 'ارتقای رم', mobo: 'تعمیر مادربرد و مدار تغذیه', bsod: 'رفع خطای ویندوز یا صفحهٔ آبی' };
    const SVC_WORDS = { ssd: K('plans.job.ssd'), thermal: K('plans.job.paste'), ram: K('plans.job.ram'), mobo: K('plans.job.board'), bsod: K('plans.job.bsod') };
    let svcChosen = {}, svcWant = null, svcHave = null, svcFor = null, svcSaid = null;   // id → how many; a key of SVC_NAMES until the list is here; the customer's credits once asked; the window that chose; words the page wrote itself
    const svcSuits = (s, type) => type !== 'remote' || s.place === 'any';
    const svcPicked = type => (SERVICES || []).filter(s => svcChosen[s.id] && svcSuits(s, type));
    const svcBody = type => svcPicked(type).map(s => ({ id: s.id, count: svcChosen[s.id] }));
    const svcLimit = s => Math.min(SVC_COUNT, s.credits ? Math.floor(3000 / s.credits) : SVC_COUNT);   // as the server: at most 3,000 credits a service
    const svcTotal = type => svcPicked(type).reduce((n, s) => n + (s.credits || 0) * svcChosen[s.id], 0);
    /** A window opens with this problem (or none) chosen. */
    function svcStart(key) {
      if (svcSaid && svcSaid.el.value === svcSaid.text) svcSaid.el.value = '';
      svcSaid = null; svcChosen = {}; svcWant = Object.hasOwn(SVC_NAMES, key ?? '') ? key : null;
    }
    function svcFindWanted(now) {
      if (!svcWant || (!SERVICES && listState !== 'fail' && !now)) return;
      const s = (SERVICES || []).find(x => x.name === SVC_NAMES[svcWant]);
      if (s) svcChosen[s.id] = 1;
      else {   // no list, or the service is gone: the problem goes along in words, where the visitor sees it
        const el = document.getElementById(svcWant === 'bsod' ? 'remoteProblemInput' : 'bookOtherServiceInput');
        if (!el.value.trim()) { el.value = T(SVC_WORDS[svcWant]); svcSaid = { el, text: el.value }; }
      }
      svcWant = null;
    }
    function renderServicePick(boxId, type) {
      const box = document.getElementById(boxId + 'List'), sum = document.getElementById(boxId + 'Sum');   // the sum stays the same element, so a screen reader hears its changes
      if (!box) return;
      svcFindWanted();
      const en = curLang() === 'en', picked = svcPicked(type), total = svcTotal(type), full = picked.length >= SVC_MAX, name = s => (en && s.nameEn) || s.name;
      const at = document.activeElement?.closest?.('#' + boxId) ? document.activeElement.id : null;
      const tick = (id, on, off, call, text) => `<label class="pp-svc-pick"><input type="checkbox" id="${id}"${on ? ' checked' : ''}${off ? ' disabled' : ''} ${call}><span>${text}</span></label>`;
      const row = s => {
        const ok = svcSuits(s, type), n = ok ? svcChosen[s.id] || 0 : 0, id = `${boxId}-${mdEscape(s.id)}`, of = `data-id="${mdEscape(s.id)}"`;
        const step = (d, icon, key, off) => `<button type="button" id="${id}-${icon}" ${of} data-step="${d}" data-onclick="svcStep(this)" aria-label="${mdEscape(T(key, { name: name(s) }))}"${off ? ' disabled' : ''}><svg class="pp-ic" aria-hidden="true" focusable="false"><use href="#ic-${icon}"/></svg></button>`;
        return '<li>' + tick(id, n > 0, !ok || (full && !n), `${of} data-onchange="svcTick(this)"`, `<b>${mdEscape(name(s))}</b>${PRICING.places[s.place] ? ` <small>${mdEscape(T(PRICING.places[s.place]))}</small>` : ''}`)
          + `<span class="pp-svc-price">${mdEscape(s.credits === null ? T('plans.job.later') : T('credit.cap.chip', { n: fmtNum(s.credits) }))}</span>`
          + ((en && s.aboutEn) || s.about ? `<p>${mdEscape((en && s.aboutEn) || s.about)}</p>` : '')
          + (n ? `<p class="pp-svc-count"><span>${mdEscape(T('svc.count'))}</span>${step(-1, 'minus', 'svc.less', n <= 1)}<b>${fmtNum(n)}</b>${step(1, 'plus', 'svc.more', n >= svcLimit(s))}</p>` : '')
          + (ok ? '' : `<p><button type="button" class="pp-btn-ghost pp-svc-go" ${of} data-onclick="svcOnsite(this)" aria-label="${mdEscape(T('svc.onsite') + ': ' + name(s))}">${mdEscape(T('svc.onsite'))}</button></p>`) + '</li>';
      };
      const drawn = !!box.querySelector('details'), open = [...(box.querySelectorAll?.('details[open]') || [])].map(d => d.dataset.group);
      box.innerHTML = tick(boxId + '-none', !picked.length, false, 'data-onchange="svcNone()"', `<b>${mdEscape(T('svc.unknown'))}</b>`)
        + PRICING.groups.map(([g, label]) => {
          const list = (SERVICES || []).filter(s => s.group === g), mine = list.filter(s => picked.includes(s)).length;
          return list.length ? `<details class="pp-price-group" data-group="${g}"${(drawn ? open.includes(g) : mine) ? ' open' : ''}><summary id="${boxId}-g-${g}"><span>${mdEscape(T(label))}${mine ? ` <small>${mdEscape(T('svc.chosen', { n: fmtNum(mine) }))}</small>` : ''}</span></summary>`
            + `<ul>${list.map(row).join('')}</ul>${g === 'hardware' ? `<p class="pp-win-hint">${mdEscape(T('svc.parts'))}</p>` : ''}</details>` : '';
        }).join('');
      const said = (full ? `<p>${mdEscape(T('svc.max'))}</p>` : '')
        + (total ? `<p><b>${mdEscape(T('svc.total', { n: fmtNum(total), toman: tomanNum(total * PRICING.creditToman, listState) }))}</b> ${mdEscape(T('svc.total.note'))}</p>` : '')
        + (total && svcHave !== null && svcHave < total ? `<p>${mdEscape(T('svc.short', { n: fmtNum(total - svcHave) }))}</p>` : '');
      if (sum.innerHTML !== said) sum.innerHTML = said;
      if (at) {   // everything was drawn again: the keyboard stays where it was, or on the service's tick when its button is off now
        const el = document.getElementById(at);
        (el && !el.disabled ? el : document.getElementById(at.replace(/-(minus|plus)$/, '')) || document.getElementById(boxId + '-none'))?.focus();
      }
    }
    function renderServicePicks() {
      renderServicePick('remoteServices', 'remote'); renderServicePick('bookServices', 'onsite');
      const count = document.getElementById('bookSelectedCountText');
      if (count) count.textContent = bookCountText();
      updateBookVisitChoice(); bookingSummaryTexts();   // a list that comes or changes later: the other steps say the same
    }
    /** What the customer is short of, said early; asked once per window and only when signed in. The request can be sent either way. */
    async function svcCredit() {
      if (API_BASE === null || !customerSession || svcHave !== null || !Object.keys(svcChosen).length) return;
      try { const r = await apiCall('/api/customer/credit-check'); if (r.status === 200 && Number.isInteger(r.data?.available)) { svcHave = r.data.available; renderServicePicks(); } } catch (_) {}
    }
    function svcSet(next) { playHapticSound('click'); svcWant = null; svcChosen = next; renderServicePicks(); svcCredit(); }
    function svcNone() { svcSet({}); }
    function svcToggle(id) { const { [id]: had, ...rest } = svcChosen; svcSet(had ? rest : { ...rest, [id]: 1 }); }
    function svcCount(id, d) { svcSet({ ...svcChosen, [id]: Math.min(svcLimit(SERVICES.find(s => s.id === id)), Math.max(1, (svcChosen[id] || 1) + d)) }); }
    function svcTick(el) { svcToggle(el.dataset.id); }
    function svcStep(el) { svcCount(el.dataset.id, Number(el.dataset.step)); }
    /** «درخواست حضوری می‌دهم» on a service that can't be done remotely: the booking window with everything chosen and written so far. */
    function svcOnsite(el) {
      const id = el.dataset.id;
      if (svcPicked('onsite').length < SVC_MAX) svcChosen = { ...svcChosen, [id]: svcChosen[id] || 1 };
      const told = document.getElementById('bookOtherServiceInput'), problem = document.getElementById('remoteProblemInput').value;
      if (!told.value.trim()) told.value = problem;
      closeRemoteModal(); openBookingModal(null, true);
    }

    // Remote-support panels: closed by tap on phones; at 900 px and up always open and not closable (no ::details-content, older browsers)
    function initRemotePanels() {
      const panels = [...document.querySelectorAll('#remote-support details.pp-acc')];
      if (!panels.length || !window.matchMedia) return;
      const wide = matchMedia('(min-width: 900px)');
      const sync = () => panels.forEach(d => {
        const s = d.querySelector('summary');
        if (wide.matches) { d.open = true; s.setAttribute('tabindex', '-1'); } else s.removeAttribute('tabindex');
      });
      panels.forEach(d => d.querySelector('summary').addEventListener('click', e => { if (wide.matches) e.preventDefault(); }));
      sync();
      if (wide.addEventListener) wide.addEventListener('change', sync);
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
      initRemotePanels();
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
      diagStandard = true;
      const val = selected.value;

      const titleEl = document.getElementById("diagReportTitle");
      const descEl = document.getElementById("diagReportDesc");
      const badgeEl = document.getElementById("diagBadgeUrgency");
      const aiBadge = document.getElementById("aiGeneratedBadge");

      if (aiBadge) aiBadge.classList.add("hidden");

      if (val === "thermal") {
        if (titleEl) titleEl.textContent = T('diag.thermal.title', { device: T(selectedDiagDeviceType) });
        if (descEl) descEl.textContent = T('diag.thermal.desc');
        if (badgeEl) {
          badgeEl.textContent = T('diag.badge.initial');
          badgeEl.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-500 mb-2 inline-block";
        }
        latestAiRecommendedService = "thermal";
      } else if (val === "display") {
        if (titleEl) titleEl.textContent = T('diag.display.title');
        if (descEl) descEl.textContent = T('diag.display.desc');
        if (badgeEl) {
          badgeEl.textContent = T('diag.badge.inperson');
          badgeEl.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-rose-500/10 text-rose-500 mb-2 inline-block";
        }
        latestAiRecommendedService = "mobo";
      } else if (val === "slow") {
        if (titleEl) titleEl.textContent = T('diag.slow.title');
        if (descEl) descEl.textContent = T('diag.slow.desc');
        if (badgeEl) {
          badgeEl.textContent = T('diag.badge.remote');
          badgeEl.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-brand-blue/10 text-brand-blue mb-2 inline-block";
        }
        latestAiRecommendedService = "ssd";
      } else if (val === "bsod") {
        if (titleEl) titleEl.textContent = T('diag.bsod.title');
        if (descEl) descEl.textContent = T('diag.bsod.desc');
        if (badgeEl) {
          badgeEl.textContent = T('diag.badge.initial');
          badgeEl.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-purple-500/10 text-purple-600 dark:text-purple-400 mb-2 inline-block";
        }
        latestAiRecommendedService = "ram";
      }
    }

    let selectedBookingDateStr = "";
    let selectedBookingTimeStr = "۱۰:۰۰ الی ۱۳:۰۰";

    function openBookingModal(serviceKey, keepServices) {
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
      if (keepServices !== true) svcStart(serviceKey);
      svcFor = 'onsite';
      svcHave = null;
      document.getElementById('bookServicesList').innerHTML = '';   // drawn afresh: the groups with a choice open
      renderServicePicks(); svcCredit();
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

    const CAL_MONTH_KEYS = [K('cal.month.1'), K('cal.month.2'), K('cal.month.3'), K('cal.month.4'), K('cal.month.5'), K('cal.month.6'),
      K('cal.month.7'), K('cal.month.8'), K('cal.month.9'), K('cal.month.10'), K('cal.month.11'), K('cal.month.12')];
    const CAL_WEEKDAY_KEYS = [K('cal.weekday.0'), K('cal.weekday.1'), K('cal.weekday.2'), K('cal.weekday.3'), K('cal.weekday.4'),
      K('cal.weekday.5'), K('cal.weekday.6')];   // 0 = Saturday
    const calYear = y => fmtNum(y).replace(/[٬,]/g, '');
    const calMonthLabel = (jy, jm) => T('cal.month.year', { month: T(CAL_MONTH_KEYS[jm - 1]), y: calYear(jy) });
    // {jy, jm, jd} -> "شنبه، ۱۲ دی ۱۴۰۶" / "Saturday, 12 Dey 1406 (1 Jan 2028)"; uses toGregorian (audit:W1A-03 keeps the Jalali maths)
    function bookingDateLabel(o) {
      if (!o) return '';
      const g = toGregorian(o.jy, o.jm, o.jd);
      const wi = (new Date(g.gy, g.gm - 1, g.gd, 12).getDay() + 1) % 7;
      const base = T('cal.date', { weekday: T(CAL_WEEKDAY_KEYS[wi]), d: fmtNum(o.jd), month: T(CAL_MONTH_KEYS[o.jm - 1]), y: calYear(o.jy) });
      if (curLang() !== 'en') return base;
      const mon = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(g.gy, g.gm - 1, g.gd)));
      return `${base} (${g.gd} ${mon} ${g.gy})`;
    }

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
      return new Date(t.getFullYear(), t.getMonth(), t.getDate() + (todayHasSlot() ? 0 : 1), 12, 0, 0, 0);
    }
    // the last slot of today that is still possible: the afternoon ends at 17:00; with an early closing only the morning is left, until 13:00
    function todayHasSlot() {
      const p = tehranParts(new Date());
      return p.mins < (officeCloses(p.jalali) < 1020 ? 780 : 1020);
    }
    function bookingIsoDay(day) { const g = toGregorian(day.jy, day.jm, day.jd); return `${g.gy}-${String(g.gm).padStart(2, '0')}-${String(g.gd).padStart(2, '0')}`; }
    // W1-4: after 13:00 Tehran time the 10–13 slot is gone for today; the afternoon slot is chosen instead
    function syncBookingSlots() {
      const [am, pm] = document.querySelectorAll('.book-time-btn');
      const sel = selectedBookingDateObj;
      if (!am || !pm || !sel) return;
      const t = getNowTehranDate(), g = toGregorian(sel.jy, sel.jm, sel.jd);
      am.disabled = g.gy === t.getFullYear() && g.gm === t.getMonth() + 1 && g.gd === t.getDate() && tehranParts(new Date()).mins >= 780;
      pm.disabled = !officeSlotOpen(sel.jy, sel.jm, sel.jd, 1);   // the office closes early that day
      if (am.disabled && selectedBookingTimeStr === '۱۰:۰۰ الی ۱۳:۰۰') selectBookingTime(pm, '۱۴:۰۰ الی ۱۷:۰۰', true);
      if (pm.disabled && selectedBookingTimeStr === '۱۴:۰۰ الی ۱۷:۰۰') selectBookingTime(am, '۱۰:۰۰ الی ۱۳:۰۰', true);
    }

    function initBookingCalendar() {
      const tehranNow = getNowTehranDate();
      const todayJ = toJalaali(tehranNow.getFullYear(), tehranNow.getMonth() + 1, tehranNow.getDate());

      // W1-4: a kept choice that has become past, or a closed day, is picked again
      const firstDay = bookingFirstDay();
      if (selectedBookingDateObj) {
        const g = toGregorian(selectedBookingDateObj.jy, selectedBookingDateObj.jm, selectedBookingDateObj.jd);
        if (new Date(g.gy, g.gm - 1, g.gd, 12, 0, 0, 0) < firstDay || officeClosedOn(selectedBookingDateObj.jy, selectedBookingDateObj.jm, selectedBookingDateObj.jd)) selectedBookingDateObj = null;
      }
      // If not yet selected or needs reset, pick first available working day (Sat to Wed)
      if (!selectedBookingDateObj) {
        for (let offset = 0; offset < 60; offset++) {
          const testD = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate() + offset, 12, 0, 0);
          const w = (testD.getDay() + 1) % 7;
          if (w <= 4) { // Saturday (0) through Wednesday (4)
            const j = toJalaali(testD.getFullYear(), testD.getMonth() + 1, testD.getDate());
            if (officeClosedOn(j.jy, j.jm, j.jd)) continue;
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
        if (badge) badge.textContent = bookingDateLabel(selectedBookingDateObj);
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
        monthTitle.textContent = calMonthLabel(calVisibleYear, calVisibleMonth);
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

        if (isWeekend || officeClosedOn(calVisibleYear, calVisibleMonth, d)) {
          // Thursday / Friday, a public holiday or a day the owner closed (Off)
          cell.className = "cal-day-cell-off h-8 sm:h-9 rounded-xl flex items-center justify-center text-[11px] font-normal";
          cell.title = T('cal.day.off.title');
          cell.innerHTML = `<span>${fmtNum(d)}</span>`;
        } else if (isPast || isBeyondMax) {
          // Past or outside 60-day limit
          cell.className = "cal-day-cell-disabled h-8 sm:h-9 rounded-xl flex items-center justify-center text-[11px] font-normal";
          cell.title = isPast ? T('cal.day.past') : T('cal.day.beyond');
          cell.innerHTML = `<span>${fmtNum(d)}</span>`;
        } else {
          // Available working day (Saturday to Wednesday within 30 days)
          const btn = document.createElement("button");
          btn.type = "button";
          btn.setAttribute("aria-label", bookingDateLabel({ jy: calVisibleYear, jm: calVisibleMonth, jd: d }));
          btn.setAttribute("aria-pressed", String(!!isSelected));
          btn.onclick = () => selectCalendarDate(calVisibleYear, calVisibleMonth, d, weekdayName);

          if (isSelected) {
            btn.className = "cal-day-cell selected w-full h-8 sm:h-9 rounded-xl flex flex-col items-center justify-center text-xs font-bold transition bg-brand-blue text-white shadow-sm shadow-brand-blue/30 ring-2 ring-brand-blue/30";
          } else {
            btn.className = "cal-day-cell w-full h-8 sm:h-9 rounded-xl flex flex-col items-center justify-center text-xs font-semibold transition bg-white/70 dark:bg-white/5 border border-black/[0.04] dark:border-white/[0.06] text-brand-dark dark:text-white";
          }

          let inner = `<span>${fmtNum(d)}</span>`;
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
      if (badge) badge.textContent = bookingDateLabel(selectedBookingDateObj);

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

    const BOOK_STEPS = ['bookingStep1', 'bookingStepWhere', 'bookingStep2', 'bookingStep3', 'bookingStep4'];
    // step: 1 what, 'where', 2 when, 3 contact, 4 sent
    function goToBookingStep(step, keepFocus) {
      playHapticSound('click');
      BOOK_STEPS.forEach(id => document.getElementById(id).classList.add("hidden"));
      const target = document.getElementById(step === 'where' ? 'bookingStepWhere' : `bookingStep${step}`);
      if (target) target.classList.remove("hidden");
      const prog = document.getElementById('bookProg'), at = BOOK_STEPS.indexOf(target?.id);
      prog.hidden = at > 3;   // the "sent" view has no step
      if (at >= 0 && at <= 3) target.querySelector('h3').after(prog);
      [...prog.children].forEach((li, i) => { li.toggleAttribute('data-done', i < at); if (i === at) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
      document.getElementById('bookingModal').scrollTop = 0;
      if (step === 'where') updateBookVisitChoice();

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
        if (otherRow) otherRow.classList.toggle('hidden', !otherVal);
        if (otherText) otherText.textContent = otherVal || T('booking.summary.noother');

        if (timeSummary) timeSummary.textContent = T('booking.summary.time', { date: bookingDateLabel(selectedBookingDateObj) });
        if (countSummary) countSummary.textContent = bookCountText();
        if (priceSummary) priceSummary.textContent = bookPriceText();
      }

      // W1-14: keyboard and screen-reader focus follows the step change (opening the window leaves it to the dialog helper)
      if (!keepFocus && target) target.querySelector('h3')?.focus();
    }

    function getBookVisitChoice() {
      const el = document.querySelector('input[name="bookVisitChoice"]:checked');
      return el ? el.value : 'office';
    }
    function bookCountText() {
      const n = svcPicked('onsite').length;
      return !n ? T('svc.unknown') : T(n === 1 && curLang() === 'en' ? K('booking.count.one') : K('booking.count'), { n: fmtNum(n) });   // English only: Persian has no plural
    }
    function bookPriceText() {
      return VISIT_FEE > 0 && getBookVisitChoice() === 'visit' ? T('booking.summary.price.visit', { credits: fmtNum(VISIT_FEE) }) : T('booking.summary.price');
    }
    // the home-visit fee: its rules and the buy link under the choice, and the summary's cost line
    function renderVisitFee() {
      const on = VISIT_FEE > 0 && getBookVisitChoice() === 'visit';
      document.getElementById('bookVisitFee').classList.toggle('hidden', !on);
      document.getElementById('bookSummaryBuy').classList.toggle('hidden', !on);
      // the first sentence is the amount, the rest are the rules
      const fee = on ? T('booking.visit.fee', { credits: fmtNum(VISIT_FEE), toman: fmtToman(VISIT_FEE * PRICING.creditToman) }) : '', cut = fee.indexOf('. ') + 1;
      const b = document.createElement('b'); b.textContent = fee.slice(0, cut);
      document.getElementById('bookVisitFeeText').replaceChildren(b, fee.slice(cut));
      document.getElementById('bookSummaryPriceText').textContent = bookPriceText();
    }
    function updateBookVisitChoice() {
      const wrap = document.getElementById('bookAddressWrap'), home = document.querySelector('input[name="bookVisitChoice"][value="visit"]');
      home.disabled = svcPicked('onsite').some(s => s.place === 'office');   // the server refuses it too
      if (home.disabled && home.checked) document.querySelector('input[name="bookVisitChoice"][value="office"]').checked = true;
      document.getElementById('bookOfficeOnly').classList.toggle('hidden', !home.disabled);
      const visit = getBookVisitChoice() === 'visit';
      if (!visit) setCredit('visit', null);
      renderVisitFee();
      if (wrap) wrap.classList.toggle('hidden', !visit);
      if (visit && wrap?.offsetParent) window.bookMap?.show();   // the first request to our map service comes with this choice, not before
      // Q-S6-3: the checklist speaks to a technician visit instead of bringing the device
      const title = document.getElementById('intakeChecklistTitle');
      const charger = document.getElementById('intakeChargerText');
      if (title) title.textContent = visit ? T('booking.intake.title.visit') : T('booking.intake.title.office');
      if (charger) charger.textContent = visit ? T('booking.intake.charger.visit') : T('booking.intake.charger.office');
    }

    // same rules as confirmBooking and the remote form; the errors show once a field is left (quiet = while typing: only clears them)
    const BOOK_CHECKS = [
      ['bookNameInput', 'bookNameError', K('rform.error.name'), el => el.validity.valid && el.value.trim().length >= 2],
      ['bookPhoneInput', 'bookPhoneError', K('form.phone.invalid'), el => /^09[0-9]{9}$/.test(normalizeFaDigits(el.value.trim()))]
    ];
    function updateBookFieldErrors(quiet, anyTick) {
      return BOOK_CHECKS.map(([id, errId, key, ok]) => {
        const el = document.getElementById(id);
        if (!el) return true;
        const good = ok(el);
        if (good || !quiet) setFieldError(el, errId, !good && (el.value.trim() || anyTick) ? key : null);
        return good;
      }).every(Boolean);
    }
    function updateIntakeCheckboxesState(quiet) {
      const c1 = document.getElementById("checkIntakeCharger");
      const c2 = document.getElementById("checkIntakeBackup");
      const c3 = document.getElementById("checkIntakePassword");
      const btn = document.getElementById("bookSubmitBtn");
      const countText = document.getElementById("intakeCheckCountText");
      if (!btn) return;

      const count = (c1?.checked ? 1 : 0) + (c2?.checked ? 1 : 0) + (c3?.checked ? 1 : 0);
      if (countText) {
        countText.textContent = T('booking.intake.count', { n: fmtNum(count) });
      }

      const fieldsOk = updateBookFieldErrors(quiet === true, count > 0);
      const allChecked = count === 3 && fieldsOk;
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
        showToast(T('booking.toast.tickall'));
        return;
      }

      if (!bookWhatOk()) { goToBookingStep(1); bookWhatOk(true); return; }
      const day = selectedBookingDateObj;
      const closedMeanwhile = () => { goToBookingStep(2); showToast(T('booking.toast.dayclosed')); };
      if (day && !officeSlotOpen(day.jy, day.jm, day.jd, selectedBookingTimeStr === '۱۰:۰۰ الی ۱۳:۰۰' ? 0 : 1)) {   // the office closed while this window was open
        closedMeanwhile();
        return;
      }
      const visitChoice = getBookVisitChoice();
      if (!bookWhereOk()) { goToBookingStep('where', true); bookWhereOk(true); return; }
      const nameInput = document.getElementById("bookNameInput");
      const clientName = nameInput ? nameInput.value.trim() : "";
      const modelInput = document.getElementById("bookModelInput");
      const deviceModel = modelInput ? modelInput.value.trim() : "";
      const phoneInput = document.getElementById("bookPhoneInput");
      const clientPhone = normalizeFaDigits(phoneInput ? phoneInput.value.trim() : "");

      const phoneRegex = /^09[0-9]{9}$/;
      if (!phoneRegex.test(clientPhone)) {
        showToast(T('form.phone.invalid'));
        if (phoneInput) phoneInput.focus();
        return;
      }

      const otherText = ((document.getElementById('bookOtherServiceInput') || {}).value || '').trim();
      const description = [deviceModel && `دستگاه: ${deviceModel}`, otherText && `توضیح: ${otherText}`]
        .filter(Boolean).join('\n').slice(0, 1000);
      const btn = document.getElementById("bookSubmitBtn");
      if (btn) btn.disabled = true;
      const result = await submitServiceRequest({
        type: 'onsite', name: clientName, phone: clientPhone,
        services: svcBody('onsite'),
        description, preferredDay: bookingIsoDay(day), preferredDate: selectedBookingDateStr, preferredSlot: selectedBookingTimeStr,
        visitChoice, address: visitChoice === 'visit' ? bookAddress() : undefined,
        neighbourhood: visitChoice === 'visit' ? document.getElementById('bookHoodInput').value.trim() : undefined,
        location: visitChoice === 'visit' ? window.bookMap?.point() || undefined : undefined
      });
      updateIntakeCheckboxesState();
      if (!result.ok && result.code === 'DAY_CLOSED') {   // the server knew first
        await refreshPresence();
        closedMeanwhile();
        return;
      }
      if (!result.ok && result.code === 'INVALID_SERVICES') { goToBookingStep(1); showToast(result.message); return; }
      if (!result.ok && result.code === 'NOT_ENOUGH_CREDITS') {   // spent meanwhile: the same box, with fresh numbers
        await refreshPresence();   // the fee may have been changed, or never have arrived
        goToBookingStep('where', true);
        if (await creditGate('visit')) showToast(result.message);
        return;
      }
      if (!result.ok) {
        showFormError('bookSubmitError', result.message);   // F-01: shown once, under the form (a toast covered the button on phones)
        return;
      }
      playHapticSound('success');
      setCredit('visit', null);   // the next request asks again

      const successCode = document.getElementById("bookSuccessCode");
      const successName = document.getElementById("bookSuccessName");
      const successCount = document.getElementById("bookSuccessServicesCount");
      const successTime = document.getElementById("bookSuccessTime");
      const successLine = document.getElementById("bookSuccessLine");
      const officeRow = document.getElementById("bookSuccessOfficeRow");

      if (successCode) successCode.textContent = result.code;
      document.getElementById('bookSuccessPanel').classList.toggle('hidden', !result.newPanel);
      if (successName) successName.textContent = clientName;
      if (successCount) successCount.textContent = bookCountText();
      if (successTime) successTime.textContent = T('booking.success.time', { date: bookingDateLabel(selectedBookingDateObj) });
      if (successLine) successLine.textContent = visitChoice === 'visit'
        ? T('booking.success.visit')
        : T('booking.success.office');
      if (officeRow) officeRow.classList.toggle('hidden', visitChoice === 'visit');
      document.getElementById('bookOtherServiceInput').value = '';   // the next booking says its own
      if (visitChoice === 'visit') {   // another visit in the same page may be to another home
        ['bookHoodInput', 'bookAddressInput', 'bookPlateInput', 'bookUnitInput'].forEach(id => { document.getElementById(id).value = ''; });
        window.bookMap?.reset();
      }

      goToBookingStep(4);
      showToast(T('form.toast.sent'));
    }

    function updateAiKeySettingsStatus() {
      const input = document.getElementById("userCustomApiKeyInput");
      const migrationNotice = document.getElementById("legacyApiKeyMigrationNotice");
      if (input) input.value = "";
      if (migrationNotice) migrationNotice.classList.toggle("hidden", !legacyGeminiKeyPendingRemoval);
      const opt = document.querySelector(`.aiProviderSelect-opt[data-value="${aiConfig.provider}"]`);
      if (opt) selectModalDropdownOption("aiProviderSelect", aiConfig.provider, opt.querySelector("span").textContent, true);
      syncProviderNeeded();
      const model = document.getElementById("aiModelInput");
      const baseInput = document.getElementById("aiBaseUrlInput");
      if (model) model.value = aiConfig.model;
      if (baseInput) baseInput.value = aiConfig.base;
      document.getElementById("aiBaseUrlRow")?.classList.toggle("hidden", aiConfig.provider !== "custom");
      document.getElementById("aiCustomHelp")?.classList.toggle("hidden", aiConfig.provider !== "custom");
      renderAiKeyStatus();
    }

    // IRAN-01: Save stays off, with its reason shown, until a service is chosen
    function syncProviderNeeded() {
      const chosen = !!document.getElementById("aiProviderSelect")?.value;
      const save = document.getElementById("aiSaveBtn");
      if (save) save.disabled = !chosen;
      document.getElementById("aiProviderNeeded")?.classList.toggle("hidden", chosen);
    }

    function onAiProviderChange() {
      syncProviderNeeded();
      const provider = document.getElementById("aiProviderSelect").value;
      document.getElementById("aiModelInput").value = (AI_PROVIDERS[provider] || AI_PROVIDERS.openai).model;
      document.getElementById("aiBaseUrlRow").classList.toggle("hidden", provider !== "custom");
      const help = document.getElementById("aiCustomHelp");
      if (help) help.classList.toggle("hidden", provider !== "custom");
    }

    function isHttpsUrl(value) {
      if (/\s/.test(value)) return false;   // the URL parser quietly accepts "https:// a b"
      try { const u = new URL(value); return u.protocol === "https:" && !!u.hostname; } catch (_) { return false; }
    }

    function renderAiKeyStatus() {
      const statusText = document.getElementById("apiKeyStatusText");
      if (!statusText) return;

      if (getEffectiveApiKey() && aiKeyRejected) {
        statusText.textContent = T('aikey.status.rejected');
        statusText.className = "text-rose-500 dark:text-rose-400 font-bold";
      } else if (getEffectiveApiKey() && aiUnreachable) {
        statusText.textContent = T('aikey.status.unreachable');
        statusText.className = "text-rose-500 dark:text-rose-400 font-bold";
      } else if (getEffectiveApiKey()) {
        statusText.textContent = T('aikey.status.active', { provider: aiProviderName() });
        statusText.className = "text-brand-blue font-bold";
      } else if (legacyGeminiKeyPendingRemoval) {
        statusText.textContent = T('aikey.status.legacy');
        statusText.className = "text-brand-blue font-bold";
      } else {
        statusText.textContent = T('aikey.status.guide');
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
      const provider = document.getElementById("aiProviderSelect")?.value || "";
      if (!AI_PROVIDERS[provider]) return;   // Save is off until a service is chosen; this is only a guard
      const model = (document.getElementById("aiModelInput")?.value || "").trim();
      const base = (document.getElementById("aiBaseUrlInput")?.value || "").trim();
      if (val && provider === "custom" && !isHttpsUrl(base)) { showToast(T('aikey.toast.https')); return; }
      if (val && !model) { showToast(T('aikey.toast.model')); return; }
      aiConfig.provider = provider;
      aiConfig.model = model || AI_PROVIDERS[aiConfig.provider].model;
      aiConfig.base = base;
      aiSessionKey.set(val);
      aiKeyRejected = false;
      aiUnreachable = false;
      aiTextSkip = '';
      updateAiKeySettingsStatus();
      if (val) {
        showToast(T('aikey.toast.saved'));
      } else {
        showToast(T('aikey.toast.cleared'));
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
        showToast(T('aikey.toast.legacy.cleared'));
        closeAiSettingsModal();
      } else {
        showToast(T('aikey.toast.legacy.kept'));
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
      showToast(removed ? T('aikey.toast.all.cleared') : T('aikey.toast.legacy.left'));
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
    /* The two languages are two pages on the built site. i18n.js asks here before it leaves: true = the question is open and runs go() on yes. */
    let langLeaveGo = null;
    function confirmLangLeave(go) {
      const typed = [...document.querySelectorAll('textarea, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"])')]
        .some(e => !e.readOnly && e.value.trim() && latinDigits(e.value) !== latinDigits(e.defaultValue) && e.value !== customerSession?.name);
      const talked = [...document.getElementById('aiChatHistoryContainer').children].some(c => !c.hasAttribute('data-keep'));
      if (!typed && !talked) return false;
      langLeaveGo = go;
      const modal = document.getElementById('langLeaveModal'), opener = document.activeElement;
      closeMobileMenu();
      modal.classList.remove('hidden');
      modal.classList.add('grid');
      layerOpen(modal, opener);
      lockBodyScroll();
      return true;
    }
    function closeLangLeave(leave) {
      const modal = document.getElementById('langLeaveModal');
      if (modal.classList.contains('hidden')) return;
      modal.classList.add('hidden');
      modal.classList.remove('grid');
      layerClose(modal);
      unlockBodyScroll();
      if (leave) langLeaveGo();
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
      new: [K('track.status.new'), 1], assigned: [K('track.status.assigned'), 2], in_progress: [K('track.status.inprogress'), 3],
      waiting_customer: [K('track.status.waiting'), 3], escalated: [K('track.status.escalated'), 2],
      appointment_scheduled: [K('track.status.appointment'), 3], awaiting_choice: [K('track.status.choice'), 3], resolved: [K('track.status.resolved'), 4], cancelled: [K('track.status.cancelled'), 0]
    };
    const APPOINTMENT_KIND = { office: K('track.kind.office'), onsite: K('track.kind.onsite') };
    let trackingBusy = false;

    async function searchTrackingTicket() {
      if (trackingBusy) return;
      playHapticSound('click');
      const input = document.getElementById("trackingSearchInput");
      const last4Input = document.getElementById("trackingLast4Input");
      const val = normalizeFaDigits(input ? input.value : "").trim().toUpperCase();
      const last4 = normalizeFaDigits(last4Input ? last4Input.value : "").trim();

      if (!val) {
        showToast(T('track.toast.code'));
        return;
      }
      if (!/^\d{4}$/.test(last4)) {
        showToast(T('track.toast.last4'));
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

      let r = null, err = null;
      trackingBusy = true;
      try { r = await apiCall('/api/requests/track', { code: val, last4 }, { humanCheck: true }); } catch (e) { err = e; } finally { trackingBusy = false; }

      if (!r || (r.status !== 200 && r.status !== 404)) {
        if (card) card.classList.add("hidden");
        // 5.8 rows; the connection, time-out and server rows keep tracking's own approved wording
        const key = apiErrorMessageKey(apiResult(r, err));
        if (key) showToast(['api.error.connection', 'api.error.timeout', 'api.error.unavailable'].includes(key) ? T('track.error.unreachable') : T(key));
        return;
      }
      if (card) card.classList.remove("hidden");
      if (deviceTitle) deviceTitle.textContent = T('track.result.title', { code: val });
      if (apptRow) apptRow.classList.add("hidden");
      const urgentRow = document.getElementById("trackUrgentRow");
      urgentRow.classList.add("hidden");
      // W1-8: the old local dispute row (browser credits) is not read here any more; Part D replaces it

      if (r.status === 404 || !r.data || !TRACK_STATUS[r.data.status]) {
        if (statusBadge) statusBadge.textContent = T('track.notfound.badge');
        if (techNotes) techNotes.textContent = T('track.notfound.text');
        if (progressBar) progressBar.style.width = "0%";
        labels.forEach(el => { if (el) el.className = "text-brand-gray"; });
        return;
      }

      const [statusKey, step] = TRACK_STATUS[r.data.status];
      if (statusBadge) statusBadge.textContent = T(r.data.status === 'appointment_scheduled' && !r.data.appointment ? K('track.status.notime') : statusKey);
      if (techNotes) techNotes.textContent = r.data.publicNote || '—';
      if (r.data.appointment && r.data.appointment.at && apptRow && apptText) {
        const when = new Date(r.data.appointment.at).toLocaleString(curLang() === 'en' ? 'en-US-u-ca-persian' : 'fa-IR', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Tehran' });
        const kind = APPOINTMENT_KIND[r.data.appointment.kind];
        apptText.textContent = [kind && T(kind), when].filter(Boolean).join(' · ');
        apptRow.classList.remove("hidden");
      } else if (r.data.lostDay && apptRow && apptText) {   // the office closed and cancelled the time; the request itself is still open
        apptText.textContent = T('track.appointment.lost');
        if (PORTAL_BASE !== null) {
          const a = document.createElement('a');
          a.href = `${PORTAL_BASE}/dashboard/my/requests/${encodeURIComponent(val)}`;
          a.className = 'text-brand-blue font-semibold underline';
          a.textContent = T('track.appointment.lost.link');
          apptText.append(' ', a);
        }
        apptRow.classList.remove("hidden");
      }
      if (r.data.urgentUntil || r.data.urgentMissed) {
        urgentRow.textContent = r.data.urgentUntil
          ? T('track.urgent.waiting', { time: new Date(r.data.urgentUntil).toLocaleTimeString(curLang() === 'en' ? 'en-GB' : 'fa-IR', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tehran' }) })
          : T('track.urgent.missed');
        urgentRow.classList.remove("hidden");
      }
      if (progressBar) progressBar.style.width = `${step * 25}%`;
      labels.forEach((el, i) => {
        if (el) el.className = i + 1 < step || step === 4 ? "text-emerald-500 font-bold" : i + 1 === step ? "text-brand-blue font-bold" : "text-brand-gray";
      });
      showToast(T('track.toast.status', { code: val }));
    }

    /* Drive speed comparison (phase 5): rated maximum sequential read in MB/s (owner approved 2026-11-30); the bar is its share
       of 15,000 MB/s, one linear scale; the HDD bar stays under it as the base. Names and values are the option's own (keyed) text. */
    const BENCH = {   // [MB/s, tag, value key, difference key]
      hdd: [190, 'HDD', K('bench.hdd.read'), K('bench.base')],
      sata: [560, 'SATA SSD', K('bench.sata.read'), K('bench.sata.read.diff')],
      nvme: [7450, 'PCIe 4.0', K('bench.nvme.read'), K('bench.nvme.read.diff')],
      gen5: [14900, 'PCIe 5.0', K('bench.gen5.read'), K('bench.gen5.read.diff')]
    };
    const BENCH_MAX = 15000;
    let benchType = 'nvme';
    const benchBtn = t => document.getElementById('benchBtn' + t[0].toUpperCase() + t.slice(1));
    function benchTexts(type) {
      const name = benchBtn(type)?.querySelector('b')?.textContent.trim() || '';
      const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      set('benchName', name); set('benchTag', BENCH[type][1]);
      set('benchReadSpeed', T(BENCH[type][2]) || '—');   // break-ui: a missing value keeps its line instead of collapsing the card   // .pp-meter-val is unicode-bidi: isolate, so a Latin unit (MB/s) stays one run
      set('benchReadDiff', T(BENCH[type][3]));
      set('benchBarLabel', name);
    }
    function setStorageBenchmark(type, focus) {
      playHapticSound('click');
      benchType = BENCH[type] ? type : 'nvme';
      Object.keys(BENCH).forEach(t => { const b = benchBtn(t); if (b) { b.setAttribute('aria-checked', t === benchType); b.tabIndex = t === benchType ? 0 : -1; } });
      if (focus) benchBtn(benchType)?.focus();
      document.getElementById('benchReadBar')?.style.setProperty('--s', (BENCH[benchType][0] / BENCH_MAX).toFixed(4));
      const ref = document.getElementById('benchRefRow'); if (ref) ref.hidden = benchType === 'hdd';
      benchTexts(benchType);
    }

    /* RAM comparison (owner approved 2026-11-30 15:45): a verdict per amount; peak bandwidth per module as a share of 60 GB/s,
       one linear scale, DDR3 kept under it as the base. */
    const RAM_AMT = { 4: K('ram.amt.4.text'), 8: K('ram.amt.8.text'), 16: K('ram.amt.16.text'), 32: K('ram.amt.32.text'), 64: K('ram.amt.64.text') };
    const RAM_TYPE = {   // [GB/s, value key, difference key]
      ddr3: [12.8, K('ram.ddr3.speed'), K('bench.base')],
      ddr4: [25.6, K('ram.ddr4.speed'), K('ram.ddr4.diff')],
      ddr5: [51.2, K('ram.ddr5.speed'), K('ram.ddr5.diff')]
    };
    const RAM_MAX = 60;
    let ramAmt = '8', ramType = 'ddr4';
    function radioPick(prefix, keys, on, focus) {
      keys.forEach(k => { const b = document.getElementById(prefix + k); if (b) { b.setAttribute('aria-checked', k === on); b.tabIndex = k === on ? 0 : -1; if (focus && k === on) b.focus(); } });
    }
    function ramTexts() {
      const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      set('ramAmtName', document.querySelector('#ramAmt' + ramAmt + ' b')?.textContent.trim() || '');
      set('ramVerdict', T(RAM_AMT[ramAmt]) || '—');
      set('ramTypeName', ramType.toUpperCase()); set('ramBarLabel', ramType.toUpperCase());
      set('ramTypeSpeed', T(RAM_TYPE[ramType][1]) || '—');
      set('ramTypeDiff', T(RAM_TYPE[ramType][2]));
      ramCards();
    }
    // phone: one card per group with ‹ › like the bottleneck part cards; the chips are hidden below 768 px
    const ramOpts = kind => [...document.querySelectorAll(`#ram-compare [aria-labelledby="${kind === 'amt' ? 'ramAmtHead' : 'ramTypeHead'}"] [role="radio"]`)];
    function ramCards() {
      document.querySelectorAll('#ram-compare [data-ram]').forEach(box => {
        const opts = ramOpts(box.dataset.ram), i = opts.findIndex(o => o.getAttribute('aria-checked') === 'true');
        if (i < 0) return;
        box.querySelector('[data-main]').textContent = opts[i].querySelector('b').textContent.trim();
        box.querySelector('[data-sub]').textContent = opts[i].querySelector('span')?.textContent.trim() || '';
        box.querySelectorAll('.pp-bn-dots i').forEach((d, k) => d.toggleAttribute('data-on', k <= i));
        box.querySelectorAll('.pp-bn-step').forEach(b => { const n = i + Number(b.dataset.step); b.disabled = n < 0 || n >= opts.length; });
      });
    }
    function stepRam(kind, d) {
      const opts = ramOpts(kind), n = opts.findIndex(o => o.getAttribute('aria-checked') === 'true') + d;
      if (opts[n]) (kind === 'amt' ? setRamAmount : setRamType)(opts[n].dataset.value);
    }
    function setRamAmount(v, focus) {
      playHapticSound('click');
      ramAmt = RAM_AMT[v] ? String(v) : '8';
      radioPick('ramAmt', Object.keys(RAM_AMT), ramAmt, focus);
      ramTexts();
    }
    function setRamType(t, focus) {
      playHapticSound('click');
      ramType = RAM_TYPE[t] ? t : 'ddr4';
      radioPick('ramType', ['3', '4', '5'], ramType.slice(3), focus);
      document.getElementById('ramTypeBar')?.style.setProperty('--s', (RAM_TYPE[ramType][0] / RAM_MAX).toFixed(4));
      const ref = document.getElementById('ramRefRow'); if (ref) ref.hidden = ramType === 'ddr3';
      ramTexts();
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
      if (scoreEl) scoreEl.textContent = T('unit.percent', { n: fmtNum(score) });

      const TEXT = {
        storage: [T('sim.storage.title'), T('sim.storage.desc')],
        ram: [T('sim.ram.title'), T('sim.ram.desc')],
        cpu: [T('sim.cpu.title'), T('sim.cpu.desc')],
        balanced: [T('sim.balanced.title'), T('sim.balanced.desc')]
      }[bottleneckType];
      if (titleEl) titleEl.textContent = TEXT[0];
      if (descEl) descEl.textContent = TEXT[1];
      if (pillEl) pillEl.textContent = T('sim.pill');
      const bar = document.getElementById("simScoreBar");
      if (bar) { bar.style.setProperty('--s', (score / 100).toFixed(2)); bar.dataset.lv = bottleneckType === 'balanced' ? 'good' : 'weak'; }
      bottleneckPartsShow(bottleneckType);
      const projected = bottleneckProjectedScore(cpu, ram, storage);
      if (projLabelEl) projLabelEl.textContent = projected === null ? T('sim.upgrade.none') : T('sim.upgrade.label');
      if (projEl) {
        projEl.textContent = projected === null ? "" : T('unit.percent', { n: fmtNum(projected) });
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
    // the contact radios; the form reads the hidden field, whose value is the Persian word staff see
    function pickRemoteChannel(radio) { document.getElementById('remoteChannelSelect').value = radio.value; }
    function openRemoteModal(serviceKey) {
      playHapticSound('click');
      if (serviceKey || svcFor !== 'remote') svcStart(serviceKey);   // closed and opened again: the choices stay; another window's don't come along
      svcFor = 'remote';
      svcHave = null;
      const modal = document.getElementById("remoteModal");
      if (!modal) return;
      const formView = document.getElementById("remoteFormView");
      const successView = document.getElementById("remoteSuccessView");
      if (formView) formView.classList.remove("hidden");
      if (successView) successView.classList.add("hidden");
      renderPresence();
      document.getElementById('remoteServicesList').innerHTML = '';   // drawn afresh: the groups with a choice open
      renderServicePicks(); svcCredit();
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

    // [field id, error id, message key, test]; the name keeps its own rules (minlength 2, not only spaces: audit:W1A-06)
    const REMOTE_CHECKS = [
      ['remoteNameInput', 'remoteNameError', K('rform.error.name'), el => el.validity.valid && el.value.trim().length >= 2],
      ['remotePhoneInput', 'remotePhoneError', K('form.phone.invalid'), el => /^09[0-9]{9}$/.test(normalizeFaDigits(el.value.trim()))],
      ['remoteConsentCheck', 'remoteConsentError', K('rform.error.consent'), el => el.checked]
    ];
    function setFieldError(field, errId, key) {
      const err = document.getElementById(errId);
      if (!field || !err) return;
      const ids = (field.getAttribute('aria-describedby') || '').split(/\s+/).filter(x => x && x !== errId);
      if (key) {
        err.textContent = T(key);
        err.dataset.key = key;
        err.hidden = false;
        field.setAttribute('aria-invalid', 'true');
        ids.push(errId);
      } else {
        err.textContent = '';
        delete err.dataset.key;
        err.hidden = true;
        field.removeAttribute('aria-invalid');
      }
      if (ids.length) field.setAttribute('aria-describedby', ids.join(' ')); else field.removeAttribute('aria-describedby');
    }
    // returns the first invalid field (focused), or null
    function validateRemoteForm() {
      let first = null;
      REMOTE_CHECKS.forEach(([id, errId, key, ok]) => {
        const el = document.getElementById(id);
        if (!el) return;
        const bad = !ok(el);
        setFieldError(el, errId, bad ? key : null);
        if (bad && !first) first = el;
      });
      if (first) first.focus();
      return first;
    }

    async function handleRemoteSubmit(e) {
      e.preventDefault();
      showFormError('remoteSubmitError', '');
      const urgent = urgentAsked();
      if (validateRemoteForm()) return;

      const nameEl = document.getElementById("remoteNameInput");
      const phoneEl = document.getElementById("remotePhoneInput");
      const osEl = document.getElementById("remoteOsSelect");
      const toolEl = document.getElementById("remoteToolSelect");
      const problemEl = document.getElementById("remoteProblemInput");
      const channelEl = document.getElementById("remoteChannelSelect");
      const consentEl = document.getElementById("remoteConsentCheck");

      const clientName = nameEl ? nameEl.value.trim() : "";
      const phone = normalizeFaDigits(phoneEl ? phoneEl.value.trim() : "");
      const osLabel = osEl ? osEl.value : "سایر / نمی‌دانم";
      const what = svcPicked('remote').map(x => x.name).join('، ');
      const tool = toolEl ? toolEl.value : "";
      const problem = problemEl ? problemEl.value.trim() : "";
      const channel = channelEl ? channelEl.value : "تماس تلفنی";

      if (!consentEl) return;   // the checks above already stopped an invalid form

      const TOOL_KEYS = { 'AnyDesk': 'anydesk', 'درسان‌دسک (DorsanDesk)': 'dorsandesk' };
      const CONTACT_KEYS = { 'تماس تلفنی': 'phone', 'واتساپ': 'whatsapp', 'تلگرام': 'telegram', 'بله': 'bale' };
      const btn = document.getElementById("remoteSubmitBtn");
      if (btn) btn.disabled = true;
      let result;
      try {
      if (urgent && creditState.urgent && !['ok', 'free'].includes(creditState.urgent.step) && !(await creditGate('urgent'))) return;
      result = await submitServiceRequest({
        ...(urgent ? { urgent } : {}),
        type: 'remote', name: clientName, phone, os: osLabel, services: svcBody('remote'), tool: TOOL_KEYS[tool] || 'unknown',
        contactMethod: CONTACT_KEYS[channel] || 'phone', consent: true, description: problem
      });
      } finally { if (btn) btn.disabled = false; }   // 5.8: the loading state always clears
      if (!result.ok && urgent && result.code === 'NOT_ENOUGH_CREDITS' && !(await creditGate('urgent'))) return;
      if (!result.ok) {
        showFormError('remoteSubmitError', result.message);   // F-01: shown once, under the form (a toast covered the button on phones)
        return;
      }
      svcStart();   // the next request chooses again
      const code = result.code;
      const promise = urgent && URGENT_OFFER ? T('rsuccess.next.urgent', { minutes: fmtNum(URGENT_OFFER.urgentMinutes) }) : '';
      document.getElementById('remoteUrgentCheck').checked = false;   // the next request decides again
      urgentChanged();

      const codeEl = document.getElementById("remoteSuccessCode");
      const nextEl = document.getElementById("remoteSuccessNext");
      const handoffEl = document.getElementById("remoteSuccessHandoff");
      if (codeEl) codeEl.textContent = code;
      document.getElementById('remoteSuccessPanel').classList.toggle('hidden', !result.newPanel);

      if (nextEl) {
        nextEl.textContent = promise || T('rsuccess.next');
      }

      // DL: where to get the remote app the customer chose (both apps when they chose «نمی‌دانم»)
      const REMOTE_APPS = {
        'AnyDesk': { name: 'AnyDesk', url: 'https://anydesk.com/en/all-platforms', line: K('rsuccess.tool.anydesk') },
        'درسان‌دسک (DorsanDesk)': { name: K('rsuccess.tool.dorsandesk.name'), key: true, url: 'https://dorsandesk.ir/', line: K('rsuccess.tool.dorsandesk') }
      };
      const toolLine = document.getElementById("remoteSuccessTool");
      const downloads = document.getElementById("remoteSuccessDownloads");
      if (toolLine && downloads) {
        const chosen = REMOTE_APPS[tool];
        toolLine.textContent = chosen ? T(chosen.line) : T('rsuccess.tool.other');
        downloads.innerHTML = (chosen ? [chosen] : Object.values(REMOTE_APPS))
          .map(a => `<a class="pp-dl" href="${a.url}" target="_blank" rel="noopener noreferrer">${mdEscape(T('rsuccess.download', { name: a.key ? T(a.name) : a.name }))}<span class="sr-only"> ${mdEscape(T('link.newtab'))}</span></a>`).join('');
      }

      if (handoffEl) {
        const summary = `درخواست پشتیبانی ریموت ${code}%0Aنام: ${encodeURIComponent(clientName)}%0Aموبایل: ${phone}%0Aسیستم: ${encodeURIComponent(osLabel)}%0Aمشکل: ${encodeURIComponent([what, problem].filter(Boolean).join(' — '))}%0Aابزار: ${encodeURIComponent(tool)}`;
        let html = "";
        if (SITE_CONTACT.whatsapp) {
          html += `<a href="https://wa.me/${SITE_CONTACT.whatsapp}?text=${summary}" target="_blank" rel="noopener noreferrer" class="px-3.5 py-2 rounded-full bg-green-500/10 text-green-600 dark:text-green-400 text-[11px] font-bold hover:bg-green-500/20 transition">${mdEscape(T('rsuccess.whatsapp'))}</a>`;
        }
        if (SITE_CONTACT.telegram) {
          html += `<a href="https://t.me/${SITE_CONTACT.telegram}" target="_blank" rel="noopener noreferrer" class="px-3.5 py-2 rounded-full bg-sky-500/10 text-sky-600 dark:text-sky-400 text-[11px] font-bold hover:bg-sky-500/20 transition">${mdEscape(T('rsuccess.telegram'))}</a>`;
        }
        handoffEl.innerHTML = html;
      }

      const formView = document.getElementById("remoteFormView");
      const successView = document.getElementById("remoteSuccessView");
      if (formView) formView.classList.add("hidden");
      if (successView) successView.classList.remove("hidden");
      if (successView) successView.querySelector('h3')?.focus();   // W1-14: the form is gone, focus moves to the success heading
      playHapticSound("success");
      showToast(T('form.toast.sent'));
    }

    /* FAQ Accordion Toggle */
    /* F-13: آکاردئون پرسش‌های متداول — وضعیت اعلام‌شده به صفحه‌خوان + باز/بستهٔ نرم */
    function toggleFaq(btn) {
      playHapticSound('click');
      const answer = btn.nextElementSibling;
      const icon = btn.querySelector(".faq-icon");
      if (!answer) return;
      // W1-16: a toggle during the previous animation would let that animation's finish handler hide the answer again
      // measure first: cancel() snaps the box back to its resting height, so a re-toggle mid-motion continues from here
      let from = null;
      if (answer._faqAnim) { from = answer.getBoundingClientRect().height; answer._faqAnim.cancel(); answer._faqAnim = null; answer.style.overflow = ""; answer.style.height = ""; }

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
          [{ height: (from || 0) + "px" }, { height: target + "px" }],
          { duration: 220, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }
        );
        answer._faqAnim = anim;
        anim.onfinish = () => { answer._faqAnim = null; answer.style.overflow = ""; answer.style.height = ""; };
        setState(true);
      } else {
        if (reduceMotion || typeof answer.animate !== "function") {
          answer.classList.add("hidden"); setState(false); return;
        }
        answer.style.overflow = "hidden";
        const current = from === null ? answer.getBoundingClientRect().height : from;
        const anim = answer.animate(
          [{ height: current + "px" }, { height: "0px" }],
          { duration: 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }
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
      const syncHeader = () => {
        const header = document.getElementById("mainHeader");
        if (!header) return;
        header.dataset.hdr = window.scrollY > 40 ? "glass" : "top";   // V3: see-through bar once the page has moved
        // V3: the nav pill of the section in view; none above the first target (the hero is not a nav item);
        // a repeated target marks its last link («دفتر ما» for #office, whose name matches the section)
        const probe = window.scrollY + header.getBoundingClientRect().height + 120;
        let cur = null, best = -1;
        for (const l of navLinks) {
          const t = document.querySelector(l.getAttribute("href"));
          const y = t ? t.getBoundingClientRect().top + window.scrollY : Infinity;
          if (y <= probe && y >= best) { best = y; cur = l; }
        }
        for (const l of navLinks) { if (l === cur) l.setAttribute("aria-current", "true"); else l.removeAttribute("aria-current"); }
      };
      const navLinks = [...(document.getElementById("mainHeader")?.querySelectorAll(".pp-nav a[href^='#']") || [])];
      let headerFrame = 0;   // one layout read per frame, not per scroll event
      window.addEventListener("scroll", () => { if (!headerFrame) headerFrame = requestAnimationFrame(() => { headerFrame = 0; syncHeader(); }); }, { passive: true });
      syncHeader();   // a reload halfway down the page starts in the right state

      initShopHours();
      loadCustomerSession();   // B
      initLoginMenu();         // L
      initR1Home();
      renderPresence();
      initDropZone();            // F-06: drag & drop روی ناحیهٔ بارگذاری تصویر
      // W1-8: the old local credits code (browser storage) no longer runs on load; Part D replaces it
      setInterval(renderPresence, 60000);   // S5: refreshed from the presence API
      runBottleneckSimulation();
      initRadioArrows(document.getElementById('slow-pc'));
      benchTexts(benchType);
      ramTexts();
      updateDiagnosticReport();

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
          closeMobileMenu();
        }
      });

      // Click outside to close the remote form's custom dropdowns
      document.addEventListener("click", (e) => {
        (typeof MODAL_DROPDOWNS !== 'undefined' ? MODAL_DROPDOWNS : []).forEach(key => {
          const container = document.getElementById(key + 'Container');
          if (container && !container.contains(e.target)) closeModalDropdown(key);
        });
      });
      // W2 5.6: the portal links follow the shown language (added last, so the P2/P3 call order before it is unchanged)
      window.addEventListener('pp:languagechange', onLanguageChange);
      if (curLang() !== 'fa') onLanguageChange();   // English was applied before this listener existed: render once now
    });

    if (legacyGeminiKeyPendingRemoval) {
      document.addEventListener("DOMContentLoaded", () => {
        if (legacyGeminiKeyPendingRemoval && !legacyGeminiKeyPromptDismissedThisPage) {
          openAiSettingsModal(true);
        }
      }, { once: true });
    }

    /* W2 5.4: components with lasting interface text re-render only their own labels; user text, answers and the conversation
       are never touched. Each part is isolated, so one failing part can't stop the others. */
    function onLanguageChange() {
      const parts = [renderCustomerSession, renderPresence, renderOfficeNow, renderIntakeHours, updateThemeUI, renderPricing, syncDropLabels,
        runBottleneckSimulation, () => benchTexts(benchType), ramTexts, heroRelabel, renderAiKeyStatus, updateChecklistProgress,
        renderServicePicks, updateIntakeCheckboxesState, updateBookVisitChoice,
        () => stepsShow(stepsIndex),
        () => { const on = document.querySelector('#faqFilters .pp-filter[aria-pressed="true"]'); if (on) faqFilter(on.dataset.cat); },
        () => { if (diagStandard) updateDiagnosticReport(); },
        () => {
          const b = document.getElementById('aiBtnText'); if (b && !aiRequest.busy) b.textContent = T('ai.btn.label');
          const v = document.getElementById('aiVisionBtnText'), vb = document.getElementById('aiVisionSubmitBtn');
          if (v && !(vb && vb.disabled)) { v.innerHTML = poshIcon('camera', 'w-3.5 h-3.5'); v.append(T('ai.photo.btn')); }
        },
        () => document.querySelectorAll('.pp-field-error[data-key]').forEach(el => { el.textContent = T(el.dataset.key); }),
        () => {
          const badge = document.getElementById('calSelectedDateBadge');
          if (badge) badge.textContent = bookingDateLabel(selectedBookingDateObj);
          const grid = document.getElementById('calDaysGrid');
          if (grid && grid.children.length) renderCalendarDays();
        },
        () => { const r = document.getElementById('phoneCodeResend'); if (r && !phoneCodeState) r.textContent = T('phonecode.resend'); },
        () => { const t = document.getElementById('toastBox'); if (t) { clearTimeout(toastTimer); t.classList.add('opacity-0', 'pointer-events-none'); t.textContent = T('toast.placeholder'); } },   // a shown toast is in the old language: drop it
        () => { const b = document.getElementById('aiGeneratedBadge'); const sp = b && b.classList.contains('hidden') && b.querySelector('span:last-child'); if (sp) sp.textContent = T('ai.badge.placeholder'); },
        bookingSummaryTexts];
      parts.forEach(f => { try { f(); } catch (e) { console.error('pp:languagechange part failed', e); } });
    }

    // the booking window's summary (step 3) and success (step 4) texts in the shown language
    function bookingSummaryTexts() {
      const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
      const n = bookCountText();
      const when = bookingDateLabel(selectedBookingDateObj);
      set('bookSummaryTime', when ? T('booking.summary.time', { date: when }) : '');
      set('bookSummaryServiceCount', n);
      set('bookSummaryPriceText', bookPriceText());
      set('bookSuccessServicesCount', n);
      set('bookSuccessTime', when ? T('booking.success.time', { date: when }) : '');
      set('bookSuccessLine', getBookVisitChoice() === 'visit' ? T('booking.success.visit') : T('booking.success.office'));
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
    // without a chosen service the technician needs a few words
    function bookWhatOk(show) {
      const el = document.getElementById('bookOtherServiceInput'), ok = svcPicked('onsite').length > 0 || el.value.trim().length >= 4;
      if (show && !ok) { showToast(T('booking.toast.other')); el.focus(); }
      return ok;
    }
    function bookingStep1Next() {
      if (svcWant) { svcFindWanted(true); renderServicePicks(); }   // still no list: the problem goes on in words, and a late list changes nothing
      if (bookWhatOk(true)) goToBookingStep('where');
    }
    // the address as staff read it: the street, then the plate and the unit when given
    function bookAddress() {
      const val = id => document.getElementById(id).value.trim(), plate = val('bookPlateInput'), unit = val('bookUnitInput');
      return [val('bookAddressInput'), plate && `پلاک ${plate}`, unit && `واحد ${unit}`].filter(Boolean).join('، ');
    }
    /* A home visit needs a neighbourhood (2 to 60 characters) and an address (the server takes 5 to 300). show: also say what is missing and go there. */
    function bookWhereOk(show) {
      let ok = true;
      for (const [id, error, min, text] of [['bookHoodInput', 'bookHoodError', 2, K('booking.toast.hood')], ['bookAddressInput', 'bookAddressError', 5, K('booking.toast.address')]]) {
        const el = document.getElementById(id), good = getBookVisitChoice() !== 'visit' || el.value.trim().length >= min;
        if (show || good) setFieldError(el, error, good ? null : text);
        if (show && !good && ok) el.focus();   // the first one that is missing
        ok = ok && good;
      }
      return ok && (getBookVisitChoice() !== 'visit' || !window.bookMap || window.bookMap.ok(show));
    }
    async function bookingWhereNext() {
      if (!bookWhereOk(true)) return;
      if (getBookVisitChoice() === 'visit' && !(await creditGate('visit'))) return;
      // the window may have been closed, or the choice or address changed, while the server answered
      if (document.getElementById('bookingStepWhere').offsetParent && bookWhereOk(true)) goToBookingStep(2);
    }
    function dimLabelWhenUnchecked(input) {
      input.closest('label').classList.toggle('opacity-60', !input.checked);
    }
    // stopImmediatePropagation: the page's own Escape listener sits on document too (after actions.js's).
    function phoneCodeKeydown(event) {
      if (event.key === 'Escape') { event.stopImmediatePropagation(); closePhoneCode(false); }
    }
