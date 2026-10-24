"""W1 group 1 (approved 2026-10-24, Poshtiban_PC_W1_Website_Bugs_And_Golive.md, W1-1 … W1-8): request and booking flows.
W1-1 post first, the code popup only on 401 PHONE_CODE_REQUIRED; a verify 403 reloads the session and carries on when signed in.
W1-2 Esc closes only the code popup when it is open; the popup counts as an open window for the scroll lock.
W1-3 the `days > 365` guard in toJalaali / toGregorian (as creditJalali already has).
W1-4 after 17:00 Tehran time today counts as past; after 13:00 the 10–13 slot is unavailable for today.
W1-5 the «کار دیگر» check goes back to step 1 before focusing. W1-6 name 2–100 (not only spaces), problem text ≤ 1000.
W1-7 a signed-in customer's name fills empty name fields. W1-8 `poshtiban_credits` is removed on load and the old
local-credits code is disconnected from the phone field, tracking and page load. CSS: W1A block at the end of assets/site.css.
Applies to the current dev source (after commit d930a0f); it is not idempotent.
Usage (repo root): python3 tools/patches/patch_w1a.py پشتیبان_رایانه.html
Every replacement asserts its exact match count; nothing is written if any check fails."""
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
CSS = SRC.parent / "assets" / "site.css"
s = SRC.read_text(encoding="utf-8")
css = CSS.read_text(encoding="utf-8")


def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n:
        raise SystemExit(f"expected {n} match(es), found {c}: {old[:90]!r}")
    s = s.replace(old, new)


# ---------------- W1-1: post first; a code only when the server asks (401) ----------------
rep('''    async function submitServiceRequest(body) {
      if (API_BASE === null) return { ok: false, message: SUBMIT_ERRORS.unreachable };
      let newPanel = false;
      if (!customerSession) {
        if (!(await requirePhoneCode(body.phone))) return { ok: false, message: '' };
        newPanel = true;
      }
      try {
        let r = await apiCall('/api/requests', body);
        if (r.status === 401 && r.data && r.data.message === 'PHONE_CODE_REQUIRED') {   // the session ended meanwhile
          customerSession = null;
          renderCustomerSession();
          if (!(await requirePhoneCode(body.phone))) return { ok: false, message: '' };
          newPanel = true;
          r = await apiCall('/api/requests', body);
        }
        if (r.status === 201 && r.data && /^PC-[A-Z0-9]{6}$/.test(r.data.code)) {
          lastSubmittedLast4''', '''    async function submitServiceRequest(body) {
      if (API_BASE === null) return { ok: false, message: SUBMIT_ERRORS.unreachable };
      let newPanel = false;
      try {
        // W1-1: post first; the server asks for a code (401) only when this browser is not signed in. The page's own
        // idea of the session can be stale (signed in on another tab, or the first session check failed).
        let r = await apiCall('/api/requests', body);
        if (r.status === 401 && r.data && r.data.message === 'PHONE_CODE_REQUIRED') {   // not signed in (or the session ended)
          customerSession = null;
          renderCustomerSession();
          if (!(await requirePhoneCode(body.phone))) return { ok: false, message: '' };
          newPanel = true;
          r = await apiCall('/api/requests', body);
        }
        if (r.status === 201 && r.data && /^PC-[A-Z0-9]{6}$/.test(r.data.code)) {
          if (!customerSession) await loadCustomerSession();   // signed in elsewhere: the server filed it under that number
          lastSubmittedLast4''')
rep('''      if (r && r.status === 403) {   // too many attempts: this code is spent, so a new one may be asked for at once
        clearInterval(st.timer);''', '''      if (r && r.status === 403) {
        // W1-1: the server also refuses a sign-in code when this browser is already signed in (another tab)
        await loadCustomerSession();
        if (phoneCodeState !== st) return;
        if (customerSession) return closePhoneCode(true);
        // too many attempts: this code is spent, so a new one may be asked for at once
        clearInterval(st.timer);''')

# ---------------- W1-2: Esc closes only the code popup; the popup holds the scroll lock ----------------
rep('''      window.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          closeRemoteModal();''', '''      window.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          // W1-2: the code popup sits over a form; with focus outside the popup, Esc still closes only the popup
          const codeModal = document.getElementById('phoneCodeModal');
          if (codeModal && !codeModal.classList.contains('hidden')) return closePhoneCode(false);
          closeRemoteModal();''')
rep('''        !document.getElementById('aiChatDrawer')?.classList.contains('hidden');
      ''', '''        !document.getElementById('aiChatDrawer')?.classList.contains('hidden') ||
        !document.getElementById('phoneCodeModal')?.classList.contains('hidden');
      ''')

# ---------------- W1-3: the `days > 365` guard ----------------
rep('''      jy += parseInt((days - 1) / 365);
      if (days > 0) days = (days - 1) % 365;''', '''      if (days > 365) { jy += parseInt((days - 1) / 365); days = (days - 1) % 365; }''')
rep('''      gy += parseInt((days - 1) / 365);
      if (days > 0) days = (days - 1) % 365;''', '''      if (days > 365) { gy += parseInt((days - 1) / 365); days = (days - 1) % 365; }''')

