import { useCallback, useEffect, useState } from "react";
import { api, faDigits, isoToJalali, latinDigits, tehranIso } from "../api";
import { ErrorNote, JalaliDateFilter, useAction, useConfirm } from "../components/ui";
import { usePermissions, useSession } from "../session";

/** «کدها»: growth makes a gift code, finance starts it (design: claude/Poshtiban_PC_Discount_Codes_Design.md). Draft wording. */
interface Code { id: string; code: string; name: string; percent: number; maxGift: number; minCredits: number; startsAt: string; lastDay: string; maxUses: number; madeBy: string; madeByName: string | null; startedByName: string | null;
  startedAt: string | null; state: "waiting" | "planned" | "running" | "ended"; used: number; left: number; givenCredits: number; maxCostToman: number }
const n = (v: number) => v.toLocaleString("fa-IR");
const day = (iso: string) => faDigits(isoToJalali(iso));   // with the year: a code may run for one
const EMPTY = { code: "", name: "", percent: "", maxGift: "", minCredits: "30", maxUses: "", from: "", to: "" };
const NUMBERS: ["percent" | "maxGift" | "minCredits" | "maxUses", (maxPercent: number) => string][] = [["percent", (p) => `درصد اعتبار بیشتر (۱ تا ${n(p)})`], ["maxGift", () => "بیشترین اعتبار هدیه در هر خرید (۱ تا ۳۰۰)"],
  ["minCredits", () => "کمترین خرید (۳۰ تا ۳٬۰۰۰ اعتبار)"], ["maxUses", () => "تعداد استفاده (۱ تا ۱۰٬۰۰۰)"]];
const offerOf = (c: Code) => `${n(c.percent)}٪ اعتبار بیشتر، تا ${n(c.maxGift)} اعتبار · خرید از ${n(c.minCredits)} اعتبار · ${n(c.maxUses)} بار · از ${day(tehranIso(Date.parse(c.startsAt)))} تا پایان ${day(c.lastDay)}`;

