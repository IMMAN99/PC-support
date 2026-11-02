// Search monitoring (spec Part S §15). Never records the query text, cursor, filter values or ids: only counts, buckets
// and timings. Statistics live in this process only (lost on restart; each API process reports its own).
export type SearchList = "requests" | "applications" | "audit" | "people";
type TextMode = "exact" | "typo";
export interface SearchMetric {
  list: SearchList; mode: "exact" | "typo" | "all" | "none"; words: number; queryLength: number; digitsOnly: boolean;
  results: number; page: number; latencyMs: number; status: number;
}

const LISTS: SearchList[] = ["requests", "applications", "audit", "people"];
const WINDOW = 1000;
const recent: { list: SearchList; mode: TextMode; ms: number }[] = [];
const counts = Object.fromEntries(LISTS.map((l) => [l, { searches: 0, typo: 0, empty: 0 }])) as Record<SearchList, { searches: number; typo: number; empty: number }>;

const lengthBucket = (n: number) => (n < 3 ? String(n) : n <= 5 ? "3-5" : n <= 10 ? "6-10" : "11+");
const resultBucket = (n: number) => (n === 0 ? "0" : n <= 10 ? "1-10" : n <= 50 ? "11-50" : "51+");

/** One `search.metrics` log line; successful text searches also feed the statistics (counters: page 1 only). */
export function recordSearch(m: SearchMetric): void {
  const mode = m.mode === "all" ? "none" : m.mode;
  console.log(JSON.stringify({
    event: "search.metrics", list: m.list, mode, words: m.words, queryLength: lengthBucket(m.queryLength), digitsOnly: m.digitsOnly,
    resultBucket: resultBucket(m.results), page: m.page >= 3 ? "3+" : m.page, latencyMs: Math.round(m.latencyMs), status: m.status,
  }));
  if (m.status !== 200 || mode === "none") return;
  recent.push({ list: m.list, mode, ms: m.latencyMs });
  if (recent.length > WINDOW) recent.shift();
  if (m.page !== 1) return; // «بیشتر» is not a new search
  const c = counts[m.list];
  c.searches++;
  if (mode === "typo") c.typo++;
  if (m.results === 0) c.empty++;
}

/** Nearest-rank percentile, null without samples. */
function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(p * sorted.length) - 1]);
}

export function searchStats() {
  const ms = (list: SearchList, mode: TextMode) => recent.filter((x) => x.list === list && x.mode === mode).map((x) => x.ms);
  return {
    processStartedAt: new Date(performance.timeOrigin).toISOString(),
    sampleCount: recent.length,
    lists: Object.fromEntries(LISTS.map((l) => {
      const c = counts[l];
      const [exact, typo] = [ms(l, "exact"), ms(l, "typo")];
      return [l, {
        searches: c.searches,
        typoShare: c.searches ? c.typo / c.searches : 0,
        emptyShare: c.searches ? c.empty / c.searches : 0,
        p50Ms: { exact: percentile(exact, 0.5), typo: percentile(typo, 0.5) },
        p95Ms: { exact: percentile(exact, 0.95), typo: percentile(typo, 0.95) },
      }];
    })) as Record<SearchList, { searches: number; typoShare: number; emptyShare: number;
      p50Ms: { exact: number | null; typo: number | null }; p95Ms: { exact: number | null; typo: number | null } }>,
  };
}
