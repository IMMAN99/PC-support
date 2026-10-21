    /* Tabs (help cards, "is your PC slow?", office switch): click, arrow keys (RTL: left = next), Home / End.
       Each tab names its panel with aria-controls; a 'pp-tab' event tells the section which tab is on. */
    function tabSelect(tab, focus) {
      const list = tab.closest('[role="tablist"]');
      list.querySelectorAll('[role="tab"]').forEach(t => {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(t.getAttribute('aria-controls'));
        if (panel) panel.hidden = !on;
      });
      if (focus) tab.focus();
      list.dispatchEvent(new CustomEvent('pp-tab', { detail: tab }));
    }
    function initTabs(list) {
      if (!list) return;
      list.addEventListener('click', e => { const t = e.target.closest('[role="tab"]'); if (t) tabSelect(t, false); });
      list.addEventListener('keydown', e => {
        const all = [...list.querySelectorAll('[role="tab"]')];
        const i = all.indexOf(document.activeElement);
        if (i < 0) return;
        const to = { ArrowLeft: i + 1, ArrowRight: i - 1, Home: 0, End: all.length - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        tabSelect(all[(to + all.length) % all.length], true);
      });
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

