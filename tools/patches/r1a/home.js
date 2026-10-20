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
      if (byUser) { heroUserPicked = true; card.querySelector('.pp-scan-body').setAttribute('aria-live', 'polite'); }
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

    /* "Where do I start?" tabs: click, or arrow keys (RTL: left = next), Home / End. */
    function helpSelect(id, focus) {
      const tabs = [...document.querySelectorAll('#helpTabs [role="tab"]')];
      tabs.forEach(t => {
        const on = t.id === 'helpTab-' + id;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        if (on && focus) t.focus();
      });
      document.querySelectorAll('#get-help [role="tabpanel"]').forEach(p => { p.hidden = p.id !== 'helpPanel-' + id; });
    }
    function initHelpTabs() {
      const list = document.getElementById('helpTabs');
      if (!list) return;
      const ids = [...list.querySelectorAll('[role="tab"]')].map(t => t.id.replace('helpTab-', ''));
      list.addEventListener('click', e => { const t = e.target.closest('[role="tab"]'); if (t) helpSelect(t.id.replace('helpTab-', ''), false); });
      list.addEventListener('keydown', e => {
        const i = ids.indexOf((document.activeElement.id || '').replace('helpTab-', ''));
        if (i < 0) return;
        const to = { ArrowLeft: i + 1, ArrowRight: i - 1, Home: 0, End: ids.length - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        helpSelect(ids[(to + ids.length) % ids.length], true);
      });
    }

    function initR1Home() {
      renderOfficeNow();
      setInterval(() => { if (!document.hidden) renderOfficeNow(); }, 60000);
      initHelpTabs();
      setTimeout(() => { if (!heroUserPicked) heroPick('bsod', false); }, ppReduced() ? 0 : 900);
      if (window.matchMedia) {
        const wide = matchMedia('(min-width: 901px)');
        if (wide.addEventListener) wide.addEventListener('change', e => { if (e.matches) closeMobileMenu(); });
      }
    }

