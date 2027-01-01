// Unit tests for assets/js/site/i18n.js (task 15; task 16 adds the stub and loader tests). The file is loaded in a vm context with
// a fake window / location / document / history, so no browser is needed:  node --test tools/test_site_i18n.mjs
// Spec v2.4.11 5.6 (U table) and 5.7 (registration rules, three-stage takeover, unit I tests I-03, I-04, I-05, I-07..I-10).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const I18N = path.join(root, 'assets/js/site/i18n.js');
const FA = path.join(root, 'assets/i18n/fa.js');

/** A minimal element: attributes, textContent, parent chain for closest('[data-i18n-skip]'), listeners; HTML writes are spied. */
class El {
  constructor(tag, attrs = {}, text = '', parent = null, spy = []) {
    Object.assign(this, { tagName: tag.toUpperCase(), attrs: { ...attrs }, _text: text, parent, spy, listeners: {} });
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
  getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  hasAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n); }
  removeAttribute(n) { delete this.attrs[n]; }
  closest(sel) {
    assert.equal(sel, '[data-i18n-skip]', 'the fake only knows the skip selector');
    for (let e = this; e; e = e.parent) if (e.hasAttribute('data-i18n-skip')) return e;
    return null;
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  get innerHTML() { return this._text; }
  set innerHTML(v) { this.spy.push('innerHTML'); }
  set outerHTML(v) { this.spy.push('outerHTML'); }
  insertAdjacentHTML() { this.spy.push('insertAdjacentHTML'); }
  click() { for (const f of this.listeners.click || []) f({ type: 'click', currentTarget: this }); }
  appendChild(c) { (this.children ||= []).push(c); c.parent = this; return c; }
  get classList() {
    const set = () => new Set((this.attrs.class || '').split(/\s+/).filter(Boolean));
    const save = (s) => { this.attrs.class = [...s].join(' '); };
    return {
      add: (c) => { const s = set(); s.add(c); save(s); }, remove: (c) => { const s = set(); s.delete(c); save(s); },
      contains: (c) => set().has(c), toggle: (c, f) => { const s = set(); if (f === undefined ? !s.has(c) : f) s.add(c); else s.delete(c); save(s); },
    };
  }
}

/** The inline boot script (designStep4ThemeBoot), extracted from the HTML (task 16: stub, loader, records, language choice). */
export const BOOT = fs.readFileSync(path.join(root, 'پشتیبان_رایانه.html'), 'utf8').match(/<script id="designStep4ThemeBoot">([\s\S]*?)<\/script>/)[1];

/** Fake timers: setTimeout never fires on its own; tick() fires every pending callback (in order), as if 3 s passed. */
function fakeTimers() {
  let n = 0;
  const pending = new Map();
  return {
    setTimeout: (f, ms) => { pending.set(++n, [f, ms]); return n; },
    clearTimeout: (id) => { pending.delete(id); },
    pending,
    tick() { for (const [id, [f]] of [...pending]) { pending.delete(id); f(); } },
  };
}

/** A fake localStorage; `throwGet` / `throwSet` make getItem / setItem throw (U-23, U-24). */
function fakeStorage(init = {}, { throwGet = false, throwSet = false } = {}) {
  const m = new Map(Object.entries(init));
  return {
    m,
    getItem(k) { if (throwGet) throw new Error('test: getItem'); return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { if (throwSet) throw new Error('test: setItem'); m.set(k, String(v)); },
    removeItem(k) { m.delete(k); },
  };
}

/**
 * A fresh page: the boot script runs first (boot: false skips it), then `stub` (if given) replaces window.PoshtibanI18n, then i18n.js.
 * `build(make)` adds keyed elements; `fail` names the stage-3 injections (replaceState, popstate, bind, enable); `config` is the
 * poshtiban-config block text (undefined = no block); `storage` seeds localStorage. Returns the fakes plus run() to execute i18n.js
 * (or fa.js) again, tick() for the timers, and en(table) for an accepted inline English registration (the offline build's path).
 */
export function loadI18n({ search = '', hash = '', origin = 'http://localhost', stub, build, fail = {}, run = true, boot = true, config, storage = {}, storageFail = {}, readyState = 'complete', page = 'fa' } = {}) {
  const spy = [], logs = [], events = [];
  const make = (tag, attrs, text, parent) => new El(tag, attrs, text, parent, spy);
  const els = build ? build(make) : [];
  const og = make('meta', { property: 'og:locale', content: 'fa_IR' });
  const desc = make('meta', { name: 'description', content: 'توضیح صفحه' });
  const buttons = { langToggleBtn: make('button', { id: 'langToggleBtn', disabled: '' }), mobileLangBtn: make('button', { id: 'mobileLangBtn', disabled: '' }) };
  if (fail.bind) for (const b of Object.values(buttons)) b.addEventListener = () => { throw new Error('test: bind'); };
  if (fail.enable) for (const b of Object.values(buttons)) b.removeAttribute = () => { throw new Error('test: enable'); };
  const documentElement = make('html', { lang: page, dir: page === 'en' ? 'ltr' : 'rtl' });
  const head = make('head'), body = make('body');
  const cfg = config === undefined ? null : make('script', { id: 'poshtiban-config', type: 'application/json' }, config);
  const docListeners = {};
  const document = {
    documentElement, head, body, readyState, currentScript: null, title: 'عنوان صفحه',
    querySelectorAll: (sel) => (sel.includes('data-i18n') ? els.filter((e) => e.hasAttribute('data-i18n') || e.hasAttribute('data-i18n-attr'))
      : sel === 'script[src]' ? (head.children || []).filter((e) => e.src) : []),
    querySelector: (sel) => ({ 'meta[property="og:locale"]': og, 'meta[name="description"]': desc })[sel] || null,
    getElementById: (id) => buttons[id] || (id === 'poshtiban-config' ? cfg : null),
    createElement: (tag) => make(tag),
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
  };
  const location = { gone: [], replace(u) { this.gone.push(u); } };
  const setHref = (u) => { const x = new URL(u, location.href || origin + '/'); Object.assign(location, { href: x.href, origin: x.origin, protocol: x.protocol, search: x.search, hash: x.hash, pathname: x.pathname }); };
  setHref(origin + '/' + search + hash);
  const history = { state: null, urls: [], replaceState(s, t, u) { if (fail.replaceState) throw new Error('test: replaceState'); this.urls.push(u); setHref(u); } };
  const listeners = {};
  const timers = fakeTimers();
  const localStorage = fakeStorage(storage, storageFail);
  const window = {
    location, document, history, listeners, events, localStorage, scrollBy() {},
    matchMedia: () => ({ matches: false }),
    addEventListener(type, fn) { if (fail.popstate && type === 'popstate') throw new Error('test: popstate'); (listeners[type] ||= []).push(fn); },
    dispatchEvent(e) { events.push(e); return true; },
  };
  window.window = window;
  const con = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) con[k] = (...a) => logs.push([k, a.map(String).join(' ')]);
  class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
  const context = vm.createContext({ window, document, location, history, localStorage, console: con, URL, URLSearchParams, CustomEvent,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, matchMedia: window.matchMedia });
  if (boot) vm.runInContext(BOOT, context, { filename: 'boot.js' });
  if (stub !== undefined) window.PoshtibanI18n = stub;
  const exec = (file = I18N) => vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });   // throws ENOENT before task 15
  if (run) exec();
  const of = (kind) => logs.filter(([k]) => k === kind).map(([, m]) => m);
  const ready = () => { document.readyState = 'interactive'; for (const f of docListeners.DOMContentLoaded || []) f({ type: 'DOMContentLoaded' }); };
  const inline = make('script', { 'data-i18n-inline': '' });
  const en = (table) => { document.currentScript = inline; try { window.PoshtibanI18n.register('en', table); } finally { document.currentScript = null; } };
  return { window, document, location, history, els, og, desc, buttons, spy, logs, of, timers, localStorage, head, body, ready, en,
    context, run: exec, tick: () => timers.tick(), B: () => window.__poshtibanI18nBoot, I: () => window.PoshtibanI18n };
}

const flush = () => new Promise((r) => setImmediate(r));

const noise = (of) => ({ warn: of('warn'), error: of('error') });

test('i18n.js loads', () => {
  const { window } = loadI18n();
  assert.ok(window.PoshtibanI18n, 'window.PoshtibanI18n is defined after i18n.js runs');
});

