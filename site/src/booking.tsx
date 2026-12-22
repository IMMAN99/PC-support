import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Button, Checkbox, Input, Modal, RadioGroup } from "glisse";
import fa from "./copy.fa.json";
import { Icon, Segmented, useSite } from "./lib";
import { useLive, usePortal } from "./live";
import { column, dateText, fmt, months, morningGone, noonOf, SLOTS, TOMAN, WEEK } from "./logic";
import { Contact, Privacy, Problem, useContact, useRequest, type Sent } from "./request";

const SERVICES = ["ssd", "thermal", "ram", "mobo", "other"], TICKS = ["charger", "backup", "passwords"];
export function Booking({ open, onOpenChange, service }: { open: boolean; onOpenChange: (o: boolean) => void; service: string | null }) {
  const { t, n, lang, open: show } = useSite(), { visitFee } = useLive(), portal = usePortal(), who = useContact("book");
  const { send, busy, gate } = useRequest(() => document.getElementById("book-phone")?.focus());
  const all = useMemo(() => months(), [open]);
  const [step, setStep] = useState(1), [picked, setPicked] = useState<string[]>([]), [other, setOther] = useState(""), [where, setWhere] = useState("office"), [address, setAddress] = useState("");
  const [month, setMonth] = useState(0), [day, setDay] = useState<number | null>(null), [slot, setSlot] = useState<keyof typeof SLOTS>("morning");
  const [error, setError] = useState<string | null>(null), [done, setDone] = useState<(Sent & { ok: true }) | null>(null), title = useRef<HTMLHeadingElement>(null);
  const [model, setModel] = useState(""), [ticks, setTicks] = useState<string[]>([]), [note, setNote] = useState("");
  useEffect(() => { if (open) { setStep(1); setNote(""); setError(null); setDone(null); setPicked(service ? [service] : []); setTicks([]); setMonth(0); choose(all[0].days.find((x) => x.ok)!.d); } }, [open, service]); // eslint-disable-line react-hooks/exhaustive-deps
  /** After 13:00 today has only its afternoon left. */
  const choose = (d: number) => { setDay(d); if (morningGone(d)) setSlot("afternoon"); };
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const date = day === null ? "" : `${fmt({ weekday: "long", day: "numeric", month: "long" }, lang).format(day)}، ${t(`booking.slot.${slot}`)}`.replace("،", lang === "fa" ? "،" : ",");
  const go = (to: number) => { setNote(""); setError(null); setStep(to); setTimeout(() => title.current?.focus()); };   // keyboard and screen reader follow the step
  const visit = where === "visit" && visitFee > 0;
  const next = () => {
    if (step === 1) { if (!picked.length) setNote(t("booking.toast.pickone")); else if (picked.includes("other") && other.trim().length < 4) setNote(t("booking.toast.other")); else if (where === "visit" && address.trim().length < 5) setNote(t("booking.toast.address")); else go(2); }
    else if (day !== null) go(3);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || step !== 3) return;
    setNote(""); setError(null);
    const wrong = who.check();
    if (wrong) return document.getElementById(wrong)?.focus();
    if (ticks.length < 3) return setNote(t("booking.toast.tickall"));
    const r = await send({ type: "onsite", ...who.value, category: SERVICES.filter((x) => picked.includes(x)).map((x) => (fa as Record<string, string>)[`booking.service.${x}.title`]).join("، ").slice(0, 200),   // Persian for the staff
      description: [model.trim() && `دستگاه: ${model.trim()}`, picked.includes("other") && `توضیح: ${other.trim()}`].filter(Boolean).join("\n").slice(0, 1000),
      preferredDate: dateText(day!), preferredSlot: SLOTS[slot], visitChoice: where, ...(where === "visit" && { address: address.trim() }) });
    if (r.ok) { setDone(r); setTimeout(() => title.current?.focus()); } else setError(r.error);
  };
  useEffect(() => { if (note) document.querySelector("dialog[open] .demo")?.scrollIntoView({ block: "nearest" }); }, [note]);
  const chosen = SERVICES.filter((x) => picked.includes(x)).map((x) => t(`booking.service.${x}.title`)).join(lang === "fa" ? "، " : ", ");
  const m = all[Math.min(month, all.length - 1)];
  const buy = portal && <a className="link" href={portal("/customer/credits")} target="_blank" rel="noopener noreferrer">{t("booking.visit.buy")}</a>;
  return <><Modal className="modal" size="lg" open={open} onOpenChange={onOpenChange} title={t("booking.aria")}
    footer={done ? <><Button onClick={() => show("track", `${done.code} ${done.last4}`)}>{t("booking.done.track")}</Button><Button variant="filled" onClick={() => onOpenChange(false)}>{t("booking.done.close")}</Button></> : <>{step > 1 && <Button onClick={() => go(step - 1)}>{t("booking.step2.back")}</Button>}
      {step < 3 ? <Button key="n" variant="filled" disabled={step === 2 && day === null} onClick={next}>{t(`booking.step${step}.next`)}</Button> : <Button key="s" variant="filled" type="submit" form="book-form" loading={busy}>{t("booking.submit")}</Button>}</>}>
    {done ? <div className="form sent">
      <Icon name="check" /><h3 ref={title} tabIndex={0}>{t("booking.done.title")}</h3>
      <p>{t(where === "visit" ? "booking.success.visit" : "booking.success.office")}</p>
      <p>{t("booking.done.code.label")} <b className="code" dir="ltr">{done.code}</b></p>
      {done.newPanel && <p>{t("booking.done.panel")}</p>}
      <dl className="sum"><dt>{t("booking.done.name.label")}</dt><dd>{who.value.name}</dd><dt>{t("booking.done.services.label")}</dt><dd>{chosen}</dd><dt>{t("booking.done.time.label")}</dt><dd>{date}</dd>
        {where === "office" && <><dt>{t("booking.done.office.label")}</dt><dd>{t("booking.done.office.address")}</dd></>}</dl>
      <ul className="ticks">{["charger", "passwords"].map((k) => <li key={k}><Icon name="check" />{t(`booking.done.tip.${k}`)}</li>)}</ul>
    </div> : <form id="book-form" className="form" onSubmit={submit} noValidate>
      <div><p className="fine">{t(`booking.step${step}.count`)}</p><h3 ref={title} tabIndex={-1}>{t(`booking.step${step}.title`)}</h3>{step < 3 && <p>{t(`booking.step${step}.lead`)}</p>}</div>
      {step === 1 && <>
        <div className="services">{SERVICES.map((s) => <label key={s}><Checkbox id={`book-${s}`} checked={picked.includes(s)} onCheckedChange={() => { setNote(""); setPicked(toggle(picked, s)); }} /><span><b>{t(`booking.service.${s}.title`)}</b><small>{t(`booking.service.${s}.text`)}</small></span></label>)}</div>
        {picked.includes("other") && <label><span>{t("booking.other.label")}</span><textarea id="book-other-text" rows={2} maxLength={500} placeholder={t("booking.other.placeholder")} value={other} onChange={(e) => { setOther(e.target.value); setNote(""); }} /></label>}
        <div className="group"><b>{t("booking.where.legend")}</b><RadioGroup aria-label={t("booking.where.legend")} value={where} onValueChange={setWhere} items={["office", "visit"].map((v) => ({ value: v, label: t(`booking.where.${v}`) }))} /></div>
        {visit && <div className="note"><p>{t("booking.visit.fee", { credits: visitFee, toman: `${n(visitFee * TOMAN)} ${t("unit.toman.word")}` })}</p>{buy}</div>}
        {where === "visit" && <label><span>{t("booking.address.label")} <small>({t("booking.where.visit.area")})</small></span><textarea id="book-address" rows={2} maxLength={300} placeholder={t("booking.address.placeholder")} value={address} onChange={(e) => { setAddress(e.target.value); setNote(""); }} /></label>}
      </>}
      {step === 2 && <>
        <div className="cal">
          <div className="cal-head"><Button className="back" icon={<Icon name="arrow" />} aria-label={t("booking.cal.prev.aria")} disabled={month === 0} onClick={() => setMonth(month - 1)} />
            <b aria-live="polite">{fmt({ month: "long" }, lang).format(m.at)} {fmt({ year: "numeric" }, lang).formatToParts(m.at).find((x) => x.type === "year")?.value}</b>
            <Button icon={<Icon name="arrow" />} aria-label={t("booking.cal.next.aria")} disabled={month >= all.length - 1} onClick={() => setMonth(month + 1)} /></div>
          <div className="grid" role="group" aria-label={t("booking.step2.title")}>
            {WEEK.map((w) => <span key={w} aria-hidden="true">{t(`booking.cal.day.${w}`)}</span>)}
            {m.days.map((x, i) => <button key={x.d} type="button" disabled={!x.ok} aria-pressed={day === x.d} aria-label={fmt({ weekday: "long", day: "numeric", month: "long" }, lang).format(x.d)} style={i === 0 ? { gridColumnStart: column(x.d) + 1 } : undefined} onClick={() => choose(x.d)}>
              {lang === "fa" ? n(x.n) : fmt({ day: "numeric" }, "en").format(x.d)}</button>)}
          </div>
          <p className="fine">{t("booking.step2.range")}</p>
        </div>
        <Segmented w={150} aria-label={t("booking.summary.time.label")} value={slot} onValueChange={(v) => setSlot(v as typeof slot)} items={["morning", "afternoon"].filter((v) => v === "afternoon" || day === null || !morningGone(day)).map((v) => ({ value: v, label: t(`booking.slot.${v}`) }))} />
        {day !== null && <p><b>{t("booking.cal.selected.label")}</b> {date} {day === noonOf(Date.now()) && <span className="flag">{t("booking.cal.today")}</span>}</p>}
      </>}
      {step === 3 && <>
        <div className="two">
          <Contact of={who} texts="booking" />
        </div>
        <label><span>{t("booking.model.label")}</span><Input id="book-model" maxLength={200} placeholder={t("booking.model.placeholder")} value={model} onValueChange={setModel} /></label>
        <div className="group"><b>{t(`booking.intake.title.${where}`)}</b>{TICKS.map((k) => <label className="tick" key={k}><Checkbox id={`book-${k}`} checked={ticks.includes(k)} onCheckedChange={() => { setNote(""); setTicks(toggle(ticks, k)); }} /><span><b>{t(`booking.intake.${k}.title`)}</b> {t(k === "charger" ? `booking.intake.charger.${where}` : `booking.intake.${k}.text`)}</span></label>)}</div>
        <dl className="sum"><dt>{t("booking.step1.selected")}</dt><dd>{chosen}</dd><dt>{t("booking.summary.time.label")}</dt><dd>{t("booking.summary.time", { date })}</dd><dt>{t("booking.summary.price.label")}</dt><dd>{visit ? t("booking.summary.price.visit", { credits: visitFee }) : t("booking.summary.price")} {visit && buy}</dd></dl>
        <Problem>{error && t(error)}</Problem>
        <Privacy />
      </>}
      <p className="demo" role="status">{busy ? t("humancheck.status") : note}</p>
    </form>}
  </Modal>{gate}</>;
}
