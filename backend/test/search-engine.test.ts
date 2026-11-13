import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { Prisma } from "../src/generated/prisma/client.js";
import { likeCondition, likePattern } from "../src/search/like.js";
import { contextHash, decodeCursor, encodeCursor } from "../src/search/cursor.js";
import { pageQuery, searchPage, TYPO_THRESHOLD, type SearchSpec } from "../src/search/engine.js";
import { recordSearch, searchStats } from "../src/search/metrics.js";
import { codePointLength, searchKey, validateQuery } from "../src/search/normalize.js";
import { adminWithTotp, makeApp, prisma, resetAll } from "./helpers.js";

// Part S Task 3 (spec §6–§8b, §15): the engine runs on two throw-away tables created here, so the tests do not depend on
// the users/requests the other suites create. search_t holds a few hand-made rows; search_fx is a 20 000-row seeded table
// for the typo fixture (§7) and the query plans.
const spec = (table: "search_t" | "search_fx"): SearchSpec => ({
  from: Prisma.raw(table), text: Prisma.sql`"searchText"`, createdAt: Prisma.sql`"createdAt"`, id: Prisma.sql`id`, where: [],
});
const T = spec("search_t");
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Inserts rows into search_t (text normalised like the triggers do); returns their ids in insertion order. */
async function insert(...rows: { text: string; at?: string }[]): Promise<string[]> {
  const ids: string[] = [];
  for (const r of rows) {
    const [row] = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO search_t (id, "createdAt", "searchText") VALUES (gen_random_uuid(), ${r.at ?? "2026-01-01 10:00:00"}::timestamp, ${searchKey(r.text)})
      RETURNING id::text`;
    ids.push(row.id);
  }
  return ids;
}
const search = (q: string, limit = 50, filters: Record<string, string | undefined> = {}) => searchPage(T, validateQuery(q), null, limit, filters);

/** Follows nextCursor to the end; returns every page. */
async function allPages(words: string[] | null, limit: number, s = T) {
  const pages: Awaited<ReturnType<typeof searchPage>>[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof searchPage>> = await searchPage(s, words, cursor, limit, {});
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor && pages.length < 50);
  return pages;
}

/**
 * EXPLAIN of the engine's page query (typo mode with the threshold set the same way). Sequential scans are switched off:
 * on a 20 000-row table the planner may prefer one, and what matters is that the predicate CAN use the trigram index
 * (a non-indexable form such as word_similarity() in WHERE would still show a Seq Scan).
 */
async function plan(words: string[], typo: boolean): Promise<string> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL enable_seqscan = off`);
    if (typo) await tx.$executeRawUnsafe(`SET LOCAL pg_trgm.word_similarity_threshold = ${TYPO_THRESHOLD}`);
    const rows = await tx.$queryRaw<{ "QUERY PLAN": string }[]>`EXPLAIN ${pageQuery(spec("search_fx"), words, typo, null, 50)}`;
    return rows.map((r) => r["QUERY PLAN"]).join("\n");
  });
}

// §7 fixture: 20 Persian surnames, 5 deterministic typos each. Rows and queries go through normalisation like real data:
// search_fx stores search_key(raw text) (the SQL function the triggers use) and each typo query goes through validateQuery.
const SURNAMES = ["محمدی", "کریمی", "حسینی", "رضایی", "احمدی", "موسوی", "جعفری", "صادقی", "رحیمی", "هاشمی",
  "نوروزی", "قاسمی", "کاظمی", "یوسفی", "ابراهیمی", "اسماعیلی", "سلیمانی", "مرادی", "عباسی", "شریفی"];
const FIRST = ["سارا", "مهرنوش", "علی", "رضا", "مریم", "زهرا", "حسین", "فاطمه", "امیر", "نیلوفر",
  "پریسا", "بهرام", "کامران", "شیرین", "داوود", "لیلا", "مهدی", "نرگس", "پویا", "ترانه"];
