import { faDigits } from "../api";
import { checkQuery, searchKey } from "./normalize";

/**
 * S-4 in-page filter over a list loaded in full (spec §11): every query word must be inside searchKey(text(row)).
 * Empty, too short or too long queries filter nothing (the box shows why). `partial` = the list response had a nextCursor.
 */
export function useLocalFilter<Row>(rows: Row[] | null, text: (r: Row) => string, query: string, partial = false) {
  // §11: filtering a partial list would claim «چیزی پیدا نشد» falsely; such a list must move its filter to the server first.
  if (partial && import.meta.env.DEV) throw new Error("useLocalFilter: the list is partial (nextCursor); filter on the server instead");
  const all = rows ?? [];
  const check = checkQuery(query);
  if (!("words" in check)) return { filtered: all, countLine: "" };
  const filtered = all.filter((r) => {
    const key = searchKey(text(r));
    return check.words.every((w) => key.includes(w));
  });
  return { filtered, countLine: `${faDigits(filtered.length)} از ${faDigits(all.length)}` };
}
