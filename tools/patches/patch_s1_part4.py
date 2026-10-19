# ---------------- S1-c presence: fake roster removed; 3-state renderer (T-17, A-22, C-103/104/408/208) ----------------
GREY_BADGE = 'bg-black/5 dark:bg-white/10 text-brand-gray border border-black/10 dark:border-white/10'
r("T-17 css", '''    .al-dot[data-state="queue"] { background: #f59e0b; box-shadow: 0 0 0 4px rgba(245,158,11,.18); }''',
  '''    .al-dot[data-state="queue"] { background: #f59e0b; box-shadow: 0 0 0 4px rgba(245,158,11,.18); }
    .al-dot[data-state="offline"] { background: #e11d48; box-shadow: 0 0 0 4px rgba(225,29,72,.18); }
    .al-dot[data-state="unknown"] { background: #8e8e93; box-shadow: 0 0 0 4px rgba(142,142,147,.2); }
    /* T-17: red "0 online" state (text, not colour alone, carries the meaning) */
    .pres-off { background-color: rgba(225,29,72,.10); color: #be123c; border-color: rgba(225,29,72,.25); }
    .dark .pres-off { background-color: rgba(244,63,94,.16); color: #fda4af; border-color: rgba(244,63,94,.3); }''')
# initial markup = the unknown (grey) state, so nothing claims availability before the script runs
r("C-103", '''id="liveWorkStatusBadge" class="flex items-center gap-1.5 px-1.5 py-1 sm:px-2.5 rounded-full text-[10px] sm:text-[11px] font-medium bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shrink-0 whitespace-nowrap transition-colors">
          <span id="shopHoursStatusDot" class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0"></span>
          <span id="shopHoursStatusText" class="whitespace-nowrap">اطلاعات پاسخ‌گویی اعلام نشده</span>''',
  f'''id="liveWorkStatusBadge" title="وضعیت کارشناس‌ها فعلاً معلوم نیست" class="flex items-center gap-1.5 px-1.5 py-1 sm:px-2.5 rounded-full text-[10px] sm:text-[11px] font-medium {GREY_BADGE} shrink-0 whitespace-nowrap transition-colors">
          <span id="shopHoursStatusDot" class="w-1.5 h-1.5 rounded-full bg-neutral-400 shrink-0"></span>
          <span id="shopHoursStatusText" class="whitespace-nowrap">وضعیت در دسترس نیست</span>''')
r("C-113 dot", '<span id="drawerPresenceDot" class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>',
  '<span id="drawerPresenceDot" class="w-1.5 h-1.5 rounded-full bg-neutral-400"></span>')
r("C-208", '''<span class="al-dot pulse" id="alLiveDot" data-state="online" aria-hidden="true"></span>
        <span id="alLiveText">پشتیبانی ریموت شبانه‌روزی — ثبت درخواست در هر ساعت</span>''',
  '''<span class="al-dot" id="alLiveDot" data-state="unknown" aria-hidden="true"></span>
        <span id="alLiveText">وضعیت کارشناس‌ها فعلاً معلوم نیست</span>''')
r("C-408", '''<span id="remoteSectionCount" class="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-500 text-2xl font-black flex items-center justify-center shrink-0">—</span>''',
  f'''<span id="remoteSectionCount" class="w-12 h-12 rounded-2xl {GREY_BADGE} text-2xl font-black flex items-center justify-center shrink-0">—</span>''')
r("C-408", '''<span id="remoteSectionDot" class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0"></span>
                <span id="remoteSectionCountLabel" class="text-xs font-bold text-brand-dark dark:text-white">وضعیت ارائهٔ خدمت اعلام نشده</span>''',
  '''<span id="remoteSectionDot" class="w-2.5 h-2.5 rounded-full bg-neutral-400 shrink-0"></span>
                <span id="remoteSectionCountLabel" class="text-xs font-bold text-brand-dark dark:text-white">وضعیت فعلاً معلوم نیست</span>''')
r("T-17 roster", '''
          <ul id="remoteSectionRoles" class="mt-4 space-y-2 text-[11px] text-brand-gray"></ul>
''', '')

_P_START = '''    /* PACKAGE-2 (a11y) applied — see tools/patch_package2.py */'''
_P_END = '''      return list;
    }
'''
_i = s.index(_P_START); _j = s.index(_P_END, _i) + len(_P_END)
_seg = s[_i:_j]
_c = _seg.index('    /* پیوندهای اختیاریِ حساب پیام‌رسان')
_d = _seg.index('    function getOnlineTechs(')
r("T-17 roster", _seg, _seg[:_seg.index('    /* تنظیمات قدیمیِ')] + '''    /* T-17 / A-22: number of technicians online. null = unknown: there is no server in S1,
       so the badge stays grey. S5 sets it from the presence API through setPresenceOnline(). */
    let PRESENCE_ONLINE = null;
    function setPresenceOnline(n) {
      PRESENCE_ONLINE = (Number.isInteger(n) && n >= 0) ? n : null;
      return renderPresence();
    }
    function getPresenceState(n = PRESENCE_ONLINE) {
      return (Number.isInteger(n) && n >= 0) ? (n > 0 ? 'online' : 'offline') : 'unknown';
    }

''' + _seg[_c:_d])

_R_START = '''    /* یک تابع، همهٔ نقاط نمایش وضعیت را پر می‌کند */
    function renderPresence() {'''
_R_END = '''      return { count: n, online, responseTargetMin: REMOTE_SUPPORT.responseTargetMin };
    }'''
