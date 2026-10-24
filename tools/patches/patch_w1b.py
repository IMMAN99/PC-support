"""W1 group 2 (approved 2026-10-24, Poshtiban_PC_W1_Website_Bugs_And_Golive.md, W1-9 … W1-13): AI troubleshooter correctness.
W1-9 the result badge and the booking preselection come from the local engine's own match (top intent id); live model text
is matched on whole words; nothing matched → the neutral badge and «کار دیگر». «مادربرد» no longer means critical.
W1-10 the chat drawer's offline replies reuse the main engine's word-boundary terms (AI_RX_L / AI_TERMS; «بو» no longer
matches «بوت»/«بوق»); the main tool's follow-up chips get their own row in the main card and feed the main tool.
W1-11 no internal error code in the photo fallback text; Persian digits in the booking success line; a booking opened
without a service starts with nothing chosen, and step 1's «ادامه» then asks for one (existing toast).
W1-12 the closing line of local answers (Q-W1-1). W1-13 a rejected visitor key (AUTH_HTTP_*) shows a toast once per failure
and the settings status «کلید پذیرفته نشد» until a new key is saved (Q-W1-2). The key stays memory-only.
Applies to the current dev source (after commit ee32500); it is not idempotent.
Usage (repo root): python3 tools/patches/patch_w1b.py پشتیبان_رایانه.html
Every replacement asserts its exact match count; nothing is written if any check fails."""
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
s = SRC.read_text(encoding="utf-8")


def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n:
        raise SystemExit(f"expected {n} match(es), found {c}: {old[:90]!r}")
    s = s.replace(old, new)


KEY_TOAST = "کلید هوش مصنوعی پذیرفته نشد؛ فعلاً راهنمای داخلی جواب می‌دهد."
CLOSING = "اگر با این راه‌ها حل نشد، درخواست پشتیبانی ریموت بده تا یک کارشناس کمکت کند."

# ---------------- W1-13: a rejected key is shown, once per failure ----------------
rep('''    function getEffectiveApiKey() {
      return sessionGeminiApiKey;
    }
''', f'''    function getEffectiveApiKey() {{
      return sessionGeminiApiKey;
    }}

    // W1-13: the visitor's own key was refused (AUTH_HTTP_*); cleared when a new key is saved
    let aiKeyRejected = false;
    function noteAiKeyRejected(err) {{
      if (!err || !String(err.message || '').startsWith('AUTH_HTTP_')) return false;
      aiKeyRejected = true;
      renderAiKeyStatus();
      showToast("{KEY_TOAST}");
      return true;
    }}
''')
rep('''        renderAiDiagnosticOutput("گزارش عیب‌یابی بر اساس شرح مشکل شما", fallbackReport, false);
        showToast("نتیجهٔ بررسی آماده شد ✓");''', '''        renderAiDiagnosticOutput("گزارش عیب‌یابی بر اساس شرح مشکل شما", fallbackReport, false, { intent: aiLastLocalIntent });
        if (!noteAiKeyRejected(err)) showToast("نتیجهٔ بررسی آماده شد ✓");''')
rep('''          showToast(
            'مدل و OCR در دسترس نیستند؛ متن خطا را وارد کنید.'
          );''', '''          if (!noteAiKeyRejected(err)) showToast(
            'مدل و OCR در دسترس نیستند؛ متن خطا را وارد کنید.'
          );''')
rep('''          showToast(
            ocrText
              ? 'متن تصویر استخراج شد؛ نتیجه محدود است.\'''', '''          if (!noteAiKeyRejected(err)) showToast(
            ocrText
              ? 'متن تصویر استخراج شد؛ نتیجه محدود است.\'''')
rep('''        const fallbackReply = generateSmartHardwareAdvisorReply(userMsg);
''', '''        const fallbackReply = generateSmartHardwareAdvisorReply(userMsg);
        noteAiKeyRejected(err);
''')
rep('''      if (migrationNotice) migrationNotice.classList.toggle("hidden", !legacyGeminiKeyPendingRemoval);
      if (!statusText) return;

      if (sessionGeminiApiKey) {''', '''      if (migrationNotice) migrationNotice.classList.toggle("hidden", !legacyGeminiKeyPendingRemoval);
      renderAiKeyStatus();
    }

    function renderAiKeyStatus() {
      const statusText = document.getElementById("apiKeyStatusText");
      if (!statusText) return;

      if (sessionGeminiApiKey && aiKeyRejected) {
        statusText.textContent = "کلید پذیرفته نشد";
        statusText.className = "text-rose-500 dark:text-rose-400 font-bold";
      } else if (sessionGeminiApiKey) {''')
