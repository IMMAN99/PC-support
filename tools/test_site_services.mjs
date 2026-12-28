// The website's price table (claude/Poshtiban_PC_Services_In_Person_Design.md part 3): prices from the server, never an old Toman amount.
//   node --test tools/test_site_services.mjs      The code is taken out of app.js and run with a small fake page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const app = read('assets/js/site/app.js'), FIXTURE = JSON.parse(read('tools/fixtures/services.json'));
const code = app.slice(app.indexOf('    const PRICING = {'), app.indexOf('    // Remote-support panels:'));

/** One page. `answers` are what /api/services gives, in turn (a function throws). */
function page({ api = '', lang = 'fa', answers = [] } = {}) {
  const text = Object.fromEntries([...read(`assets/i18n/${lang}.js`).matchAll(/^\s*"([\w.-]+)": (".*"),?$/gm)].map(m => [m[1], JSON.parse(m[2])]));
  const els = {};
  const el = id => els[id] ||= { id, textContent: '', innerHTML: '', value: '۱۲۰', dataset: {}, children: { length: 0 }, hidden: true, querySelector: () => null, toggleAttribute(_, on) { this.hidden = on; } };
  const rate = { textContent: '' }, asked = [];
  let shown = lang;
  const ctx = {
    API_BASE: api, K: k => k, curLang: () => shown, fmtNum: n => Number(n).toLocaleString(shown === 'en' ? 'en-US' : 'fa-IR'),
    playHapticSound() {}, bookCountText: () => '', updateBookVisitChoice() {}, bookingSummaryTexts() {}, customerSession: null, poshIcon: () => '', T: (k, v = {}) => { assert.ok(k in text, `no text for ${k}`); return text[k].replace(/\{(\w+)\}/g, (_, x) => v[x]); },
    mdEscape: t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), renderVisitFee() {}, PORTAL_BASE: null, window: {},
    apiCall: async p => { asked.push(p); const a = answers.shift(); if (typeof a === 'function') a(); return a ?? { status: 404, data: null }; },
    document: { getElementById: el, activeElement: null, querySelectorAll: q => (q.includes('creditToman') ? [rate] : []) },
  };
  vm.createContext(ctx);
  vm.runInContext(code + '\n;globalThis.page = { renderPricing, loadServices, setVisitPrice, PRICING, updateCreditCalc, svcStart, svcToggle, svcCount, svcNone, svcBody, svcTotal, svcPicked, svcSuits };', ctx);
  ctx.page.renderPricing();
  const plain = id => els[id].innerHTML.replace(/<caption.*?<\/caption>|<thead.*?<\/thead>/g, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  return { ...ctx.page, els, rate, asked, plain, calc: () => els.creditCalcOut.textContent };
}
const TOMAN = /[۰-۹]{2,3}٬[۰-۹]{3}/;

test('opened as a file: the built-in list with 7,000, and nothing is asked', async () => {
  const p = page({ api: null });
  await p.loadServices();
  assert.equal(p.asked.length, 0);
  assert.equal(p.rate.textContent, '۷٬۰۰۰');
  assert.match(p.plain('priceJobs'), /نصب ویندوز و درایورها\|فقط حضوری\|۹۰\|۶۳۰٬۰۰۰\|/);
});

test('before the answer the same rows stand with no Toman amount; then the server\'s prices', async () => {
  const p = page({ answers: [{ status: 200, data: { ...FIXTURE, creditToman: 8000 } }] });
  const rows = () => p.els.priceJobs.innerHTML.split('<tr>').length;
  const before = rows();
  for (const id of ['priceJobs', 'pricePacks', 'pricePlans']) assert.doesNotMatch(p.plain(id), TOMAN, id);
  assert.deepEqual([p.rate.textContent, p.calc(), p.els.priceNote.hidden], ['…', '…', true]);
  await p.loadServices();
  assert.equal(rows(), before);
  assert.equal(p.rate.textContent, '۸٬۰۰۰');
  assert.match(p.plain('priceJobs'), /نصب ویندوز و درایورها\|فقط حضوری\|۹۰\|۷۲۰٬۰۰۰\|/);
  assert.match(p.plain('pricePacks'), /۴۸۰٬۰۰۰/);
  assert.match(p.plain('pricePlans'), /۲٬۲۸۰٬۰۰۰/);
  assert.equal(p.calc(), '۹۶۰٬۰۰۰ تومان');
});

