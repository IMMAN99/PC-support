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
    function alCount(el, dur) {
      if (!el) return;
      const m = (el.dataset.alTarget || el.textContent).trim().match(/^([\d\u06F0-\u06F9,٬٫.]+)\s*(.*)$/);
      delete el.dataset.alTarget;
      if (!m) return;
      const target = parseFloat(m[1]
        .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0))
        .replace(/[٬,]/g, '').replace('٫', '.'));
      if (!isFinite(target) || target <= 0) return;
      const unit = m[2] ? ' ' + m[2].trim() : '';
      const dec = /[٫.]/.test(m[1]) ? 1 : 0;
      if (reduced()) { el.textContent = alFmt(target, dec) + unit; return; }
      const t0 = performance.now();
      const total = dur || 900;
      (function step(now) {
        const p = Math.min(1, (now - t0) / total);
        const e = 1 - Math.pow(1 - p, 3);
        el.textContent = alFmt(target * e, dec) + unit;
        if (p < 1) requestAnimationFrame(step);
      })(t0);
    }
    const AL_NUMS = ['benchBootTime', 'benchAppTime', 'benchReadSpeed'];
    const alCountAll = () => AL_NUMS.forEach(id => alCount(document.getElementById(id)));

    /* DESIGN-STEP3B: عدد گلوگاه با هر تغییرِ انتخاب‌ها از صفر شمرده می‌شود.
       با شنوندهٔ سطح سکشن کار می‌کند، پس منطق خودِ شبیه‌ساز دست‌نخورده می‌ماند. */
    const bottSec = document.getElementById('bottleneck');
    if (bottSec) {
      const alSim = () => alCount(document.getElementById('simScoreVal'), 650);
      bottSec.addEventListener('input', alSim);
      bottSec.addEventListener('click', e => { if (e.target.closest('button')) alSim(); });
    }

    /* با هر کلیک SSD/SATA/HDD اعداد از صفر شمرده می‌شوند (تعامل قبلی دست‌نخورده می‌ماند) */
    if (typeof setStorageBenchmark === 'function') {
      const alOrigBench = setStorageBenchmark;
      window.setStorageBenchmark = function (t) {
        alOrigBench(t);
        AL_NUMS.forEach(id => { const n = document.getElementById(id); if (n) delete n.dataset.alTarget; });
        alCountAll();
      };
    }
    /* اولین باری که سکشن مقایسهٔ حافظه دیده می‌شود */
    const benchSec = document.getElementById('speed-booster');
    if (benchSec && 'IntersectionObserver' in window) {
      if (!reduced()) AL_NUMS.forEach(id => {
        const n = document.getElementById(id); if (!n) return;
        const t = n.textContent.trim(); n.dataset.alTarget = t;
        n.textContent = t.replace(/^[\d\u06F0-\u06F9,٬٫.]+/, v => /[٫.]/.test(v) ? (alEn() ? '0.0' : '۰٫۰') : (alEn() ? '0' : '۰'));
      });
      const io = new IntersectionObserver(es => {
        es.forEach(e => { if (e.isIntersecting) { alCountAll(); io.disconnect(); } });
      }, { threshold: .25 });
      io.observe(benchSec);
    }

  })();
