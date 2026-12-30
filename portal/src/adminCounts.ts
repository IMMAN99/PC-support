import { useEffect, useState } from "react";
import { api } from "./api";

type Raw = Record<string, unknown>;
/** DES-01: how much work waits, keyed by the admin page that holds it. Best effort: a call that fails leaves its key out. */
export const SOURCES: [path: string, url: string, action: string, keep?: (r: Raw) => boolean][] = [
  ["/dashboard/office/applications", "/api/admin/applications?status=needs_action", "applications.view"],
  ["/dashboard/office/requests", "/api/admin/requests?status=new", "requests.view_all"],
  ["/dashboard/office/change-requests", "/api/admin/change-requests", "change_requests.view", (r) => r.status === "open"],
  ["/dashboard/office/reservations", "/api/admin/reservations", "reservations.handle"],
  ["/dashboard/office/leave", "/api/admin/leave", "leave.view", (r) => r.status === "pending" || (!!r.endRequestedAt && !r.endDecision && !r.endedAt)],
];

/** The counts and the waiting rows themselves, from the same calls (V3 phase 3: the overview table reads the rows). */
export function useAdminQueues(enabled: boolean, refreshKey?: string, can: (action: string) => boolean = () => true): { counts: Record<string, number>; rows: Record<string, Raw[]> } {
  const [rows, setRows] = useState<Record<string, Raw[]>>({});
  const [counts, setCounts] = useState<Record<string, number>>({});
  const allowed = SOURCES.map(([, , a]) => (can(a) ? 1 : 0)).join(""); // a role only asks the queues it may open
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    SOURCES.forEach(([path, url, , keep], i) => {
      if (allowed[i] !== "1") return;
      api<Raw[] | { closed: Raw[]; waiting: Raw[] }>(url).then((a) => {
        const r = Array.isArray(a) ? a : [...a.closed, ...a.waiting]; // reservations: the home visits are only for information
        if (!live) return;
        const kept = keep ? r.filter(keep) : r;
        setRows((o) => ({ ...o, [path]: kept }));
        setCounts((o) => ({ ...o, [path]: kept.length }));
      }).catch(() => {});
    });
    return () => { live = false; };
  }, [enabled, refreshKey, allowed]);
  return { counts, rows };
}

export function useAdminCounts(enabled: boolean, refreshKey?: string, can?: (action: string) => boolean): Record<string, number> {
  return useAdminQueues(enabled, refreshKey, can).counts;
}
