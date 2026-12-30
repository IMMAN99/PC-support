import { useCallback, useEffect, useState } from "react";
import { api, faDate, faDigits, faTime, leaveEndMs } from "../api";
import { LEAVE_STATUS } from "../fa";
import { EmptyState, ErrorNote, useAction, StatusBadge } from "../components/ui";
import { usePermissions } from "../session";
import { Highlight } from "../search/Highlight";
import { useLocalSearch } from "../search/useLocalSearch";

interface Row {
  id: string; startsAt: string; hours: number; reason: string | null; status: string; decisionReason: string | null;
  endRequestedAt: string | null; endRequestReason: string | null; endDecision: "approved" | "rejected" | null; endDecisionReason: string | null; endedAt: string | null;
  technician: { id: string; name: string }; overlaps: { id: string; technicianName: string; startsAt: string; hours: number }[];
}

/** Waiting requests first (the server sorts), each with the approved leave it overlaps. */
export function AdminLeave() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const act = useAction();
  const decides = usePermissions().can("leave.decide");
  const load = useCallback(() => api<Row[]>("/api/admin/leave").then(setRows).catch((e) => act.setError(e)), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);
  const { box, filtered, words } = useLocalSearch(rows, (r) => [r.technician.name, LEAVE_STATUS[r.status] ?? r.status, faDate(r.startsAt), `${faDigits(r.hours)} ساعت`, r.reason, r.decisionReason,
    ...r.overlaps.map((o) => o.technicianName), r.endRequestReason, r.endDecisionReason].filter(Boolean).join(" "));
  const post = (id: string, path: string, json: unknown) => act.run(async () => { await api(`/api/admin/leave/${id}/${path}`, { method: "POST", json }); await load(); });

  return (
    <main className="wide">
      <h1>مرخصی‌ها</h1>
      <ErrorNote error={act.error} />
      {rows && rows.length > 0 && box}
      {rows && (rows.length === 0 ? <EmptyState icon="calendar" title="درخواستی نیست." /> : filtered.length > 0 && (
        <div className="card table-wrap"><table className="cards-on-phone pv-table">
          <thead><tr><th>کارشناس</th><th>وضعیت</th><th>زمان</th><th></th></tr></thead>
          <tbody>{filtered.map((r) => {
            const reason = (reasons[r.id] ?? "").trim();
            const over = leaveEndMs(r) <= Date.now(); // the server refuses approving it too
            return (
              <tr key={r.id}>
                <td data-label="کارشناس"><strong><Highlight text={r.technician.name} words={words} /></strong></td>
                <td data-label="وضعیت" className="nw"><StatusBadge domain="leave" status={r.status} label={<Highlight text={LEAVE_STATUS[r.status] ?? r.status} words={words} />} /></td>
                <td data-label="زمان">
                  <p><Highlight text={faDate(r.startsAt)} words={words} /> · <Highlight text={`${faDigits(r.hours)} ساعت`} words={words} />{r.reason && <span className="muted"> · <Highlight text={r.reason} words={words} /></span>}</p>
                  {r.decisionReason && <p className="small user-text">دلیل: <Highlight text={r.decisionReason} words={words} /></p>}
                  {r.overlaps.map((o) => <p key={o.id} className="note warn small">هم‌زمان با مرخصی تأییدشدهٔ <Highlight text={o.technicianName} words={words} />: {faDate(o.startsAt)} · {faDigits(o.hours)} ساعت</p>)}
                  {r.endedAt && <p className="small">پایان زودتر تأیید شد · تا {faTime(r.endedAt)}</p>}
                  {r.endDecision === "rejected" && <p className="small">درخواست پایان رد شد · دلیل: {r.endDecisionReason}</p>}
                  {r.endRequestedAt && !r.endDecision && !over && <p className="note warn small">درخواست پایان مرخصی ({faTime(r.endRequestedAt)}){r.endRequestReason && <> · {r.endRequestReason}</>}</p>}
                  {decides && r.status === "pending" && over && <p className="small muted">زمان این مرخصی تمام شده؛ فقط می‌توانی ردش کنی.</p>}
                </td>
                <td data-label="" className="pv-actions">
                  {decides && r.endRequestedAt && !r.endDecision && !over && (
                    <div>
                      <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void post(r.id, "end/approve", {})}>تأیید پایان</button>
                      <label className="field"><span>دلیل رد</span>
                        <input type="text" maxLength={1000} value={reasons[r.id] ?? ""} onChange={(e) => setReasons({ ...reasons, [r.id]: e.target.value })} /></label>
                      <button type="button" className="btn-danger-link" disabled={act.busy || reason.length < 3} onClick={() => void post(r.id, "end/reject", { reason })}>رد</button>
                    </div>
                  )}
                  {decides && r.status === "pending" && (
                    <div>
                      {!over && <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void post(r.id, "approve", {})}>تأیید</button>}
                      <label className="field"><span>دلیل رد</span>
                        <input type="text" maxLength={1000} value={reasons[r.id] ?? ""} onChange={(e) => setReasons({ ...reasons, [r.id]: e.target.value })} /></label>
                      <button type="button" className="btn-danger-link" disabled={act.busy || reason.length < 3} onClick={() => void post(r.id, "reject", { reason })}>رد</button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}</tbody>
        </table></div>
      ))}
    </main>
  );
}
