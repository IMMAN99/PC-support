"""W1 group 3 (approved 2026-10-24, Poshtiban_PC_W1_Website_Bugs_And_Golive.md, W1-14 … W1-17 + small hardening) and the
follow-ups from the group 1 and 2 reviews.
W1-14 focus follows «ادامه»/«بازگشت» to the new step's heading, a chosen calendar day keeps focus, day buttons carry the full
date (aria-label from the page's month/weekday names) and aria-pressed, the remote success view takes focus.
W1-15 Esc closes an open remote-form dropdown first; the tracking fields are a <form> (Enter searches).
W1-16 toggleFaq cancels the running animation before the next toggle. W1-17 #toastBox is role=status inside <main>.
Hardening: one shared AudioContext; AI key input autocomplete=off/spellcheck=false; the session AI key lives in a closure.
F-a sign-out clears the fields it had filled; F-b «پنل تو آماده است» only after a verify 200 in this submit; F-c main AI chips
>= 44 px / 13 px (assets/site.css); F-d contrast of the key-rejected status; F-e only 401/403 and a 400 that says
API_KEY_INVALID count as a rejected key; F-f a live answer clears stale triage chips and a chip click keeps focus on the input.
Applies to the current dev source (after commit ea75a7c); it is not idempotent. No new copy.
Usage (repo root): python3 tools/patches/patch_w1c.py پشتیبان_رایانه.html assets/site.css
Every replacement asserts its exact match count; nothing is written if any check fails."""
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


# ---------------- W1-17: the toast is a status region inside <main> ----------------
TOAST_OLD = '''  <!-- Notification Toast -->
  <div id="toastBox" class="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-5 py-2.5 rounded-full frosted-glass border border-black/10 dark:border-white/10 text-xs font-semibold text-brand-dark dark:text-white shadow-xl opacity-0 pointer-events-none transition-all duration-300">
    پیام سایت
  </div>

'''
rep(TOAST_OLD, '')
rep('''  </main>
''', '''  <!-- Notification Toast: a status region inside the page landmark (fixed, so it still floats; site.css keeps it above the windows) -->
  <div id="toastBox" role="status" class="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-5 py-2.5 rounded-full frosted-glass border border-black/10 dark:border-white/10 text-xs font-semibold text-brand-dark dark:text-white shadow-xl opacity-0 pointer-events-none transition-all duration-300">
    پیام سایت
  </div>

  </main>
''')

# ---------------- hardening ----------------
rep('''    let sessionGeminiApiKey = "";
''', '''    // The visitor's own AI key lives only in this closure: memory-only, never stored or logged, not a window property. Other scripts on this page can still reach it
    // (e.g. via getEffectiveApiKey), so third-party scripts must be pinned or self-hosted before going online (W1-18).
    const aiSessionKey = (() => { let key = ""; return { get: () => key, set: v => { key = v; } }; })();
''')
rep('''      return sessionGeminiApiKey;
''', '''      return aiSessionKey.get();
''')
rep('if (sessionGeminiApiKey && aiKeyRejected) {', 'if (getEffectiveApiKey() && aiKeyRejected) {')
rep('} else if (sessionGeminiApiKey) {', '} else if (getEffectiveApiKey()) {')
rep('      sessionGeminiApiKey = val;\n', '      aiSessionKey.set(val);\n')
rep('      sessionGeminiApiKey = "";\n      const removed', '      aiSessionKey.set("");\n      const removed')
rep('''<input type="password" id="userCustomApiKeyInput" placeholder="AIzaSy..." dir="ltr"''',
    '''<input type="password" id="userCustomApiKeyInput" autocomplete="off" spellcheck="false" placeholder="AIzaSy..." dir="ltr"''')
rep('''    function playHapticSound(type = 'click') {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
''', '''    let hapticCtx = null;   // one shared context: Safari and iPhone limit how many can be open
    function playHapticSound(type = 'click') {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = hapticCtx || (hapticCtx = new AudioCtx());
        if (ctx.state !== 'running') ctx.resume();   // iOS can also report 'interrupted'
''')

