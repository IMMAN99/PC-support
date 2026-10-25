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
      .replace(/\s+/g, ' ').trim();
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

  global.PoshtibanGuide = Object.freeze({ normalize, detectLanguage });
})(window);