rep('''      const input = document.getElementById("userCustomApiKeyInput");
      const statusText = document.getElementById("apiKeyStatusText");
      const migrationNotice''', '''      const input = document.getElementById("userCustomApiKeyInput");
      const migrationNotice''')
rep('''      sessionGeminiApiKey = val;
      updateAiKeySettingsStatus();''', '''      sessionGeminiApiKey = val;
      aiKeyRejected = false;
      updateAiKeySettingsStatus();''')

# ---------------- W1-11: no internal code in the photo fallback text ----------------
rep('''      const modelErrorText = modelError?.message ||
        (typeof modelError === 'string' ? modelError : 'خطای نامشخص');
      report +=
        `**محدودیت این نتیجه:** مدل تحلیل تصویر در دسترس نبود ` +
        `(${safeText(modelErrorText)}). ` +
        'OCR''', '''      report +=
        '**محدودیت این نتیجه:** مدل تحلیل تصویر در دسترس نبود. ' +
        'OCR''')

# ---------------- W1-10: one set of word-boundary terms for the main engine and the drawer ----------------
rep('''    function runLocalKnowledgeEngine(type, userQuery, notes = "") {''', '''    /* F-01 / W1-10: matching on a word's left edge (so «فنش»، «هاردش» still match) with lookaheads for the near
       misses: «آب» is not «آبی»; «بو» is not «بود»، «بوت» or «بوق». Shared by the main engine and the chat drawer. */
    const AI_RX_L = (t) => new RegExp('(^|[^\\\\p{L}])' + t, 'u');
    const AI_TERMS = {
      bsod:    ['صفحه\\\\s*آبی', 'صفحهآبی', 'بلواسکرین', 'bsod', 'blue\\\\s*screen', 'استاپ\\\\s*کد', 'stop\\\\s*code', 'کرش', 'crash', 'ریستارت', 'restart', 'حافظه', 'مموری', 'memory', 'رم', 'ram'],
      liquid:  ['آب(?!ی)', 'مایع', 'خیس', 'چای', 'قهوه', 'نوشیدنی', 'ریخته'],
      burned:  ['بو(?![دتق])', 'سوخت', 'دود', 'جرقه', 'ماسفت', 'خازن'],
      thermal: ['فن(?!ا|ل)', 'داغ', 'حرارت', 'خاموش', 'گوشت', 'تهویه'],
      disk:    ['هارد', 'دیسک', 'کندی', 'درایو', 'اس\\\\s*اس\\\\s*دی', 'ssd', 'تیک', '۱۰۰'],
      power:   ['تصویر', 'روشن\\\\s*نمی', 'بوت\\\\s*نمی', 'بالا\\\\s*نمی', 'بوق', 'شارژ', 'برق']
    };
    const aiHitTerms = (q, terms) => terms.some(t => AI_RX_L(t).test(q));

    function runLocalKnowledgeEngine(type, userQuery, notes = "") {''')
rep('''      const rxL = (t) => new RegExp('(^|[^\\\\p{L}])' + t, 'u');
      const hit = (...terms) => terms.some(t => rxL(t).test(q));
      const TERMS = {
        bsod:    ['صفحه\\\\s*آبی', 'صفحهآبی', 'بلواسکرین', 'bsod', 'blue\\\\s*screen', 'استاپ\\\\s*کد', 'stop\\\\s*code', 'کرش', 'crash', 'ریستارت', 'restart', 'حافظه', 'مموری', 'memory', 'رم', 'ram'],
        liquid:  ['آب(?!ی)', 'مایع', 'خیس', 'چای', 'قهوه', 'نوشیدنی', 'ریخته'],
        burned:  ['بو(?!د)', 'سوخت', 'دود', 'جرقه', 'ماسفت', 'خازن'],
        thermal: ['فن(?!ا|ل)', 'داغ', 'حرارت', 'خاموش', 'گوشت', 'تهویه'],
        disk:    ['هارد', 'دیسک', 'کندی', 'درایو', 'اس\\\\s*اس\\\\s*دی', 'ssd', 'تیک', '۱۰۰'],
        power:   ['تصویر', 'روشن\\\\s*نمی', 'بوت\\\\s*نمی', 'بالا\\\\s*نمی', 'بوق', 'شارژ', 'برق']
      };
''', '''      const hit = (...terms) => aiHitTerms(q, terms);
      const TERMS = AI_TERMS;
''')
rep('''      if (m.includes("آب") || m.includes("چای") || m.includes("قهوه") || m.includes("مایع") || m.includes("خیس") || m.includes("شربت")) {''',
    '''      if (aiHitTerms(m, AI_TERMS.liquid.concat('شربت'))) {   // W1-10: «آبی» is not water''')