test('t falls back to fa then empty, never key', () => {
  const p = loadI18n();
  const I = p.I();
  I.register('fa', { a: 'الف', only_fa: 'سلام {name}', n: '{n} مورد' });
  p.en({ a: 'A' });
  assert.equal(I.shown(), 'fa');
  assert.equal(I.t('a'), 'الف');
  assert.equal(I.t('n', { n: 3 }), '3 مورد');
  I.apply('en');
  assert.equal(I.shown(), 'en');
  assert.equal(I.t('a'), 'A');
  assert.equal(I.t('only_fa', { name: 'x' }), 'سلام x', 'a key missing in English uses the Persian table');
  assert.equal(I.t('nope'), '');
  assert.equal(I.t('nope'), '');
  assert.deepEqual(p.of('warn').filter((m) => m.includes('nope')).length, 1, 'one warning per unknown key');
  for (const bad of [undefined, null, 42, {}, 'constructor', '__proto__', 'toString']) {
    const r = I.t(bad);
    assert.equal(typeof r, 'string');
    assert.notEqual(r, String(bad), 'never the key');
  }
});

test('register drains stub queue', () => {
  const q = [{ lang: 'fa', table: { a: 'الف' } }, { lang: 'en', table: { a: 'A' } }];
  const stub = { _stub: true, _q: q, register() { throw new Error('the engine must not call the stub'); } };
  const p = loadI18n({ stub });
  const I = p.I();
  assert.equal(I._engine, true);
  assert.notEqual(I, stub);
  assert.equal(I.t('a'), 'الف');
  I.apply('en');
  assert.equal(I.t('a'), 'الف', "a queued 'en' entry is not a table: English is accepted only through its element record (5.7)");
  assert.equal(q.length, 2, 'the stub queue is read as a copy, never changed');
  assert.deepEqual(noise(p.of), { warn: [], error: [] });
  assert.equal(p.of('info').length, 0, 'drained once, no replacement');
});

const page = (make) => {
  const skip = make('div', { 'data-i18n-skip': '' });
  const inner = make('p', {}, '', skip);
  return [
    make('h1', { 'data-i18n': 'hero.title' }, 'عنوان'),
    make('input', { 'data-i18n-attr': 'placeholder:hero.ph; aria-label:hero.label', placeholder: 'بنویس', 'aria-label': 'پرسش' }),
    make('span', { 'data-i18n': 'chat.answer' }, 'پاسخ کاربر', skip),
    make('span', { 'data-i18n': 'deep.skip' }, 'عمیق', inner),
    make('b', { 'data-i18n': 'no.en' }, 'فقط فارسی'),
  ];
};
const EN = { 'hero.title': 'Title', 'hero.ph': 'Write', 'hero.label': 'Question', 'chat.answer': 'NOPE', 'deep.skip': 'NOPE' };

test('apply skips data-i18n-skip subtrees', () => {
  const p = loadI18n({ build: page });
  const I = p.I();
  p.en(EN);
  const [h1, input, answer, deep, noEn] = p.els;
  I.apply('en');
  assert.equal(h1.textContent, 'Title');
  assert.equal(input.getAttribute('placeholder'), 'Write');
  assert.equal(input.getAttribute('aria-label'), 'Question');
  assert.equal(answer.textContent, 'پاسخ کاربر', 'a keyed element inside [data-i18n-skip] is never touched');
  assert.equal(deep.textContent, 'عمیق', 'nor one deeper in the skipped subtree');
  assert.equal(noEn.textContent, 'فقط فارسی', 'a static key missing in English keeps the Persian HTML');
  assert.equal(p.document.documentElement.getAttribute('lang'), 'en');
  assert.equal(p.document.documentElement.getAttribute('dir'), 'ltr');
  assert.equal(p.og.getAttribute('content'), 'en_US');
  assert.deepEqual(p.window.events.map((e) => [e.type, e.detail && e.detail.lang]), [['pp:languagechange', 'en']]);
  I.apply('fa');
  assert.equal(h1.textContent, 'عنوان', 'the captured Persian original comes back');
  assert.equal(input.getAttribute('placeholder'), 'بنویس');
  assert.equal(input.getAttribute('aria-label'), 'پرسش');
  assert.equal(p.document.documentElement.getAttribute('dir'), 'rtl');
  assert.equal(p.og.getAttribute('content'), 'fa_IR');
  assert.equal(p.window.events.length, 2);
  assert.deepEqual(noise(p.of), { warn: [], error: [] });
});

test('apply uses no innerHTML', () => {
  const p = loadI18n({ build: page });
  p.en({ ...EN, 'hero.title': '<img src=x onerror=alert(1)>' });
  p.I().apply('en');
  p.I().apply('fa');
  p.I().apply('en');
  assert.deepEqual(p.spy, [], 'no innerHTML / outerHTML / insertAdjacentHTML');
  assert.equal(p.els[0].textContent, '<img src=x onerror=alert(1)>', 'translations are data (textContent)');
});

// Spec 5.6 U-01...U-18, literal: [id, search, stored (consented; null = none), URL lang (null = invalid/absent), result, normalized search]
const U = [
  ['U-01', '?lang=en&lang=fa', 'en', null, 'en', ''],
  ['U-02', '?lang=fa&lang=en', null, null, 'fa', ''],
  ['U-03', '?lang=en&lang=en', 'fa', 'en', 'en', '?lang=en'],
  ['U-04', '?lang=fa&lang=fa', 'en', 'fa', 'fa', '?lang=fa'],
  ['U-05', '?lang=de', 'en', null, 'en', ''],
  ['U-06', '?lang=', null, null, 'fa', ''],
  ['U-07', '?lang=EN', null, null, 'fa', ''],
  ['U-08', '?q=1&lang=en', null, 'en', 'en', '?q=1&lang=en'],
  ['U-09', '?lang=de&q=1', null, null, 'fa', '?q=1'],
  ['U-10', '?lang=de&q=1', 'en', null, 'en', '?q=1'],
  ['U-11', '?lang=EN', 'en', null, 'en', ''],
  ['U-12', '?lang=en&lang=fa', 'fa', null, 'fa', ''],
  ['U-13', '?a=1&lang=en&b=2&lang=en', null, 'en', 'en', '?a=1&lang=en&b=2'],
  ['U-14', '?lang=fa', 'en', 'fa', 'fa', '?lang=fa'],
  ['U-15', '?lang=en', null, 'en', 'en', '?lang=en'],
  ['U-16', '?lang=invalid&lang=en', null, null, 'fa', ''],
  ['U-17', '?lang=invalid&lang=en', 'en', null, 'en', ''],
  ['U-18', '', null, null, 'fa', ''],
];

test('parseLangParam', async (t) => {
  const I = loadI18n().I();
  for (const [id, search, stored, urlLang, lang, normalized] of U) {
    await t.test(id, () => {
      const r = I.parseLangParam(search);
      assert.deepEqual({ ...r }, { lang: urlLang, normalized });
      assert.equal(I.resolveLang({ search, prefs: stored !== null, stored }), lang);
    });
  }
  // the brief's examples, and the U-08 / U-09 hash cases through start-up normalisation (the #hash is kept)
  assert.deepEqual({ ...I.parseLangParam('?lang=de&q=1') }, { lang: null, normalized: '?q=1' });
  assert.deepEqual({ ...I.parseLangParam('?q=a%20b') }, { lang: null, normalized: '?q=a%20b' }, 'no lang: untouched, not re-encoded');
  const u09 = loadI18n({ search: '?lang=de&q=1', hash: '#faq' });
  assert.deepEqual(u09.history.urls, ['/?q=1#faq']);
  const u08 = loadI18n({ search: '?q=1&lang=en', hash: '#faq' });
  assert.deepEqual(u08.history.urls, [], 'a valid single lang: URL unchanged');
  const u18 = loadI18n();
  assert.deepEqual(u18.history.urls, [], 'nothing to normalise');
});

test('resolveLang precedence', () => {
  const I = loadI18n().I();
  assert.equal(I.resolveLang({ search: '?lang=fa', prefs: true, stored: 'en' }), 'fa', 'valid URL first');
  assert.equal(I.resolveLang({ search: '?lang=en', prefs: false, stored: null }), 'en');
  assert.equal(I.resolveLang({ search: '', prefs: true, stored: 'en' }), 'en', 'then the consented stored choice');
  assert.equal(I.resolveLang({ search: '', prefs: false, stored: 'en' }), 'fa', 'stored ignored without prefs');
  for (const s of ['EN', '', '  ', 'de', '{"lang":"en"}', null, undefined, 42]) {
    assert.equal(I.resolveLang({ search: '', prefs: true, stored: s }), 'fa', `stored ${JSON.stringify(s)} is absent`);
  }
  assert.equal(I.resolveLang({ search: '?lang=de', prefs: true, stored: 'en' }), 'en');
  assert.equal(I.resolveLang({}), 'fa');
});

test('I-03 stage 1 throws: stub unchanged, init failed once, queue intact', () => {
  const got = [];
  const stub = { _stub: true, get _q() { throw new Error('test: _q'); }, register: (l, tb) => got.push([l, tb]), t: () => '', shown: () => 'fa' };
  const p = loadI18n({ stub });
  assert.equal(p.I(), stub, 'the stub stays installed');
  assert.deepEqual(p.of('error'), ['i18n: init failed']);
  p.run(FA);
  assert.deepEqual(got.map(([l]) => l), ['fa'], 'a later fa registration reaches the stub (I-07)');
  p.run();   // I-16 (unit form): no second takeover attempt
  assert.equal(p.I(), stub);
  assert.deepEqual(p.of('warn'), ['i18n: not retried']);
  assert.deepEqual(p.of('error'), ['i18n: init failed']);
});

