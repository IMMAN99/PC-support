import { Button } from "glisse";
import type { ReactNode } from "react";

/** The table area of a searched list: old rows stay, dimmed and aria-busy, while the next answer loads (spec §12); «بیشتر» below. */
export function SearchResults({ busy, hasMore, onMore, children }: { busy: boolean; hasMore: boolean; onMore: () => void; children: ReactNode }) {
  return (
    <>
      <div className={`card table-wrap${busy ? " dim" : ""}`} aria-busy={busy}>{children}</div>
      {hasMore && <p><Button onClick={onMore} disabled={busy}>بیشتر</Button></p>}
    </>
  );
}
