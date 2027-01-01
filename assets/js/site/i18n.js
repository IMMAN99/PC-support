// i18n engine (W2 spec 5.4-5.7). Replaces the boot stub window.PoshtibanI18n in three stages (5.7 takeover contract):
// 1 build in locals from a copy of the stub queue, 2 install with one assignment, 3 named side effects, each isolated.
// Writes use textContent / setAttribute only; translations are data. The only copy here is the dictionary-failure notice (it must
// show when the dictionary did not load, so it can't come from en.js). The loader, records and URL rules live in the boot script
// (window.__poshtibanI18nBoot, task 16); this file adopts them.
(function () {
  'use strict';
  var w = window;
  var prev;   // read inside the top-level try below, so an odd window.PoshtibanI18n ends as 'init failed', not a page error

  var BUTTONS = ['langToggleBtn', 'mobileLangBtn'];
  var OG = { fa: 'fa_IR', en: 'en_US' };
  var ATTRS = { placeholder: 1, 'aria-label': 1, title: 1, alt: 1 };   // 5.2: the only attributes a key may write
  var hasOwn = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  var tables = {};                       // lang -> null-prototype copy of the last accepted table
  // on the built /en/ page the HTML is English from the start (the boot script read <html lang>); Persian is another address there
  var EN_PAGE = w.__poshtibanI18nBoot ? w.__poshtibanI18nBoot.page === 'en' : document.documentElement.getAttribute('lang') === 'en';
  var shownLang = EN_PAGE ? 'en' : 'fa';
  var warned = Object.create(null);      // unknown keys already reported
  var originals = new WeakMap();         // element -> {text, attrs}: the Persian HTML, captured on first apply
  var head = null;                       // {title, desc}: the Persian <title> and meta description, captured on first apply
  var bootTimer = null;
  var boot = null;                       // window.__poshtibanI18nBoot once adopted (attach)
  var requested = null;                  // the language the visitor asked for last; may differ from shownLang while loading or after a fallback
  var notice = null;
  // Draft copy (tools/i18n_copy_status.json): the bilingual dictionary-failure notice (5.7 step 5)
  var NOTICE = { fa: 'نسخهٔ انگلیسی بار نشد.', en: 'The English version could not be loaded.', btnFa: 'دوباره امتحان کن', btnEn: 'Try English again',
    closeFa: 'بستن پیام', closeEn: 'Close message' };

  function isPlain(o) {
    if (!o || typeof o !== 'object') return false;
    var p = Object.getPrototypeOf(o);
    return p === null || Object.getPrototypeOf(p) === null;
  }

  // Registration rules shared with the boot stub (5.7). Returns the copy to store, or null for an invalid table. May throw (a getter);
  // callers catch. A table whose keys are all non-strings is invalid, and so is an English table with no strings at all (the
  // acceptance contract); register('fa', {}) is valid.
  function clean(lang, table) {
    if ((lang !== 'fa' && lang !== 'en') || !isPlain(table)) return null;
    var out = Object.create(null), keys = Object.keys(table), dropped = 0;
    for (var i = 0; i < keys.length; i++) {
      var v = table[keys[i]];
      if (typeof v === 'string') out[keys[i]] = v; else dropped++;
    }
    if (dropped === keys.length && (keys.length || lang === 'en')) return null;
    if (dropped) console.warn('i18n: non-string values dropped', lang);
    return out;
  }

  function put(lang, table) {
    if (tables[lang]) console.info('i18n: table replaced', lang);
    tables[lang] = table;
  }

  function register(lang, table) {
    try {
      var c = clean(lang, table);
      if (!c) { console.warn('i18n: invalid table'); return; }
      if (lang === 'en') {   // English counts only through its element record (or the offline inline script): acceptance contract
        var cs = document.currentScript || null, b = w.__poshtibanI18nBoot;
        if (cs && cs.hasAttribute && cs.hasAttribute('data-i18n-inline')) tables.en = c;
        if (b && b.onRegister) b.onRegister(c, cs); else if (!tables.en) console.warn('i18n: registration ignored (no attempt)');
        return;
      }
      put(lang, c);
    } catch (_) {
      try { console.warn('i18n: invalid table'); } catch (_) { /* never throws */ }
    }
  }

  function lookup(lang, key) {
    var tb = tables[lang];
    return tb && hasOwn(tb, key) ? tb[key] : undefined;
  }

  function t(key, params) {
    try {
      var k = String(key);
      var s = lookup(shownLang, k);
      if (s === undefined && shownLang !== 'fa') s = lookup('fa', k);
      if (s === undefined) {
        // a key missing from a loaded Persian table is a defect worth a warning; with no Persian table at all (fa.js failed, S-06)
        // every script message is '' by design, so nothing is logged (spec 12: no extra events)
        if (tables.fa && !warned[k]) { warned[k] = true; console.warn('i18n: missing key', k); }
        return '';
      }
      if (!params || typeof params !== 'object') return s;
      return s.replace(/\{(\w+)\}/g, function (m, n) { return hasOwn(params, n) ? String(params[n]) : m; });
    } catch (_) {
      return '';
    }
  }

  function shown() { return shownLang; }

  function attrPairs(el) {   // data-i18n-attr="attr:key; attr:key" (also split on ","), as audit.py reads it
    var v = el.getAttribute('data-i18n-attr'), out = [];
    if (!v) return out;
    v.split(/[;,]/).forEach(function (p) {
      var i = p.indexOf(':');
      var name = p.slice(0, i).trim();
      if (i <= 0) return;
      if (hasOwn(ATTRS, name)) out.push([name, p.slice(i + 1).trim()]);
      else if (!warned['attr:' + name]) { warned['attr:' + name] = true; console.warn('i18n: attribute not allowed', name); }
    });
    return out;
  }

  function capture(el) {
    var rec = { text: el.getAttribute('data-i18n') ? el.textContent : null, attrs: {} };
    attrPairs(el).forEach(function (p) { rec.attrs[p[0]] = el.getAttribute(p[0]); });
    return rec;
  }

  // Scroll anchor (5.4): the first section still on screen keeps its offset from the top after the direction flips.
  function anchorOf() {
    try {
      var s = document.querySelectorAll('section[id]');
      for (var i = 0; i < s.length; i++) {
        var r = s[i].getBoundingClientRect();
        if (r.bottom > 0) return { el: s[i], top: r.top };
      }
    } catch (_) { /* no anchor */ }
    return null;
  }

  function keepAnchor(a) {
    if (!a) return;
    var d = a.el.getBoundingClientRect().top - a.top;
    if (Math.abs(d) >= 1) w.scrollBy({ top: d, left: 0, behavior: 'instant' });
  }

  // One batched update: read everything, then write. Elements inside [data-i18n-skip] are never walked into.
  function apply(lang) {
    if (lang !== 'fa' && lang !== 'en') return;
    var d = document, root = d.documentElement, writes = [];
    var anchor = anchorOf();
    // <title> and the meta description carry no data-i18n (build and audit tools read them verbatim): keys meta.title / meta.description
    var desc = d.querySelector('meta[name="description"]');
    if (!head && shownLang === 'fa') head = { title: d.title, desc: desc ? desc.getAttribute('content') : null };
    var els = d.querySelectorAll('[data-i18n],[data-i18n-attr]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.closest('[data-i18n-skip]')) continue;
      var rec = originals.get(el);
      if (!rec) {
        if (shownLang !== 'fa') continue;   // added while English was shown: rendered by its component, no Persian original to keep
        rec = capture(el);
        originals.set(el, rec);
      }
      var key = el.getAttribute('data-i18n');
      if (key && rec.text !== null) writes.push([el, null, pick(lang, key, rec.text)]);
      attrPairs(el).forEach(function (p) {
        var orig = rec.attrs[p[0]];
        if (orig !== null && orig !== undefined) writes.push([el, p[0], pick(lang, p[1], orig)]);
      });
    }
    shownLang = lang;
    for (var j = 0; j < writes.length; j++) {
      var x = writes[j];
      if (x[1] === null) { if (x[0].textContent !== x[2]) x[0].textContent = x[2]; }
      else if (x[0].getAttribute(x[1]) !== x[2]) x[0].setAttribute(x[1], x[2]);
    }
    if (head) {
      var title = pick(lang, 'meta.title', head.title);
      if (d.title !== title) d.title = title;
      if (desc && head.desc !== null) {
        var dv = pick(lang, 'meta.description', head.desc);
        if (desc.getAttribute('content') !== dv) desc.setAttribute('content', dv);
      }
    }
    root.setAttribute('lang', lang);
    root.setAttribute('dir', lang === 'en' ? 'ltr' : 'rtl');
    // the button names the language it switches to (owner 2026-11-28): EN on the Persian page, FA on the English page
    var to = lang === 'en' ? 'fa' : 'en';
    buttons().forEach(function (b) { b.textContent = to.toUpperCase(); b.setAttribute('lang', to); b.setAttribute('aria-label', to === 'fa' ? 'فارسی' : 'English'); });
    var og = d.querySelector('meta[property="og:locale"]');
    if (og) og.setAttribute('content', OG[lang]);
    try { keepAnchor(anchor); } catch (_) { /* scrolling is cosmetic */ }
    if (typeof CustomEvent === 'function') w.dispatchEvent(new CustomEvent('pp:languagechange', { detail: { lang: lang } }));
  }

  // Static keys: English from the table, else the Persian HTML (5.1: a key missing in English uses the Persian text).
  function pick(lang, key, persian) {
    var s = lang === 'en' ? lookup('en', key) : undefined;
    return s === undefined ? persian : s;
  }

  // 5.6 URL validation: valid only if every lang value is the same and exactly 'fa' or 'en'. A valid single value leaves the
  // search untouched; a repeated valid value collapses to the first position; an invalid one removes every lang.
  function parseLangParam(search) {
    var src = typeof search === 'string' ? search : '';
    var p = new URLSearchParams(src), vals = p.getAll('lang');
    if (!vals.length) return { lang: null, normalized: src };
    var lang = (vals[0] === 'fa' || vals[0] === 'en') && vals.every(function (v) { return v === vals[0]; }) ? vals[0] : null;
    if (lang && vals.length === 1) return { lang: lang, normalized: src };
    var out = new URLSearchParams(), seen = false;
    p.forEach(function (v, k) {
      if (k !== 'lang') out.append(k, v);
      else if (lang && !seen) { out.append(k, v); seen = true; }
    });
    var s = out.toString();
    return { lang: lang, normalized: s ? '?' + s : '' };
  }

  function resolveLang(opts) {
    var o = opts || {};
    var u = parseLangParam(o.search).lang;
    if (u) return u;
    if (o.prefs === true && (o.stored === 'fa' || o.stored === 'en')) return o.stored;
    return 'fa';
  }

  function replaceUrl(search) {
    var l = w.location, h = w.history;
    var next = l.pathname + search + l.hash;
    if (next !== l.pathname + l.search + l.hash) h.replaceState(h.state, '', next);
  }

  // --- the loader (boot script) adopted: attempts, accepted registrations, the notice
  function attach() {
    if (boot) return boot;
    var b = w.__poshtibanI18nBoot;
    if (!b || !b.loader) return null;
    b.hooks.apply = function (table) { tables.en = table; hideNotice(); apply('en'); };
    b.hooks.fallback = function () { if (shownLang !== 'fa' && !EN_PAGE) apply('fa'); showNotice(); };
    boot = b;
    // task 24: a body script is run when everything above it is parsed (the page ends with scripts only), so English need not wait for DOMContentLoaded
    var cs = document.currentScript;
    if (cs && cs.parentNode === document.body) b.parsed = true;
    b.kick();
    return b;
  }

  function loading() { return !!boot && boot.loader.state(boot.loader.current()) === 'loading'; }

  // A new attempt (5.7 step 8): applies at once if an accepted dictionary is in memory, else requests the file again.
  function want(lang) {
    requested = lang;
    if (lang === 'fa') {
      if (boot) boot.loader.cancel();
      hideNotice();
      apply('fa');
    } else if (tables.en) {
      apply('en');
    } else if (attach()) {
      boot.loader.retry();
      syncNotice();
    }
  }

  function el(tag, lang, text) {
    var e = document.createElement(tag);
    if (lang) { e.setAttribute('lang', lang); e.setAttribute('dir', lang === 'en' ? 'ltr' : 'rtl'); }
    if (text) e.textContent = text;
    return e;
  }

  function showNotice() {
    if (!notice) {
      notice = el('div');
      notice.id = 'i18nNotice';
      notice.className = 'pp-i18n-notice';
      notice.setAttribute('role', 'status');
      notice.appendChild(el('p', 'fa', NOTICE.fa));
      notice.appendChild(el('p', 'en', NOTICE.en));
      var b = el('button');
      b.type = 'button';
      b.id = 'i18nRetryBtn';
      b.appendChild(el('span', 'fa', NOTICE.btnFa));
      b.appendChild(el('span', 'en', NOTICE.btnEn));
      b.addEventListener('click', function () { if (!loading()) want('en'); });   // no retry while an attempt is loading (R-10)
      notice.appendChild(b);
      notice.btn = b;
      var x = el('button');
      x.type = 'button';
      x.id = 'i18nNoticeClose';
      x.className = 'pp-i18n-close';
      x.setAttribute('aria-label', NOTICE.closeFa + ' / ' + NOTICE.closeEn);
      x.addEventListener('click', closeNotice);
      notice.appendChild(x);
      // owner decision 2026-11-12: a slim bar in the page flow right under the header; it pushes the content down and never
      // covers a control (it is not a layer). Without the header (a test page) it goes at the end of <body>.
      var hdr = document.getElementById('mainHeader');
      if (hdr && hdr.parentNode && hdr.parentNode.insertBefore) hdr.parentNode.insertBefore(notice, hdr.nextSibling);
      else document.body.appendChild(notice);
    }
    notice.hidden = false;
    syncNotice();
  }

  function hideNotice() { if (notice) notice.hidden = true; }

  // Close hides the bar for this attempt; a later failure shows it again. Focus goes to the language button when it is shown
  // (it retries English), else to the menu button that holds it at narrow widths.
  function closeNotice() {
    hideNotice();
    try {
      var ids = ['langToggleBtn', 'mobileMenuBtn'];
      for (var i = 0; i < ids.length; i++) {
        var t = document.getElementById(ids[i]);
        if (t && t.getClientRects().length && !t.disabled) { t.focus(); return; }
      }
    } catch (_) { /* focus is a convenience */ }
  }

  function syncNotice() { if (notice) notice.btn.disabled = loading(); }

  function store(k, v) {
    try { if (typeof w.consentStore === 'function') w.consentStore(k, v); } catch (_) { /* 5.6: a failed write changes nothing on the page */ }
  }

  function stored() {   // 5.6: read only when the consent record parses and prefs is true (the boot script's rule)
    try {
      var c = JSON.parse(w.localStorage.getItem('poshtiban_consent') || 'null');
      return c && c.prefs === true ? w.localStorage.getItem('poshtiban_lang') : null;
    } catch (_) { return null; }
  }

  // A switch changes only lang: ?lang=en for English, none for Persian; other parameters and the hash stay (5.6).
  function switchTo(lang) {
    var b = w.__poshtibanI18nBoot;
    if (b && b.enPage) {   // two pages: go to the other address, after the page's own question when something typed would be lost
      var go = function () {
        store('poshtiban_lang', lang);
        w.location.replace(b.address(lang, lang === 'fa' && stored() === 'en' ? 'fa' : null));
      };
      if (typeof w.confirmLangLeave !== 'function' || !w.confirmLangLeave(go)) go();
      return;
    }
    want(lang);
    try {
      var u = new URL(w.location.href);
      if (lang === 'en') u.searchParams.set('lang', 'en'); else u.searchParams.delete('lang');
      replaceUrl(u.search);
    } catch (_) { /* the page is switched; only the URL could not follow */ }
    store('poshtiban_lang', lang);
  }

  function onPop() {   // back / forward: the precedence for the new URL; nothing is stored
    if (w.__poshtibanI18nBoot && w.__poshtibanI18nBoot.enPage) return;   // two pages: the address never changes the language in place
    var s = stored();
    var lang = resolveLang({ search: w.location.search, prefs: s !== null, stored: s });
    // compare with the visitor's request: after a fallback ?lang=en stays as the request, so a #link (popstate) must not retry (5.7)
    if (lang !== (requested || shownLang)) want(lang);
  }

  function buttons() {
    return BUTTONS.map(function (id) { return document.getElementById(id); }).filter(Boolean);
  }

  // While an attempt loads, a press means "back to Persian"; after a fallback it retries English (5.7 step 8).
  function onButton() { switchTo(shownLang === 'en' || loading() ? 'fa' : 'en'); }

  function normalise() {
    var r = parseLangParam(w.location.search);
    if (r.normalized !== w.location.search) replaceUrl(r.normalized);
  }

  // Adopt the boot attempt (same ID, timer and records). A failed takeover leaves attempt 1 to the boot timer (I-17).
  function takeover() {
    bootTimer = w.__poshtibanI18nTimer || null;
    var b = attach();
    var s = b && b.loader.current() ? b.loader.state(b.loader.current()) : null;
    if (s === 'loading') requested = 'en';
    // /en/: en.js is a page script right after this one; if it did not come, the loader asks for it again and shows the notice when that fails too
    if (EN_PAGE && b) document.addEventListener('DOMContentLoaded', function () { if (!tables.en) { requested = 'en'; b.loader.start(); } });
    if (s === 'fallback' || s === 'failed') { requested = 'en'; showNotice(); }
  }

  function popstate() { w.addEventListener('popstate', onPop); }

  function bind() {
    buttons().forEach(function (b) { b.addEventListener('click', onButton); });
  }

  function enable() {
    buttons().forEach(function (b) { b.removeAttribute('disabled'); });
  }

  function step(name, fn) {
    try { fn(); return true; } catch (_) { console.error('i18n: ' + name + ' failed'); return false; }
  }

  try {
    prev = w.PoshtibanI18n;
    if (prev && prev._engine === true) { console.warn('i18n: already initialised'); return; }
    if (w.__poshtibanI18nInitFailed) { console.warn('i18n: not retried'); return; }   // 5.7: no retry of a failed takeover in the same page
    // stage 1: build in locals; the stub queue is read as a copy and never changed
    var queued = prev ? Array.prototype.slice.call(prev._q || []) : [];
    for (var i = 0; i < queued.length; i++) {
      try {
        var e = queued[i];
        if (e.lang === 'en') continue;   // the stub already handed English to its element record (acceptance contract)
        var c = clean(e.lang, e.table);
        if (!c) throw new Error('invalid');
        put(e.lang, c);
      } catch (_) {
        console.warn('i18n: invalid table');
      }
    }
    var engine = {
      register: register, t: t, shown: shown, apply: apply, parseLangParam: parseLangParam, resolveLang: resolveLang, _engine: true,
    };
    // stage 2: install with one assignment
    w.PoshtibanI18n = engine;
  } catch (_) {
    w.__poshtibanI18nInitFailed = true;
    console.error('i18n: init failed');
    return;
  }

  // stage 3: named side effects; a failure reports once and undoes nothing; enable only after a working bind
  step('normalise', normalise);
  step('takeover', takeover);
  step('popstate', popstate);
  if (step('bind', bind)) step('enable', enable);
})();
