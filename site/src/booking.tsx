import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Button, Checkbox, Input, Modal, RadioGroup } from "glisse";
import { Icon, isMobile, Segmented, useSite, type Lang } from "./lib";

const SERVICES = ["ssd", "thermal", "ram", "mobo", "other"], TICKS = ["charger", "backup", "passwords"], WEEK = ["sat", "sun", "mon", "tue", "wed", "thu", "fri"];
const DAY = 86_400_000;
const fmt = (o: Intl.DateTimeFormatOptions, lang: Lang | "num") => new Intl.DateTimeFormat(lang === "fa" ? "fa-IR-u-ca-persian" : lang === "en" ? "en-US" : "en-US-u-ca-persian-nu-latn", { timeZone: "Asia/Tehran", ...o });
const part = (d: number, p: "year" | "month" | "day") => Number(fmt({ year: "numeric", month: "numeric", day: "numeric" }, "num").formatToParts(d).find((x) => x.type === p)!.value);
const column = (d: number) => WEEK.indexOf(fmt({ weekday: "short" }, "en").format(d).toLowerCase());

/** Jalali months that hold tomorrow to two months ahead (as the live page: Saturday to Wednesday only). */
function months() {
  const noon = Math.floor((Date.now() + 3.5 * 3_600_000) / DAY) * DAY + 8.5 * 3_600_000;   // 12:00 in Tehran today
  const first = noon + DAY, last = noon + 60 * DAY, out: { key: string; at: number; days: { d: number; n: number; ok: boolean }[] }[] = [];
  for (let d = noon - (part(noon, "day") - 1) * DAY; d <= last || part(d, "day") !== 1; d += DAY) {
    const key = `${part(d, "year")}-${part(d, "month")}`;
    if (out.at(-1)?.key !== key) out.push({ key, at: d, days: [] });
    out.at(-1)!.days.push({ d, n: part(d, "day"), ok: d >= first && d <= last && column(d) < 5 });
  }
  return out.filter((m) => m.days.some((x) => x.ok));
}

