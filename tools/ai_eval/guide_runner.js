#!/usr/bin/env node
// AI2: runs the built-in guide (assets/js/ai/guide-knowledge.js + local-guide.js) in a sandbox with no network.
// stdin: { "cases": [...] } (guide_cases.json) or { "eval": ["<expression>", ...] } for unit checks.
// stdout: JSON. Cases → [{ id, route, card, candidates, lang, markdown }]; eval → [value | { error }].
'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const forbidden = () => { throw new Error('NETWORK_FORBIDDEN_IN_GUIDE_TEST'); };

function loadGuide() {
  const window = { fetch: forbidden };
  const sandbox = { window, fetch: forbidden, console };
  vm.createContext(sandbox);
  for (const rel of ['assets/js/ai/guide-knowledge.js', 'assets/js/ai/local-guide.js']) {
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) throw new Error(`MODULE_MISSING ${rel}`);
    vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file });
  }
  if (!window.PoshtibanGuide) throw new Error('PoshtibanGuide missing');
  return sandbox;
}

function main() {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  let sandbox;
  try { sandbox = loadGuide(); } catch (e) { process.stdout.write(JSON.stringify({ fatal: String(e.message) })); return; }
  const G = sandbox.window.PoshtibanGuide;
  if (input.eval) {
    const out = input.eval.map(expr => {
      try { return vm.runInContext(`(() => { const G = window.PoshtibanGuide, KB = window.PoshtibanGuideKB; return (${expr}); })()`, sandbox); }
      catch (e) { return { error: String(e.message) }; }
    });
    process.stdout.write(JSON.stringify(out));
    return;
  }
  const out = input.cases.map(c => {
    const kase = G.createCase();
    let reply = null;
    try {
      for (const turn of c.turns) reply = G.respond(kase, turn, { found: c.found });
      return { id: c.id, route: reply.route, card: reply.cardId, candidates: reply.candidates || [], lang: reply.lang, markdown: reply.markdown };
    } catch (e) {
      return { id: c.id, route: 'error', card: null, candidates: [], lang: null, markdown: String(e.stack || e.message) };
    }
  });
  process.stdout.write(JSON.stringify({ results: out, strings: sandbox.window.PoshtibanGuideKB.strings || {} }));
}

main();
