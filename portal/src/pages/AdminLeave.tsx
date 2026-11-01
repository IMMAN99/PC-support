import { useCallback, useEffect, useState } from "react";
import { api, faDate, faDigits, faTime, leaveEndMs } from "../api";
import { LEAVE_STATUS } from "../fa";
import { ErrorNote, useAction } from "../components/ui";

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
  const load = useCallback(() => api<Row[]>("/api/admin/leave").then(setRows).catch((e) => act.setError(e)), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);
  const post = (id: string, path: string, json: unknown) => act.run(async () => { await api(`/api/admin/leave/${id}/${path}`, { method: "POST", json }); await load(); });

  return (
    <main>
      <h1>مرخصی‌ها</h1>
      <ErrorNote error={act.error} />
      {rows && (rows.length === 0 ? <p className="muted">درخواستی نیست.</p> : (
        <ul>{rows.map((r) => {
          const reason = (reasons[r.id] ?? "").trim();
          const over = leaveEndMs({ ...r, endedAt: null }) <= Date.now(); // the server refuses approving it too
          return (
            <li key={r.id} className="card">
              <div className="spread"><strong>{r.technician.name}</strong><span className={`badge ${r.status === "pending" ? "warn" : r.status === "approved" ? "ok" : ""}`}>{LEAVE_STATUS[r.status] ?? r.status}</span></div>
              <p>{faDate(r.startsAt)} · {faDigits(r.hours)} ساعت{r.reason && <span className="muted"> · {r.reason}</span>}</p>
              {r.decisionReason && <p className="small">دلیل: {r.decisionReason}</p>}
              {r.overlaps.map((o) => <p key={o.id} className="note warn small">هم‌زمان با مرخصی تأییدشدهٔ {o.technicianName}: {faDate(o.startsAt)} · {faDigits(o.hours)} ساعت</p>)}
              {r.endedAt && <p className="small">پایان زودتر تأیید شد · تا {faTime(r.endedAt)}</p>}
              {r.endDecision === "rejected" && <p className="small">درخواست پایان رد شد · دلیل: {r.endDecisionReason}</p>}
              {r.endRequestedAt && !r.endDecision && (
                <div>
                  <p className="note warn small">درخواست پایان مرخصی ({faTime(r.endRequestedAt)}){r.endRequestReason && <> · {r.endRequestReason}</>}</p>
                  {!over && <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void post(r.id, "end/approve", {})}>تأیید پایان</button>}
                  <label className="field"><span>دلیل رد</span>
                    <input type="text" maxLength={1000} value={reasons[r.id] ?? ""} onChange={(e) => setReasons({ ...reasons, [r.id]: e.target.value })} /></label>
                  <button type="button" className="btn-danger" disabled={act.busy || reason.length < 3} onClick={() => void post(r.id, "end/reject", { reason })}>رد</button>
                </div>
              )}
              {r.status === "pending" && (
                <div>
                  {over ? <p className="small muted">زمان این مرخصی تمام شده؛ فقط می‌توانی ردش کنی.</p>
                    : <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void post(r.id, "approve", {})}>تأیید</button>}
                  <label className="field"><span>دلیل رد</span>
                    <input type="text" maxLength={1000} value={reasons[r.id] ?? ""} onChange={(e) => setReasons({ ...reasons, [r.id]: e.target.value })} /></label>
                  <button type="button" className="btn-danger" disabled={act.busy || reason.length < 3} onClick={() => void post(r.id, "reject", { reason })}>رد</button>
                </div>
              )}
            </li>
          );
        })}</ul>
      ))}
    </main>
  );
}