test('I-04 one queued table throws while being read', () => {
  const bad = { get a() { throw new Error('test: getter'); } };
  const stub = { _stub: true, _q: [{ lang: 'fa', table: bad }, { lang: 'fa', table: { a: 'ا' } }, { lang: 'fa', table: { b: 'ب' } }] };
  const p = loadI18n({ stub });
  const I = p.I();
  assert.equal(I._engine, true);
  assert.deepEqual(p.of('warn'), ['i18n: invalid table'], 'the bad table is skipped with one warning');
  assert.equal(I.t('b'), 'ب', 'the other tables are kept');
  assert.deepEqual(p.of('error'), []);
});

test('I-05 normal start', () => {
  const p = loadI18n({ build: page });
  const I = p.I();
  for (const m of ['register', 't', 'shown', 'apply', 'parseLangParam', 'resolveLang']) assert.equal(typeof I[m], 'function', m);
  assert.equal(I._engine, true);
  p.run(FA);
  assert.equal(I.t('x'), '');
  assert.deepEqual(noise(p.of), { warn: ['i18n: missing key x'], error: [] }, 'the only noise is the deliberate unknown key');
  assert.equal(p.window.listeners.popstate.length, 1);
  for (const b of Object.values(p.buttons)) {
    assert.equal(b.listeners.click.length, 1, 'bound with addEventListener, once');
    assert.ok(!b.hasAttribute('disabled'), 'enabled after a working bind (5.7 enable step; the loader handles a missing dictionary)');
  }
  p.en(EN);
  p.buttons.langToggleBtn.click();
  assert.equal(I.shown(), 'en');
  assert.equal(p.location.search, '?lang=en');
  p.buttons.mobileLangBtn.click();
  assert.equal(I.shown(), 'fa');
  assert.equal(p.location.search, '', 'Persian: no lang');
});

test('U-08 switch to Persian keeps other parameters and the hash', () => {
  const p = loadI18n({ search: '?q=1&lang=en', hash: '#faq' });
  p.en({ a: 'A' });
  p.I().apply('en');
  p.buttons.langToggleBtn.click();
  assert.equal(p.I().shown(), 'fa');
  assert.equal(p.location.search + p.location.hash, '?q=1#faq');
});

test('popstate re-applies the language of the new URL', () => {
  const p = loadI18n();
  p.en({ a: 'A' });
  Object.assign(p.location, { search: '?lang=en' });
  p.window.listeners.popstate[0]({ type: 'popstate' });
  assert.equal(p.I().shown(), 'en');
  Object.assign(p.location, { search: '' });
  p.window.listeners.popstate[0]({ type: 'popstate' });
  assert.equal(p.I().shown(), 'fa');
  assert.deepEqual(p.history.urls, [], 'popstate never rewrites the URL');
});

test('I-08 fa registered twice: last table wins, one info per replacement', () => {
  const p = loadI18n();
  const I = p.I();
  I.register('fa', { a: 'یک' });
  I.register('fa', { a: 'یک' });
  assert.equal(I.t('a'), 'یک');
  I.register('fa', { b: 'دو' });
  assert.equal(I.t('b'), 'دو');
  assert.equal(I.t('a'), '', 'replaced as a whole');
  assert.equal(p.of('info').length, 2);
  assert.deepEqual(p.of('error'), []);
});

test('I-09 unknown key', () => {
  const p = loadI18n();
  const I = p.I();
  I.register('fa', {});
  assert.equal(I.t('no.such.key'), '');
  assert.equal(I.t('no.such.key'), '');
  assert.deepEqual(p.of('warn'), ['i18n: missing key no.such.key']);
});

test('S-06: with no Persian table at all (fa.js failed) t() gives an empty string and logs nothing', () => {
  const p = loadI18n();
  const I = p.I();
  assert.equal(I.t('api.error.generic'), '');
  assert.equal(I.t('presence.short.online', { n: 3 }), '');
  assert.deepEqual(p.of('warn'), []);
  assert.deepEqual(p.of('error'), []);
});

test('I-10 malformed tables', () => {
  const p = loadI18n();
  const I = p.I();
  I.register('fa', { a: 'خوب' });
  for (const bad of [null, [], 'x', 42, { a: 1 }]) assert.doesNotThrow(() => I.register('fa', bad));
  assert.doesNotThrow(() => I.register('de', { a: 'x' }));
  assert.doesNotThrow(() => I.register());
  assert.deepEqual(p.of('warn'), Array(7).fill('i18n: invalid table'));
  assert.equal(I.t('a'), 'خوب', 'the earlier valid table is kept');
  I.register('fa', { a: 'تازه', n: 5 });
  assert.equal(I.t('a'), 'تازه', 'a non-string value is dropped per key; the rest stays');
  assert.deepEqual(p.of('warn').slice(7), ['i18n: non-string values dropped fa']);
  assert.equal(p.of('info').length, 1);
});

test('I-11 executed twice', () => {
  const p = loadI18n();
  const I = p.I();
  I.register('fa', { a: 'ا' });
  p.run();
  assert.equal(p.I(), I);
  assert.deepEqual(p.of('warn'), ['i18n: already initialised']);
  assert.equal(p.window.listeners.popstate.length, 1);
  assert.equal(p.buttons.langToggleBtn.listeners.click.length, 1);
  assert.equal(I.t('a'), 'ا');
});

test('I-13 the final assignment throws: the stub stays', () => {
  const stub = { _stub: true, _q: [], t: () => '', shown: () => 'fa' };
  const p = loadI18n({ stub, run: false });
  let recorded;
  Object.defineProperty(p.window, 'PoshtibanI18n', { configurable: true, get: () => stub, set(v) { recorded = v; throw new Error('test: set'); } });
  p.run();
  assert.equal(p.I(), stub);
  assert.equal(recorded && recorded._engine, true);
  assert.deepEqual(p.of('error'), ['i18n: init failed']);
});

test('stage 3 steps are isolated (I-14, I-18, I-19, I-20, I-21 unit form)', async (t) => {
  const cases = [
    ['I-14', { replaceState: true }, ['i18n: normalise failed'], true],
    ['I-18', { popstate: true }, ['i18n: popstate failed'], true],
    ['I-19', { bind: true }, ['i18n: bind failed'], false],
    ['I-20', { enable: true }, ['i18n: enable failed'], false],
    ['I-21', { replaceState: true, popstate: true }, ['i18n: normalise failed', 'i18n: popstate failed'], true],
  ];
  for (const [id, fail, errors, enabled] of cases) {
    await t.test(id, () => {
      const p = loadI18n({ search: '?lang=de', fail });
      p.en({ a: 'A' });
      assert.equal(p.I()._engine, true, 'engine installed');
      assert.deepEqual(p.of('error'), errors);
      for (const b of Object.values(p.buttons)) assert.equal(!b.hasAttribute('disabled'), enabled);
      if (enabled) { p.buttons.langToggleBtn.click(); assert.equal(p.I().shown(), 'en', 'switching works'); }
    });
  }
});

test('apply switches title and meta description (5.6, 11)', () => {
  const p = loadI18n();
  const I = p.I();
  p.en({ 'meta.title': 'Poshtiban PC', 'meta.description': 'Computer help' });
  I.apply('en');
  assert.equal(p.document.title, 'Poshtiban PC');
  assert.equal(p.desc.getAttribute('content'), 'Computer help');
  I.apply('fa');
  assert.equal(p.document.title, 'عنوان صفحه', 'the Persian original comes back');
  assert.equal(p.desc.getAttribute('content'), 'توضیح صفحه');
  p.en({ 'meta.title': 'Only title' });
  I.apply('en');
  assert.equal(p.document.title, 'Only title');
  assert.equal(p.desc.getAttribute('content'), 'توضیح صفحه', 'a missing en key falls back to Persian');
  assert.deepEqual(noise(p.of), { warn: [], error: [] });
});

test('data-i18n-attr writes only allowed attributes', () => {
  const p = loadI18n({ build: (make) => [make('a', { 'data-i18n-attr': 'href:k.href; onclick:k.on; title:k.title', href: '#x', onclick: '', title: 'عنوان' })] });
  const I = p.I();
  p.en({ 'k.href': 'javascript:alert(1)', 'k.on': 'alert(1)', 'k.title': 'Title' });
  I.apply('en');
  const [a] = p.els;
  assert.equal(a.getAttribute('href'), '#x');
  assert.equal(a.getAttribute('onclick'), '');
  assert.equal(a.getAttribute('title'), 'Title');
  I.apply('fa');
  I.apply('en');
  assert.deepEqual(p.of('warn'), ['i18n: attribute not allowed href', 'i18n: attribute not allowed onclick'], 'one warning per attribute name');
});