export function AdminCodes() {
  const { can } = usePermissions(), { me } = useSession(), { confirm, dialog } = useConfirm();
  const [codes, setCodes] = useState<Code[] | null>(null), [limits, setLimits] = useState<{ maxPercent: number; costPerCredit: number } | null>(null), [error, setError] = useState<unknown>(null);
  const [f, setF] = useState(EMPTY), [made, setMade] = useState(""), [round, setRound] = useState(0);
  const making = useAction(), act = useAction();
  const load = useCallback(() => { api<Code[]>("/api/admin/codes").then(setCodes).catch(setError); }, []);
  useEffect(() => { load(); api<typeof limits>("/api/admin/codes/limits").then(setLimits).catch(setError); }, [load]);

  const make = () => void making.run(async () => {
    setMade("");
    const r = await api<{ code: string }>("/api/admin/codes", { method: "POST", json: { ...f, ...Object.fromEntries(NUMBERS.map(([k]) => [k, Number(f[k])])) } });
    setF(EMPTY); setRound(round + 1); setMade(r.code); load();
  });
  const step = (c: Code, path: "start" | "stop") => void act.run(async () => {
    try { await api(`/api/admin/codes/${c.id}/${path}`, { method: "POST", json: {} }); } finally { load(); }
  });
  const start = async (c: Code) => {
    if (await confirm({ title: `کد ${c.code} شروع شود؟`, message: `${offerOf(c)} · بیشترین هزینه برای شرکت: ${n(c.maxCostToman)} تومان. بعد از شروع عوض نمی‌شود؛ فقط می‌شود تمامش کرد.`, confirmLabel: "شروع کد" })) step(c, "start");
  };
  const stop = async (c: Code) => {
    if (await confirm({ title: `کد ${c.code} تمام شود؟`, message: "دیگر کسی نمی‌تواند از آن استفاده کند و دوباره شروع نمی‌شود. کسی که همین حالا در حال پرداخت است هدیه‌اش را می‌گیرد.", confirmLabel: "پایان دادن", destructive: true })) step(c, "stop");
  };
  const STATE = { waiting: ["tone-wait", () => "منتظر شروع"], planned: ["tone-appt", (c: Code) => `از ${day(tehranIso(Date.parse(c.startsAt)))}`], running: ["tone-ok", () => "در جریان"], ended: ["tone-cancel", () => "تمام شد"] } as const;
  const cost = Number(f.maxUses) * Number(f.maxGift) * (limits?.costPerCredit ?? 0);

  return <main className="wide">
    <h1>کدها</h1>
    <p className="muted">با کد هدیه، مشتری با همان قیمت اعتبار بیشتری می‌گیرد. هر شمارهٔ موبایل از هر کد یک بار استفاده می‌کند.</p>
    <ErrorNote error={error} />
    {can("codes.prepare") && <form className="card" onSubmit={(e) => { e.preventDefault(); make(); }}>
      <h2>کد تازه</h2>
      <div className="grid2">
        <label className="field"><span>کد (۴ تا ۲۰ حرف انگلیسی و عدد)</span><input dir="ltr" autoCapitalize="characters" autoComplete="off" required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></label>
        <label className="field"><span>نام</span><input required maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        {NUMBERS.map(([k, label]) => <label className="field" key={k}><span>{label(limits?.maxPercent ?? 25)}</span>
          <input inputMode="numeric" required value={faDigits(f[k])} onChange={(e) => setF({ ...f, [k]: latinDigits(e.target.value).replace(/[^\d]/g, "") })} /></label>)}
        <JalaliDateFilter key={`from${round}`} strict label="از روز" value={f.from} onChange={(from) => setF((x) => ({ ...x, from }))} />
        <JalaliDateFilter key={`to${round}`} strict label="تا پایان روز" value={f.to} onChange={(to) => setF((x) => ({ ...x, to }))} />
      </div>
      {cost > 0 && <p role="status">بیشترین هزینه برای شرکت: <strong>{n(cost)} تومان</strong> <span className="muted small">(سهم کارشناس، اگر همهٔ هدیه‌ها گرفته و خرج شود)</span></p>}
      <ErrorNote error={making.error} />
      {made && <p className="note ok" role="status">کد <bdi className="mono">{made}</bdi> ساخته شد. حالا باید همکار دیگری شروعش کند.</p>}
      <button className="btn btn-primary" disabled={making.busy || !f.from || !f.to}>ساخت کد</button>
    </form>}
    <ErrorNote error={act.error} />
    {codes && (codes.length ? <ul className="plain">{codes.map((c) => <li key={c.id} className="card onsite-row">
      <div className="spread"><h2><bdi className="mono">{c.code}</bdi></h2><span className={`badge ${STATE[c.state][0]}`}>{STATE[c.state][1](c)}</span></div>
      <p className="user-text">{faDigits(c.name)}</p>
      <p>{offerOf(c)}</p>
      <p>{n(c.used)} خرید · {n(c.givenCredits)} اعتبار هدیه داده شد{c.state === "ended" ? "" : ` · ${n(c.left)} بار مانده`}</p>
      {c.state !== "ended" && <p className="muted small">بیشترین هزینهٔ باقی‌مانده: {n(c.maxCostToman)} تومان</p>}
      <p className="muted small">ساخت: <span className="user-text">{c.madeByName ?? "—"}</span>{c.startedAt && <> · شروع: <span className="user-text">{c.startedByName ?? "—"}</span></>}</p>
      {c.state !== "ended" && <div className="row-actions">
        {c.state === "waiting" && can("codes.start") && (c.madeBy !== me?.id || me?.isOwner ? <button type="button" className="btn btn-primary" disabled={act.busy} onClick={() => void start(c)}>شروع کد</button>
          : <span className="muted small">خودت ساخته‌ای؛ کس دیگری باید شروعش کند.</span>)}
        <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => void stop(c)}>پایان دادن</button>
      </div>}
    </li>)}</ul> : <p className="muted">هنوز کدی ساخته نشده.</p>)}
    {dialog}
  </main>;
}
