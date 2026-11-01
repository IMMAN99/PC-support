// Search normalisation (spec Part S §3, §6). Must give the same result as the SQL function search_key
// (migration 20261102090000_part_s_search) and the portal copy; tools/fixtures/search-normalisation.json pins all three.
// Never use toLowerCase() on whole strings, .trim(), \s or locale classes: their results differ by engine and locale.
import { BadRequestException } from "@nestjs/common";

/** The 25 whitespace characters of §3, as a regex class source (escapes: a literal U+2028 breaks a JS regex literal). */
export const SEARCH_WHITESPACE = "[\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000]";

const WS_RUN = new RegExp(SEARCH_WHITESPACE + "+", "g");
const WS_EDGES = new RegExp(`^${SEARCH_WHITESPACE}+|${SEARCH_WHITESPACE}+$`, "g");
const LETTERS: Record<string, string> = { "ي": "ی", "ك": "ک", "ة": "ه" }; // ي→ی ك→ک ة→ه

export const codePointLength = (s: string) => [...s].length;

export const trimSearchWhitespace = (s: string) => s.replace(WS_EDGES, "");

export function searchKey(s: string): string {
  return s
    .replace(/[​‌﻿]/g, "")
    .replace(/[يكة]/g, (c) => LETTERS[c])
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[ً-ٟـ]/g, "")
    .replace(/[A-Z]/g, (c) => c.toLowerCase())
    .replace(WS_RUN, " ")
    .replace(/^ | $/g, "");
}

/** §6 steps 1, 4 and 5 without the limits: [] when nothing is left (never [""]). */
export function searchWords(raw: string): string[] {
  const key = searchKey(trimSearchWhitespace(raw));
  return key ? key.split(" ") : [];
}

/** §6 pipeline with its limits; returns the words or throws 400 with the error code. */
export function validateQuery(raw: string): string[] {
  if (codePointLength(trimSearchWhitespace(raw)) > 100) throw new BadRequestException("QUERY_TOO_LONG");
  const words = searchWords(raw);
  if (!words.length) throw new BadRequestException("EMPTY_QUERY");
  if (words.length > 5) throw new BadRequestException("TOO_MANY_WORDS");
  const key = words.join(" ");
  if (codePointLength(key) < 2 || (/^[0-9]+$/.test(key) && key.length < 4)) throw new BadRequestException("TOO_SHORT");
  return words;
}
