"""Part B, Task 5 (plan docs/superpowers/plans/2026-10-23-b-customer-panel.md): the website asks for the SMS code
before a signed-out customer's first request. A popup (#phoneCodeModal, an R2 dialog) sends the code to the form's
number, signs the customer in with the code, and the request is posted once more. A signed-in browser posts at once;
both forms then show the session number read-only with «خروج». 44 px targets and the disabled resend look are in
assets/site.css (B block).
Applies to the dev source at commit a221791; it is not idempotent. Fix round 1 (verify 403 message and
resend) is folded in, so the script still reproduces the committed source from a221791.
Usage (repo root): python3 tools/patches/patch_b.py پشتیبان_رایانه.html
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


PANEL_LINE = "پنل تو آماده است؛ از این به بعد بدون کد درخواست می‌فرستی و درخواست‌هایت را در پنل می‌بینی."
SECONDARY = ("pp-tap px-3 py-2 rounded-full bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 "
             "text-brand-dark dark:text-white text-xs font-bold transition")


def signed_in_line(line_id, indent):
    return (f'<p id="{line_id}" class="hidden mt-1 flex flex-wrap items-center gap-1 text-[11px] text-brand-gray">'
            f'<span></span>\n{indent}  '
            '<button type="button" onclick="signOutCustomer()" class="pp-tap px-1 font-bold text-brand-blue underline">خروج</button></p>')


# ---------------- popup markup (after the remote form, so it paints above the remote and booking windows) ----------------
rep("  <!-- ROUND-3: نوار جلسهٔ فعال ریموت (فقط وقتی جلسه‌ای در جریان است دیده می‌شود) -->", f"""  <!-- B: phone-code popup — opens over the remote or booking form before a signed-out customer's request -->
  <div id="phoneCodeModal" role="dialog" aria-modal="true" aria-labelledby="phoneCodeTitle" onkeydown="if (event.key === 'Escape') {{ event.stopPropagation(); closePhoneCode(false); }}" class="fixed inset-0 modal-glass-blur hidden z-50 place-items-center p-4 overflow-y-auto">
    <div class="bg-white dark:bg-[#1c1c1e] text-brand-dark dark:text-white rounded-[28px] max-w-md w-full p-6 sm:p-8 shadow-2xl relative my-auto border border-black/[0.08] dark:border-white/[0.08]">
      <h3 id="phoneCodeTitle" class="text-xl font-bold text-brand-dark dark:text-white">تأیید شمارهٔ موبایل</h3>
      <p id="phoneCodeText" class="text-xs text-brand-gray mt-2 leading-relaxed"></p>
      <form onsubmit="event.preventDefault(); verifyPhoneCode()" class="mt-5 space-y-3">
        <input type="text" id="phoneCodeInput" aria-labelledby="phoneCodeText" inputmode="numeric" autocomplete="one-time-code" maxlength="6" dir="ltr" class="w-full rounded-xl px-4 py-3 text-lg font-mono text-center focus:outline-none focus:border-brand-blue">
        <p id="phoneCodeError" role="alert" class="hidden text-[11px] font-semibold text-rose-500 dark:text-rose-400 leading-relaxed"></p>
        <button type="submit" id="phoneCodeSubmit" class="pp-tap w-full py-3 bg-brand-blue hover:bg-brand-blueHover text-white rounded-full text-xs font-bold transition">تأیید و ارسال درخواست</button>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button type="button" id="phoneCodeResend" onclick="sendPhoneCode()" class="{SECONDARY}">ارسال دوباره</button>
          <button type="button" id="phoneCodeEdit" onclick="closePhoneCode(false, true)" class="{SECONDARY}">شماره را اشتباه زدم</button>
        </div>
      </form>
    </div>
  </div>

  <!-- ROUND-3: نوار جلسهٔ فعال ریموت (فقط وقتی جلسه‌ای در جریان است دیده می‌شود) -->""")

# ---------------- signed-in line under both phone fields ----------------
rep('focus:outline-none focus:border-brand-blue transition">\n            </div>\n            <div>\n              <label for="remoteOsSelect-trigger"',
    'focus:outline-none focus:border-brand-blue transition">\n              ' + signed_in_line("remoteCustomerLine", " " * 14)
    + '\n            </div>\n            <div>\n              <label for="remoteOsSelect-trigger"')
BOOK_PHONE = ('<input type="tel" id="bookPhoneInput" required placeholder="۰۹۱۲XXXXXXX" dir="ltr" class="w-full bg-brand-lightGray '
              'dark:bg-[#161617] border border-black/[0.08] dark:border-white/[0.08] rounded-xl px-3 py-2.5 text-xs text-brand-dark '
              'dark:text-white text-right focus:outline-none focus:border-brand-blue">\n')
rep(BOOK_PHONE, BOOK_PHONE + "            " + signed_in_line("bookCustomerLine", " " * 12) + "\n")

# ---------------- success views: the panel line under the code (only right after the popup signed the customer in) ----------------
rep('<b id="remoteSuccessCode" class="block mt-1 font-mono text-2xl font-black text-brand-blue" dir="ltr"></b>\n',
    '<b id="remoteSuccessCode" class="block mt-1 font-mono text-2xl font-black text-brand-blue" dir="ltr"></b>\n'
    f'        <p id="remoteSuccessPanel" class="hidden text-[11px] text-brand-gray mt-2 leading-relaxed">{PANEL_LINE}</p>\n')
rep('<b id="bookSuccessCode" class="font-mono text-brand-blue text-sm font-black" dir="ltr"></b>\n          </div>\n',
    '<b id="bookSuccessCode" class="font-mono text-brand-blue text-sm font-black" dir="ltr"></b>\n          </div>\n'
    f'          <p id="bookSuccessPanel" class="hidden text-[11px] text-brand-gray leading-relaxed">{PANEL_LINE}</p>\n')

# ---------------- API calls carry the first-party session cookie ----------------
rep("no network request at all. Cookies are never sent; the public routes don't need them. */",
    "no network request at all. B: same-origin calls carry the customer's session cookie (run-preview.sh forwards\n"
    "       /api/auth); a cross-origin apiBase sends none. */")
rep("credentials: 'omit', cache: 'no-store'", "credentials: 'same-origin', cache: 'no-store'")

# ---------------- signed-in state, the code popup, and the request post ----------------
rep("""    let lastSubmittedLast4 = '';
    async function submitServiceRequest(body) {
      try {
        const r = await apiCall('/api/requests', body);
        if (r.status === 201 && r.data && /^PC-[A-Z0-9]{6}$/.test(r.data.code)) {
          lastSubmittedLast4 = body.phone.slice(-4);
          return { ok: true, code: r.data.code };
        }
""", """    /* B: a customer signs in once with an SMS code; after that this browser sends requests without a code and the
       server files them under the signed-in number. customerSession is { phone, name } or null. */
    let customerSession = null;
    const faDigits = v => String(v).replace(/\\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
    const CUSTOMER_FIELDS = [['remotePhoneInput', 'remoteCustomerLine'], ['bookPhoneInput', 'bookCustomerLine']];
    function renderCustomerSession() {
      CUSTOMER_FIELDS.forEach(([fieldId, lineId]) => {
        const field = document.getElementById(fieldId), line = document.getElementById(lineId);
        if (!field || !line) return;
        field.readOnly = !!customerSession;
        line.classList.toggle('hidden', !customerSession);
        if (!customerSession) return;
        field.value = faDigits(customerSession.phone);
        line.querySelector('span').textContent = `با شمارهٔ ${faDigits(customerSession.phone)} وارد شده‌ای ·`;
      });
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
      customerSession = null;
      renderCustomerSession();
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
        return closePhoneCode(true);
      }
      if (r && r.status === 403) {   // too many attempts: this code is spent, so a new one may be asked for at once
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
      st.done(ok);
      if (ok || !st.field) return;
      // The dialog helper hands focus back to the send button, which is disabled while the request waits:
      // «شماره را اشتباه زدم» goes to the phone field; any other close goes to the re-enabled send button.
      if (editNumber) queueMicrotask(() => st.field.focus());
      else setTimeout(() => { const b = st.field.form && st.field.form.querySelector('[type="submit"]'); if (b) b.focus(); });
    }

    let lastSubmittedLast4 = '';
    async function submitServiceRequest(body) {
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
          lastSubmittedLast4 = (customerSession ? customerSession.phone : body.phone).slice(-4);
          return { ok: true, code: r.data.code, newPanel };
        }
""")

# ---------------- the popup is an R2 dialog; the session is read at start ----------------
rep("const DIALOG_IDS = ['remoteModal', 'bookingModal', 'trackingModal', 'walletModal', 'aiSettingsModal', 'aiChatDrawer'];",
    "const DIALOG_IDS = ['remoteModal', 'bookingModal', 'trackingModal', 'walletModal', 'aiSettingsModal', 'aiChatDrawer', 'phoneCodeModal'];")
rep("      initShopHours();\n      initR1Home();\n", "      initShopHours();\n      loadCustomerSession();   // B\n      initR1Home();\n")

# ---------------- callers: a closed popup is no error; the panel line after the first code ----------------
rep("        showToast(result.message);\n", "        if (result.message) showToast(result.message);\n", 2)
rep("      if (successCode) successCode.textContent = result.code;\n",
    "      if (successCode) successCode.textContent = result.code;\n"
    "      document.getElementById('bookSuccessPanel').classList.toggle('hidden', !result.newPanel);\n")
rep("      if (codeEl) codeEl.textContent = code;\n",
    "      if (codeEl) codeEl.textContent = code;\n"
    "      document.getElementById('remoteSuccessPanel').classList.toggle('hidden', !result.newPanel);\n")

SRC.write_text(s, encoding="utf-8")
print("B patch applied:", SRC)
