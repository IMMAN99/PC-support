// Search engine (spec Part S §6, §8, §8a, §8b): exact LIKE first; typo mode (pg_trgm <%) only when exact finds nothing on
// page 1 and every word may use it. Keyset paging with a signed cursor. All values are bound; SQL fragments come from code.
import { BadRequestException } from "@nestjs/common";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../prisma.js";
import { contextHash, decodeCursor, encodeCursor, type CursorPayload } from "./cursor.js";
import { likeCondition } from "./like.js";

export const TYPO_THRESHOLD = 0.4; // §7: finds ~3 of 4 typos; the fixture in search-engine.test.ts keeps it ≥ 75 %
const TYPO_TOTAL_CAP = 101; // typo total is min(count, 101): the portal shows «بیش از ۱۰۰»

export type SearchMode = "exact" | "typo" | "all";
/** One searchable list: `from` (may join), the searchText, createdAt and id expressions, and extra AND conditions. */
export interface SearchSpec { from: Prisma.Sql; text: Prisma.Sql; createdAt: Prisma.Sql; id: Prisma.Sql; where: Prisma.Sql[];
  /** No typo mode for words with a run of digits: a nearly right number must not find its owner. */ exactDigits?: boolean }
type Db = Pick<typeof prisma, "$queryRaw">;
type Row = { id: string; c: string; s: string | null };

/** §6: typo mode only if every word has ≥ 3 characters and none is digits-only. */
const typoAllowed = (words: string[]) => words.every((w) => [...w].length >= 3 && !/^[0-9]+$/.test(w));

function conditions(spec: SearchSpec, words: string[] | null, typo: boolean): Prisma.Sql {
  const text = words === null ? [] : words.map((w) => (typo ? Prisma.sql`${w} <% ${spec.text}` : likeCondition(spec.text, w)));
  const all = [...spec.where, ...text];
  return all.length ? Prisma.sql`WHERE ${Prisma.join(all, " AND ")}` : Prisma.empty;
}

/** One page (limit + 1 rows, to know whether more exist). The typo score is defined once, as a column of the subquery. */
export function pageQuery(spec: SearchSpec, words: string[] | null, typo: boolean, after: CursorPayload | null, limit: number): Prisma.Sql {
  const score = typo && words
    ? Prisma.sql`round((${Prisma.join(words.map((w) => Prisma.sql`word_similarity(${w}, ${spec.text})`), " + ")})::numeric, 6)`
    : Prisma.sql`NULL::numeric`;
  const keyset = !after ? Prisma.empty
    : typo ? Prisma.sql`WHERE (q.score, q.ts, q.id) < (${after.s}::numeric, ${after.c}::timestamp, ${after.i})`
    : Prisma.sql`WHERE (q.ts, q.id) < (${after.c}::timestamp, ${after.i})`;
  return Prisma.sql`
    SELECT q.id, to_char(q.ts, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS c, q.score::text AS s
    FROM (SELECT ${spec.id}::text AS id, ${spec.createdAt} AS ts, ${score} AS score FROM ${spec.from} ${conditions(spec, words, typo)}) q
    ${keyset}
    ORDER BY ${typo ? Prisma.sql`q.score DESC, ` : Prisma.empty}q.ts DESC, q.id DESC
    LIMIT ${Prisma.raw(String(limit + 1))}`;
}

async function run(db: Db, spec: SearchSpec, words: string[] | null, typo: boolean, after: CursorPayload | null, limit: number) {
  const rows = await db.$queryRaw<Row[]>(pageQuery(spec, words, typo, after, limit));
  const more = rows.length > limit;
  let total: number | null = null;
  if (!after) {
    const where = conditions(spec, words, typo);
    total = !more ? rows.length : (await db.$queryRaw<{ n: number }[]>(typo
      ? Prisma.sql`SELECT count(*)::int AS n FROM (SELECT 1 FROM ${spec.from} ${where} LIMIT ${Prisma.raw(String(TYPO_TOTAL_CAP))}) x`
      : Prisma.sql`SELECT count(*)::int AS n FROM ${spec.from} ${where}`))[0].n;
  }
  return { rows: rows.slice(0, limit), more, total };
}

/** Typo mode in its own transaction: the threshold is SET LOCAL there, so it never leaks to other queries on the connection. */
const runTypo = (spec: SearchSpec, words: string[], after: CursorPayload | null, limit: number) =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL pg_trgm.word_similarity_threshold = ${TYPO_THRESHOLD}`);
    return run(tx, spec, words, true, after, limit);
  });

/**
 * words === null: list mode (no text condition). `filters` are the route's non-text filters; they and the words are bound
 * into the cursor so it cannot be reused with another search. `total` only on page 1 (typo: capped at 101).
 */
export async function searchPage(spec: SearchSpec, words: string[] | null, cursor: string | null, limit: number,
  filters: Record<string, string | undefined>): Promise<{ ids: string[]; nextCursor: string | null; total: number | null; mode: SearchMode }> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new BadRequestException("BAD_LIMIT");
  const hash = contextHash(words, filters);
  const after = cursor ? decodeCursor(cursor, hash) : null;
  let typo = after?.m === "t" && words !== null;
  let r = typo ? await runTypo(spec, words!, after, limit) : await run(prisma, spec, words, false, after, limit);
  if (!after && words && !r.rows.length && typoAllowed(words) && !(spec.exactDigits && words.some((w) => /[0-9]{4}/.test(w)))) {
    typo = true;
    r = await runTypo(spec, words, null, limit);
  }
  const last = r.rows.at(-1);
  const nextCursor = r.more && last
    ? encodeCursor(typo ? { m: "t", c: last.c, i: last.id, s: last.s! } : { m: "e", c: last.c, i: last.id }, hash)
    : null;
  return { ids: r.rows.map((x) => x.id), nextCursor, total: r.total, mode: typo ? "typo" : words ? "exact" : "all" };
}