rep('''      if (m.includes("بو") || m.includes("سوخت") || m.includes("دود") || m.includes("جرقه") || m.includes("آتش") || m.includes("سیم سوخته")) {''',
    '''      if (aiHitTerms(m, AI_TERMS.burned.concat('آتش'))) {     // W1-10: «بوت»/«بوق» are not a smell''')

# main tool's chips: its own row in the main text card (the drawer keeps #aiQuickChips)
rep('''          <button onclick="setAiPromptSnippet('هارد دیسکم صدای تیک‌تیک میده و تسک‌منیجر مصرف ۱۰۰٪ دیسک رو نشون میده')" class="px-3 py-1 rounded-full bg-black/5 dark:bg-white/5 hover:bg-brand-blue/10 hover:text-brand-blue text-brand-gray transition">صدای تق‌تق هارد دیسک</button>
        </div>
''', '''          <button onclick="setAiPromptSnippet('هارد دیسکم صدای تیک‌تیک میده و تسک‌منیجر مصرف ۱۰۰٪ دیسک رو نشون میده')" class="px-3 py-1 rounded-full bg-black/5 dark:bg-white/5 hover:bg-brand-blue/10 hover:text-brand-blue text-brand-gray transition">صدای تق‌تق هارد دیسک</button>
        </div>
        <!-- W1-10: the local guide's follow-up choices for this tool (filled by renderAiQuickChips) -->
        <div id="aiTriageChips" class="hidden mt-3 flex flex-wrap gap-2"></div>
''')
rep('''    let aiDefaultChipsHTML = null;
''', '''    let aiMainChipList = [];         // چیپ‌های همان پرسش، در ردیف خود عیب‌یاب
    let aiLastLocalIntent = null;    // W1-9: the engine's own match for the last answer (null: it asked a question)
''')
rep('''    function renderAiQuickChips(list) {
      const wrap = document.getElementById('aiQuickChips');
      if (!wrap) return;
      if (aiDefaultChipsHTML === null) aiDefaultChipsHTML = wrap.innerHTML;
      if (!list) { wrap.innerHTML = aiDefaultChipsHTML; return; }
      wrap.innerHTML = list.map(c =>
        `<button type="button" onclick="sendQuickAiQuery('${c.q.replace(/'/g, "\\\\'")}')" class="''', '''    function renderAiQuickChips(list) {
      // W1-10: the main tool's own row; the chat drawer's chips (#aiQuickChips) stay as they are
      const wrap = document.getElementById('aiTriageChips');
      if (!wrap) return;
      aiMainChipList = list || [];
      wrap.classList.toggle('hidden', !list);
      wrap.innerHTML = aiMainChipList.map((c, i) =>
        `<button type="button" onclick="pickAiTriageChip(${i})" class="''')
rep('''transition">${c.label}</button>`
      ).join('');
    }
''', '''transition">${c.label}</button>`
      ).join('');
    }

    function pickAiTriageChip(i) {
      const c = aiMainChipList[i], input = document.getElementById('aiProblemInput');
      if (!c || !input) return;
      input.value = c.q;
      runAiTextDiagnosis();
    }
''')