test('a throwing _engine getter ends as init failed, not a page error', () => {
  const stub = { _stub: true, _q: [], get _engine() { throw new Error('test: _engine'); } };
  const p = loadI18n({ stub });
  assert.equal(p.I(), stub);
  assert.deepEqual(p.of('error'), ['i18n: init failed']);
});

// ------------------------------------------------------------------------------------------------ task 16: boot stub, loader, retry
const ORIGIN = 'http://localhost';
const DEF = ORIGIN + '/assets/i18n/en.js';
const boot = (o) => loadI18n({ run: false, ...o });

test('readDictConfig: absent, malformed and accepted config (L-20...L-26)', () => {
  const B = boot().B();
  const doc = (txt) => ({ getElementById: (id) => (id === 'poshtiban-config' && txt !== undefined ? { textContent: txt } : null) });
  const def = { ok: true, value: 'assets/i18n/en.js' };
  assert.deepEqual({ ...B.readDictConfig(doc(undefined)) }, def, 'L-26 no block');
  assert.deepEqual({ ...B.readDictConfig(doc('{}')) }, def, 'L-26 block without i18n');
  assert.deepEqual({ ...B.readDictConfig(doc('{"i18n": {}}')) }, def, 'L-26 i18n without en');
  assert.deepEqual({ ...B.readDictConfig(doc('{"i18n": {"en": "sub/dir/en.js"}}')) }, { ok: true, value: 'sub/dir/en.js' });
  assert.deepEqual({ ...B.readDictConfig(doc('{"i18n": {"en": " x"}}')) }, { ok: true, value: ' x' }, 'the raw string; whitespace is the validator\'s job');
  assert.deepEqual({ ...B.readDictConfig(doc('{bad json')) }, { ok: false, reason: 'config-json' }, 'L-25');
  for (const en of ['null', '42', 'true', '["assets/i18n/en.js"]', '{"url": "assets/i18n/en.js"}']) {
    assert.deepEqual({ ...B.readDictConfig(doc(`{"i18n": {"en": ${en}}}`)) }, { ok: false, reason: 'type' }, `L-20 en: ${en}`);
  }
  for (const i18n of ['"assets/i18n/en.js"', 'null', '[]', '42']) {
    assert.deepEqual({ ...B.readDictConfig(doc(`{"i18n": ${i18n}}`)) }, { ok: false, reason: 'type' }, `L-21 i18n: ${i18n}`);
  }
});

test('validateDictUrl: every rejection reason in order, never throws (L-14...L-24, L-19, L-26)', () => {
  const B = boot().B();
  const href = ORIGIN + '/app/page.html?x=1#h';
  const bad = [
    [null, 'type'], [42, 'type'], [true, 'type'], [['a'], 'type'], [{ url: 'a' }, 'type'], [undefined, 'type'],
    ['', 'empty'], ['   ', 'whitespace'], [' assets/i18n/en.js', 'whitespace'], ['assets/i18n/en.js\n', 'whitespace'],
    ['//other.example/en.js', 'protocol-relative'], ['//localhost/en.js', 'protocol-relative'], ['/\\other.example/en.js', 'backslash'],
    ['a\u0001b.js', 'control'], ['a\u007fb.js', 'control'], ['http://[::1', 'unparsable'],
    ['javascript:alert(1)', 'protocol'], ['data:text/javascript,1', 'protocol'],
    ['http://user:pass@localhost/en.js', 'credentials'], ['http://other.example/en.js', 'origin'], ['https://localhost/en.js', 'origin'],
  ];
  for (const [v, reason] of bad) assert.deepEqual({ ...B.validateDictUrl(v, href) }, { ok: false, reason }, JSON.stringify(v));
  assert.deepEqual({ ...B.validateDictUrl('assets/i18n/en.js', 'file:///x/index.html') }, { ok: false, reason: 'protocol' }, 'file: page');
  assert.deepEqual({ ...B.validateDictUrl('https://localhost/en.js', 'file:///x/index.html') }, { ok: false, reason: 'null-origin' },
    'null-origin is checked before the origin comparison, so it is reachable (a resolved http(s) URL never has origin "null")');
  assert.deepEqual({ ...B.validateDictUrl('assets/i18n/en.js', 'about:blank') }, { ok: false, reason: 'unparsable' }, 'a relative URL on about:blank does not resolve');
  assert.deepEqual({ ...B.validateDictUrl('assets/i18n/en.js', 'not a url') }, { ok: false, reason: 'unparsable' }, 'a bad base never throws');
  const ok = [['sub/dir/en.js', ORIGIN + '/app/sub/dir/en.js'], ['/app/assets/en.js', ORIGIN + '/app/assets/en.js'],
    ['assets/i18n/en.js', ORIGIN + '/app/assets/i18n/en.js'], ['/assets/en.js?h=abc#x', ORIGIN + '/assets/en.js?h=abc#x'],
    [ORIGIN + '/en.js', ORIGIN + '/en.js'], ['/assets/en%20d.js?h=1', ORIGIN + '/assets/en%20d.js?h=1']];
  for (const [v, url] of ok) assert.deepEqual({ ...B.validateDictUrl(v, href) }, { ok: true, url }, `L-19 ${v}`);
});

test('retry URL R-01...R-07', () => {
  const B = boot().B();
  const href = ORIGIN + '/';
  const r = (v, id) => B.retryUrl(B.validateDictUrl(v, href).url, id, href);
  assert.deepEqual({ ...r('assets/i18n/en.js', 2) }, { ok: true, url: ORIGIN + '/assets/i18n/en.js?i18n-retry=2' }, 'R-01');
  assert.deepEqual({ ...r('/assets/en.js?h=abc', 2) }, { ok: true, url: ORIGIN + '/assets/en.js?h=abc&i18n-retry=2' }, 'R-02');
  assert.deepEqual({ ...r('/assets/en.js#x', 2) }, { ok: true, url: ORIGIN + '/assets/en.js?i18n-retry=2#x' }, 'R-03');
  assert.deepEqual({ ...r('/assets/en.js?h=abc#x', 2) }, { ok: true, url: ORIGIN + '/assets/en.js?h=abc&i18n-retry=2#x' }, 'R-04');
  assert.deepEqual({ ...r('/assets/en.js?i18n-retry=1&h=abc', 3) }, { ok: true, url: ORIGIN + '/assets/en.js?i18n-retry=3&h=abc' }, 'R-05');
  assert.deepEqual({ ...r('/assets/en.js?i18n-retry=1&i18n-retry=2', 3) }, { ok: true, url: ORIGIN + '/assets/en.js?i18n-retry=3' }, 'R-06');
  for (const u of [r('/assets/en.js?h=abc#x', 2), r('assets/i18n/en.js', 2)]) {   // R-09 (unit form): same origin and path
    assert.equal(new URL(u.url).origin, ORIGIN);
  }
  // R-07: construction or re-validation fails, or URL throws
  assert.deepEqual({ ...B.retryUrl('not a url', 2, href) }, { ok: false, reason: 'unparsable' });
  assert.deepEqual({ ...B.retryUrl('http://other.example/en.js', 2, href) }, { ok: false, reason: 'unparsable' }, 're-validation fails');
  assert.deepEqual({ ...B.retryUrl(null, 2, href) }, { ok: false, reason: 'unparsable' });
  const p = boot();
  p.context.URL = function () { throw new Error('test: URL'); };
  assert.deepEqual({ ...p.B().retryUrl(ORIGIN + '/assets/i18n/en.js', 2, href) }, { ok: false, reason: 'unparsable' }, 'URL throws');
});

/** A fake loader environment (spec 5.7 state machine), with a DOM-ready promise the test resolves. */
function env({ config, href = ORIGIN + '/' } = {}) {
  const t = fakeTimers(), log = [], inserted = [];
  let ready;
  const readyP = new Promise((r) => { ready = r; });
  const doc = { getElementById: (id) => (id === 'poshtiban-config' && config !== undefined ? { textContent: config } : null) };
  const e = { doc, href: () => href, setTimeout: t.setTimeout, clearTimeout: t.clearTimeout, domReady: () => readyP,
    insertScript: (url, id) => inserted.push({ url, id }),
    onApply: (table, id) => log.push(['applied', id, table]), onFallback: (reason, state, id) => log.push([state, id, reason]) };
  return { e, t, log, inserted, ready };
}
const loader = (o) => { const x = env(o); const p = boot(); x.L = p.B()._createLoader(x.e); x.p = p; return x; };
const rec = (id, o = {}) => ({ id, table: null, errored: false, loaded: false, ...o });
const T = { a: 'A' };