# ---------------- F-e: what counts as a rejected key ----------------
rep('''      if (!err || !String(err.message || '').startsWith('AUTH_HTTP_')) return false;''',
    '''      if (!err || !/^AUTH_HTTP_(400|401|403)$/.test(String(err.message || ''))) return false;''')
rep('''            if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404) {
              throw new Error(`AUTH_HTTP_${response.status}`);
            }''', '''            if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404) {
              // 400 means a refused key only when the body says so (an oversized photo or a retired model also answers 400/404)
              let keyInvalid = response.status === 401 || response.status === 403;
              if (response.status === 400) {
                try { keyInvalid = JSON.stringify(await response.json()).includes('API_KEY_INVALID'); } catch (_) {}
              }
              throw new Error(`AUTH_HTTP_${response.status}${response.status === 400 && !keyInvalid ? '_OTHER' : ''}`);
            }''')

# ---------------- F-f: stale triage chips, focus after a chip ----------------
rep('''    function renderAiDiagnosticOutput(headline, aiRawText, isLiveAi = false, options = {}) {
''', '''    function renderAiDiagnosticOutput(headline, aiRawText, isLiveAi = false, options = {}) {
      if (isLiveAi) { aiPendingTriage = null; aiPendingGuess = null; renderAiQuickChips(null); }   // a live answer ends the local guide's question
''')
rep('''      input.value = c.q;
      runAiTextDiagnosis();''', '''      input.value = c.q;
      input.focus({ preventScroll: true });   // the row hides itself once the answer is shown
      runAiTextDiagnosis();''')

# ---------------- F-c / F-d: CSS ----------------
rep('''class="whitespace-nowrap px-2.5 py-1 rounded-full bg-purple-500/10 dark:bg-purple-500/15 hover:bg-purple-500/20 text-[10px] font-semibold text-purple-600 dark:text-purple-400 transition">${c.label}</button>''',
    '''class="whitespace-nowrap rounded-full bg-purple-500/10 dark:bg-purple-500/15 hover:bg-purple-500/20 font-semibold text-purple-600 dark:text-purple-400 transition">${c.label}</button>''')
css += '''
/* W1 group 3. The main AI tool's follow-up chips are real tap targets (the chat drawer keeps its small chips). */
#aiTriageChips button { min-height: 44px; padding: 8px 16px; font-size: 13px; max-width: 100%; }
/* «کلید پذیرفته نشد»: rose-500 is 3.5:1 on white and the frozen build has no dark rose-400 (same colours as the window error lines) */
#apiKeyStatusText.text-rose-500 { color: #B91C1C; }
html.dark #apiKeyStatusText.text-rose-500 { color: #FDA4AF; }
/* the toast sits inside <main> now, so keep it above the windows that come later in the page */
#toastBox { z-index: 60; }
'''

# ---------------- W1-14: focus ----------------
rep('''    function goToBookingStep(step) {''', '''    function goToBookingStep(step, keepFocus) {''')
rep('''        if (priceSummary) priceSummary.textContent = "بعد از بررسی دستگاه با تو هماهنگ می‌شود";
      }
    }
''', '''        if (priceSummary) priceSummary.textContent = "بعد از بررسی دستگاه با تو هماهنگ می‌شود";
      }

      // W1-14: keyboard and screen-reader focus follows the step change (opening the window leaves it to the dialog helper)
      if (!keepFocus && target) target.querySelector('h3')?.focus();
    }
''')
rep('''      initBookingCalendar();
      goToBookingStep(1);
''', '''      initBookingCalendar();
      goToBookingStep(1, true);
''')
rep('''          btn.type = "button";
          btn.onclick = () => selectCalendarDate(''', '''          btn.type = "button";
          btn.setAttribute("aria-label", `${weekdayName}، ${d.toLocaleString('fa-IR')} ${JALAALI_MONTH_NAMES[calVisibleMonth]} ${calVisibleYear.toLocaleString('fa-IR').replace(/٬/g, '')}`);
          btn.setAttribute("aria-pressed", String(!!isSelected));
          btn.onclick = () => selectCalendarDate(''')
