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
    T: (k, v = {}) => { assert.ok(k in text, `no text for ${k}`); return text[k].replace(/\{(\w+)\}/g, (_, x) => v[x]); },
    mdEscape: t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), renderVisitFee() {}, PORTAL_BASE: null, window: {},
    apiCall: async p => { asked.push(p); const a = answers.shift(); if (typeof a === 'function') a(); return a ?? { status: 404, data: null }; },
    document: { getElementById: el, activeElement: null, querySelectorAll: q => (q.includes('creditToman') ? [rate] : []) },
  };
  vm.createContext(ctx);
  vm.runInContext(code + '\n;globalThis.page = { renderPricing, loadServices, setVisitPrice, PRICING, updateCreditCalc };', ctx);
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
