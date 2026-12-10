import { Fragment, type ReactNode } from "react";
import { highlightRanges } from "./highlightRanges";

/** `text` with the query words in <mark>; text nodes only, never HTML from data (spec §12). */
export function Highlight({ text, words }: { text: string; words: string[] }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [s, e] of highlightRanges(text, words)) {
    if (s > at) parts.push(<Fragment key={at}>{text.slice(at, s)}</Fragment>);
    parts.push(<mark key={s}>{text.slice(s, e)}</mark>);
    at = e;
  }
  if (at < text.length) parts.push(<Fragment key={at}>{text.slice(at)}</Fragment>);
  return <>{parts}</>;
}
