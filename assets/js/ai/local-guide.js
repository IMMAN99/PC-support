/* AI2 built-in guide — logic. Rule-based, runs in the page, no network, no storage, no AI model.
   normalise → detect language → safety first → classify → route → answer from a knowledge card (guide-knowledge.js). */
(function installPoshtibanGuide(global) {
  'use strict';

  const KB = global.PoshtibanGuideKB;
  if (!KB) throw new Error('GUIDE_KNOWLEDGE_MISSING');

  const FINGLISH = new Set(KB.finglish);
  const toLatinDigits = s => s.replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0)).replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660));
  // error codes and paths are kept exactly (case-normalised), never rewritten by the matching normalisation
  const CODE_RX = /0x[0-9a-f]{8}\b|\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|[A-Z]:\\[^\s"'«»]*/gi;

  function extractCodes(text) {
    const out = [];
    for (const m of toLatinDigits(String(text || '')).matchAll(CODE_RX)) {
      const c = m[0];
      const v = /^0x/i.test(c) ? c.toLowerCase() : /^[A-Z]:\\/i.test(c) ? c : c.toUpperCase();
      if (!out.includes(v)) out.push(v);
    }
    return out;
  }

  // For matching only, never for display: Arabic letters → Persian, no diacritics/tatweel, ZWNJ → space, Latin digits.
  function normalize(text) {
    const raw = String(text || '');
    const match = toLatinDigits(raw)
      .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[أإ]/g, 'ا').replace(/ۀ/g, 'ه')
      .replace(/[ً-ٰٟـ]/g, '')
      .replace(/[‌‍]/g, ' ')
      .toLowerCase()
      .replace(/\s+/g, ' ').trim()
      .replace(/(^| )(ن?می) (?=\S)/g, '$1$2');   // «نمی شه», «نمی‌شه» and «نمیشه» are the same word
    return { match, codes: extractCodes(raw) };
  }

  // 'fa' | 'en' | 'finglish'. Codes are ignored; text without letters keeps the conversation's language.
  function detectLanguage(text, previous) {
    const t = toLatinDigits(String(text || '')).replace(CODE_RX, ' ');
    const arabic = (t.match(/[؀-ۿ]/g) || []).length;
    const latin = (t.match(/[A-Za-z]/g) || []).length;
    if (arabic + latin === 0) return previous || 'fa';
    if (arabic / (arabic + latin) >= 0.3) return 'fa';
    const words = t.toLowerCase().split(/[^a-z']+/).filter(Boolean);
    const hits = words.filter(w => FINGLISH.has(w)).length;
    if (hits >= 2 || (words.length && hits / words.length >= 0.25)) return 'finglish';
    return 'en';
  }

  /* ---------- classification ---------- */
  // Tuned only against tools/ai_eval/guide_cases.json: clarify from `min`, answer from `answer` with a `gap` to the runner-up.
  const GUIDE_T = { min: 4, answer: 8, gap: 4 };
  const escapeRx = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // a phrase matches at the left edge of a word, so Persian suffixes still match («فنش», «لپ تاپم»)
  const phraseRx = p => new RegExp('(^|[^\\p{L}\\p{N}])' + escapeRx(normalize(p).match), 'u');
  const compiled = new Map();
  function triggerRx(t) {
    const src = Array.isArray(t) ? t[0] : t;
    if (!compiled.has(src)) compiled.set(src, src.startsWith('/') ? new RegExp(src.slice(1, -1), 'u') : phraseRx(src));
    return compiled.get(src);
  }
  const weightOf = t => Array.isArray(t) ? t[1] : String(t).startsWith('/') ? 8 : 6;
  const allOf = group => group ? [].concat(group.fa || [], group.en || [], group.fin || []) : [];

  function scoreCard(card, norm) {
    let text = norm.match;
    for (const n of allOf(card.not)) text = text.replace(new RegExp(triggerRx(n).source, 'gu'), ' ¦ ');
    // one hit per distinct trigger (the same phrase may be listed for several languages); a phrase that sits inside
    // another matched phrase of the same card doesn't count again («کند» inside «کند شده», 'slow' inside 'very slow')
    const seen = new Map();
    for (const t of allOf(card.triggers)) {
      const src = Array.isArray(t) ? t[0] : t;
      const key = src.startsWith('/') ? src : normalize(src).match;
      if (!seen.has(key) && triggerRx(t).test(text)) seen.set(key, weightOf(t));
    }
    const phrases = [...seen.keys()].filter(k => !k.startsWith('/'));
    const hits = [...seen].filter(([k]) => k.startsWith('/') || !phrases.some(o => o !== k && o.includes(k)))
      .map(([, w]) => w).sort((a, b) => b - a).slice(0, 3);
    let score = hits.reduce((s, w) => s + w, 0);
    if ((card.codes || []).some(src => norm.codes.some(c => new RegExp(src).test(c)))) score += 12;
    return card.kind === 'safety' ? score * 1.5 : score;
  }

  function classify(norm) {
    return KB.cards.map(c => ({ id: c.id, score: scoreCard(c, norm) })).filter(r => r.score > 0).sort((a, b) => b.score - a.score);
  }

  const isOutOfScope = norm => allOf(KB.outOfScope).some(t => triggerRx(t).test(norm.match));
  const cardById = id => KB.cards.find(c => c.id === id) || null;

  function route(ranked, outOfScope = false) {
    const [top, second] = ranked;
    const safety = ranked.find(r => cardById(r.id).kind === 'safety' && r.score >= 6);
    if (safety) return { route: 'answer', cardId: safety.id, candidates: [] };
    if (outOfScope && (!top || top.score < GUIDE_T.answer)) return { route: 'out_of_scope', cardId: null, candidates: [] };
    if (top && top.score >= GUIDE_T.answer && (!second || top.score - second.score >= GUIDE_T.gap)) return { route: 'answer', cardId: top.id, candidates: [] };
    if (top && top.score >= GUIDE_T.min) return { route: 'clarify', cardId: null, candidates: ranked.slice(0, 2).map(r => r.id) };
    return { route: 'unknown', cardId: null, candidates: [] };
  }

  /* ---------- answers ---------- */
  const S = KB.strings;
  const faDigits = n => String(n).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
  const num = (n, lang) => lang === 'fa' ? faDigits(n) : String(n);

  // general meanings of the codes in the message that this card explains
  function codeLines(card, norm, lang) {
    const lines = [];
    for (const table of Object.values(KB.codes)) {
      for (const code of norm.codes) {
        const e = table[code];
        if (e && e.card === card.id) lines.push(`**${code}:** ${e[lang]}`);
      }
    }
    return lines;
  }

  // the simulator's choices for the bottleneck question («{cpu}، {ram} و {storage}»)
  function contextLines(card, context, lang) {
    if (!card.context || !context) return [];
    const c = card.context[lang];
    const line = c.line.replace(/\{(cpu|ram|storage)\}/g, (_, k) => String(context[k] || '—'));
    return [line, ...c.hints.filter(h => new RegExp(h.rx, 'i').test(String(context[h.field] || ''))).map(h => h.text)];
  }

  function renderCard(card, lang, extra = []) {
    const b = card.body[lang];
    const out = [`### ${b.title}`, ...extra, b.summary, ''];
    if (b.causes.length) out.push(`**${S.causes[lang]}**`, ...b.causes.map(c => `- ${c}`), '');
    out.push(`**${S.steps[lang]}**`, ...b.steps.map((s, i) => `${num(i + 1, lang)}. ${s}`), '',
      `**${S.expect[lang]}** ${b.expect}`, `**${S.ifFails[lang]}** ${b.ifFails}`, '', `${S.limit[lang]} ${b.limit}`);
    return out.join('\n');
  }

  function renderClarify(ids, lang) {
    return [S.clarifyIntro[lang], ...ids.map((id, i) => `${num(i + 1, lang)}. ${cardById(id).body[lang].title}`)].join('\n');
  }

  function createCase() {
    return { lang: null };
  }

  const reply = (r, lang, markdown, steps = []) =>
    ({ route: r.route, cardId: r.cardId, candidates: r.candidates, lang, markdown, steps, source: 'guide' });

  // One turn of the conversation. opts.lang: 'auto' (default) | 'fa' | 'en'.
  function respond(kase, text, opts = {}) {
    const raw = String(text == null ? '' : text);
    const detected = detectLanguage(raw, kase.lang);
    const lang = opts.lang === 'fa' || opts.lang === 'en' ? opts.lang : detected === 'en' ? 'en' : 'fa';
    kase.lang = lang;
    const none = { route: 'unknown', cardId: null, candidates: [] };
    if (raw.length > 1000) return reply(none, lang, S.tooLong[lang]);
    const norm = normalize(raw);
    if (!/[\p{L}\p{N}]/u.test(raw) && !norm.codes.length) return reply(none, lang, S.empty[lang]);
    const r = route(classify(norm), isOutOfScope(norm));
    if (r.route === 'answer') {
      const c = cardById(r.cardId);
      const extra = [...contextLines(c, opts.context, lang), ...codeLines(c, norm, lang)];
      return reply(r, lang, renderCard(c, lang, extra), c.body[lang].steps.slice());
    }
    if (r.route === 'clarify') return reply(r, lang, renderClarify(r.candidates, lang));
    if (r.route === 'out_of_scope') return reply(r, lang, S.outOfScope[lang]);
    const greeting = /^(سلام|درود|hi|hello|hey|salam)(?![\p{L}\p{N}])/u.test(norm.match);
    return reply(r, lang, greeting ? S.greeting[lang] : S.unknown[lang]);
  }

  global.PoshtibanGuide = Object.freeze({ normalize, detectLanguage, classify, route, respond, createCase, GUIDE_T });
})(window);