test('loader L-01 normal load, timer first, then insert', async () => {
  const x = loader();
  const id = x.L.start();
  assert.equal(id, 1);
  assert.equal(x.t.pending.size, 1, 'the 3 s timer is registered');
  assert.deepEqual(x.inserted, [{ url: DEF, id: 1 }], 'attempt 1 carries no i18n-retry');
  assert.equal(x.L.state(1), 'loading');
  x.L.loaded(rec(1, { table: T }));
  await flush();
  assert.equal(x.L.state(1), 'loading', 'waits for the DOM');
  x.ready(); await flush();
  assert.equal(x.L.state(1), 'applied');
  assert.deepEqual(x.log, [['applied', 1, T]]);
  assert.equal(x.t.pending.size, 0, 'timer cancelled');
});

test('loader L-02 onerror, L-03 time-out, L-04 late response', async () => {
  const a = loader(); a.ready(); a.L.start(); a.L.failed(rec(1));
  assert.deepEqual(a.log, [['failed', 1, 'network']]);
  assert.equal(a.t.pending.size, 0);
  const b = loader(); b.ready(); b.L.start(); b.t.tick();
  assert.deepEqual(b.log, [['fallback', 1, 'timeout']]);
  b.L.loaded(rec(1, { table: T })); await flush();
  assert.equal(b.L.state(1), 'fallback', 'L-04: a late response changes nothing on screen');
  assert.equal(b.log.length, 1);
});

test('loader L-05/L-06/L-07 retries; L-38 retry URL', async () => {
  const x = loader(); x.ready();
  x.L.start(); x.t.tick();                                  // fallback
  assert.equal(x.L.retry(), 2);
  x.L.failed(rec(2));                                       // L-06 style failure
  assert.equal(x.L.retry(), 3);
  x.L.loaded(rec(3));                                       // no registration
  assert.equal(x.L.retry(), 4);
  x.L.loaded(rec(4, { table: T })); await flush();
  assert.deepEqual(x.log.map((l) => l.slice(0, 3).map(String)), [['fallback', '1', 'timeout'], ['failed', '2', 'network'], ['failed', '3', 'no-registration'], ['applied', '4', '[object Object]']]);
  assert.deepEqual(x.inserted.map((i) => i.url), [DEF, DEF + '?i18n-retry=2', DEF + '?i18n-retry=3', DEF + '?i18n-retry=4']);
});

test('loader L-08...L-11 overlapping and obsolete attempts', async () => {
  const x = loader(); x.ready();
  x.L.start(); x.L.retry();                                 // L-08: retry while attempt 1 is loading
  assert.equal(x.L.state(1), 'obsolete');
  assert.equal(x.t.pending.size, 1, 'the obsolete timer is cancelled');
  x.L.failed(rec(1));                                       // L-10: obsolete error ignored
  x.L.loaded(rec(1, { errored: true, reason: 'execution-error', table: T }));
  assert.equal(x.L.state(2), 'loading');
  x.L.loaded(rec(1, { table: T })); await flush();         // L-09: an obsolete clean element completes the current attempt
  assert.equal(x.L.state(2), 'applied');
  x.L.loaded(rec(2, { table: { a: 'late' } })); x.L.failed(rec(2)); await flush();   // L-11: late results after applied
  assert.deepEqual(x.log.map((l) => l[0]), ['applied']);
});

test('loader L-12 inline dictionary and L-28 file: page: no request', async () => {
  const x = loader(); x.ready();
  x.L.accept(T);
  x.L.start(); await flush();
  assert.deepEqual(x.inserted, [], 'L-12: no script inserted');
  assert.equal(x.L.state(1), 'applied');
  const f = loader({ href: 'file:///home/x/index.html' }); f.ready();
  f.L.start();
  assert.deepEqual(f.inserted, [], 'L-28: URL loading never attempted');
  assert.equal(f.L.state(1), 'loading', 'waits for an inline registration');
  f.L.accept(T); await flush();
  assert.equal(f.L.state(1), 'applied');
  assert.deepEqual(f.p.of('warn'), [], 'no validation warning on a file: page');
});

test('loader L-14...L-25: an invalid config fails at once, no element, the reason warned without the value', async () => {
  const cases = [['{"i18n": {"en": "http://other.example/en.js"}}', 'origin'], ['{"i18n": {"en": "//other.example/en.js"}}', 'protocol-relative'],
    ['{"i18n": {"en": "/\\\\other.example/en.js"}}', 'backslash'], ['{"i18n": {"en": "javascript:alert(1)"}}', 'protocol'],
    ['{"i18n": {"en": "http://user:pass@localhost/en.js"}}', 'credentials'], ['{"i18n": {"en": null}}', 'type'], ['{"i18n": "assets/i18n/en.js"}', 'type'],
    ['{"i18n": {"en": ""}}', 'empty'], ['{"i18n": {"en": "   "}}', 'whitespace'], ['{"i18n": {"en": " assets/i18n/en.js"}}', 'whitespace'],
    ['{"i18n": {"en": "http://[::1"}}', 'unparsable'], ['{bad', 'config-json']];
  for (const [config, reason] of cases) {
    const x = loader({ config });
    x.L.start();
    assert.deepEqual(x.inserted, [], reason);
    assert.deepEqual(x.log, [['failed', 1, reason]]);
    assert.deepEqual(x.p.of('warn'), [`i18n: dictionary rejected: ${reason}`]);
  }
  const ok = loader({ config: '{"i18n": {"en": "sub/dir/en.js"}}' }); ok.L.start();
  assert.deepEqual(ok.inserted, [{ url: ORIGIN + '/sub/dir/en.js', id: 1 }], 'L-19');
});

test('loader L-30...L-34, L-36, L-37, L-39, L-40', async () => {
  const run = (r) => { const x = loader(); x.ready(); x.L.start(); x.L.loaded(rec(1, r)); return x; };
  assert.deepEqual(run({ table: T, errored: true, reason: 'execution-error' }).log, [['failed', 1, 'execution-error']], 'L-30');
  assert.deepEqual(run({ errored: true, reason: 'execution-error' }).log, [['failed', 1, 'execution-error']], 'L-31 / L-35');
  assert.deepEqual(run({}).log, [['failed', 1, 'no-registration']], 'L-32 / L-34');
  assert.deepEqual(run({ table: T, errored: true, reason: 'execution-error-ambiguous' }).log, [['failed', 1, 'execution-error-ambiguous']], 'L-42');
  // L-30: the discarded table is never stored: a later attempt still requests the file
  const s = run({ table: T, errored: true, reason: 'execution-error' }); s.L.retry();
  assert.deepEqual(s.inserted.map((i) => i.url), [DEF, DEF + '?i18n-retry=2']);
  // L-36: an obsolete element registers then throws while attempt 2 is loading; attempt 2's own element succeeds
  const o = loader(); o.ready(); o.L.start(); o.L.retry();
  o.L.loaded(rec(1, { table: { a: 'old' }, errored: true, reason: 'execution-error' })); await flush();
  assert.equal(o.L.state(2), 'loading');
  o.L.loaded(rec(2, { table: T })); await flush();
  assert.deepEqual(o.log, [['applied', 2, T]]);
  // L-39: time-out, the same response arrives cleanly, then the visitor retries: applied at once, no new request
  const l = loader(); l.ready(); l.L.start(); l.t.tick(); l.L.loaded(rec(1, { table: T })); await flush();
  assert.equal(l.L.state(1), 'fallback');
  l.L.retry(); await flush();
  assert.equal(l.L.state(2), 'applied');
  assert.equal(l.inserted.length, 1, '0 new dictionary requests');
  // L-40: accepted before DOM ready, the timer fires first: fallback, English not applied, the table kept for later
  const d = loader(); d.L.start(); d.L.loaded(rec(1, { table: T })); d.t.tick(); d.ready(); await flush();
  assert.deepEqual(d.log, [['fallback', 1, 'timeout']]);
  d.L.retry(); await flush();
  assert.equal(d.L.state(2), 'applied');
  assert.equal(d.inserted.length, 1);
});

test('loader: rapid toggle 10x ends in last requested', async () => {
  const p = loadI18n();
  const I = p.I();
  for (let i = 0; i < 10; i++) p.buttons.langToggleBtn.click();
  const B = p.B();
  assert.equal(I.shown(), 'fa');
  assert.equal(B.loader.state(B.loader.current()), 'obsolete', 'the last requested language is Persian: no attempt left loading');
  assert.equal(p.location.search, '');
  for (let i = 0; i < 11; i++) p.buttons.langToggleBtn.click();
  assert.equal(p.location.search, '?lang=en');
  const id = B.loader.current();
  assert.equal(B.loader.state(id), 'loading');
  const last = p.head.children.at(-1);
  assert.equal(last.getAttribute('data-i18n-attempt'), String(id));
  p.document.currentScript = last; p.I().register('en', T); p.document.currentScript = null;
  last.onload(); await flush();
  assert.equal(I.shown(), 'en', 'the 21st press asked for English: it is applied');
});