// About 20 % stored with Arabic «ي/ك» (as in the §7 probe): every row of the surnames with i % 5 === 1, and the first name
// of every fifth row; mobiles partly in Persian or Arabic-Indic digits. The fourth typo of every name (k === 3) is typed in
// Arabic letters. If normalisation stops folding these, those cases stop matching and the found share drops.
const arabic = (s: string) => s.replace(/ی/g, "ي").replace(/ک/g, "ك");
const STORED_SURNAMES = SURNAMES.map((s, i) => (i % 5 === 1 ? arabic(s) : s));
// Edit k of name i: delete, replace, swap, delete, replace, at positions spread over the word ((i + 2k) mod length).
function typos(word: string, i: number): string[] {
  const c = [...word];
  const n = c.length;
  const del = (p: number) => [...c.slice(0, p), ...c.slice(p + 1)].join("");
  const rep = (p: number) => [...c.slice(0, p), c[p] === "ا" ? "و" : "ا", ...c.slice(p + 1)].join("");
  const swap = (p: number) => [...c.slice(0, p), c[p + 1], c[p], ...c.slice(p + 2)].join("");
  return [0, 1, 2, 3, 4].map((k) => {
    const p = (i + 2 * k) % n;
    return k % 3 === 0 ? del(p) : k % 3 === 1 ? rep(p) : swap(Math.min(p, n - 2));
  });
}

