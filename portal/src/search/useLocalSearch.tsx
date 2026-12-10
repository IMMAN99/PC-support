import { useState } from "react";
import { errorText } from "../fa";
import { checkQuery } from "./normalize";
import { SearchBox } from "./SearchBox";
import type { SearchState } from "./useServerSearch";
import { useLocalFilter } from "./useLocalFilter";

/**
 * S-4 box + filter for a list loaded in full (spec §11, §12): the query is plain state (no URL, no sessionStorage, no request).
 * `box` is the search box with its status line and «x از y»; `words` feed <Highlight>.
 */
export function useLocalSearch<Row>(rows: Row[] | null, text: (r: Row) => string, partial = false) {
  const [query, setQuery] = useState("");
  const { filtered, countLine } = useLocalFilter(rows, text, query, partial);
  const c = checkQuery(query);
  const active = "words" in c;
  const state: SearchState = active ? (filtered.length ? "ready" : "empty") : c.error === "TOO_SHORT" ? "too-short" : c.error === "EMPTY" ? "idle" : "limit";
  const clear = () => setQuery("");
  const box = (
    <>
      <SearchBox value={query} onChange={setQuery} onClear={clear} state={state} limitError={active || c.error === "EMPTY" ? undefined : errorText(c.error)} total={null} mode="all" />
      {state === "ready" && <p className="muted small">{countLine}</p>}
    </>
  );
  return { box, filtered, words: active ? c.words : [] };
}