# ---------------- W1-9: the engine's own match decides the badge ----------------
rep('''    function runLocalIntelligentEngine(type, userQuery, notes = "") {
      if (type === 'vision') return runLocalKnowledgeEngine(type, userQuery, notes);
''', '''    function runLocalIntelligentEngine(type, userQuery, notes = "") {
      aiLastLocalIntent = null;
      if (type === 'vision') return runLocalKnowledgeEngine(type, userQuery, notes);
''')
rep('''      aiPendingTriage = null; aiPendingGuess = null; renderAiQuickChips(null);

      let answer = runLocalKnowledgeEngine('text', aiExpandQuery(text), notes);''', '''      aiPendingTriage = null; aiPendingGuess = null; renderAiQuickChips(null);
      aiLastLocalIntent = top.id;

      let answer = runLocalKnowledgeEngine('text', aiExpandQuery(text), notes);''')
rep('''      answer += '\\n**قدم بعدی:** این صفحه راهنمایی عمومی ارائه می‌کند و درخواست بیرونی ارسال نمی‌کند. اگر مشکل ادامه داشت، با متخصص مورد اعتماد مشورت کنید.';''',
    f'''      answer += '\\n{CLOSING}';''')
rep('''      if (options.neutralFallback) {
        // OCR alone cannot support a component/service recommendation.
        latestAiRecommendedService = "other";
      } else if (aiRawText.includes("بحرانی") || aiRawText.includes("سوختن") || aiRawText.includes("مادربرد")) {
        urgencyText''', '''      // W1-9: a local answer carries the engine's own match (options.intent); live model text is matched on whole
      // words (`includes("رم")` matched «نرم‌افزار» and «گرما»). OCR alone cannot support a recommendation.
      const service = options.neutralFallback ? null : isLiveAi ? aiLiveTextService(aiRawText) : (AI_INTENT_SERVICE[options.intent] || null);
      if (!service) {
        latestAiRecommendedService = "other";
      } else if (service === "mobo") {
        urgencyText''')
rep('''      } else if (aiRawText.includes("SSD") || aiRawText.includes("هارد")) {
        urgencyText''', '''      } else if (service === "ssd") {
        urgencyText''')
rep('''      } else if (aiRawText.includes("رم") || aiRawText.includes("RAM")) {
        urgencyText = "ناپایداری ماژول حافظهٔ رم";''', '''      } else if (service === "ram") {
        urgencyText = "ناپایداری ماژول حافظهٔ رم";''')
rep('''    function renderAiDiagnosticOutput(headline, aiRawText, isLiveAi = false, options = {}) {''', '''    const AI_INTENT_SERVICE = { liquid: 'mobo', burned: 'mobo', disk: 'ssd', thermal: 'thermal' };
    function aiLiveTextService(t) {
      const w = re => AI_RX_L('(?:' + re + ')').test(t);
      if (w('بحرانی|سوختن')) return 'mobo';
      if (w('SSD|هارد')) return 'ssd';
      if (w('(?:رم|RAM)(?!\\\\p{L})')) return 'ram';
      if (w('داغ|حرارت')) return 'thermal';
      return null;
    }

    function renderAiDiagnosticOutput(headline, aiRawText, isLiveAi = false, options = {}) {''')

# ---------------- W1-11: Persian digits; no stale preselection ----------------
rep('''      if (successCount) successCount.textContent = `${selectedBookingServiceIds.size} مورد`;''',
    '''      if (successCount) successCount.textContent = `${faNum(selectedBookingServiceIds.size)} مورد`;''')
rep('''    let selectedBookingServiceIds = new Set(["ssd"]);''', '''    let selectedBookingServiceIds = new Set();''')
rep('''      if (preselectedServiceKey && SERVICES_CATALOG[preselectedServiceKey]) {
        selectedBookingServiceIds = new Set([preselectedServiceKey]);
      }''', '''      // W1-11: without a service (hero Wi-Fi step, general «رزرو نوبت حضوری» buttons) nothing is preselected
      selectedBookingServiceIds = preselectedServiceKey && SERVICES_CATALOG[preselectedServiceKey]
        ? new Set([preselectedServiceKey]) : new Set();''')
rep('''        <button onclick="goToBookingStep(2)" class="mt-6 w-full''', '''        <button onclick="if (selectedBookingServiceIds.size) goToBookingStep(2); else showToast('حداقل یک مورد را انتخاب کن.');" class="mt-6 w-full''')

SRC.write_text(s, encoding="utf-8")
print("patched", SRC)
