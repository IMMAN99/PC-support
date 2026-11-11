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
}

/**
 * A fresh page: `stub` is put at window.PoshtibanI18n before i18n.js runs; `build(make)` adds keyed elements; `fail` names the
 * stage-3 injections (replaceState, popstate, bind, enable). Returns the fakes plus run() to execute i18n.js (or fa.js) again.
 */
export function loadI18n({ search = '', hash = '', stub, build, fail = {}, run = true } = {}) {
  const spy = [], logs = [], events = [];
  const make = (tag, attrs, text, parent) => new El(tag, attrs, text, parent, spy);
  const els = build ? build(make) : [];
  const og = make('meta', { property: 'og:locale', content: 'fa_IR' });
  const desc = make('meta', { name: 'description', content: 'توضیح صفحه' });
  const buttons = { langToggleBtn: make('button', { id: 'langToggleBtn', disabled: '' }), mobileLangBtn: make('button', { id: 'mobileLangBtn', disabled: '' }) };
  if (fail.bind) for (const b of Object.values(buttons)) b.addEventListener = () => { throw new Error('test: bind'); };
  if (fail.enable) for (const b of Object.values(buttons)) b.removeAttribute = () => { throw new Error('test: enable'); };
  const documentElement = make('html', { lang: 'fa', dir: 'rtl' });
  const document = {
    documentElement, readyState: 'complete', currentScript: null, title: 'عنوان صفحه',
    querySelectorAll: (sel) => (sel.includes('data-i18n') ? els.filter((e) => e.hasAttribute('data-i18n') || e.hasAttribute('data-i18n-attr')) : []),
    querySelector: (sel) => ({ 'meta[property="og:locale"]': og, 'meta[name="description"]': desc })[sel] || null,
    getElementById: (id) => buttons[id] || null,
    addEventListener() {},
  };
  const location = {};
  const setHref = (u) => { const x = new URL(u, location.href || 'http://localhost/'); Object.assign(location, { href: x.href, origin: x.origin, search: x.search, hash: x.hash, pathname: x.pathname }); };
  setHref('http://localhost/' + search + hash);
  const history = { state: null, urls: [], replaceState(s, t, u) { if (fail.replaceState) throw new Error('test: replaceState'); this.urls.push(u); setHref(u); } };
  const listeners = {};
  const window = {
    location, document, history, listeners, events, scrollBy() {},
    addEventListener(type, fn) { if (fail.popstate && type === 'popstate') throw new Error('test: popstate'); (listeners[type] ||= []).push(fn); },
    dispatchEvent(e) { events.push(e); return true; },
  };
  if (stub !== undefined) window.PoshtibanI18n = stub;
  window.window = window;
  const con = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) con[k] = (...a) => logs.push([k, a.map(String).join(' ')]);
  class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } }
  const context = vm.createContext({ window, document, location, history, console: con, URL, URLSearchParams, CustomEvent, setTimeout, clearTimeout });
  const exec = (file = I18N) => vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });   // throws ENOENT before task 15
  if (run) exec();
  const of = (kind) => logs.filter(([k]) => k === kind).map(([, m]) => m);
  return { window, document, location, history, els, og, desc, buttons, spy, logs, of, run: exec, I: () => window.PoshtibanI18n };
}

const noise = (of) => ({ warn: of('warn'), error: of('error') });

test('i18n.js loads', () => {
  const { window } = loadI18n();
  assert.ok(window.PoshtibanI18n, 'window.PoshtibanI18n is defined after i18n.js runs');
});

test('t falls back to fa then empty, never key', () => {
  const p = loadI18n();
  const I = p.I();
  I.register('fa', { a: 'الف', only_fa: 'سلام {name}', n: '{n} مورد' });
  I.register('en', { a: 'A' });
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
  assert.equal(I.t('a'), 'A');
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
  I.register('en', EN);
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
  p.I().register('en', { ...EN, 'hero.title': '<img src=x onerror=alert(1)>' });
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
  const stub = { _stub: true, _q: [{ lang: 'fa', table: bad }, { lang: 'en', table: { a: 'A' } }, { lang: 'fa', table: { b: 'ب' } }] };
  const p = loadI18n({ stub });
  const I = p.I();
  assert.equal(I._engine, true);
  assert.deepEqual(p.of('warn'), ['i18n: invalid table'], 'the bad table is skipped with one warning');
  assert.equal(I.t('b'), 'ب', 'the other tables are kept');
  I.apply('en');
  assert.equal(I.t('a'), 'A');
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
    assert.ok(b.hasAttribute('disabled'), 'no English table yet: the button stays disabled');
  }
  I.register('en', EN);
  for (const b of Object.values(p.buttons)) assert.ok(!b.hasAttribute('disabled'), 'enabled once English exists');
  p.buttons.langToggleBtn.click();
  assert.equal(I.shown(), 'en');
  assert.equal(p.location.search, '?lang=en');
  p.buttons.mobileLangBtn.click();
  assert.equal(I.shown(), 'fa');
  assert.equal(p.location.search, '', 'Persian: no lang');
});