# ---------------- W1-4: after-hours booking ----------------
rep('''      return new Date(utcTime + 3.5 * 3600000);
    }
''', '''      return new Date(utcTime + 3.5 * 3600000);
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
''')
rep('''      // If not yet selected or needs reset, pick first available working day (Sat to Wed)
      if (!selectedBookingDateObj) {
        for (let offset = 0; offset < 7; offset++) {
          const testD = new Date(tehranNow.getFullYear(), tehranNow.getMonth(), tehranNow.getDate() + offset, 12, 0, 0);''',
    '''      // W1-4: a kept choice that has become past is picked again
      const firstDay = bookingFirstDay();
      if (selectedBookingDateObj) {
        const g = toGregorian(selectedBookingDateObj.jy, selectedBookingDateObj.jm, selectedBookingDateObj.jd);
        if (new Date(g.gy, g.gm - 1, g.gd, 12, 0, 0, 0) < firstDay) selectedBookingDateObj = null;
      }
      // If not yet selected or needs reset, pick first available working day (Sat to Wed)
      if (!selectedBookingDateObj) {
        for (let offset = 0; offset < 7; offset++) {
          const testD = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate() + offset, 12, 0, 0);''')
rep('''    function renderCalendarDays() {
      const tehranNow = getNowTehranDate();''', '''    function renderCalendarDays() {
      syncBookingSlots();
      const tehranNow = getNowTehranDate();''')
rep('''      const nowNorm = new Date(tehranNow.getFullYear(), tehranNow.getMonth(), tehranNow.getDate(), 12, 0, 0, 0);''',
    '''      const nowNorm = bookingFirstDay();   // W1-4: after 17:00 today counts as past''')
rep('''    function selectBookingTime(btn, timeStr) {
      playHapticSound('click');''', '''    function selectBookingTime(btn, timeStr, quiet) {
      if (!quiet) playHapticSound('click');''')

# ---------------- W1-5: «کار دیگر» check goes back to step 1 first ----------------
rep('''          showToast("برای «کار دیگر»، مشکلت را کوتاه بنویس.");
          const ta''', '''          goToBookingStep(1);
          showToast("برای «کار دیگر»، مشکلت را کوتاه بنویس.");
          const ta''')

# ---------------- W1-6: the server's field limits in the browser (native messages, no new copy) ----------------
NAME_RULE = r'minlength="2" maxlength="100" pattern="\s*\S.*\S\s*"'
rep('''<input type="text" id="bookNameInput" required placeholder''', f'''<input type="text" id="bookNameInput" required {NAME_RULE} placeholder''')
rep('''<input type="text" id="remoteNameInput" required placeholder''', f'''<input type="text" id="remoteNameInput" required {NAME_RULE} placeholder''')
rep('''<input type="text" id="remoteProblemInput" placeholder''', '''<input type="text" id="remoteProblemInput" maxlength="1000" placeholder''')

# ---------------- W1-7: a signed-in customer's name fills empty name fields ----------------
rep('''        line.querySelector('span').textContent = `با شمارهٔ ${faDigits(customerSession.phone)} وارد شده‌ای ·`;
      });
    }''', '''        line.querySelector('span').textContent = `با شمارهٔ ${faDigits(customerSession.phone)} وارد شده‌ای ·`;
      });
      // W1-7: the name fills empty name fields (still editable); the server's temporary name is the number itself
      const fullName = customerSession && customerSession.name;
      if (fullName && fullName !== customerSession.phone)
        ['remoteNameInput', 'bookNameInput'].forEach(id => { const e = document.getElementById(id); if (e && !e.value.trim()) e.value = fullName; });
    }''')

# ---------------- W1-8: old browser data and the old local-credits code ----------------
rep('''      try { localStorage.removeItem('poshtiban_tickets'); localStorage.removeItem('poshtiban_last_phone'); } catch (_) {}''',
    '''      // W1-8: also the old local credits (phones and request codes). Only 'poshtiban_theme' stays in this browser.
      try { localStorage.removeItem('poshtiban_tickets'); localStorage.removeItem('poshtiban_last_phone'); localStorage.removeItem('poshtiban_credits'); } catch (_) {}''')
rep(''' dir="ltr" oninput="updateRemoteCreditChip()"
''', ''' dir="ltr"
''')
rep('''      if (apptRow) apptRow.classList.add("hidden");
      renderTrackDispute(val);
''', '''      if (apptRow) apptRow.classList.add("hidden");
      // W1-8: the old local dispute row (browser credits) is not read here any more; Part D replaces it
''')
rep('''      initDropZone();
      creditSweepExpired();      // ROUND-3 تصمیم ۱: اعتبار منقضی همان لحظهٔ ورود سوخته می‌شود
      renderCreditUI();          // ROUND-3: نمایش اعتبار در پنل کاربری  // F-06: drag & drop روی ناحیهٔ بارگذاری تصویر
''', '''      initDropZone();            // F-06: drag & drop روی ناحیهٔ بارگذاری تصویر
      // W1-8: the old local credits code (browser storage) no longer runs on load; Part D replaces it
''')

css = css.rstrip("\n") + '''

/* ---------- W1A: booking slot that has passed for today (approved 2026-10-24) ---------- */
.book-time-btn:disabled { opacity: .45; cursor: not-allowed; }
'''

SRC.write_text(s, encoding="utf-8")
CSS.write_text(css, encoding="utf-8")
print("ok")