_i = s.index(_R_START); _j = s.index(_R_END, _i) + len(_R_END)
r("T-17 render", s[_i:_j], '''    /* یک تابع، همهٔ نقاط نمایش وضعیت را پر می‌کند (سه حالت: online / offline / unknown) */
    function renderPresence() {
      const state = getPresenceState();
      const n = state === 'unknown' ? null : PRESENCE_ONLINE;
      const online = state === 'online';
      window.__presence = { state, count: n };

      // NB: base string mirrors the layout classes of #liveWorkStatusBadge
      const BASE = "flex items-center gap-1.5 px-2 py-1 sm:px-2.5 rounded-full text-[10px] sm:text-[11px] font-medium shrink-0 whitespace-nowrap transition-colors ";
      const TONE = {
        online: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20",
        offline: "pres-off border",
        unknown: "bg-black/5 dark:bg-white/10 text-brand-gray border border-black/10 dark:border-white/10"
      }[state];
      const DOT = {
        online: "rounded-full bg-emerald-500 animate-pulse shrink-0",
        offline: "rounded-full bg-rose-500 shrink-0",
        unknown: "rounded-full bg-neutral-400 shrink-0"
      }[state];

      const badge = document.getElementById('liveWorkStatusBadge');
      const badgeText = document.getElementById('shopHoursStatusText');
      const badgeDot = document.getElementById('shopHoursStatusDot');
      if (badge && badgeText && badgeDot) {
        const shortText = { online: `${faNum(n)} آنلاین`, offline: '۰ آنلاین', unknown: 'وضعیت در دسترس نیست' }[state];
        const longText = {
          online: `${faNum(n)} کارشناس الان آنلاین است`,
          offline: 'الان کارشناسی آنلاین نیست؛ درخواستت در صف می‌ماند',
          unknown: 'وضعیت کارشناس‌ها فعلاً معلوم نیست'
        }[state];
        badgeText.textContent = shortText;
        // the pill is compact on phones, so the full sentence lives on the control itself
        badge.setAttribute('title', longText);
        badge.setAttribute('aria-label', `${shortText} — ${longText}`);
        badge.dataset.state = state;
        badge.className = BASE + TONE;
        badgeDot.className = "w-1.5 h-1.5 " + DOT;
      }

      const secDot = document.getElementById('remoteSectionDot');
      const secCount = document.getElementById('remoteSectionCount');
      const secLabel = document.getElementById('remoteSectionCountLabel');
      if (secCount && secLabel) {
        secCount.textContent = state === 'unknown' ? '—' : faNum(n);
        secCount.className = 'w-12 h-12 rounded-2xl text-2xl font-black flex items-center justify-center shrink-0 ' + TONE;
        secLabel.textContent = state === 'unknown' ? 'وضعیت فعلاً معلوم نیست' : `${faNum(n)} کارشناس آنلاین`;
      }
      if (secDot) secDot.className = 'w-2.5 h-2.5 ' + DOT;

      const drawerDot = document.getElementById('drawerPresenceDot');
      if (drawerDot) drawerDot.className = 'w-1.5 h-1.5 ' + DOT;

      if (window.alRenderLive) alRenderLive(state, n);

      const modalPresence = document.getElementById('remoteModalPresence');
      if (modalPresence) {
        modalPresence.textContent = 'زمان پاسخ‌گویی و امکان ارائهٔ خدمت اعلام نشده است.';
        modalPresence.className = 'mt-2 text-[11px] font-semibold text-brand-gray';
      }

      return { count: n, online, state };
    }''')
r("T-17 interval", 'setInterval(renderPresence, 60000);   // refresh the legacy local indicator; labels remain unconfirmed',
  'setInterval(renderPresence, 60000);   // S5: refreshed from the presence API')

_A_START = '''    window.alRenderLive = function (online, n) {'''
_A_END = ''''درخواست‌ها در صف — اولین کارشناس تماس می‌گیرد';
    };'''
_i = s.index(_A_START); _j = s.index(_A_END, _i) + len(_A_END)
r("C-208 render", s[_i:_j], '''    window.alRenderLive = function (state, n) {
      const dot = document.getElementById('alLiveDot');
      const txt = document.getElementById('alLiveText');
      if (!dot || !txt) return;
      if (typeof state !== 'string') {            // called without arguments: reuse the last rendered state
        const p = window.__presence || { state: 'unknown', count: null };
        state = p.state; n = p.count;
      }
      dot.dataset.state = state;
      dot.className = state === 'online' ? 'al-dot pulse' : 'al-dot';
      txt.textContent = {
        online: `${alFa(n)} کارشناس آنلاین است — درخواستت را ثبت کن`,
        offline: '۰ کارشناس آنلاین — درخواستت در صف می‌ماند',
        unknown: 'وضعیت کارشناس‌ها فعلاً معلوم نیست'
      }[state] || 'وضعیت کارشناس‌ها فعلاً معلوم نیست';
    };''')

# ---------------- S1-d upload validation (U-1) ----------------
r("U-1", 'id="aiImageFileInput" accept="image/*"', 'id="aiImageFileInput" accept="image/jpeg,image/png,image/webp"')
r("U-1", '''    function processVisionFile(file) {
      if (!file) return;
''', '''    /* U-1: JPG/PNG/WebP only, at most 10 MB before compression; SVG and anything else is rejected. */
    const VISION_UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp"];
    const VISION_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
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
''')
r("U-1", '''        img.src = e.target.result;
      };
      reader.readAsDataURL(file);''', '''        img.onerror = function() {
          if (fileNameText) fileNameText.textContent = "";
          showToast("این عکس باز نشد؛ یک عکس دیگر امتحان کن.");
        };
        img.src = e.target.result;
      };
      reader.onerror = function() {
        if (fileNameText) fileNameText.textContent = "";
        showToast("این عکس باز نشد؛ یک عکس دیگر امتحان کن.");
      };
      reader.readAsDataURL(file);''')
