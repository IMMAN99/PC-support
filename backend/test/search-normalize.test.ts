import "./env.js";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BadRequestException } from "@nestjs/common";
import { searchKey, searchWords, trimSearchWhitespace, validateQuery } from "../src/search/normalize.js";
import { trigramLocaleProblem } from "../src/search/locale.js";
import { prisma } from "./helpers.js";

type Entry = { name: string; input: string; key: string; words: string[] };
// Compiled to backend/.test-build/test/, so the repository root is three levels up.
const FIXTURE: Entry[] = JSON.parse(readFileSync(new URL("../../../tools/fixtures/search-normalisation.json", import.meta.url), "utf8"));

const code = (raw: string) => {
  try { validateQuery(raw); } catch (e) { assert.ok(e instanceof BadRequestException); return e.message; }
  return "accepted";
};

after(() => prisma.$disconnect());

describe("search normalisation", () => {
  it("fixture has at least 30 entries", () => assert.ok(FIXTURE.length >= 30));

  it("app searchKey matches the fixture", () => {
    for (const f of FIXTURE) {
      assert.equal(searchKey(f.input), f.key, f.name);
      assert.deepEqual(searchWords(f.input), f.words, f.name);
    }
  });

  it("SQL search_key matches the fixture", async () => {
    for (const f of FIXTURE) {
      const [row] = await prisma.$queryRaw<{ k: string }[]>`SELECT search_key(${f.input}) AS k`;
      assert.equal(row.k, f.key, f.name);
    }
  });

  it("validateQuery refuses a NUL character (PostgreSQL cannot store it) as BAD_QUERY", () => {
    const nul = String.fromCharCode(0);
    for (const q of [nul, "sara" + nul, nul + "sara", "sa" + nul + "ra"]) assert.equal(code(q), "BAD_QUERY");
  });

  it("validateQuery limits", () => {
    const N = "\u0085";
    assert.deepEqual(validateQuery(N + "سارا" + N), ["سارا"]);
    for (const w of ["\u00A0", "\u3000", "\u2028", "\t"]) assert.deepEqual(validateQuery(w + "سارا" + w), ["سارا"]);
    assert.deepEqual(validateQuery(N + "a".repeat(100) + N), ["a".repeat(100)]);
    assert.equal(code(N + "a".repeat(101) + N), "QUERY_TOO_LONG");
    // Zero-width characters count before normalisation.
    assert.equal(code("ب".repeat(99) + "\u200C\u200C"), "QUERY_TOO_LONG");
    assert.deepEqual(validateQuery("ب".repeat(98) + "\u200C\u200C"), ["ب".repeat(98)]);
    // An emoji is one code point (two UTF-16 units).
    assert.deepEqual(validateQuery("\u{1F600}".repeat(100)), ["\u{1F600}".repeat(100)]);
    assert.equal(code("\u{1F600}".repeat(101)), "QUERY_TOO_LONG");
    // A leading U+200B is not trimmed but is removed by searchKey.
    assert.deepEqual(validateQuery("\u200Bsara"), ["sara"]);
    assert.deepEqual(validateQuery("aa\u0085bb\u3000cc\tdd\u0085\u3000ee"), ["aa", "bb", "cc", "dd", "ee"]);
    assert.equal(code("aa\u0085bb\u3000cc\tdd\u0085ee ff"), "TOO_MANY_WORDS");
    assert.equal(code("\u200B"), "EMPTY_QUERY");
    assert.equal(code("\u0085\u200B\u3000\u200C\u0009\uFEFF\u00A0"), "EMPTY_QUERY");
    assert.equal(code(""), "EMPTY_QUERY");
    assert.equal(code("a"), "TOO_SHORT");
    assert.equal(code(" ب "), "TOO_SHORT");
    assert.deepEqual(validateQuery("ab"), ["ab"]);
    // Digits only need at least 4 digits.
    assert.equal(code("۰۹۱"), "TOO_SHORT");
    assert.deepEqual(validateQuery("۰۹۱۲"), ["0912"]);
  });

  it("trimming a long inner whitespace run is linear (no regex backtracking)", () => {
    for (const w of [" ", "\u3000"]) {
      const raw = "a" + w.repeat(100_000) + "b";
      const t0 = performance.now();
      assert.equal(trimSearchWhitespace(raw), raw);
      assert.equal(code(raw), "QUERY_TOO_LONG");
      assert.ok(performance.now() - t0 < 200, `took ${performance.now() - t0} ms`);
    }
    assert.equal(trimSearchWhitespace("\u0085\u3000 a\u2028b \t\u00A0"), "a\u2028b");
    assert.equal(trimSearchWhitespace("\u3000\u2028"), "");
    assert.equal(trimSearchWhitespace("\u200Ba\u200B"), "\u200Ba\u200B");
  });

  it("trigram locale check", async () => {
    assert.equal(await trigramLocaleProblem(), null);
    const p = await trigramLocaleProblem(async () => 0);
    assert.equal(typeof p, "string");
    assert.ok(p!.length > 0);
  });

  it("searchText is set by the trigger and never returned unless selected", async () => {
    const id = `search-omit-${process.pid}`;
    await prisma.user.deleteMany({ where: { id } });
    const u = await prisma.user.create({ data: { id, name: "سارا Karimi", email: `${id}@example.test` } });
    try {
      assert.equal("searchText" in u, false);
      assert.equal("searchText" in (await prisma.user.findUniqueOrThrow({ where: { id } })), false);
      const s = await prisma.user.findUniqueOrThrow({ where: { id }, select: { searchText: true } });
      assert.equal(s.searchText, `سارا karimi ${id}@example.test`);
    } finally {
      await prisma.user.delete({ where: { id } });
    }
  });

  it("createdAt precision is 3", async () => {
    const rows = await prisma.$queryRaw<{ table_name: string; p: number }[]>`
      SELECT table_name, datetime_precision::int AS p FROM information_schema.columns
      WHERE table_schema = current_schema() AND column_name = 'createdAt'
        AND table_name IN ('service_request', 'user', 'audit_log', 'technician_application') ORDER BY table_name`;
    assert.deepEqual(rows, [
      { table_name: "audit_log", p: 3 }, { table_name: "service_request", p: 3 },
      { table_name: "technician_application", p: 3 }, { table_name: "user", p: 3 },
    ]);
  });
});