describe("search engine (spec §6–§8b, §15)", () => {
  before(async () => {
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS search_t, search_fx`);
    for (const t of ["search_t", "search_fx"]) {
      await prisma.$executeRawUnsafe(`CREATE TABLE ${t} (id uuid PRIMARY KEY, "createdAt" timestamp(3) NOT NULL, "searchText" text NOT NULL)`);
      await prisma.$executeRawUnsafe(`CREATE INDEX ${t}_trgm ON ${t} USING gin ("searchText" gin_trgm_ops)`);
    }
    // 20 000 rows: first name × surname × mobile, newest first by g; searchText = search_key(raw), as the triggers write it.
    await prisma.$executeRaw`
      WITH r AS (
        SELECT g, (${FIRST}::text[])[1 + g % 20] AS f, (${STORED_SURNAMES}::text[])[1 + (g / 20) % 20] AS s, '0912' || lpad(g::text, 7, '0') AS m
        FROM generate_series(1, 20000) g)
      INSERT INTO search_fx (id, "createdAt", "searchText")
      SELECT gen_random_uuid(), timestamp '2026-06-01' - g * interval '1 minute',
             search_key(CASE WHEN g % 5 = 0 THEN translate(f, 'یک', 'يك') ELSE f END || ' ' || s || ' ' ||
               CASE g % 10 WHEN 2 THEN translate(m, '0123456789', '۰۱۲۳۴۵۶۷۸۹') WHEN 7 THEN translate(m, '0123456789', '٠١٢٣٤٥٦٧٨٩') ELSE m END)
      FROM r`;
    await prisma.$executeRawUnsafe(`ANALYZE search_fx`);
  });
  beforeEach(async () => { await prisma.$executeRawUnsafe(`TRUNCATE search_t`); });
  after(async () => {
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS search_t, search_fx`);
    await prisma.$disconnect();
  });

  describe("exact mode: LIKE with explicit escaping (§6, §14)", () => {
    it("escapes backslash first, then % and _", () => {
      assert.equal(likePattern("a\\b"), "%a\\\\b%");
      assert.equal(likePattern("50%off"), "%50\\%off%");
      assert.equal(likePattern("a_b"), "%a\\_b%");
      assert.equal(likePattern("\\%_"), "%\\\\\\%\\_%");
      assert.match(likeCondition(Prisma.sql`"searchText"`, "x").sql, /"searchText" LIKE \? ESCAPE '\\'$/);
      assert.ok(pageQuery(T, ["abc", "def"], false, null, 50).sql.includes(`ESCAPE '\\'`));
    });

    it("wildcard characters are literal", async () => {
      const [pct, und, bs] = await insert({ text: "50%off" }, { text: "a_b" }, { text: "a\\b" }, { text: "50xoff" }, { text: "axb" });
      assert.deepEqual((await search("50%off")).ids, [pct]);
      assert.deepEqual((await search("a_b")).ids, [und]);
      assert.deepEqual((await search("a\\b")).ids, [bs]);
    });

    it("LIKE, not ILIKE: ASCII case via normalisation, non-ASCII case variants stay distinct", async () => {
      const [sara, lower, upper, dotted, plain] = await insert({ text: "Sara" }, { text: "äbc" }, { text: "Äbc" }, { text: "İzmir" }, { text: "izmir" });
      for (const q of ["SARA", "sara", "SaRa"]) assert.deepEqual((await search(q)).ids, [sara], q);
      assert.deepEqual((await search("äbc")).ids, [lower]);
      assert.deepEqual((await search("Äbc")).ids, [upper]);
      assert.deepEqual((await search("İzmir")).ids, [dotted]);
      assert.deepEqual((await search("izmir")).ids, [plain]);
    });

    it("every word must be contained, in any order", async () => {
      const [both] = await insert({ text: "سارا محمدی 09121112233" }, { text: "سارا کریمی" });
      const r = await search("محمدی سارا");
      assert.deepEqual(r, { ids: [both], nextCursor: null, total: 1, mode: "exact" });
    });

    it("query plans use the trigram index (exact and typo)", async () => {
      assert.match(await plan(["09120001234"], false), /Bitmap Index Scan on search_fx_trgm/);
      assert.match(await plan(["مهرنش"], true), /Bitmap Index Scan on search_fx_trgm/);
    });
  });

  describe("modes (§6)", () => {
    it("exact hit → exact; misspelt → typo; no typo for 2-character or digits-only words", async () => {
      const [mehr] = await insert({ text: "مهرنوش احمدی" }, { text: "سارا رضایی" });
      assert.equal((await search("مهرنوش")).mode, "exact");
      assert.deepEqual(await search("مهرنش"), { ids: [mehr], nextCursor: null, total: 1, mode: "typo" });
      assert.deepEqual(await search("مز"), { ids: [], nextCursor: null, total: 0, mode: "exact" });
      assert.deepEqual(await search("مهرنش 12345"), { ids: [], nextCursor: null, total: 0, mode: "exact" });
      assert.throws(() => validateQuery("123"), /TOO_SHORT/);
      assert.equal((await search("1234")).mode, "exact");
    });

    it("typo total is capped at 101 (the portal shows «بیش از ۱۰۰»)", async () => {
      for (let i = 0; i < 105; i++) await insert({ text: `مهرنوش ${i}`, at: `2026-01-01 10:00:${String(i % 60).padStart(2, "0")}` });
      const r = await search("مهرنش", 50);
      assert.equal(r.mode, "typo");
      assert.equal(r.total, 101);
      assert.equal(r.ids.length, 50);
      assert.equal((await search("مهرنوش", 50)).total, 105); // exact count is not capped
    });

    it("list mode (no words) is mode all", async () => {
      await insert({ text: "a" }, { text: "b" });
      const r = await searchPage(T, null, null, 50, {});
      assert.equal(r.mode, "all");
      assert.equal(r.total, 2);
    });

    it("refuses a limit outside 1–100", async () => {
      await assert.rejects(searchPage(T, null, null, 0, {}), /BAD_LIMIT/);
      await assert.rejects(searchPage(T, null, null, 101, {}), /BAD_LIMIT/);
    });
  });

  describe("signed keyset cursor (§8, §8b)", () => {
    it("round-trips; tampering → BAD_CURSOR; other words or filters → CURSOR_MISMATCH", () => {
      const h = contextHash(["sara"], { status: "new", type: undefined });
      const token = encodeCursor({ m: "e", c: "2026-01-01T10:00:12.345000", i: "x" }, h);
      assert.deepEqual(decodeCursor(token, h), { m: "e", c: "2026-01-01T10:00:12.345000", i: "x" });
      assert.equal(contextHash(["sara"], { status: "new" }), h); // undefined filters are ignored
      const [body, sig] = token.split(".");
      const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), m: "t", s: "9.000000" })).toString("base64url");
      for (const bad of [`${forged}.${sig}`, `${body}.${sig.slice(1)}`, body, `${body}.${sig}.x`, "", "%%%"]) {
        assert.throws(() => decodeCursor(bad, h), /BAD_CURSOR/, bad);
      }
      assert.throws(() => decodeCursor(token, contextHash(["sara"], { status: "done" })), /CURSOR_MISMATCH/);
      assert.throws(() => decodeCursor(token, contextHash(["sara", "x"], { status: "new" })), /CURSOR_MISMATCH/);
      assert.throws(() => decodeCursor(token, contextHash(null, { status: "new" })), /CURSOR_MISMATCH/);
    });

    it("a page-1 cursor used with other filters is refused", async () => {
      await insert({ text: "sara 1" }, { text: "sara 2" });
      const p1 = await searchPage(T, ["sara"], null, 1, { status: "new" });
      await assert.rejects(searchPage(T, ["sara"], p1.nextCursor, 1, { status: "done" }), /CURSOR_MISMATCH/);
      await assert.rejects(searchPage(T, ["sar"], p1.nextCursor, 1, { status: "new" }), /CURSOR_MISMATCH/);
      assert.equal((await searchPage(T, ["sara"], p1.nextCursor, 1, { status: "new" })).ids.length, 1);
    });

    it("createdAt columns have millisecond precision (if this changes, re-check §8b)", async () => {
      const rows = await prisma.$queryRaw<{ table_name: string; datetime_precision: number }[]>`
        SELECT table_name, datetime_precision FROM information_schema.columns
        WHERE column_name = 'createdAt' AND table_name IN ('service_request', 'user', 'audit_log', 'technician_application')`;
      assert.equal(rows.length, 4);
      for (const r of rows) assert.equal(r.datetime_precision, 3, r.table_name);
    });

    it("pages rows sharing a millisecond and a 1 ms boundary: every id once, (createdAt, id) desc; c is the database text", async () => {
      await insert(
        { text: "page", at: "2026-01-01 10:00:12.345001" }, { text: "page", at: "2026-01-01 10:00:12.345002" },
        { text: "page", at: "2026-01-01 10:00:12.345499" }, { text: "page", at: "2026-01-01 10:00:12.344" },
        { text: "page", at: "2026-01-01 10:00:12.346" }, { text: "page", at: "2026-01-01 10:00:12.345999" },
        { text: "page", at: "2026-01-01 10:00:12.343" },
      );
      const want = (await prisma.$queryRaw<{ id: string }[]>`SELECT id::text FROM search_t ORDER BY "createdAt" DESC, id DESC`).map((r) => r.id);
      for (const words of [["page"], null]) {
        const pages = await allPages(words, 2);
        assert.deepEqual(pages.flatMap((p) => p.ids), want);
        assert.deepEqual(pages.map((p) => p.ids.length), [2, 2, 2, 1]);
        assert.deepEqual(pages.map((p) => p.total), [7, null, null, null]);
        assert.ok(pages.every((p) => p.mode === (words ? "exact" : "all")));
        // c round-trips byte for byte
        const h = contextHash(words, {});
        const c = decodeCursor(pages[0].nextCursor!, h);
        const [db] = await prisma.$queryRaw<{ c: string }[]>`SELECT to_char("createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.US') AS c FROM search_t WHERE id = ${c.i}::uuid`;
        assert.equal(c.c, db.c);
        assert.equal(c.i, pages[0].ids[1]);
        assert.equal(c.m, "e");
      }
    });

    it("typo paging: scores equal at 6 decimals but different beyond → no duplicates, no gaps", async () => {
      // Raw sums of word_similarity: 1.2857142686… and 1.2857143878… (both round to 1.285710); "abcdxf ghijkl" scores higher.
      const at = (n: number) => `2026-01-01 10:00:0${n}`;
      await insert(
        { text: "abcdefg ghiqkl", at: at(1) }, { text: "zabcdef qrhijkl", at: at(1) }, { text: "abcdefg ghiqkl", at: at(2) },
        { text: "zabcdef qrhijkl", at: at(3) }, { text: "abcdefg ghiqkl", at: at(3) }, { text: "zabcdef qrhijkl", at: at(2) },
        { text: "abcdxf ghijkl", at: at(1) },
      );
      const raw = await prisma.$queryRaw<{ r: number; s: string }[]>`
        SELECT DISTINCT (word_similarity('abcdef', "searchText") + word_similarity('ghijkl', "searchText"))::float8 AS r,
               round((word_similarity('abcdef', "searchText") + word_similarity('ghijkl', "searchText"))::numeric, 6)::text AS s
        FROM search_t WHERE "searchText" <> 'abcdxf ghijkl'`;
      assert.equal(raw.length, 2);
      assert.equal(raw[0].s, raw[1].s);
      const want = (await prisma.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM search_t
        ORDER BY round((word_similarity('abcdef', "searchText") + word_similarity('ghijkl', "searchText"))::numeric, 6) DESC, "createdAt" DESC, id DESC`)
        .map((r) => r.id);
      const pages = await allPages(["abcdef", "ghijkl"], 2);
      assert.ok(pages.every((p) => p.mode === "typo"));
      assert.deepEqual(pages.flatMap((p) => p.ids), want);
      assert.deepEqual(pages.map((p) => p.total), [7, null, null, null]);
      const c = decodeCursor(pages[0].nextCursor!, contextHash(["abcdef", "ghijkl"], {}));
      assert.equal(c.m, "t");
      assert.match(c.s!, /^\d+\.\d{6}$/);
    });
  });

  describe("typo threshold fixture (§7)", () => {
    it(`finds at least 75 % of 100 Persian typos at threshold ${TYPO_THRESHOLD}`, async (t) => {
      const cases = SURNAMES.flatMap((name, i) => typos(name, i).map((typo, k) => ({ name, typo: k === 3 ? arabic(typo) : typo })));
      assert.equal(cases.length, 100);
      for (const c of cases) assert.notEqual(searchKey(c.typo), c.name);
      // The seeded rows were normalised: no Arabic letters or non-Latin digits left, Arabic-stored surnames found in Persian form.
      const [norm] = await prisma.$queryRaw<{ odd: number; karimi: number }[]>`
        SELECT count(*) FILTER (WHERE "searchText" ~ '[يك۰-۹٠-٩]')::int AS odd, count(*) FILTER (WHERE "searchText" LIKE '%کریمی%')::int AS karimi FROM search_fx`;
      assert.deepEqual(norm, { odd: 0, karimi: 1000 });
      assert.ok(cases.some((c) => c.typo !== searchKey(c.typo)));
      // Measured 2026-11-01: 77 % (margin 2 cases). The generator is fixed and deterministic; never tune it to pass.
      let found = 0;
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL pg_trgm.word_similarity_threshold = ${TYPO_THRESHOLD}`);
        for (const c of cases) {
          const [word, ...rest] = validateQuery(c.typo);
          assert.equal(rest.length, 0);
          const [r] = await tx.$queryRaw<{ ok: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM search_fx WHERE ${word} <% "searchText" AND ${likeCondition(Prisma.sql`"searchText"`, c.name)}) AS ok`;
          if (r.ok) found++;
        }
      }, { timeout: 60_000 });
      t.diagnostic(`typo fixture: found ${found} % at ${TYPO_THRESHOLD}`);
      assert.ok(found >= 75, `found ${found} %`);
    });
  });

  describe("metrics and stats (§15)", () => {
    let app: INestApplication;
    before(async () => { app = await makeApp(); });
    after(async () => { await app.close(); });

    it("log lines and stats hold no query text, cursor or id; counters move for exact, typo and empty", async () => {
      await insert({ text: "zz-unique-789 one" }, { text: "zz-unique-789 two" }, { text: "مهرنوش" });
      const lines: string[] = [];
      const log = console.log;
      console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
      const cursors: string[] = [];
      try {
        for (const [q, page] of [["zz-unique-789", 1], ["zz-unique-789", 2], ["مهرنش", 1], ["qqqqqq", 1]] as const) {
          const words = validateQuery(q);
          const t0 = performance.now();
          const r = await searchPage(T, words, page === 2 ? cursors[0] : null, 1, {});
          if (r.nextCursor) cursors.push(r.nextCursor);
          recordSearch({ list: "requests", mode: r.mode, words: words.length, queryLength: codePointLength(words.join(" ")),
            digitsOnly: false, results: r.ids.length, page, latencyMs: performance.now() - t0, status: 200 });
        }
        recordSearch({ list: "people", mode: "none", words: 0, queryLength: 1, digitsOnly: false, results: 0, page: 1, latencyMs: 1, status: 400 });
      } finally {
        console.log = log;
      }
      assert.equal(lines.length, 5);
      assert.ok(cursors.length >= 1);
      for (const line of lines) {
        const m = JSON.parse(line);
        assert.equal(m.event, "search.metrics");
        assert.deepEqual(Object.keys(m).sort(), ["digitsOnly", "event", "latencyMs", "list", "mode", "page", "queryLength", "resultBucket", "status", "words"]);
        assert.ok(!/zz|unique|789|مهر|qqq/.test(line), line);
        assert.ok(!UUID.test(line), line);
        for (const c of cursors) assert.ok(!line.includes(c));
      }
      assert.deepEqual(lines.map((l) => JSON.parse(l)).map((m) => [m.mode, m.queryLength, m.resultBucket, m.page, m.status]),
        [["exact", "11+", "1-10", 1, 200], ["exact", "11+", "1-10", 2, 200], ["typo", "3-5", "1-10", 1, 200], ["typo", "6-10", "0", 1, 200], ["none", "1", "0", 1, 400]]);

      const stats = searchStats();
      assert.equal(stats.lists.requests.searches, 3); // page 2 is not a new search
      assert.equal(stats.lists.requests.typoShare, 2 / 3); // typo mode ran for «مهرنش» and «qqqqqq»
      assert.equal(stats.lists.requests.emptyShare, 1 / 3);
      assert.equal(stats.lists.people.searches, 0); // refused searches are only logged
      assert.equal(stats.sampleCount, 4);
      assert.equal(typeof stats.lists.requests.p50Ms.exact, "number");
      assert.equal(typeof stats.lists.requests.p95Ms.typo, "number");
      assert.equal(stats.lists.audit.p50Ms.exact, null);

      await resetAll();
      const { agent } = await adminWithTotp(app);
      const res = await agent.get("/api/admin/search-stats");
      assert.equal(res.status, 200);
      assert.equal(new Date(res.body.processStartedAt).toISOString(), res.body.processStartedAt);
      assert.ok(Date.parse(res.body.processStartedAt) <= Date.now());
      assert.equal(res.body.sampleCount, 4);
      assert.deepEqual(Object.keys(res.body.lists).sort(), ["applications", "audit", "people", "requests"]);
      const body = JSON.stringify(res.body);
      assert.ok(!/zz|unique|مهر/.test(body) && !UUID.test(body));
    });
  });
});
