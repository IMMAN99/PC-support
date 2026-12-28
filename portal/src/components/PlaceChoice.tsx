import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { VISIT } from "../fa";
import type { Profile } from "../pages/CustomerInfo";
import { CreditCheck, RefusalNote } from "./CreditCheck";
import { DayPicker, type Choice } from "./DayPicker";
import { PlaceMap, type Point } from "./PlaceMap";
import { useAction } from "./ui";

/** What the customer gets while a handover waits for them (backend customer.controller.ts). */
export interface Handover { text?: string; fee?: number; officeOnly?: boolean }
const n = (v: number) => v.toLocaleString("fa-IR");

/** The technician says this needs in-person service: the customer reads why, chooses office or home and the day, agrees and sends, or says no (services design §7).
 *  `offer`: an office visit that staff offer to make at home; the customer agrees or stays with the office. */
export function PlaceChoice({ code, handover, offer, creditToman, reload }: { code: string; handover: Handover; offer?: boolean; creditToman: number; reload: () => Promise<unknown> }) {
  const act = useAction();
  const [place, setPlace] = useState(offer ? "visit" : "office");
  const [f, setF] = useState({ address: "", neighbourhood: "", note: "" });
  const [point, setPoint] = useState<Point | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [refusing, setRefusing] = useState(false);
  const [known, setKnown] = useState<boolean | null>(null);
  useEffect(() => { api<Profile>("/api/customer/me").then((x) => setF((o) => ({ ...o, address: o.address || (x.address ?? "") }))).catch(() => {}); }, []); // only a help
  const fee = handover.fee ?? 0, home = place === "visit" && !handover.officeOnly, short = home && fee > 0 && known === true;
  useEffect(() => setAgreed(false), [home, fee]); // the sentence they agreed to is another one now
  const post = (path: string, json: object = {}) => act.run(async () => {
    try { await api(`/api/customer/requests/${code}/${path}`, { method: "POST", json }); }
    catch (e) { if (e instanceof ApiError && /^(COST_CHANGED|STATUS_CHANGED|OFFICE_ONLY)/.test(e.code)) await reload(); throw e; }
    await reload();
  });
  const send = (e: FormEvent) => { e.preventDefault(); void post(offer ? "home" : "place", { ...(offer ? {} : { place: home ? "visit" : "office" }), ...choice, agreed, note: f.note.trim() || undefined,
    ...(home ? { address: f.address.trim(), neighbourhood: f.neighbourhood.trim(), location: point ?? undefined, cost: fee } : {}) }); };
  return (
    <form className="card" onSubmit={send}>
      <h2>{offer ? "پیشنهاد آمدن کارشناس" : "کارشناس می‌گوید این مشکل حضوری حل می‌شود"}</h2>
      <p className="note user-text">{offer ? "کارشناس پیشنهاد می‌کند پیش تو بیاید. اگر موافقی نشانی و روز را بنویس و هزینه را تأیید کن." : handover.text}</p>
      {!offer && <fieldset className="chips">
        <legend>کجا بررسی شود؟</legend>
        {Object.entries(VISIT).map(([k, v]) => <label key={k} className="chip">
          <input type="radio" name="place" value={k} checked={(home ? "visit" : "office") === k} disabled={k === "visit" && handover.officeOnly} onChange={() => setPlace(k)} />{v}</label>)}
      </fieldset>}
      {handover.officeOnly && <p className="small" role="status">این کار فقط در دفتر انجام می‌شود.</p>}
      {home && <>
        {fee > 0 && <><p className="note">هزینهٔ آمدن کارشناس {n(fee)} اعتبار ({n(fee * creditToman)} تومان) است. با فرستادن این فرم نگه داشته می‌شود و وقتی کارشناس رسید برداشته می‌شود. اگر پیش از آن درخواست لغو شود، برمی‌گردد؛ اگر در زمان ویزیت نباشی، برنمی‌گردد. هزینهٔ خود کار جداست.</p>
          <CreditCheck fee={fee} error={act.error} onKnown={setKnown} other={offer ? undefined : { label: VISIT.office, onPick: () => { setPlace("office"); act.setError(null); document.querySelector<HTMLElement>("input[name=place][value=office]")?.focus(); } }} /></>}
        <PlaceMap address={f.address} onAddress={(address) => setF((o) => ({ ...o, address }))} neighbourhood={f.neighbourhood} onNeighbourhood={(neighbourhood) => setF((o) => ({ ...o, neighbourhood }))} onPoint={setPoint} />
        <label className="field"><span>محله</span>
          <input type="text" required minLength={2} maxLength={60} value={f.neighbourhood} onChange={(e) => setF({ ...f, neighbourhood: e.target.value })} /></label>
        <label className="field"><span>نشانی</span><span className="muted small">فعلاً فقط داخل تهران می‌آییم.</span>
          <textarea required minLength={5} maxLength={300} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
      </>}
      <DayPicker value={choice} onChange={setChoice} refresh={act.error} />
      <label className="field"><span>توضیح تو (اختیاری)</span>
        <textarea className="user-text" maxLength={1000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
      <label className="check"><input type="checkbox" required checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <span>{offer ? (fee > 0 ? `با آمدن کارشناس موافقم و هزینهٔ آمدن (${n(fee)} اعتبار) را قبول دارم.` : "با آمدن کارشناس موافقم.") : home ? `توضیح کارشناس را خواندم${fee > 0 ? ` و هزینهٔ آمدن (${n(fee)} اعتبار) را قبول دارم` : ""}. ممکن است کارشناس دیگری بیاید.` : "توضیح کارشناس را خواندم و دستگاه را به دفتر می‌آورم."}</span></label>
      <RefusalNote error={act.error} known={known} />
      <div className="row-actions">
        <button className="btn-primary" disabled={act.busy || !choice || !agreed || short}>{offer ? "موافقم؛ کارشناس بیاید" : "فرستادن درخواست حضوری"}</button>
        {offer ? <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => void post("stay-office")}>در دفتر می‌مانم</button> : <button type="button" className="btn-ghost" aria-expanded={refusing} onClick={() => setRefusing(!refusing)}>خدمات حضوری نمی‌خواهم</button>}
      </div>
      {!choice && <p className="why">اول روز را از تقویم انتخاب کن.</p>}
      {short && <p className="why">اعتبارت کافی نیست.</p>}
      {refusing && <div className="action-panel" role="group" aria-label="خدمات حضوری نمی‌خواهم">
        <p className="small">می‌توانی دوباره کمک آنلاین بگیری یا درخواست را ببندی. خدمت‌هایی که تمام شده‌اند سر جایشان می‌مانند.</p>
        <div className="row-actions">
          <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => void post("online")}>ادامهٔ کمک آنلاین</button>
          <button type="button" className="btn-danger-link" disabled={act.busy} onClick={() => void post("close")}>بستن درخواست</button>
        </div>
      </div>}
    </form>
  );
}
