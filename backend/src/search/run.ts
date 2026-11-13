// The scaffold every search route shares (spec Part S §6, §15): body checks at the boundary, query validation before any
// database access, and exactly one privacy-safe metric per request (400s included). It never sees or records the query text.
import { BadRequestException } from "@nestjs/common";
import type { SearchMode } from "./engine.js";
import { recordSearch, type SearchList, type SearchMetric } from "./metrics.js";
import { codePointLength, validateQuery } from "./normalize.js";

type Work<T> = (ctx: { b: Record<string, unknown>; words: string[] | null; cursor: string | null }) =>
  Promise<{ mode: SearchMode; results: number; response: T }>;

/**
 * `opts.validate` checks the route's own filters (after q and cursor, before the query is validated). `opts.emptyWhenNoQuery`
 * makes an absent or null `q` return that value without calling `work` (the metric is still recorded).
 */
export async function runSearch<T>(list: SearchList, body: unknown, work: Work<T>,
  opts: { validate?: (b: Record<string, unknown>) => void; emptyWhenNoQuery?: T } = {}): Promise<T> {
  const t0 = performance.now();
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const metric: SearchMetric = { list, mode: "none", words: 0, queryLength: 0, digitsOnly: false,
    results: 0, page: b.cursor == null ? 1 : 2, latencyMs: 0, status: 200 };
  try {
    const { q, cursor } = b;
    if (q != null && typeof q !== "string") throw new BadRequestException("BAD_QUERY");
    if (cursor != null && (typeof cursor !== "string" || !cursor)) throw new BadRequestException("BAD_CURSOR");
    opts.validate?.(b);
    if (typeof q !== "string" && "emptyWhenNoQuery" in opts) return opts.emptyWhenNoQuery as T;
    if (typeof q === "string") metric.queryLength = codePointLength(q);
    const words = typeof q === "string" ? validateQuery(q) : null;
    if (words) Object.assign(metric, { words: words.length, digitsOnly: /^[0-9]+$/.test(words.join("")) });
    const r = await work({ b, words, cursor: (cursor as string | undefined) ?? null });
    Object.assign(metric, { mode: r.mode, results: r.results });
    return r.response;
  } catch (e) {
    metric.status = e instanceof BadRequestException ? 400 : 500;
    throw e;
  } finally {
    recordSearch({ ...metric, latencyMs: performance.now() - t0 });
  }
}

/** Rows in the engine's id order; a row deleted between the engine query and the re-fetch is left out. */
export function orderedByIds<R extends { id: string }>(ids: string[], rows: R[]): R[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}
