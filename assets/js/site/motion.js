/* Poshtiban PC — reveal-on-scroll and number counters (moved out of the HTML in QA-1). */
    /* DESIGN-STEP1 — ناظر ورود نرم: هر عنصر یک‌بار و برای همیشه نمایان می‌شود. */
    (function () { try {
      var d = document.documentElement;
      if (!d.classList.contains('js')) return;
      var io = new IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].isIntersecting) { entries[i].target.classList.add('in'); io.unobserve(entries[i].target); }
        }
      }, { threshold: 0.12, rootMargin: '0px 0px -36px 0px' });
      var els = document.querySelectorAll('.rise, .rise-stagger');
      for (var j = 0; j < els.length; j++) io.observe(els[j]);
      window.__poshtibanMotionReady = true;   // W2 decision 9 (a): the boot script's load check leaves `js` in place
    } catch (e) { document.documentElement.classList.remove('js'); } })();

  (function () {
    const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    const AL_FA = '۰۱۲۳۴۵۶۷۸۹';
    const alFa = str => String(str).replace(/\d/g, d => AL_FA[+d]);

    /* ---------- شمارندهٔ اعداد (فقط حرکت مجاز) ---------- */
    // W2 5.5: the shown language's digits (guarded: i18n.js may be missing; Persian is the default)
    const alEn = () => { try { const I = window.PoshtibanI18n; return !!I && typeof I.shown === 'function' && I.shown() === 'en'; } catch (_) { return false; } };
    function alFmt(n, dec) {
      if (alEn()) return dec ? n.toFixed(dec) : Math.round(n).toLocaleString('en-US');
      const str = dec ? n.toFixed(dec).replace('.', '٫')
                      : Math.round(n).toLocaleString('en-US').replace(/,/g, '٬');
      return alFa(str);
    }
    // counts from the value it last showed (0 the first time) to the number at the start of el's text; a new call stops the old one
    function alCount(el, dur) {
      if (!el) return;
      const m = el.textContent.trim().match(/^([\d\u06F0-\u06F9,٬٫.]+)(\s*.*)$/);
      if (!m) return;
      const target = parseFloat(m[1]
        .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0))
        .replace(/[٬,]/g, '').replace('٫', '.'));
      if (!isFinite(target) || target < 0) return;
      const from = el._alTo ?? 0, run = el._alRun = (el._alRun || 0) + 1;
      el._alTo = target;
      const unit = m[2];   // as written: «۳۰٪» has no space, «۵ ثانیه» has one
      const dec = /[٫.]/.test(m[1]) ? 1 : 0;
      if (reduced() || from === target) { el.textContent = alFmt(target, dec) + unit; return; }
      const t0 = performance.now();
      (function step(now) {
        if (el._alRun !== run) return;
        const p = Math.min(1, (now - t0) / dur);
        const e = 1 - Math.pow(1 - p, 3);
        el.textContent = alFmt(from + (target - from) * e, dec) + unit;
        if (p < 1) requestAnimationFrame(step);
      })(t0);
    }

    /* Phase 5 choreography: one 300 ms ease-out beat per pick. The bar (CSS transform, 300 ms) leads; the number and its label
       arrive with it, never after it. Badges and names switch at once. Reduced motion: values switch, nothing moves. */
    const BEAT = 300, EASE = 'cubic-bezier(.23, 1, .32, 1)';   // same curve as --ease-out in assets/site.css (WAAPI keyframe strings cannot read the var)
    const arrive = el => {   // text that changed: a short fade and 3 px settle, restarted (not stacked) on a fast second pick
      if (!el || reduced()) return;
      el.getAnimations().forEach(a => a.cancel());
      el.animate([{ opacity: .35, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: BEAT, easing: EASE });
    };
    if (typeof setStorageBenchmark === 'function') {
      const orig = setStorageBenchmark;
      window.setStorageBenchmark = function (t, focus) {
        const before = document.getElementById('benchReadSpeed')?.textContent;
        orig(t, focus);
        if (document.getElementById('benchReadSpeed')?.textContent !== before) ['benchReadSpeed', 'benchReadDiff'].forEach(id => arrive(document.getElementById(id)));
      };
    }
    [['setRamAmount', ['ramVerdict']], ['setRamType', ['ramTypeSpeed', 'ramTypeDiff']]].forEach(([name, ids]) => {
      if (typeof window[name] !== 'function') return;
      const orig = window[name];
      window[name] = function (v, focus) {
        const before = document.getElementById(ids[0])?.textContent;
        orig(v, focus);
        if (document.getElementById(ids[0])?.textContent !== before) ids.forEach(id => arrive(document.getElementById(id)));
      };
    });
    if (typeof runBottleneckSimulation === 'function') {
      const orig = runBottleneckSimulation;
      window.runBottleneckSimulation = function () {
        const title = document.getElementById('simBottleneckTitle')?.textContent;
        orig();
        alCount(document.getElementById('simScoreVal'), BEAT);
        if (document.getElementById('simBottleneckTitle')?.textContent !== title) ['simBottleneckTitle', 'simBottleneckDesc'].forEach(id => arrive(document.getElementById(id)));
      };
    }

  })();

  /* Owner motion rule (2026-12-03): looping animations run forever but pause when offscreen (per section), idle 15 s, tab hidden,
     a dialog/menu/AI drawer is open, the hero box has focus, or data saver is on. CSS reads html[data-motion="paused"] and [data-offscreen]. */
  (function () { try {
    const root = document.documentElement;
    if (navigator.connection?.saveData === true) { root.dataset.motion = 'paused'; return; }   // off for the whole visit
    const idleMs = window.__ppIdleMs || 15000;   // the global only exists so the audit can shorten the wait
    let idle = false, last = Date.now(), timer = 0, queued = false;
    const open = () => !!document.querySelector('.modal-glass-blur:not(.hidden), .pp-menu:not([hidden]):not(.hidden), #aiChatDrawer:not(.hidden):not(.pp-drawer-closed)');
    const typing = () => document.activeElement?.id === 'heroAskInput';
    const apply = () => { queued = false; root.dataset.motion = (idle || document.hidden || open() || typing()) ? 'paused' : 'running'; };
    const update = () => { if (!queued) { queued = true; requestAnimationFrame(apply); } };
    const arm = () => { clearTimeout(timer); timer = setTimeout(check, Math.max(50, last + idleMs - Date.now())); };
    const check = () => { if (Date.now() - last >= idleMs) { idle = true; apply(); } else arm(); };
    const wake = () => { last = Date.now(); if (idle) { idle = false; apply(); arm(); } };   // one timestamp write per event; the timer re-arms only when it fires
    ['pointermove', 'pointerdown', 'keydown', 'scroll', 'touchstart', 'wheel'].forEach(t => addEventListener(t, wake, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', update);
    document.addEventListener('focusin', update); document.addEventListener('focusout', update);
    new MutationObserver(update).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    arm(); apply();
    if ('IntersectionObserver' in window) {   // without it only the global conditions apply
      const io = new IntersectionObserver(es => es.forEach(e => e.target.toggleAttribute('data-offscreen', !e.isIntersecting)));
      const box = new Set();
      document.querySelectorAll('.pp-bob, .pp-bob-slow, .pp-spin, .pp-scan-bar, .pp-map-pin, .pp-map-route, .pp-dot, .animate-pulse')
        .forEach(el => box.add(el.closest('section, footer, header, [role="dialog"]') || el));
      box.forEach(el => io.observe(el));
    }
  } catch (e) { /* motion keeps running: pausing is an optimisation */ } })();
