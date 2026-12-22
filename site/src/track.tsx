/* Tracking a request by its code and the last four digits of the mobile number. */
import { useEffect, useRef, useState } from "react";
import { Button, Input, Modal } from "glisse";
import { call, errorKey, type Failure } from "./api";
import { useSite } from "./lib";
import { fmt, latin } from "./logic";
import { Problem } from "./request";
import type { Show } from "./sections";

/** The customer's words for each status, and how far along the four steps it is (as the live page). */
const STATUS: Record<string, [string, number]> = { new: ["new", 1], assigned: ["assigned", 2], in_progress: ["inprogress", 3], waiting_customer: ["waiting", 3], escalated: ["escalated", 2], appointment_scheduled: ["appointment", 3], resolved: ["resolved", 4], cancelled: ["cancelled", 0] };
interface Found { status: string; publicNote: string | null; appointment: { kind: "office" | "onsite" | null; at: string | null } | null; urgentUntil: string | null; urgentMissed: boolean }

export function Track({ open, onOpenChange, find }: Show & { find: string | null }) {
  const { t, lang } = useSite();
  const [code, setCode] = useState(""), [last, setLast] = useState(""), [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null), [found, setFound] = useState<{ code: string; r: Found | null } | null>(null), result = useRef<HTMLDivElement>(null);
  const look = async (c: string, l: string) => {
    setError(null); setFound(null);
    const wrong = !c ? ["code", "track.toast.code"] : !/^\d{4}$/.test(l) ? ["last4", "track.toast.last4"] : null;
    if (wrong) { setError(wrong[1]); return document.getElementById(`track-${wrong[0]}`)?.focus(); }
    setBusy(true);
    try {
      const r = await call("/api/requests/track", { code: c, last4: l }, true);
      if (r.status === 200 || r.status === 404) setFound({ code: c, r: r.status === 200 && r.data && Object.hasOwn(STATUS, r.data.status) ? r.data : null });
      else setError(errorKey(r));
    } catch (e) { setError(errorKey(null, e as Failure)); }
    finally { setBusy(false); }
  };
  useEffect(() => { const [c, l] = open && find ? find.split(" ") : []; if (l) { setCode(c); setLast(l); void look(c, l); } }, [open, find]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (found) result.current?.scrollIntoView({ block: "nearest" }); }, [found]);
  // tracking has its own words for "no answer"
  const say = error && (["api.error.connection", "api.error.timeout", "api.error.unavailable"].includes(error) ? "track.error.unreachable" : error);
  const r = found?.r, [status, step] = r ? STATUS[r.status] : ["", 0];
  const day = (at: string) => fmt({ weekday: "long", day: "numeric", month: "long" }, lang).format(new Date(at)), hour = (at: string) => fmt({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, lang).format(new Date(at));
  return <Modal className="modal" size="lg" open={open} onOpenChange={(o) => { if (!o) { setFound(null); setError(null); } onOpenChange(o); }} title={t("track.title")}
    footer={<Button variant="filled" type="submit" form="track-form" loading={busy}>{t("track.submit")}</Button>}>
    <form id="track-form" className="form" noValidate onSubmit={(e) => { e.preventDefault(); if (!busy) void look(latin(code).trim().toUpperCase(), latin(last).trim()); }}>
      <p>{t("track.lead")}</p>
      <div className="two">
        <label><span>{t("track.code.aria")}</span><Input id="track-code" dir="ltr" autoComplete="off" placeholder={t("track.code.placeholder")} value={code} onValueChange={setCode} /></label>
        <label><span>{t("track.last4.aria")}</span><Input id="track-last4" dir="ltr" inputMode="numeric" autoComplete="off" maxLength={4} placeholder={t("track.last4.placeholder")} value={last} onValueChange={setLast} /></label>
      </div>
      <Problem>{say && t(say)}</Problem>
      <div ref={result} aria-live="polite" className="form">{busy && <p className="fine">{t("humancheck.status")}</p>}
        {found && !r && <><h3>{t("track.notfound.badge")}</h3><p>{t("track.notfound.text")}</p></>}
        {found && r && <>
          <h3>{t("track.result.title", { code: found.code })}</h3><p><b className="flag">{t(`track.status.${status}`)}</b></p>
          {step > 0 && <ol className="steps4">{[1, 2, 3, 4].map((i) => <li key={i} className={i < step || step === 4 ? "past" : undefined} aria-current={i === step ? "step" : undefined}>{t(`track.step.label${i}`)}</li>)}</ol>}
          {(r.urgentUntil || r.urgentMissed) && <p><b>{r.urgentUntil ? t("track.urgent.waiting", { time: hour(r.urgentUntil) }) : t("track.urgent.missed")}</b></p>}
          {r.appointment?.at && <p><b>{t("track.result.appointment.label")}</b> {[r.appointment.kind && t(`track.kind.${r.appointment.kind}`), day(r.appointment.at), hour(r.appointment.at)].filter(Boolean).join(" · ")}</p>}
          <p><b>{t("track.result.notes.label")}</b> {r.publicNote || "—"}</p>
        </>}</div>
    </form>
  </Modal>;
}