test('no answer: credits stay, no Toman, and it says so; the next answer mends it', async () => {
  const p = page({ answers: [() => { throw new Error('NETWORK'); }, { status: 200, data: FIXTURE }] });
  await p.loadServices();
  const says = 'قیمت تومانی الان بارگذاری نشد. کمی بعد دوباره سر بزن.';
  assert.match(p.plain('priceJobs'), /نصب ویندوز و درایورها\|فقط حضوری\|۹۰\|—\|/);
  for (const id of ['priceJobs', 'pricePacks', 'pricePlans']) assert.doesNotMatch(p.plain(id), TOMAN, id);
  assert.deepEqual([p.els.priceNote.hidden, p.calc()], [false, says]);
  await p.loadServices();
  assert.deepEqual([p.els.priceNote.hidden, p.rate.textContent], [true, '۷٬۰۰۰']);
  await p.loadServices();
  assert.equal(p.asked.length, 2, 'answered once: not asked again');
});

test('the credit price from the presence answer never prices the built-in services or visit cost', async () => {
  const p = page({ answers: [() => { throw new Error('NETWORK'); }, { status: 200, data: FIXTURE }] });
  p.setVisitPrice({ visitFeeCredits: 40, creditToman: 8000 });   // presence answers first
  const windows = t => new RegExp(`نصب ویندوز و درایورها\\|فقط حضوری\\|۹۰\\|${t}\\|`);
  assert.match(p.plain('priceJobs'), windows('…'));
  assert.match(p.plain('priceJobs'), /آمدن کارشناس به محل تو[^|]*\|۴۰\|۳۲۰٬۰۰۰\|/);
  assert.match(p.plain('pricePacks'), /۴۸۰٬۰۰۰/);
  await p.loadServices();
  assert.match(p.plain('priceJobs'), windows('—'));
  assert.equal(p.els.priceNote.hidden, false);
  await p.loadServices();
  assert.match(p.plain('priceJobs'), windows('۶۳۰٬۰۰۰'));
  assert.equal(p.els.priceNote.hidden, true);
  const q = page({ answers: [{ status: 200, data: FIXTURE }] });   // the list answers, presence does not
  await q.loadServices();
  assert.match(q.plain('priceJobs'), /آمدن کارشناس به محل تو[^|]*\|۵۰\|…\|/);
});

test('a tab left open follows a new credit price and visit cost', async () => {
  const p = page({ answers: [{ status: 200, data: FIXTURE }] });
  await p.loadServices();
  p.setVisitPrice({ visitFeeCredits: 40, creditToman: 9000 });
  assert.equal(p.rate.textContent, '۹٬۰۰۰');
  assert.match(p.plain('priceJobs'), /آمدن کارشناس به محل تو[^|]*\|۴۰\|۳۶۰٬۰۰۰\|/);
  p.setVisitPrice({ visitFeeCredits: 0 });
  assert.doesNotMatch(p.plain('priceJobs'), /آمدن کارشناس/);
  assert.equal(p.rate.textContent, '۹٬۰۰۰', 'an answer without a price changes nothing');
});

test('no fixed price, a hidden service, an unsafe name, English', async () => {
  const s = { id: 'x', group: 'files', name: '<img src=x>', nameEn: null, about: 'توضیح', aboutEn: null, credits: null, place: 'office' };
  const answer = { status: 200, data: { creditToman: 7000, services: [s] } };
  const fa = page({ answers: [answer] });
  await fa.loadServices();
  assert.doesNotMatch(fa.els.priceJobs.innerHTML, /<img/);
  assert.match(fa.els.priceJobs.innerHTML, /<small>توضیح<\/small><small>فقط در دفتر<\/small><\/th><td colspan="2">قیمت بعد از بررسی<\/td>/);
  assert.equal((fa.els.priceJobs.innerHTML.match(/<details/g) || []).length, 1, 'only groups that have a service');
  const en = page({ lang: 'en', answers: [{ status: 200, data: FIXTURE }] });
  await en.loadServices();
  assert.match(en.plain('priceJobs'), /Recover deleted files\|At the office only\|Priced after the check\|/);
  assert.doesNotMatch(en.els.priceJobs.innerHTML, /[آ-ی]/);
});

