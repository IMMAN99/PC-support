import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError, faDigits } from "../api";
import { checksThemselves, DEPARTMENTS } from "../jobs";
import { ErrorNote, Icon, useAction } from "./ui";

export interface StaffRow { userId: string; name: string; isOwner: boolean; isAdmin: boolean; jobs: string[] }

/** What one staff member may do, department by department. Only an admin sees this, and only an owner changes the admin level. The server refuses what the rules forbid and says why. */
export function JobsCard({ meId, owner }: { meId?: string; owner: boolean }) {
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [was, setWas] = useState<StaffRow | null>(null);   // as the server showed it when this person was picked
  const [admin, setAdmin] = useState(false);
  const [jobs, setJobs] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [saved, setSaved] = useState(false);
  const act = useAction();
  const load = useCallback(async () => { const rows = await api<StaffRow[]>("/api/admin/staff"); setStaff(rows); return rows; }, []);
  useEffect(() => { load().catch(act.setError); }, [load]);
  const show = (row: StaffRow | null) => { setWas(row); setAdmin(!!row?.isAdmin); setJobs(row?.jobs ?? []); };
  const toggle = (job: string) => { setSaved(false); setJobs((now) => (now.includes(job) ? now.filter((j) => j !== job) : [...now, job])); };
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!was) return;
    setSaved(false);
    await act.run(async () => {
      const again = async () => show((await load()).find((s) => s.userId === was.userId) ?? null);
      try {
        await api(`/api/admin/staff/${was.userId}/jobs`, { method: "PUT", json: { admin, jobs, was: { admin: was.isAdmin, jobs: was.jobs }, reason } });
      } catch (err) {
        if (err instanceof ApiError && err.code === "CHANGED_MEANWHILE") await again();   // the text asks to look again: show what is true now
        throw err;
      }
      setReason(""); setSaved(true); await again();
    });
  }
  return (
    <form onSubmit={save} className="card form-card">
      <h2><Icon name="shield" />دسترسی‌ها</h2>
      <ErrorNote error={act.error} />
      {saved && <div className="note ok" role="status">دسترسی‌ها ذخیره شد.</div>}
      <label className="field"><span>نفر</span>
        <select required disabled={act.busy} value={was?.userId ?? ""} onChange={(e) => { show(staff.find((s) => s.userId === e.target.value) ?? null); setReason(""); setSaved(false); act.setError(null); }}>
          <option value="">انتخاب کن</option>
          {staff.map((s) => <option key={s.userId} value={s.userId} disabled={s.userId === meId || s.isOwner}>{s.name}{s.userId === meId ? " (خودت)" : s.isOwner ? " (مالک)" : ""}</option>)}
        </select></label>
      {was && <>
        <label className="chip"><input type="checkbox" checked={admin} disabled={!owner || act.busy} onChange={() => { setSaved(false); setAdmin(!admin); }} />مدیر کل</label>
        <p className="muted small">مدیر کل همهٔ بخش‌ها را دارد{owner ? "" : "؛ فقط مالک می‌تواند آن را عوض کند"}.</p>
        {DEPARTMENTS.map((d) => {
          const manager = jobs.includes(`manager:${d.id}`), held = d.jobs.filter(([j]) => jobs.includes(j));
          const comes = new Set(held.flatMap(([, , needs]) => needs ?? [])), n = d.jobs.filter(([j]) => jobs.includes(j) || comes.has(j)).length;
          return <details key={`${was.userId}${d.id}`} className="jobs-dept">
            <summary>{d.name}<span className="muted small">{manager ? "مدیر این بخش" : faDigits(`${n} از ${d.jobs.length}`)}</span></summary>
            <fieldset className="chips" disabled={act.busy} aria-label={d.name}>
              <label className="chip"><input type="checkbox" checked={manager} onChange={() => toggle(`manager:${d.id}`)} />مدیر این بخش (همهٔ کارها، کارهای بعدی هم)</label>
              {d.jobs.map(([job, text]) => <label key={job} className="chip">
                <input type="checkbox" checked={manager || jobs.includes(job) || comes.has(job)} disabled={manager || comes.has(job)} onChange={() => toggle(job)} />{text}</label>)}
            </fieldset>
            {!manager && comes.size > 0 && <p className="muted small">کارهای قفل‌شده همراه یک کار دیگر می‌آیند.</p>}
          </details>;
        })}
        {checksThemselves(jobs) && !jobs.includes("manager:finance") && <div className="note warn" role="status">دو کار از این‌ها همدیگر را کنترل می‌کنند. اگر هر دو باید با یک نفر باشد، در دلیل بنویس چرا.</div>}
      </>}
      <label className="field"><span>دلیل</span>
        <input type="text" required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <button className="btn-primary" disabled={act.busy || !was}>ذخیره</button>
    </form>
  );
}