export function Booking({ open, onOpenChange, service }: { open: boolean; onOpenChange: (o: boolean) => void; service: string | null }) {
  const { t, n, lang } = useSite();
  const all = useMemo(months, [open]);
  const [step, setStep] = useState(1), [picked, setPicked] = useState<string[]>([]), [other, setOther] = useState(""), [where, setWhere] = useState("office"), [address, setAddress] = useState("");
  const [month, setMonth] = useState(0), [day, setDay] = useState<number | null>(null), [slot, setSlot] = useState("morning");
  const [name, setName] = useState(""), [phone, setPhone] = useState(""), [model, setModel] = useState(""), [ticks, setTicks] = useState<string[]>([]), [note, setNote] = useState("");
  useEffect(() => { if (open) { setStep(1); setNote(""); setPicked(service ? [service] : []); setTicks([]); setDay(null); setMonth(0); } }, [open, service]);
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const date = day === null ? "" : `${fmt({ weekday: "long", day: "numeric", month: "long" }, lang).format(day)}، ${t(`booking.slot.${slot}`)}`.replace("،", lang === "fa" ? "،" : ",");
  const go = (to: number) => { setNote(""); setStep(to); };
  const next = () => {
    if (step === 1) { if (!picked.length) setNote(t("booking.toast.pickone")); else if (picked.includes("other") && other.trim().length < 3) setNote(t("booking.toast.other")); else if (where === "visit" && address.trim().length < 5) setNote(t("booking.toast.address")); else go(2); }
    else if (day !== null) go(3);
  };
  const submit = (e: FormEvent) => { e.preventDefault(); if (!isMobile(phone)) setNote(t("form.phone.invalid")); else if (ticks.length < 3) setNote(t("booking.toast.tickall")); else setNote(t("demo.note")); };
  useEffect(() => { if (note) document.querySelector("dialog[open] .demo")?.scrollIntoView({ block: "nearest" }); }, [note]);
  const m = all[Math.min(month, all.length - 1)];
  return <Modal className="modal" size="lg" open={open} onOpenChange={onOpenChange} title={t("booking.aria")}
    footer={<>{step > 1 && <Button onClick={() => go(step - 1)}>{t("booking.step2.back")}</Button>}
      {step < 3 ? <Button key="n" variant="filled" disabled={step === 2 && day === null} onClick={next}>{t(`booking.step${step}.next`)}</Button> : <Button key="s" variant="filled" type="submit" form="book-form">{t("booking.submit")}</Button>}</>}>
    <form id="book-form" className="form" onSubmit={submit} noValidate>
      <div><p className="fine">{t(`booking.step${step}.count`)}</p><h3>{t(`booking.step${step}.title`)}</h3>{step < 3 && <p>{t(`booking.step${step}.lead`)}</p>}</div>
      {step === 1 && <>
        <div className="services">{SERVICES.map((s) => <label key={s}><Checkbox checked={picked.includes(s)} onCheckedChange={() => { setNote(""); setPicked(toggle(picked, s)); }} /><span><b>{t(`booking.service.${s}.title`)}</b><small>{t(`booking.service.${s}.text`)}</small></span></label>)}</div>
        {picked.includes("other") && <label><span>{t("booking.other.label")}</span><textarea rows={2} maxLength={500} placeholder={t("booking.other.placeholder")} value={other} onChange={(e) => { setOther(e.target.value); setNote(""); }} /></label>}
        <div className="group"><b>{t("booking.where.legend")}</b><RadioGroup aria-label={t("booking.where.legend")} value={where} onValueChange={setWhere} items={["office", "visit"].map((v) => ({ value: v, label: t(`booking.where.${v}`) }))} /></div>
        {where === "visit" && <label><span>{t("booking.address.label")} <small>({t("booking.where.visit.area")})</small></span><textarea rows={2} maxLength={300} placeholder={t("booking.address.placeholder")} value={address} onChange={(e) => { setAddress(e.target.value); setNote(""); }} /></label>}
      </>}
      {step === 2 && <>
        <div className="cal">
          <div className="cal-head"><Button className="back" icon={<Icon name="arrow" />} aria-label={t("booking.cal.prev.aria")} disabled={month === 0} onClick={() => setMonth(month - 1)} />
            <b aria-live="polite">{fmt({ month: "long" }, lang).format(m.at)} {fmt({ year: "numeric" }, lang).formatToParts(m.at).find((x) => x.type === "year")?.value}</b>
            <Button icon={<Icon name="arrow" />} aria-label={t("booking.cal.next.aria")} disabled={month >= all.length - 1} onClick={() => setMonth(month + 1)} /></div>
          <div className="grid" role="group" aria-label={t("booking.step2.title")}>
            {WEEK.map((w) => <span key={w} aria-hidden="true">{t(`booking.cal.day.${w}`)}</span>)}
            {m.days.map((x, i) => <button key={x.d} type="button" disabled={!x.ok} aria-pressed={day === x.d} aria-label={fmt({ weekday: "long", day: "numeric", month: "long" }, lang).format(x.d)} style={i === 0 ? { gridColumnStart: column(x.d) + 1 } : undefined} onClick={() => setDay(x.d)}>
              {lang === "fa" ? n(x.n) : fmt({ day: "numeric" }, "en").format(x.d)}</button>)}
          </div>
          <p className="fine">{t("booking.step2.range")}</p>
        </div>
        <Segmented w={150} aria-label={t("booking.summary.time.label")} value={slot} onValueChange={setSlot} items={["morning", "afternoon"].map((v) => ({ value: v, label: t(`booking.slot.${v}`) }))} />
        {day !== null && <p><b>{t("booking.cal.selected.label")}</b> {date}</p>}
      </>}
      {step === 3 && <>
        <div className="two">
          <label><span>{t("booking.name.label")}</span><Input autoComplete="name" placeholder={t("booking.name.placeholder")} value={name} onValueChange={setName} /></label>
          <label><span>{t("booking.phone.label")}</span><Input dir="ltr" inputMode="tel" autoComplete="tel" placeholder={t("booking.phone.placeholder")} value={phone} onValueChange={(v) => { setPhone(v); setNote(""); }} /></label>
        </div>
        <label><span>{t("booking.model.label")}</span><Input placeholder={t("booking.model.placeholder")} value={model} onValueChange={setModel} /></label>
        <div className="group"><b>{t(`booking.intake.title.${where}`)}</b>{TICKS.map((k) => <label className="tick" key={k}><Checkbox checked={ticks.includes(k)} onCheckedChange={() => { setNote(""); setTicks(toggle(ticks, k)); }} /><span><b>{t(`booking.intake.${k}.title`)}</b> {t(k === "charger" ? `booking.intake.charger.${where}` : `booking.intake.${k}.text`)}</span></label>)}</div>
        <dl className="sum"><dt>{t("booking.step1.selected")}</dt><dd>{picked.map((s) => t(`booking.service.${s}.title`)).join(lang === "fa" ? "، " : ", ")}</dd><dt>{t("booking.summary.time.label")}</dt><dd>{t("booking.summary.time", { date })}</dd><dt>{t("booking.summary.price.label")}</dt><dd>{t("booking.summary.price")}</dd></dl>
      </>}
      <p className="demo" role="status">{note}</p>
    </form>
  </Modal>;
}