rep('''      renderCalendarDays();
    }

    function selectBookingTime(''', '''      renderCalendarDays();
      document.querySelector('#calDaysGrid button[aria-pressed="true"]')?.focus();   // the grid was rebuilt: keep focus on the chosen day
    }

    function selectBookingTime(''')
rep('''      if (successView) successView.classList.remove("hidden");
      playHapticSound("success");''', '''      if (successView) successView.classList.remove("hidden");
      if (successView) successView.querySelector('h3')?.focus();   // W1-14: the form is gone, focus moves to the success heading
      playHapticSound("success");''')

# ---------------- W1-15: Esc order, tracking form ----------------
rep('''          if (codeModal && !codeModal.classList.contains('hidden')) return closePhoneCode(false);
''', '''          if (codeModal && !codeModal.classList.contains('hidden')) return closePhoneCode(false);
          // W1-15: an open dropdown in the remote form closes first; the form stays
          const openDrop = MODAL_DROPDOWNS.find(k => { const m = document.getElementById(k + '-menu'); return m && !m.classList.contains('hidden'); });
          if (openDrop) { closeModalDropdown(openDrop); document.getElementById(openDrop + '-trigger')?.focus(); return; }
''')
rep('''      <div class="mt-6 grid grid-cols-2 gap-2">
        <input type="text" id="trackingSearchInput"''', '''      <form id="trackingForm" onsubmit="event.preventDefault(); searchTrackingTicket()" class="mt-6 grid grid-cols-2 gap-2">
        <input type="text" id="trackingSearchInput"''')
rep('''        <button onclick="searchTrackingTicket()" class="px-5 py-2.5 bg-brand-blue hover:bg-brand-blueHover text-white rounded-2xl text-xs font-bold transition">
          بررسی وضعیت
        </button>
      </div>''', '''        <button type="submit" class="px-5 py-2.5 bg-brand-blue hover:bg-brand-blueHover text-white rounded-2xl text-xs font-bold transition">
          بررسی وضعیت
        </button>
      </form>''')

# ---------------- W1-16: FAQ animation ----------------
rep('''      if (!answer) return;

      const isOpen = btn.getAttribute("aria-expanded") === "true";''', '''      if (!answer) return;
      // W1-16: a toggle during the previous animation would let that animation's finish handler hide the answer again
      if (answer._faqAnim) { answer._faqAnim.cancel(); answer._faqAnim = null; answer.style.overflow = ""; answer.style.height = ""; }

      const isOpen = btn.getAttribute("aria-expanded") === "true";''')
rep('''        anim.onfinish = () => { answer.style.overflow = ""; answer.style.height = ""; };
        setState(true);''', '''        answer._faqAnim = anim;
        anim.onfinish = () => { answer._faqAnim = null; answer.style.overflow = ""; answer.style.height = ""; };
        setState(true);''')
rep('''        anim.onfinish = () => {
          answer.classList.add("hidden");''', '''        answer._faqAnim = anim;
        anim.onfinish = () => {
          answer._faqAnim = null;
          answer.classList.add("hidden");''')

# ---------------- F-a: sign-out clears what the session filled ----------------
rep('''      if (!r || r.status !== 200) return;   // still signed in on the server: keep showing it
      customerSession = null;
      renderCustomerSession();
    }''', '''      if (!r || r.status !== 200) return;   // still signed in on the server: keep showing it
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
    }''')

# ---------------- F-b: «پنل تو آماده است» only after a verify 200 ----------------
rep('''          if (!(await requirePhoneCode(body.phone))) return { ok: false, message: '' };
          newPanel = true;''', '''          const signedIn = await requirePhoneCode(body.phone);
          if (!signedIn) return { ok: false, message: '' };
          newPanel = signedIn === 'new';   // only a verify 200 in this submit made the account; a 403 meant a session already existed''')
rep('''        renderCustomerSession();
        return closePhoneCode(true);''', '''        renderCustomerSession();
        return closePhoneCode('new');''')

SRC.write_text(s, encoding="utf-8")
CSS.write_text(css, encoding="utf-8")
print("patched", SRC, CSS)