test('stub: Persian-only t(), shown fa, no apply; same registration rules as the engine', () => {
  const p = boot();
  const S = p.I();
  assert.equal(S._stub, true);
  assert.equal(typeof S.apply, 'undefined');
  assert.equal(S.shown(), 'fa');
  assert.equal(S.t('a'), '', 'no table yet');
  S.register('fa', { a: 'یک {n}' });
  S.register('fa', { a: 'دو {n}' });
  assert.equal(S.t('a', { n: 3 }), 'دو 3', 'the latest fa table');
  assert.equal(S.t('zz'), '');
  assert.doesNotThrow(() => S.t({ toString() { throw new Error('x'); } }));
  const inputs = [['fa', null], ['fa', []], ['fa', 'x'], ['fa', 42], ['fa', { a: 1 }], ['de', { a: 'x' }], ['en', {}], ['en', { a: 1 }], ['fa', {}], ['fa', { a: 'x', n: 1 }]];
  const warnsOf = (I, logs) => inputs.map(([l, t]) => { const n = logs().length; I.register(l, t); return logs().slice(n); });
  const stubP = boot(); const engP = loadI18n();
  const ws = warnsOf(stubP.I(), () => stubP.of('warn')), we = warnsOf(engP.I(), () => engP.of('warn'));
  assert.deepEqual(ws, we, 'stub and engine apply the same rules');
  assert.deepEqual(ws[6], ['i18n: invalid table'], "decision: register('en', {}) has no string values: rejected (acceptance contract 'no string values at all')");
  assert.deepEqual(ws[8], [], "register('fa', {}) is valid (fa.js registers it until task 18)");
});

test('L-37 a registration from a script without data-i18n-attempt is ignored with one warning', () => {
  for (const p of [boot({ search: '?lang=en' }), loadI18n({ search: '?lang=en' })]) {
    p.document.currentScript = { hasAttribute: () => false, getAttribute: () => null };
    p.I().register('en', T);
    p.document.currentScript = null;
    assert.deepEqual(p.of('warn'), ['i18n: registration ignored (no attempt)']);
    assert.equal(p.B().records[0].table, null);
    assert.equal(p.B().loader.state(1), 'loading', 'the attempt state does not change');
  }
});

test('L-29 boot and resolveLang agree on every U row; English start hides, inserts and times', () => {
  const consent = (prefs) => JSON.stringify({ v: 'x', region: 'other', prefs, at: 'x' });
  const I = loadI18n().I();
  for (const [id, search, stored, , lang] of U) {
    const p = boot({ search, storage: stored === null ? {} : { poshtiban_consent: consent(true), poshtiban_lang: stored } });
    const html = p.document.documentElement;
    assert.equal(html.getAttribute('lang'), I.resolveLang({ search, prefs: stored !== null, stored }), id);
    assert.equal(html.getAttribute('lang'), lang, id);
    assert.equal(html.getAttribute('dir'), lang === 'en' ? 'ltr' : 'rtl', id);
    assert.equal(html.classList.contains('i18n-pending'), lang === 'en', id);
    assert.equal((p.head.children || []).length, lang === 'en' ? 1 : 0, `${id}: a dictionary request only for English`);
    assert.equal(p.timers.pending.size, lang === 'en' ? 1 : 0);
  }
  // stored-value rules (U-19...U-23)
  const st = (storage, storageFail) => boot({ storage, storageFail }).document.documentElement.getAttribute('lang');
  assert.equal(st({ poshtiban_consent: consent(true), poshtiban_lang: 'en' }), 'en', 'U-19');
  for (const v of ['EN', '', '  ', 'de', '{"lang":"en"}']) assert.equal(st({ poshtiban_consent: consent(true), poshtiban_lang: v }), 'fa', `U-20/U-21 ${v}`);
  for (const c of [consent(false), undefined, '{bad', JSON.stringify({ prefs: 'true' })]) {
    assert.equal(st({ ...(c === undefined ? {} : { poshtiban_consent: c }), poshtiban_lang: 'en' }), 'fa', `U-22 ${c}`);
  }
  const u23 = boot({ storage: { poshtiban_consent: consent(true), poshtiban_lang: 'en' }, storageFail: { throwGet: true } });
  assert.equal(u23.document.documentElement.getAttribute('lang'), 'fa', 'U-23');
  assert.deepEqual(u23.of('error'), []);
  const u26 = boot({ search: '?lang=fa', storage: { poshtiban_consent: consent(true), poshtiban_lang: 'en' } });
  assert.equal(u26.document.documentElement.getAttribute('lang'), 'fa', 'U-26');
});

test('boot English visit end to end: records, takeover, accepted registration, applied', async () => {
  const p = loadI18n({ search: '?lang=en', readyState: 'loading', build: page });
  const [el] = p.head.children;
  assert.equal(el.src, DEF);
  assert.equal(el.getAttribute('data-i18n-attempt'), '1');
  assert.equal(p.window.__poshtibanI18nTimer, 1, 'the boot timer is exposed');
  const r = p.B().records[0];
  assert.deepEqual([r.id, r.src, r.table, r.errored, r.loaded], [1, DEF, null, false, false]);
  p.document.currentScript = el; p.I().register('en', EN); p.document.currentScript = null;
  el.onload();
  await flush();
  assert.equal(p.I().shown(), 'fa', 'the DOM is not ready yet');
  p.ready(); await flush();
  assert.equal(p.I().shown(), 'en');
  assert.equal(p.els[0].textContent, 'Title');
  assert.ok(!p.document.documentElement.classList.contains('i18n-pending'));
  assert.equal(p.timers.pending.size, 0);
  assert.equal(p.location.search, '?lang=en');
  assert.deepEqual(noise(p.of), { warn: [], error: [] });
});

test('task 24: i18n.js as a body script (everything above it is parsed) applies English without waiting for DOMContentLoaded', async () => {
  const p = loadI18n({ search: '?lang=en', readyState: 'loading', build: page, run: false });
  const [el] = p.head.children;
  p.document.currentScript = el; p.I().register('en', EN); p.document.currentScript = null;
  el.onload();
  const tag = p.body.appendChild(new El('script')); tag.parentNode = p.body; p.document.body = p.body;
  p.document.currentScript = tag; p.run(); p.document.currentScript = null;
  await flush();
  assert.equal(p.document.readyState, 'loading', 'the page is still loading');
  assert.equal(p.I().shown(), 'en');
  assert.equal(p.els[0].textContent, 'Title');
  assert.ok(!p.document.documentElement.classList.contains('i18n-pending'));
  // a head-placed i18n.js (currentScript in <head>) still waits for the DOM
  const q = loadI18n({ search: '?lang=en', readyState: 'loading', build: page, run: false });
  q.head.children[0].onload();
  q.document.currentScript = q.head.children[0]; q.run(); q.document.currentScript = null;
  await flush();
  assert.equal(q.I().shown(), 'fa');
});

test('L-13 en.js before i18n.js, and I-12: with no engine the stub only queues; the boot timer shows Persian', async () => {
  const p = boot({ search: '?lang=en', readyState: 'loading' });
  const [el] = p.head.children;
  p.document.currentScript = el; p.I().register('en', T); p.document.currentScript = null;
  el.onload(); p.ready(); await flush();
  assert.equal(p.document.documentElement.getAttribute('lang'), 'en', 'no engine: nothing applies yet');
  assert.deepEqual(Array.from(p.I()._q, (e) => e.lang), ['en'], 'I-12: en queued only');
  // L-13: i18n.js runs now (after en.js finished): the accepted record applies
  p.run(); await flush();
  assert.equal(p.I().shown(), 'en');
  const q = boot({ search: '?lang=en', readyState: 'loading' });
  const [e2] = q.head.children;
  e2.onload();
  q.tick();
  assert.equal(q.document.documentElement.getAttribute('lang'), 'fa', 'I-12 / I-01: Persian after the boot timer');
  assert.equal(q.document.documentElement.getAttribute('dir'), 'rtl');
  assert.ok(!q.document.documentElement.classList.contains('i18n-pending'));
});

test('error attribution: currentScript, then the exact URL, else ambiguous; another known script is not ours (L-41...L-43)', () => {
  const p = boot({ search: '?lang=en', readyState: 'loading' });
  const [el] = p.head.children;
  const fire = (o) => p.window.listeners.error.forEach((f) => f({ target: p.window, ...o }));
  const r = p.B().records[0];
  const other = p.head.appendChild(new El('script')); other.src = ORIGIN + '/assets/js/site/app.js';
  fire({ filename: other.src, message: 'x' });
  assert.equal(r.errored, false, 'L-43: a known other script');
  p.document.currentScript = el; fire({ filename: '' }); p.document.currentScript = null;
  assert.deepEqual([r.errored, r.reason, r.by], [true, 'execution-error', 'currentScript'], 'L-41 by currentScript');
  const q = boot({ search: '?lang=en', readyState: 'loading' });
  const fq = (o) => q.window.listeners.error.forEach((f) => f({ target: q.window, ...o }));
  fq({ filename: DEF + '#frag' });
  assert.deepEqual([q.B().records[0].reason, q.B().records[0].by], ['execution-error', 'filename'], 'by the exact normalised URL (fragment removed)');
  const a = boot({ search: '?lang=en', readyState: 'loading' });
  a.window.listeners.error.forEach((f) => f({ target: a.window, filename: '' }));
  assert.equal(a.B().records[0].reason, 'execution-error-ambiguous', 'L-42');
  a.head.children[0].onload();
  assert.equal(a.B().loader.state(1), 'failed');
});

