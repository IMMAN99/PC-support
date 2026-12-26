import { useCallback, useEffect, useRef, useState } from "react";
import { api, faDate } from "../api";
import { ErrorNote, Icon, useAction } from "./ui";

type PlanKey = "home" | "office";
interface PlanInfo { credits: number; off: number; devices: number; priceToman: number }
interface Plan {
  active: { plan: PlanKey; startsAt: string; endsAt: string; devices: string[]; devicesChangeLeft: number; priorityUsed: number; priorityLimit: number; planCreditsLeft: number } | null;
  paidAhead: { plan: PlanKey; startsAt: string }[];
  plans: Record<PlanKey, PlanInfo>;
}
interface Device { id: string; label: string; remoteId: string | null }

const NAME: Record<PlanKey, string> = { home: "خانگی", office: "دفتر" };
const n = (v: number) => v.toLocaleString("fa-IR");
/** Same normalizing as the server (backend/src/jobs/jobs.ts normDevice): no spaces, lower case. */
const norm = (v: string) => v.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/\s+/g, "").toLowerCase();

/** «طرح ماهانه» on «اعتبار من» (design: claude/Poshtiban_PC_Plans_Subscriptions_Design.md §12). */
export function PlanCard({ preselect }: { preselect?: string | null }) {
  const [p, setP] = useState<Plan | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const buy = useAction(), save = useAction();
  const ref = useRef<HTMLElement>(null);
  const load = useCallback(() => {
    api<Plan>("/api/customer/plan").then((r) => { setP(r); setChosen(r?.active?.devices ?? []); }).catch(setError);
    // only IDs the server accepts (normDevice: 4–40 of a-z, 0-9, -), so a listed computer can always be saved
    api<{ devices?: Device[] }>("/api/customer/me").then((m) => setDevices((m?.devices ?? []).filter((d) => d.remoteId && /^[a-z0-9-]{4,40}$/.test(norm(d.remoteId))))).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  useEffect(() => { if (p?.plans && preselect) ref.current?.scrollIntoView?.({ block: "start" }); }, [p, preselect]);

  if (!p?.plans) return error ? <ErrorNote error={error} /> : null;
  const pay = (plan: PlanKey) => void buy.run(async () => {
    const r = await api<{ redirectUrl: string }>("/api/customer/payments", { method: "POST", json: { plan, amountToman: p.plans[plan].priceToman } })
      .catch((e) => { load(); throw e; }); // a price changed meanwhile: the new one shows, and the next press sends it
    window.location.assign(r.redirectUrl);
  });
  const saveDevices = () => void save.run(async () => {
    await api("/api/customer/plan/devices", { method: "PUT", json: { devices: chosen } });
    load();
  });
  const a = p.active;
  const limit = a ? p.plans[a.plan].devices : 0;
  const toggle = (id: string) => setChosen((c) => c.includes(id) ? c.filter((x) => x !== id) : [...c, id]);

  return (
    <section className="card" id="plan" ref={ref}>
      <h2><Icon name="list" />طرح ماهانه</h2>
      {a ? <>
        <p><strong>طرح {NAME[a.plan]}</strong> · تا {faDate(a.endsAt)}</p>
        <p>اعتبار طرح: {n(a.planCreditsLeft)} · اولویت: {n(a.priorityUsed)} از {n(a.priorityLimit)}</p>
        {p.paidAhead.length > 0 && <p className="muted small">{n(p.paidAhead.length)} ماه بعد پرداخت شده است.</p>}
        <p className="muted small">اعتبار باقی‌ماندهٔ هر ماه فقط یک ماه دیگر می‌ماند.</p>
        <p className="muted small">{n(p.plans[a.plan].priceToman)} تومان در ماه</p>
        <div className="row-actions">
          <button type="button" className="btn btn-primary" disabled={buy.busy} onClick={() => pay(a.plan)}>تمدید</button>
          {a.plan === "home" && !p.paidAhead.length && <><button type="button" className="btn-ghost" disabled={buy.busy} onClick={() => pay("office")}>ارتقا به طرح دفتر</button><span className="muted small">{n(p.plans.office.priceToman)} تومان در ماه</span></>}
        </div>
        <h3>رایانه‌های طرح</h3>
        <p className="muted small">تا {n(limit)} رایانه از «دستگاه‌های من». {a.devices.length && !a.devicesChangeLeft ? "این ماه دیگر نمی‌توانی آن‌ها را عوض کنی." : "یک بار در ماه می‌توانی آن‌ها را عوض کنی."}</p>
        {devices.length ? <ul className="plain">{devices.map((d) => { const id = norm(d.remoteId!); return <li key={d.id}>
          <label className="chip"><input type="checkbox" checked={chosen.includes(id)} onChange={() => toggle(id)} />{d.label}</label>
        </li>; })}</ul> : <p className="muted">اول در «اطلاعات من» رایانه‌ای با شناسهٔ ریموت اضافه کن.</p>}
        <button type="button" className="btn-ghost" disabled={save.busy || !devices.length} onClick={saveDevices}>ذخیره</button>
        <ErrorNote error={save.error} />
      </> : <>
        <p className="muted small">هر ماه اعتبار، بررسی رایگان در هر درخواست از رایانه‌های طرح، و درخواست فوری رایگان و نوبت جلوتر در صف، تا ۴ بار در ماه.</p>
        <ul className="plain credit-packs">{(["home", "office"] as PlanKey[]).map((k) => <li key={k} className={`card${preselect === k ? " is-selected" : ""}`}>
          <strong>طرح {NAME[k]}</strong>
          <span>{n(p.plans[k].priceToman)} تومان در ماه</span>
          <span className="muted small">{n(p.plans[k].credits)} اعتبار · تا {n(p.plans[k].devices)} رایانه</span>
          <button type="button" className={preselect === k ? "btn btn-primary" : "btn-ghost"} disabled={buy.busy} onClick={() => pay(k)}>خرید طرح</button>
        </li>)}</ul>
      </>}
      <ErrorNote error={buy.error} />
    </section>
  );
}
