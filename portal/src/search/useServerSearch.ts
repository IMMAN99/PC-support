import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { errorText } from "../fa";
import { checkQuery } from "./normalize";

export type SearchMode = "exact" | "typo" | "all";
export type SearchState = "idle" | "too-short" | "limit" | "loading" | "ready" | "empty" | "error";
interface SearchPage<Row> { items: Row[]; nextCursor: string | null; total: number | null; mode: SearchMode }

const storageKeyOf = (key: string) => `pp-search:${key}`;
function readStored(key: string): string {
  try { return sessionStorage.getItem(storageKeyOf(key)) ?? ""; } catch { return ""; }
}
/** The q to send: the normalised words; "" means the plain list (no q); invalid input keeps the previous q (nothing sent). */
function qFor(raw: string, prev: string | undefined): string | undefined {
  const c = checkQuery(raw);
  return "words" in c ? c.words.join(" ") : raw === "" ? undefined : prev;
}

/**
 * Server search for an admin list (spec §6, §8, §8a, §9, §12): POST `endpoint` with { q, ...filters, cursor, limit: pageSize (default 50) }.
 * The query lives only in this tab's sessionStorage (pp-search:<storageKey>); filters stay with the caller (URL).
 */
export function useServerSearch<Row extends { id: string }>(endpoint: string, filters: Record<string, string>, storageKey: string, pageSize = 50) {
  const [query, setQueryState] = useState(() => readStored(storageKey));
  const [q, setQ] = useState(() => qFor(query, undefined));
  const [page, setPage] = useState<SearchPage<Row>>({ items: [], nextCursor: null, total: null, mode: "all" });
  const [status, setStatus] = useState<"loading" | "done" | "error">("loading");
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null); // set for a 400 only
  const seq = useRef(0); // latest-request-wins: an answer whose number is not current is dropped
  const lastCursor = useRef<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQ((prev) => qFor(query, prev)), 300);
    return () => clearTimeout(t);
  }, [query]);

  // Empty filter values mean "all" and are not sent.
  const bodyKey = JSON.stringify({ ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== "")), q });

  const load = useCallback(async (cursor: string | null) => {
    const id = ++seq.current;
    lastCursor.current = cursor;
    setStatus("loading");
    setErrorStatus(null);
    setErrorCode(null);
    try {
      const r = await api<SearchPage<Row>>(endpoint, { method: "POST", json: { ...JSON.parse(bodyKey), cursor: cursor ?? undefined, limit: pageSize } });
      if (id !== seq.current) return;
      setPage((p) => {
        if (cursor === null) return r;
        const seen = new Set(p.items.map((x) => x.id)); // §8a: a re-scored row can come back on a later page
        return { ...p, items: [...p.items, ...r.items.filter((x) => !seen.has(x.id))], nextCursor: r.nextCursor };
      });
      setStatus("done");
    } catch (e) {
      if (id !== seq.current) return;
      // A cursor from before a redeploy or for other filters: start again from page 1 without an error.
      if (cursor !== null && e instanceof ApiError && (e.code === "BAD_CURSOR" || e.code === "CURSOR_MISMATCH")) return void load(null);
      setErrorStatus(e instanceof ApiError ? e.status : null);
      setErrorCode(e instanceof ApiError && e.status === 400 ? e.code : null); // a bad filter or query: retrying the same request cannot help
      setStatus("error"); // 401 included: an expired session is an error, never "nothing found"
    }
  }, [endpoint, bodyKey]);

  useEffect(() => {
    void load(null);
    return () => { seq.current++; };
  }, [load]);

  const setQuery = useCallback((v: string) => {
    setQueryState(v);
    try {
      if (v) sessionStorage.setItem(storageKeyOf(storageKey), v);
      else sessionStorage.removeItem(storageKeyOf(storageKey));
    } catch { /* storage unavailable: the query just isn't restored */ }
  }, [storageKey]);
  const clear = useCallback(() => { setQuery(""); setQ(undefined); }, [setQuery]);

  const check = checkQuery(query);
  const blocked = "error" in check && query !== "" ? check.error : null;
  const state: SearchState = blocked === "TOO_SHORT" || blocked === "EMPTY" ? "too-short"
    : blocked ? "limit"
    : status === "loading" ? "loading"
    : status === "error" ? "error"
    : q === undefined ? "idle"
    : page.items.length ? "ready" : "empty";

  return {
    query, setQuery, clear,
    /** The words of the query whose results are shown (for highlighting). */
    words: q ? q.split(" ") : [],
    items: page.items, total: page.total, mode: page.mode, state, errorStatus,
    errorMessage: errorCode ? errorText(errorCode, 400) : undefined,
    limitError: state === "limit" && blocked ? errorText(blocked) : undefined,
    loadMore: () => { if (page.nextCursor && status !== "loading") void load(page.nextCursor); },
    hasMore: page.nextCursor !== null,
    retry: () => void load(lastCursor.current),
  };
}