test('the notice close button hides it for this attempt; a later failure shows the same notice again (one at a time)', () => {
  const p = loadI18n({ search: '?lang=en', readyState: 'loading' });
  p.tick();
  const notices = () => (p.body.children || []).filter((e) => e.id === 'i18nNotice');
  const n = notices()[0];
  const btns = n.children.filter((e) => e.tagName === 'BUTTON');
  assert.equal(btns.length, 2, 'retry, then close');
  const close = btns[1];
  assert.equal(close.getAttribute('aria-label'), 'بستن پیام / Close message', 'a bilingual accessible name');
  close.click();
  assert.equal(n.hidden, true, 'closed for this attempt');
  btns[0].click();                          // retry (attempt 2) ...
  p.head.children.at(-1).onerror();         // ... fails again
  assert.equal(notices().length, 1, 'L-07: one notice at a time');
  assert.equal(n.hidden, false, 'a new failure shows it again');
});

test('timeout shows the bilingual notice; its retry starts attempt 2 with the retry URL, disabled while loading', () => {
  const p = loadI18n({ search: '?lang=en', readyState: 'loading' });
  p.tick();
  const n = (p.body.children || []).find((e) => e.id === 'i18nNotice');
  assert.ok(n && !n.hidden, 'the notice is shown');
  const btn = n.children.find((e) => e.tagName === 'BUTTON');
  btn.click();
  assert.equal(p.head.children.at(-1).src, DEF + '?i18n-retry=2');
  assert.equal(btn.disabled, true, 'disabled while attempt 2 is loading');
  btn.click();
  assert.equal(p.head.children.length, 2, 'R-10 (unit form): no second request while loading');
  p.head.children.at(-1).onerror();
  assert.equal(btn.disabled, false);
  assert.equal(p.I().shown(), 'fa');
});

test('switch stores poshtiban_lang through consentStore only; a throwing store still switches (U-24)', () => {
  const p = loadI18n();
  const calls = [];
  p.window.consentStore = (k, v) => { calls.push([k, v]); return true; };
  p.en(T);
  p.buttons.langToggleBtn.click();
  p.buttons.langToggleBtn.click();
  assert.deepEqual(calls, [['poshtiban_lang', 'en'], ['poshtiban_lang', 'fa']]);
  p.window.consentStore = () => { throw new Error('test: setItem'); };
  p.buttons.langToggleBtn.click();
  assert.equal(p.I().shown(), 'en');
  assert.equal(p.location.search, '?lang=en');
  delete p.window.consentStore;
  assert.doesNotThrow(() => p.buttons.langToggleBtn.click(), 'consent.js missing: nothing stored, no error');
});

test('after a fallback a popstate on the same URL (a #link) starts no attempt', () => {
  const p = loadI18n({ search: '?lang=en', readyState: 'loading' });
  p.tick();
  const B = p.B();
  assert.equal(B.loader.state(1), 'fallback');
  for (const h of ['#main', '#overview', '#ai-diagnostic']) {
    Object.assign(p.location, { hash: h });
    p.window.listeners.popstate[0]({ type: 'popstate' });
  }
  assert.equal(B.loader.current(), 1, 'no new attempt');
  assert.equal(p.head.children.length, 1, 'no new dictionary request');
});

test('popstate uses the consented stored choice (5.6 back/forward) and never writes storage', () => {
  const p = loadI18n({ search: '?lang=fa', storage: { poshtiban_consent: JSON.stringify({ prefs: true }), poshtiban_lang: 'en' } });
  p.en(T);
  Object.assign(p.location, { search: '' });
  p.window.listeners.popstate[0]({ type: 'popstate' });
  assert.equal(p.I().shown(), 'en');
  assert.equal(p.localStorage.m.get('poshtiban_lang'), 'en');
});

test('decision 9 (a): on load the boot script removes js unless motion.js flagged ready', () => {
  const p = boot();
  p.document.documentElement.classList.add('js');
  p.window.listeners.load.forEach((f) => f());
  assert.ok(!p.document.documentElement.classList.contains('js'));
  const q = boot();
  q.document.documentElement.classList.add('js');
  q.window.__poshtibanMotionReady = true;
  q.window.listeners.load.forEach((f) => f());
  assert.ok(q.document.documentElement.classList.contains('js'));
});