test('the built-in list is the server\'s own first list', () => {
  const { PRICING } = page({ api: null }), fa = Object.fromEntries([...read('assets/i18n/fa.js').matchAll(/^\s*"([\w.-]+)": (".*"),?$/gm)].map(m => [m[1], JSON.parse(m[2])]));
  assert.deepEqual(JSON.parse(JSON.stringify(PRICING.services)).map(([g, k, c, p]) => [g, fa[k], c, p]), FIXTURE.services.map(x => [x.group, x.name, x.credits, x.place]));
});

const idOf = name => FIXTURE.services.find(x => x.name === name).id;
test('choosing services: the number, the total, ten at most, and only what can be done remotely is sent remotely', async () => {
  const p = page({ answers: [{ status: 200, data: FIXTURE }] }), plain = x => JSON.parse(JSON.stringify(x));
  p.svcStart('ssd');   // chosen before the list is here
  assert.deepEqual(plain(p.svcBody('onsite')), []);
  await p.loadServices();
  assert.deepEqual(plain(p.svcBody('onsite')), [{ id: idOf('ارتقای SSD'), count: 1 }]);
  assert.deepEqual(plain(p.svcBody('remote')), [], 'an in-person service stays chosen but is not sent');
  const office = idOf('نصب و تنظیم آفیس');
  p.svcToggle(office); p.svcCount(office, 1); p.svcCount(office, 1);
  assert.deepEqual(plain(p.svcBody('remote')), [{ id: office, count: 3 }]);
  assert.deepEqual([p.svcTotal('remote'), p.svcTotal('onsite')], [90, 150]);
  assert.match(p.els.remoteServicesSum.innerHTML, /جمع: ۹۰ اعتبار \(۶۳۰٬۰۰۰ تومان\)/);
  for (let i = 0; i < 30; i++) p.svcCount(office, 1);
  assert.equal(p.svcBody('remote')[0].count, 20);
  p.svcNone();
  assert.deepEqual(plain(p.svcBody('onsite')), []);
  for (const s of FIXTURE.services.slice(0, 10)) p.svcToggle(s.id);
  const locked = p.els.bookServicesList.innerHTML.match(/<input type="checkbox"[^>]*>/g).filter(x => x.includes(' disabled')).length;
  assert.equal(locked, FIXTURE.services.length - 10);
  assert.match(p.els.bookServicesSum.innerHTML, /بیشتر از ۱۰ خدمت/);
});

test('without the list only the first option is there, and nothing chosen elsewhere is invented', async () => {
  const p = page({ answers: [() => { throw new Error('NETWORK'); }] });
  p.els.bookOtherServiceInput = { value: '' };
  p.svcStart('ram'); await p.loadServices();
  assert.equal(p.els.bookOtherServiceInput.value, 'ارتقای رم', 'the problem goes along in words');
  p.svcNone();
  assert.equal(p.els.bookServicesList.innerHTML.match(/<input/g).length, 1);
  assert.match(p.els.bookServicesList.innerHTML, /checked[^>]*>\s*<span><b>نمی‌دانم، بررسی کنید/);
  const en = page({ lang: 'en', answers: [{ status: 200, data: FIXTURE }] });
  await en.loadServices();
  assert.doesNotMatch(en.els.remoteServicesList.innerHTML, /[آ-ی]/);
});

test('the names other parts of the page choose by are in the server\'s first list', () => {
  const names = [...app.match(/const SVC_NAMES = \{(.*?)\};/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
  assert.equal(names.length, 5);
  for (const n of names) assert.ok(idOf(n), n);
});
