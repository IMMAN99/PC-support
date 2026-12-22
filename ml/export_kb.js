// Prints the guide's cards and trigger phrases as JSON, so training always uses the site's own knowledge file.
'use strict';
const path = require('node:path');
global.window = global;
require(path.join(__dirname, '..', 'assets/js/ai/guide-knowledge.js'));
const cards = global.PoshtibanGuideKB.cards;
const LANG = { fa: 'fa', en: 'en', fin: 'finglish' };
const triggers = [];
for (const c of cards) for (const [k, list] of Object.entries(c.triggers || {}))
  for (const t of list) {
    const text = Array.isArray(t) ? t[0] : t;
    if (LANG[k] && !text.startsWith('/')) triggers.push({ text, lang: LANG[k], label: c.id });
  }
console.log(JSON.stringify({
  passages: cards.flatMap(c => ['fa', 'en'].map(l => ({ label: c.id, lang: l, text: `${c.body[l].title}. ${c.body[l].summary || ''}` }))),
  triggers,
}));
