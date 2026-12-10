// Highlighting on the original text (spec Part S §12a). Offsets are UTF-16 code units, ready for slice().
import { SEARCH_WHITESPACE, searchKey } from "./normalize";

const IS_WS = new RegExp(`^${SEARCH_WHITESPACE}$`);
const MARK = /[\u064B-\u065F\u0640]/; // diacritics and tatweel: always belong to the letter before them
const REMOVED = /[\u064B-\u065F\u0640\u200B\u200C\uFEFF]/; // what searchKey drops without a trace
const WORD = /^[\p{L}\p{N}\p{M}]/u;
const isHigh = (u: number) => u >= 0xd800 && u <= 0xdbff;
const isLow = (u: number) => u >= 0xdc00 && u <= 0xdfff;

/** Ranges of `original` matching any of the raw query `words` (normalised here), merged and sorted. */
export function highlightRanges(original: string, words: string[]): [number, number][] {
  // 1. Normalised string plus map: normalised UTF-16 index → original UTF-16 offset.
  let norm = "";
  const map: number[] = [];
  let inWs = false;
  for (let i = 0; i < original.length; ) {
    const ch = String.fromCodePoint(original.codePointAt(i)!);
    if (IS_WS.test(ch)) {
      if (!inWs) { norm += " "; map.push(i); inWs = true; } // a run → one space at its first character
    } else {
      // One code point normalises to itself, one mapped unit, or nothing (removed): never more.
      const n = searchKey(ch);
      for (let k = 0; k < n.length; k++) map.push(i + k);
      norm += n;
      if (n) inWs = false;
    }
    i += ch.length;
  }
  // 2–3. Every occurrence of every word, mapped back and extended.
  const ranges: [number, number][] = [];
  for (const w of words) {
    const nw = searchKey(w);
    if (!nw) continue;
    for (let at = norm.indexOf(nw); at !== -1; at = norm.indexOf(nw, at + 1)) {
      let start = map[at];
      let end = map[at + nw.length - 1] + 1;
      if (start > 0 && isLow(original.charCodeAt(start))) start--;
      if (end < original.length && isHigh(original.charCodeAt(end - 1))) end++;
      while (end < original.length && MARK.test(original[end])) end++;
      let k = end;
      while (k < original.length && REMOVED.test(original[k])) k++;
      if (k > end && k < original.length && WORD.test(String.fromCodePoint(original.codePointAt(k)!))) end = k;
      ranges.push([start, end]);
    }
  }
  // 4. Merge overlapping or touching ranges.
  ranges.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const r of ranges) {
    const last = out.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}