// ---------------------------------------------------------------------------------------- task 18: app.js helpers (spec 5.5, 5.8)
/** The app.js helper block (w2:helpers markers) in a vm, with the real fa.js / en.js tables behind a fake engine showing `lang`. */
function appHelpers(lang = 'fa', { noEngine = false } = {}) {
  const src = fs.readFileSync(path.join(root, 'assets/js/site/app.js'), 'utf8');
  const m = src.match(/\/\* w2:helpers:start[^\n]*\n([\s\S]*?)\/\* w2:helpers:end \*\//);
  assert.ok(m, 'app.js has the w2:helpers block');
  const tables = {};
  const reg = { PoshtibanI18n: { register: (l, t) => { tables[l] = t; } } };
  reg.window = reg;
  vm.runInNewContext(fs.readFileSync(FA, 'utf8'), reg);
  vm.runInNewContext(fs.readFileSync(path.join(root, 'assets/i18n/en.js'), 'utf8'), reg);
  const t = (k, p) => {
    let s = (tables[lang] || {})[k];
    if (s === undefined) s = (tables.fa || {})[k];
    if (s === undefined) return '';
    return p ? s.replace(/\{(\w+)\}/g, (x, n) => (n in p ? String(p[n]) : x)) : s;
  };
  const w = { navigator: { onLine: true } };
  w.window = w;
  if (!noEngine) w.PoshtibanI18n = { t, shown: () => lang };
  vm.runInNewContext(m[1] + '\n;Object.assign(window, { T, curLang, fmtNum, fmtToman, fmtHours, apiErrorMessageKey, apiResult, API_CODE_KEYS });', w);
  return w;
}

test('apiErrorMessageKey table: one case per 5.8 row', () => {
  const h = appHelpers();
  const cases = [
    [{ timedOut: true, aborted: true }, 'api.error.timeout'], [{ status: 408 }, 'api.error.timeout'], [{ status: 504 }, 'api.error.timeout'],
    [{ aborted: true }, null],
    [{ networkError: true, offlineHint: true }, 'api.error.offline'], [{ networkError: true, offlineHint: false }, 'api.error.connection'],
    [{ status: 400 }, 'api.error.invalid'], [{ status: 422 }, 'api.error.invalid'], [{ status: 401 }, 'api.error.auth'],
    [{ status: 403 }, 'api.error.forbidden'], [{ status: 404 }, 'api.error.notfound'], [{ status: 409 }, 'api.error.conflict'],
    [{ status: 413 }, 'api.error.toolarge'], [{ status: 429 }, 'api.error.busy'],
    [{ status: 500 }, 'api.error.unavailable'], [{ status: 503 }, 'api.error.unavailable'], [{ status: 599 }, 'api.error.unavailable'],
    [{ status: 418 }, 'api.error.generic'], [{ status: 302 }, 'api.error.generic'], [{ status: 100 }, 'api.error.generic'],
    [{ status: 200, malformed: true }, 'api.error.generic'], [{}, 'api.error.generic'],
  ];
  for (const [r, want] of cases) assert.equal(h.apiErrorMessageKey(r), want, JSON.stringify(r));
  // the thrown apiCall error and the response map onto the table's input
  assert.equal(h.apiErrorMessageKey(h.apiResult(null, Object.assign(new Error('x'), { aborted: true }))), null);
  assert.equal(h.apiErrorMessageKey(h.apiResult(null, Object.assign(new Error('x'), { networkError: true, offlineHint: true }))), 'api.error.offline');
  assert.equal(h.apiErrorMessageKey(h.apiResult({ status: 400, data: { message: '<b>RAW</b>' } })), 'api.error.invalid');
  assert.equal(h.apiErrorMessageKey(h.apiResult({ status: 500, data: null })), 'api.error.unavailable');
  // every key the table can return exists in both languages
  for (const lang of ['fa', 'en']) {
    const g = appHelpers(lang);
    for (const k of new Set(cases.map((c) => c[1]).filter(Boolean))) assert.ok(g.T(k), `${lang} ${k}`);
  }
  assert.equal(appHelpers('en').T('api.error.unavailable'), "The service isn't available right now. Try again or call.");
  assert.equal(appHelpers('en').T('api.error.generic'), 'Something went wrong. Try again or call 021-88972211.');
  assert.ok(appHelpers('fa').T('api.error.generic').includes('۰۲۱-۸۸۹۷۲۲۱۱'));
});

test('unknown code -> status key; whitelisted codes only', () => {
  const h = appHelpers();
  assert.equal(h.apiErrorMessageKey({ status: 429, code: 'SOMETHING_NEW' }), 'api.error.busy');
  assert.equal(h.apiErrorMessageKey({ status: 400, code: 'toString' }), 'api.error.invalid');
  assert.equal(h.apiErrorMessageKey({ status: 401, code: 'PHONE_CODE_REQUIRED' }), h.API_CODE_KEYS.PHONE_CODE_REQUIRED);
  assert.equal(h.apiErrorMessageKey({ status: 404, code: 'NOT_FOUND' }), 'api.error.notfound');
  assert.equal(h.apiErrorMessageKey({ status: 403, code: 'PHONE_NEEDED' }), 'api.error.phoneNeeded');   // staff who have not confirmed a number yet
  assert.equal(h.apiErrorMessageKey({ status: 403, code: 'CUSTOMERS_ONLY' }), 'api.error.customersOnly');   // its fa text equals «invalid» (audit:W1A-01)
  assert.equal(h.apiErrorMessageKey({ status: 403 }), 'api.error.forbidden');
});

test('fmtNum / fmtToman / fmtHours in fa and en', () => {
  const fa = appHelpers('fa'), en = appHelpers('en');
  assert.equal(fa.fmtNum(1200000), '۱٬۲۰۰٬۰۰۰');
  assert.equal(en.fmtNum(1200000), '1,200,000');
  assert.equal(fa.fmtNum(5, 'en'), '5');
  assert.equal(en.fmtToman(1200000), '1,200,000 Toman');
  assert.equal(fa.fmtToman(840000), '۸۴۰٬۰۰۰ تومان');      // the current Persian format (FP-CALC baseline)
  assert.equal(en.fmtHours(), 'Sat–Wed, 10:00–17:00');
  assert.equal(fa.fmtHours(), 'شنبه تا چهارشنبه، ۱۰:۰۰ تا ۱۷:۰۰');
  assert.equal(en.curLang(), 'en');
});

test('T() is guarded: no engine, or an engine that throws, gives an empty string', () => {
  const none = appHelpers('fa', { noEngine: true });
  assert.equal(none.T('api.error.generic'), '');
  assert.equal(none.curLang(), 'fa');
  assert.equal(none.fmtToman(5), '');
  const h = appHelpers('fa');
  h.PoshtibanI18n = { t() { throw new Error('boom'); }, shown() { throw new Error('boom'); } };
  assert.equal(h.T('x'), '');
  assert.equal(h.curLang(), 'fa');
});

// LEGAL-01 (site-public-1): the responsible company is in the footer (both languages) and in the JSON-LD.
test('LEGAL-01: footer names the responsible company in fa and en, JSON-LD carries its legalName', () => {
  const COMPANY = 'شرکت فنی مهندسی پویندگان فرانگر';
  const html = fs.readFileSync(path.join(root, 'پشتیبان_رایانه.html'), 'utf8');
  const foot = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'));
  assert.ok(foot.includes('data-i18n="footer.operator.lead"') && foot.includes('<span data-i18n="footer.operator.name">' + COMPANY + '</span>'), 'lead-in key plus the company name');
  const en = fs.readFileSync(path.join(root, 'assets/i18n/en.js'), 'utf8');
  assert.match(en, /"footer\.operator\.lead":\s*"Operated by"/, 'English lead-in');
  assert.match(en, /"footer\.operator\.name":\s*"Pioneer of Future Network Engineering Co\."/, 'English name given by the owner (F10, 2026-12-04)');
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json" id="ldLocalBusiness">([\s\S]*?)<\/script>/)[1]);
  assert.equal(ld.legalName, COMPANY);
});

// the built site's two pages: / in Persian, /en/ with its English already in the HTML (tools/ops/english_page.py)
const TWO = '{"i18n": {"en": "/assets/js/en.0123456789.js", "page": "/en/"}}';
const chose = (lang, prefs = true) => ({ poshtiban_consent: JSON.stringify({ v: 'x', region: 'other', prefs, at: 'x' }), poshtiban_lang: lang });

test('two pages: who is sent to the other address, and who never is', () => {
  for (const [name, o, want] of [
    ['/ plain', {}, null], ['/ old English link', { search: '?a=1&lang=en', hash: '#faq' }, '/en/?a=1#faq'],
    ['/ English kept', { storage: chose('en'), hash: '#faq' }, '/en/#faq'], ['/ English kept without consent', { storage: chose('en', false) }, null],
    ['/ Persian link wins over English kept', { search: '?lang=fa', storage: chose('en') }, null], ['/ invalid', { search: '?lang=de' }, null],
    ['/en/ plain', { page: 'en' }, null], ['/en/ Persian kept: no circle', { page: 'en', storage: chose('fa') }, null],
    ['/en/ Persian link', { page: 'en', search: '?lang=fa', hash: '#faq', storage: chose('en') }, '/?lang=fa#faq'], ['/en/ English link', { page: 'en', search: '?lang=en' }, null],
  ]) {
    const p = loadI18n({ config: TWO, ...o });
    assert.deepEqual(p.location.gone, want === null ? [] : [want], name);
    assert.equal(p.document.documentElement.classList.contains('i18n-pending'), want !== null, `${name}: hidden only while it leaves`);
    assert.equal(p.head.children?.length ?? 0, 0, `${name}: no dictionary is loaded in place`);
    assert.equal(p.document.documentElement.getAttribute('lang'), o.page ?? 'fa', name);
  }
  assert.equal(loadI18n({ search: '?lang=en', config: '{"i18n": {"en": "/en.js"}}' }).location.gone.length, 0, 'without a second page (source page, offline file) the language changes in place');
});

test('two pages: the button goes to the other address, asks first when the page says so, and never into a circle', () => {
  const p = loadI18n({ config: TWO, search: '?a=1', hash: '#faq' });
  p.window.consentStore = (k, v) => p.localStorage.setItem(k, v);
  let go = null;
  p.window.confirmLangLeave = (f) => { go = f; return true; };
  p.buttons.langToggleBtn.click();
  assert.deepEqual([p.location.gone, p.localStorage.m.has('poshtiban_lang')], [[], false], 'asked: nothing has happened yet');
  go();
  assert.deepEqual([p.location.gone, p.localStorage.m.get('poshtiban_lang'), p.I().shown()], [['/en/?a=1#faq'], 'en', 'fa']);
  const back = (storageFail) => {
    const q = loadI18n({ config: TWO, page: 'en', storage: chose('en'), storageFail });
    q.window.consentStore = (k, v) => q.localStorage.setItem(k, v);
    q.buttons.mobileLangBtn.click();
    return q.location.gone;
  };
  assert.deepEqual(back(), ['/']);
  assert.deepEqual(back({ throwSet: true }), ['/?lang=fa'], 'English stays kept: the address says Persian');
});

test('/en/: English from the start; en.js missing is asked for again and the page never turns Persian', async () => {
  const p = loadI18n({ config: TWO, page: 'en', readyState: 'loading', build: (m) => [m('h1', { 'data-i18n': 'hero.title' }, 'Title')] });
  p.run(FA);
  p.en({ 'hero.title': 'Title', 'toast.x': 'Hello' });
  p.ready(); await flush();
  assert.deepEqual([p.I().shown(), p.I().t('toast.x'), p.els[0].textContent, p.head.children?.length ?? 0], ['en', 'Hello', 'Title', 0]);
  const q = loadI18n({ config: TWO, page: 'en', readyState: 'loading', build: (m) => [m('h1', { 'data-i18n': 'hero.title' }, 'Title')] });
  q.run(FA); q.ready(); await flush();
  assert.equal(q.head.children.length, 1, 'asked again');
  q.head.children[0].onerror(); await flush();
  assert.deepEqual([q.I().shown(), q.document.documentElement.getAttribute('dir'), q.els[0].textContent, q.body.children.length], ['en', 'ltr', 'Title', 1], 'English stays, with the notice');
  assert.ok(q.I().t('toast.placeholder'), 'messages fall back to Persian words rather than none');
  const s = boot({ config: TWO, page: 'en' });
  s.run(FA); s.window.PoshtibanI18n.register('en', { 'toast.placeholder': 'Site message' });
  assert.deepEqual([s.I()._stub, s.I().shown(), s.I().t('toast.placeholder')], [true, 'en', 'Site message'], 'i18n.js lost: the stub answers in English');
});
