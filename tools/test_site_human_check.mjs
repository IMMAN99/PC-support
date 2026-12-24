// Unit tests for assets/js/site/human-check.js:  node --test tools/test_site_human_check.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'assets/js/site/human-check.js'), 'utf8');
const sha = s => createHash('sha256').update(s).digest('hex');

function puzzle(n, maxNumber = 50) {
  const salt = 'expires=9999999999&abc';
  return { algorithm: 'SHA-256', challenge: sha(salt + n), salt, maxNumber, signature: 'sig' + n };
}
function load(fetchImpl, extra = {}) {
  const win = { crypto: globalThis.crypto, fetch: fetchImpl, btoa, navigator: { onLine: true }, ...extra };
  vm.runInNewContext(src, { window: win, AbortController, clearTimeout, clearTimeout, TextEncoder, JSON, Promise, Uint8Array, Error, Number, String, setTimeout, btoa, fetch: fetchImpl, crypto: globalThis.crypto });
  return win;
}
const decode = h => JSON.parse(Buffer.from(h, 'base64').toString('utf8'));

test('solver finds the number and returns the base64 header', async () => {
  const p = puzzle(37);
  const w = load(async () => ({ ok: true, json: async () => p }));
  const h = decode(await w.solveHumanCheck(''));
  assert.equal(h.number, 37);
  assert.equal(h.challenge, p.challenge);
  assert.equal(h.signature, p.signature);
});

test('puzzle with number 0 and with maxNumber solve', async () => {
  for (const n of [0, 50]) {
    const w = load(async () => ({ ok: true, json: async () => puzzle(n) }));
    assert.equal(decode(await w.solveHumanCheck('')).number, n);
  }
});

test('unsolvable puzzle and failed fetch reject', async () => {
  const bad = { ...puzzle(5), challenge: 'f'.repeat(64) };
  await assert.rejects(load(async () => ({ ok: true, json: async () => bad })).solveHumanCheck(''));
  await assert.rejects(load(async () => ({ ok: false, status: 500, json: async () => ({}) })).solveHumanCheck(''));
});

test('fetches the base address plus /api/human-check', async () => {
  let url;
  const w = load(async u => { url = u; return { ok: true, json: async () => puzzle(1) }; });
  await w.solveHumanCheck('https://x.test');
  assert.equal(url, 'https://x.test/api/human-check');
});

test('worker file solves too', async () => {
  const wsrc = fs.readFileSync(path.join(root, 'assets/js/site/human-check-worker.js'), 'utf8');
  let out;
  const self = { postMessage: m => { out = m; }, crypto: globalThis.crypto };
  vm.runInNewContext(wsrc, { self, TextEncoder, Uint8Array, Promise });
  const p = puzzle(12);
  await self.onmessage({ data: p });
  assert.equal(out.number, 12);
});

test('humanCheckedCall retries once on HUMAN_CHECK_FAILED with a fresh puzzle, no more', async () => {
  let puzzles = 0;
  const w = load(async () => ({ ok: true, json: async () => puzzle(++puzzles) }));
  const sent = [];
  const r = await w.humanCheckedCall('', async h => { sent.push(decode(h).number); return sent.length < 3 ? { status: 400, data: { message: 'HUMAN_CHECK_FAILED' } } : { status: 200, data: {} }; });
  assert.deepEqual(sent, [1, 2]);
  assert.equal(r.status, 400);
  sent.length = 0;
  const ok = await w.humanCheckedCall('', async h => { sent.push(1); return { status: 201, data: {} }; });
  assert.equal(sent.length, 1);
  assert.equal(ok.status, 201);
});

const ok = n => async () => ({ ok: true, json: async () => puzzle(n) });
const FAILED = { status: 400, data: { message: 'HUMAN_CHECK_FAILED' } };

test('send errors (timeout, abort, network) pass through with their flags', async () => {
  for (const flags of [{ timedOut: true }, { aborted: true }, { networkError: true }]) {
    const w = load(ok(1));
    const err = Object.assign(new Error('X'), flags);
    await assert.rejects(w.humanCheckedCall('', async () => { throw err; }), e => e === err);
  }
});

test('puzzle fetch connection failure keeps the network (and offline) classification', async () => {
  const w = load(async () => { throw new TypeError('fetch failed'); }, { navigator: { onLine: false } });
  await assert.rejects(w.humanCheckedCall('', async () => assert.fail('not sent')), e => e.networkError === true && e.offlineHint === true);
});

test('puzzle 500 and unsolvable puzzle answer HUMAN_CHECK_FAILED without sending', async () => {
  let sent = 0;
  const send = async () => { sent++; return { status: 200, data: {} }; };
  assert.deepEqual(JSON.parse(JSON.stringify(await load(async () => ({ ok: false, status: 500, json: async () => ({}) })).humanCheckedCall('', send))), FAILED);
  assert.deepEqual(JSON.parse(JSON.stringify(await load(async () => ({ ok: true, json: async () => ({ ...puzzle(5), challenge: 'f'.repeat(64) }) })).humanCheckedCall('', send))), FAILED);
  assert.equal(sent, 0);
});

test('a puzzle the proxy answers with 502, 503 or 504 (API down) keeps that status and sends nothing', async () => {
  for (const status of [502, 503, 504]) {
    const w = load(async () => ({ ok: false, status, json: async () => ({}) }));
    const r = await w.humanCheckedCall('', async () => assert.fail('not sent'));
    assert.equal(r.status, status);
    assert.equal(r.data, null);
  }
});

test('a worker that errors falls back to solving in the page', async () => {
  class BadWorker { constructor() { setTimeout(() => this.onerror && this.onerror(), 0); } postMessage() {} terminate() {} }
  const w = load(ok(9), { Worker: BadWorker, POSHTIBAN_CONFIG: { humanCheckWorker: '/w.js' } });
  assert.equal(decode(await w.solveHumanCheck('')).number, 9);
});
