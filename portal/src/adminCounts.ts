import { useEffect, useState } from "react";
import { api } from "./api";

type Raw = Record<string, unknown>;
/** DES-01: how much work waits, keyed by the admin page that holds it. Best effort: a call that fails leaves its key out. */
const SOURCES: [path: string, url: string, keep?: (r: Raw) => boolean][] = [
  ["/admin/applications", "/api/admin/applications?status=needs_action"],
  ["/admin/requests", "/api/admin/requests?status=new"],
  ["/admin/change-requests", "/api/admin/change-requests", (r) => r.status === "open"],
  ["/admin/leave", "/api/admin/leave", (r) => r.status === "pending" || (!!r.endRequestedAt && !r.endDecision && !r.endedAt)],
];

/** The counts and the waiting rows themselves, from the same four calls (V3 phase 3: the overview table reads the rows). */
export function useAdminQueues(enabled: boolean, refreshKey?: string): { counts: Record<string, number>; rows: Record<string, Raw[]> } {
  const [rows, setRows] = useState<Record<string, Raw[]>>({});
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    for (const [path, url, keep] of SOURCES) {
      api<Raw[]>(url).then((r) => {
        if (!live || !Array.isArray(r)) return;
        const kept = keep ? r.filter(keep) : r;
        setRows((o) => ({ ...o, [path]: kept }));
        setCounts((o) => ({ ...o, [path]: kept.length }));
      }).catch(() => {});
    }
    return () => { live = false; };
  }, [enabled, refreshKey]);
  return { counts, rows };
}

export function useAdminCounts(enabled: boolean, refreshKey?: string): Record<string, number> {
  return useAdminQueues(enabled, refreshKey).counts;
}
