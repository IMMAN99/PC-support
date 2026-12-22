/* The remote request window. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Checkbox, Input, Modal, Select } from "glisse";
import { PORTAL } from "./api";
import { go } from "./App";
import fa from "./copy.fa.json";
import { Icon, useSite } from "./lib";
import { useLive, type Presence } from "./live";
import { isMobile, latin, TOMAN } from "./logic";
import { useRequest, type Sent } from "./request";
import { AppLink, type Show } from "./sections";

const OS = ["win10", "win7", "mac", "linux", "other"], KIND = ["windows", "network", "software", "security", "drivers", "backup", "other"], CHANNEL = ["phone", "whatsapp", "telegram", "bale"];
/** The server and the staff pages read these labels in Persian, whatever language the page shows. */
const persian = (key: string) => (fa as Record<string, string>)[key];
type Bad = Partial<Record<"name" | "phone" | "consent", string>>;

export function RemoteForm({ open, onOpenChange }: Show) {
  const { t, n, digits, lang, open: show } = useSite(), { presence, session, signOut } = useLive();
  const [name, setName] = useState(""), [phone, setPhone] = useState(""), [os, setOs] = useState("win10"), [kind, setKind] = useState("windows");
  const [tool, setTool] = useState("anydesk"), [channel, setChannel] = useState("phone"), [problem, setProblem] = useState(""), [ok, setOk] = useState(false), [urgent, setUrgent] = useState(false);
  const [bad, setBad] = useState<Bad>({}), [error, setError] = useState<string | null>(null), [short, setShort] = useState(false);
  const [done, setDone] = useState<(Sent & { ok: true; minutes: number }) | null>(null);
  const { send, busy, gate } = useRequest(() => document.getElementById("remote-phone")?.focus());
  // a ticked offer keeps its words through a failed look at the server, so the choice is never dropped silently
  const offer = useRef<Presence | null>(null), title = useRef<HTMLHeadingElement>(null), alert = useRef<HTMLDivElement>(null), was = useRef(session);
  if (presence || !urgent) offer.current = presence;
  const canUrge = urgent || (!!offer.current && offer.current.freeNow > 0 && offer.current.urgentFeeCredits > 0);

  useEffect(() => {
    const old = was.current; was.current = session;
    if (session) { setPhone(digits(session.phone)); if (session.name) setName((v) => v.trim() ? v : session.name); }
    // the next person on a shared computer must not see what the session filled in; what the visitor typed stays
    else if (old) { setPhone((v) => latin(v) === old.phone ? "" : v); setName((v) => old.name && v === old.name ? "" : v); }
  }, [session, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (done) title.current?.focus(); }, [done]);
  useEffect(() => { if (error || short) alert.current?.scrollIntoView({ block: "center" }); }, [error, short]);   // the button is always in view, the message may not be

  const submit = async (hurry: boolean) => {
    const wrong: Bad = { ...(name.trim().length < 2 && { name: "rform.error.name" }), ...(!isMobile(phone) && { phone: "form.phone.invalid" }), ...(!ok && { consent: "rform.error.consent" }) };
    setBad(wrong); setError(null); setShort(false);
    const first = Object.keys(wrong)[0];
    if (first) return document.getElementById(`remote-${first}`)?.focus();
    const r = await send({ ...(hurry && { urgent: true }), type: "remote", name: name.trim(), phone: latin(phone.trim()), os: persian(`rform.os.${os}`), category: persian(`rform.category.${kind}`),
      tool: tool === "dorsan" ? "dorsandesk" : tool, contactMethod: channel, consent: true, description: problem.trim() });
    if (r.ok) { setDone({ ...r, minutes: hurry ? offer.current?.urgentMinutes ?? 0 : 0 }); setUrgent(false); setProblem(""); setOk(false); }
    else if (hurry && r.code === "NOT_ENOUGH_CREDITS") setShort(true);
    else setError(r.error);
  };
  const about = (f: keyof Bad) => ({ id: `remote-${f}`, "aria-invalid": !!bad[f], "aria-describedby": `remote-${f}-bad` });
  const why = (f: keyof Bad) => <span id={`remote-${f}-bad`} className="bad">{bad[f] && t(bad[f])}</span>;
  const items = (group: string, ids: string[]) => ids.map((value) => ({ value, label: t(`rform.${group}.${value}`) }));
  const state = presence ? (presence.online > 0 ? "online" : "offline") : null;

  return <><Modal className="modal" size="lg" open={open} onOpenChange={(o) => { if (!o) setDone(null); onOpenChange(o); }} title={t("rform.title")}
    footer={done ? <Button variant="filled" onClick={() => { setDone(null); onOpenChange(false); }}>{t("rform.done.close")}</Button> : <Button variant="filled" type="submit" form="remote-form" loading={busy}>{t("rform.submit")}</Button>}>
    {done ? <div className="form sent">
      <Icon name="check" /><h3 ref={title} tabIndex={-1}>{t("rform.done.title")}</h3>
      <p>{t("rform.done.code.label")} <b className="code" dir="ltr">{done.code}</b></p>
      {done.newPanel && <p>{t("rform.done.panel")}</p>}
      <p>{done.minutes ? t("rsuccess.next.urgent", { minutes: done.minutes }) : t("rsuccess.next")}</p>
      <p>{t(tool === "anydesk" ? "rsuccess.tool.anydesk" : tool === "dorsan" ? "rsuccess.tool.dorsandesk" : "rsuccess.tool.other")}</p>
      <p className="apps">{(["anydesk", "dorsan"] as const).filter((a) => tool === "unknown" || tool === a).map((a) => <AppLink key={a} app={a} newtab={t("link.newtab")}>{t("rsuccess.download", { name: a === "anydesk" ? "AnyDesk" : t("rsuccess.tool.dorsandesk.name") })}</AppLink>)}</p>
    </div> : <form id="remote-form" className="form" noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); if (!busy) void submit(urgent); }}>
      <p role="status">{state ? t(`presence.modal.${state}`, { n: presence!.online }) : t("presence.long.unknown")}</p>
      <p>{t("rform.lead")}</p>
      <div className="two">
        <label><span>{t("rform.name.label")}</span><Input {...about("name")} maxLength={100} autoComplete="name" placeholder={t("rform.name.placeholder")} value={name} onValueChange={setName} />{why("name")}</label>
        <div className="cell"><label htmlFor="remote-phone">{t("rform.phone.label")}</label><Input {...about("phone")} dir="ltr" inputMode="tel" autoComplete="tel" placeholder={t("rform.phone.placeholder")} value={phone} onValueChange={setPhone} readOnly={!!session} />{why("phone")}
          {session && <span className="fine">{t("session.signedin", { phone: digits(session.phone) })} <button type="button" className="link" onClick={() => void signOut()}>{t("rform.customer.signout")}</button></span>}</div>
        <label><span>{t("rform.os.label")}</span><Select value={os} onValueChange={setOs} items={items("os", OS)} /></label>
        <label><span>{t("rform.category.label")}</span><Select value={kind} onValueChange={setKind} items={items("category", KIND)} /></label>
        <label><span>{t("rform.tool.label")}</span><Select value={tool} onValueChange={setTool} items={[{ value: "anydesk", label: "AnyDesk" }, ...items("tool", ["dorsan", "unknown"])]} /></label>
        <label><span>{t("rform.channel.label")}</span><Select value={channel} onValueChange={setChannel} items={items("channel", CHANNEL)} /></label>
      </div>
      <label><span>{t("rform.problem.label")}</span><textarea id="remote-problem" rows={3} maxLength={1000} placeholder={t("rform.problem.placeholder")} value={problem} onChange={(e) => setProblem(e.target.value)} /></label>
      <p className="fine">{t("rform.cost.1")} {n(15)} {t("rform.cost.2")} {n(TOMAN)} {t("rform.cost.3")} <button type="button" className="link" onClick={() => { onOpenChange(false); setTimeout(() => go("plans"), 60); }}>{t("rform.cost.link")}</button></p>
      <div className="cell"><label className="tick"><Checkbox {...about("consent")} checked={ok} onCheckedChange={setOk} /><span>{t("rform.consent")}</span></label>{why("consent")}</div>
      {canUrge && offer.current && <label className="tick"><Checkbox id="remote-urgent" checked={urgent} onCheckedChange={setUrgent} /><span>{t("rform.urgent", { fee: offer.current.urgentFeeCredits, minutes: offer.current.urgentMinutes })}</span></label>}
      <div ref={alert} role="alert" className="bad">{short ? <><p>{t("rform.urgent.short")}</p><div className="row">{PORTAL !== null && <a className="cta" href={`${PORTAL}/customer/credits?lang=${lang}`} target="_blank" rel="noopener noreferrer">{t("rform.urgent.buy")}</a>}<Button onClick={() => { setUrgent(false); void submit(false); }}>{t("rform.urgent.without")}</Button></div></> : error && t(error)}</div>
      <p className="fine" role="status">{busy && t("humancheck.status")}</p>
      <p className="fine">{t("rform.privacy.1")} <button type="button" className="link" onClick={() => show("terms")}>{t("rform.privacy.terms")}</button> {t("rform.privacy.2")} <button type="button" className="link" onClick={() => show("privacy")}>{t("rform.privacy.privacy")}</button> {t("rform.privacy.3")}</p>
    </form>}
  </Modal>{gate}</>;
}