test('U-08 switch to Persian keeps other parameters and the hash', () => {
  const p = loadI18n({ search: '?q=1&lang=en', hash: '#faq' });
  p.I().register('en', { a: 'A' });
  p.I().apply('en');
  p.buttons.langToggleBtn.click();
  assert.equal(p.I().shown(), 'fa');
  assert.equal(p.location.search + p.location.hash, '?q=1#faq');
});

test('popstate re-applies the language of the new URL', () => {
  const p = loadI18n();
  p.I().register('en', { a: 'A' });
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
  const en = { _stub: true, _q: [{ lang: 'en', table: { a: 'A' } }] };
  const cases = [
    ['I-14', { replaceState: true }, ['i18n: normalise failed'], true],
    ['I-18', { popstate: true }, ['i18n: popstate failed'], true],
    ['I-19', { bind: true }, ['i18n: bind failed'], false],
    ['I-20', { enable: true }, ['i18n: enable failed'], false],
    ['I-21', { replaceState: true, popstate: true }, ['i18n: normalise failed', 'i18n: popstate failed'], true],
  ];
  for (const [id, fail, errors, enabled] of cases) {
    await t.test(id, () => {
      const p = loadI18n({ search: '?lang=de', stub: en, fail });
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
  I.register('en', { 'meta.title': 'Poshtiban PC', 'meta.description': 'Computer help' });
  I.apply('en');
  assert.equal(p.document.title, 'Poshtiban PC');
  assert.equal(p.desc.getAttribute('content'), 'Computer help');
  I.apply('fa');
  assert.equal(p.document.title, 'عنوان صفحه', 'the Persian original comes back');
  assert.equal(p.desc.getAttribute('content'), 'توضیح صفحه');
  I.register('en', { 'meta.title': 'Only title' });
  I.apply('en');
  assert.equal(p.document.title, 'Only title');
  assert.equal(p.desc.getAttribute('content'), 'توضیح صفحه', 'a missing en key falls back to Persian');
  assert.deepEqual(noise(p.of), { warn: [], error: [] });
});

test('data-i18n-attr writes only allowed attributes', () => {
  const p = loadI18n({ build: (make) => [make('a', { 'data-i18n-attr': 'href:k.href; onclick:k.on; title:k.title', href: '#x', onclick: '', title: 'عنوان' })] });
  const I = p.I();
  I.register('en', { 'k.href': 'javascript:alert(1)', 'k.on': 'alert(1)', 'k.title': 'Title' });
  I.apply('en');
  const [a] = p.els;
  assert.equal(a.getAttribute('href'), '#x');
  assert.equal(a.getAttribute('onclick'), '');
  assert.equal(a.getAttribute('title'), 'Title');
  I.apply('fa');
  I.apply('en');
  assert.deepEqual(p.of('warn'), ['i18n: attribute not allowed href', 'i18n: attribute not allowed onclick'], 'one warning per attribute name');
});

test("register('en') records document.currentScript", () => {
  const p = loadI18n();
  const I = p.I();
  const script = { src: 'assets/i18n/en.js' };
  p.document.currentScript = script;
  I.register('en', { a: 'A' });
  assert.equal(I._enScript(), script);
  p.document.currentScript = null;
  I.register('fa', { a: 'ا' });
  assert.equal(I._enScript(), script, "only 'en' registrations are recorded");
  const q = loadI18n({ stub: { _stub: true, _q: [{ lang: 'en', table: { a: 'A' }, script }] } });
  assert.equal(q.I()._enScript(), script, 'adopted from the stub queue entry');
});

test('a throwing _engine getter ends as init failed, not a page error', () => {
  const stub = { _stub: true, _q: [], get _engine() { throw new Error('test: _engine'); } };
  const p = loadI18n({ stub });
  assert.equal(p.I(), stub);
  assert.deepEqual(p.of('error'), ['i18n: init failed']);
});
