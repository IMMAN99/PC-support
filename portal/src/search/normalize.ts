// Portal copy of backend/src/search/normalize.ts (spec Part S §3, §6). Must give the same result as the backend and the SQL
// function search_key; tools/fixtures/search-normalisation.json pins all three (portal test: search-core.test.tsx).
// Never use toLowerCase() on whole strings, .trim(), \s or locale classes: their results differ by engine and locale.

/** The 25 whitespace characters of §3, as a regex class source (escapes: a literal U+2028 breaks a JS regex literal). */
export const SEARCH_WHITESPACE = "[\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000]";

const WS_RUN = new RegExp(SEARCH_WHITESPACE + "+", "g");
// One character at a time: a regex like ^WS+|WS+$ backtracks quadratically on long inner whitespace runs.
const IS_WS = new RegExp(`^${SEARCH_WHITESPACE}$`);
const LETTERS: Record<string, string> = { "\u064A": "\u06CC", "\u0643": "\u06A9", "\u0629": "\u0647",
  "\u0622": "\u0627", "\u0623": "\u0627", "\u0625": "\u0627" }; // ي→ی ك→ک ة→ه, آ أ إ→ا («ابی» finds «آبی»)

export const codePointLength = (s: string) => [...s].length;

/** Linear-time trim of the 25 characters (all in the BMP, so one UTF-16 unit each). */
export function trimSearchWhitespace(s: string): string {
  let a = 0, b = s.length;
  while (a < b && IS_WS.test(s[a])) a++;
  while (b > a && IS_WS.test(s[b - 1])) b--;
  return s.slice(a, b);
}

export function searchKey(s: string): string {
  return s
    .replace(/[\u200B\u200C\uFEFF]/g, "")
    .replace(/[\u064A\u0643\u0629\u0622\u0623\u0625]/g, (c) => LETTERS[c])
    .replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u064B-\u065F\u0640]/g, "")
    .replace(/[A-Z]/g, (c) => c.toLowerCase())
    .replace(WS_RUN, " ")
    .replace(/^ | $/g, "");
}

/** §6 steps 1, 4 and 5 without the limits: [] when nothing is left (never [""]). */
export function searchWords(raw: string): string[] {
  const key = searchKey(trimSearchWhitespace(raw));
  return key ? key.split(" ") : [];
}

export type QueryError = "QUERY_TOO_LONG" | "TOO_MANY_WORDS" | "TOO_SHORT" | "EMPTY";

/** §6 pipeline with its limits, as the backend's validateQuery, without throwing. EMPTY = zero words (send nothing). */
export function checkQuery(raw: string): { words: string[] } | { error: QueryError } {
  if (codePointLength(trimSearchWhitespace(raw)) > 100) return { error: "QUERY_TOO_LONG" };
  const words = searchWords(raw);
  if (!words.length) return { error: "EMPTY" };
  if (words.length > 5) return { error: "TOO_MANY_WORDS" };
  const key = words.join(" ");
  if (codePointLength(key) < 2 || (/^[0-9]+$/.test(key) && key.length < 4)) return { error: "TOO_SHORT" };
  return { words };
}
