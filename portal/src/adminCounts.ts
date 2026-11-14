import { useEffect, useState } from "react";
import { api } from "./api";

/** DES-01: how much work waits, keyed by the admin page that holds it. Best effort: a call that fails leaves its key out. */
const SOURCES: [path: string, url: string, keep?: (r: Record<string, unknown>) => boolean][] = [
  ["/admin/applications", "/api/admin/applications?status=needs_action"],
  ["/admin/requests", "/api/admin/requests?status=new"],
  ["/admin/change-requests", "/api/admin/change-requests", (r) => r.status === "open"],
  ["/admin/leave", "/api/admin/leave", (r) => r.status === "pending" || (!!r.endRequestedAt && !r.endDecision && !r.endedAt)],
];

export function useAdminCounts(enabled: boolean, refreshKey?: string): Record<string, number> {
  const [c, setC] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    for (const [path, url, keep] of SOURCES) {
      api<Record<string, unknown>[]>(url).then((r) => {
        if (live && Array.isArray(r)) setC((o) => ({ ...o, [path]: keep ? r.filter(keep).length : r.length }));
      }).catch(() => {});
    }
    return () => { live = false; };
  }, [enabled, refreshKey]);
  return c;
}
