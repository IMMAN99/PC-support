// i18n engine (W2 spec 5.4-5.7). Replaces the boot stub window.PoshtibanI18n in three stages (5.7 takeover contract):
// 1 build in locals from a copy of the stub queue, 2 install with one assignment, 3 named side effects, each isolated.
// Writes use textContent / setAttribute only; translations are data. No copy lives here.
(function () {
  'use strict';
  var w = window;
  var prev;   // read inside the top-level try below, so an odd window.PoshtibanI18n ends as 'init failed', not a page error

  var BUTTONS = ['langToggleBtn', 'mobileLangBtn'];
  var OG = { fa: 'fa_IR', en: 'en_US' };
  var ATTRS = { placeholder: 1, 'aria-label': 1, title: 1, alt: 1 };   // 5.2: the only attributes a key may write
  var hasOwn = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  var tables = {};                       // lang -> null-prototype copy of the last accepted table
  var shownLang = 'fa';
  var warned = Object.create(null);      // unknown keys already reported
  var originals = new WeakMap();         // element -> {text, attrs}: the Persian HTML, captured on first apply
  var head = null;                       // {title, desc}: the Persian <title> and meta description, captured on first apply
  var enScript = null;                   // document.currentScript of the last 'en' registration (en.js acceptance, task 16)
  var bound = false;
  var bootTimer = null;

  function isPlain(o) {
    if (!o || typeof o !== 'object') return false;
    var p = Object.getPrototypeOf(o);
    return p === null || Object.getPrototypeOf(p) === null;
  }

  // Registration rules shared with the stub (5.7). Returns the copy to store, or null for an invalid table. May throw (a getter);
  // callers catch. A table whose keys are all non-strings is invalid; an empty table ({}) is valid.
  function clean(lang, table) {
    if ((lang !== 'fa' && lang !== 'en') || !isPlain(table)) return null;
    var out = Object.create(null), keys = Object.keys(table), dropped = 0;
    for (var i = 0; i < keys.length; i++) {
      var v = table[keys[i]];
      if (typeof v === 'string') out[keys[i]] = v; else dropped++;
    }
    if (keys.length && dropped === keys.length) return null;
    if (dropped) console.warn('i18n: non-string values dropped', lang);
    return out;
  }

  function store(lang, table) {
    if (tables[lang]) console.info('i18n: table replaced', lang);
    tables[lang] = table;
  }

  function register(lang, table) {
    try {
      var c = clean(lang, table);
      if (!c) { console.warn('i18n: invalid table'); return; }
      if (lang === 'en') enScript = document.currentScript || null;
      store(lang, c);
      if (lang === 'en' && bound) step('enable', enable);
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
        if (!warned[k]) { warned[k] = true; console.warn('i18n: missing key', k); }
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

  // A switch changes only lang: ?lang=en for English, none for Persian; other parameters and the hash stay (5.6).
  function switchTo(lang) {
    if (lang === 'en' && !tables.en) return;   // shortcut: no dictionary yet does nothing; task 16's loader starts an attempt here
    apply(lang);
    try {
      var u = new URL(w.location.href);
      if (lang === 'en') u.searchParams.set('lang', 'en'); else u.searchParams.delete('lang');
      replaceUrl(u.search);
    } catch (_) { /* the page is switched; only the URL could not follow */ }
    // task 16: store poshtiban_lang through consentStore() when preferences are allowed
  }

  function onPop() {
    // task 16 passes the consented stored choice (poshtiban_lang); until then only the URL and the default count
    var want = resolveLang({ search: w.location.search, prefs: false, stored: null });
    if (want !== shownLang) {
      if (want === 'en' && !tables.en) return;
      apply(want);
    }
  }

  function buttons() {
    return BUTTONS.map(function (id) { return document.getElementById(id); }).filter(Boolean);
  }

  function onButton() { switchTo(shownLang === 'en' ? 'fa' : 'en'); }

  function normalise() {
    var r = parseLangParam(w.location.search);
    if (r.normalized !== w.location.search) replaceUrl(r.normalized);
  }

  function takeover() { bootTimer = w.__poshtibanI18nTimer || null; }   // task 16: adopt the boot attempt, its records and timer

  function popstate() { w.addEventListener('popstate', onPop); }

  function bind() {
    buttons().forEach(function (b) { b.addEventListener('click', onButton); });
    bound = true;
  }

  function enable() {
    if (!tables.en) return;   // shortcut: buttons enabled only with an en table; task 16 makes enable unconditional (the loader handles no-table)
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
        var e = queued[i], c = clean(e.lang, e.table);
        if (!c) throw new Error('invalid');
        store(e.lang, c);
        if (e.lang === 'en') enScript = e.script || null;
      } catch (_) {
        console.warn('i18n: invalid table');
      }
    }
    var engine = {
      register: register, t: t, shown: shown, apply: apply, parseLangParam: parseLangParam, resolveLang: resolveLang, _engine: true,
      _enScript: function () { return enScript; },   // the en.js acceptance record (task 16 adopts it); read by the unit tests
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
