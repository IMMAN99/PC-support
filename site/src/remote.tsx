/* The remote request window. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Checkbox, Modal, Select } from "glisse";
import { go } from "./App";
import fa from "./copy.fa.json";
import { Icon, useSite } from "./lib";
import { useLive, usePortal, type Presence } from "./live";
import { TOMAN } from "./logic";
import { Contact, Privacy, Problem, useContact, useRequest, type Sent } from "./request";
import { AppLink, type Show } from "./sections";

const OS = ["win10", "win7", "mac", "linux", "other"], KIND = ["windows", "network", "software", "security", "drivers", "backup", "other"], CHANNEL = ["phone", "whatsapp", "telegram", "bale"];
/** The server and the staff pages read these labels in Persian, whatever language the page shows. */
const persian = (key: string) => (fa as Record<string, string>)[key];

export function RemoteForm({ open, onOpenChange }: Show) {
  const { t, n, open: show } = useSite(), { presence } = useLive(), portal = usePortal(), who = useContact("remote");
  const [os, setOs] = useState("win10"), [kind, setKind] = useState("windows");
  const [tool, setTool] = useState("anydesk"), [channel, setChannel] = useState("phone"), [problem, setProblem] = useState(""), [ok, setOk] = useState(false), [urgent, setUrgent] = useState(false);
  const [refused, setRefused] = useState(false), [error, setError] = useState<string | null>(null), [short, setShort] = useState(false);
  const [done, setDone] = useState<(Sent & { ok: true; minutes: number }) | null>(null);
  const { send, busy, gate } = useRequest(() => document.getElementById("remote-phone")?.focus());
  // a ticked offer keeps its words through a failed look at the server, so the choice is never dropped silently
  const offer = useRef<Presence | null>(null), title = useRef<HTMLHeadingElement>(null);
  if (presence || !urgent) offer.current = presence;
  const canUrge = urgent || (!!offer.current && offer.current.freeNow > 0 && offer.current.urgentFeeCredits > 0);

  useEffect(() => { if (done) title.current?.focus(); }, [done]);

  const submit = async (hurry: boolean) => {
    const wrong = who.check() ?? (ok ? null : "remote-consent");
    setRefused(!ok); setError(null); setShort(false);
    if (wrong) return document.getElementById(wrong)?.focus();
    const r = await send({ ...(hurry && { urgent: true }), type: "remote", ...who.value, os: persian(`rform.os.${os}`), category: persian(`rform.category.${kind}`),
      tool: tool === "dorsan" ? "dorsandesk" : tool, contactMethod: channel, consent: true, description: problem.trim() });
    if (r.ok) { setDone({ ...r, minutes: hurry ? offer.current?.urgentMinutes ?? 0 : 0 }); setUrgent(false); setProblem(""); setOk(false); }
    else if (hurry && r.code === "NOT_ENOUGH_CREDITS") setShort(true);
    else setError(r.error);
  };
  const items = (group: string, ids: string[]) => ids.map((value) => ({ value, label: t(`rform.${group}.${value}`) }));
  const state = presence ? (presence.online > 0 ? "online" : "offline") : null;

  return <><Modal className="modal" size="lg" open={open} onOpenChange={(o) => { if (!o) setDone(null); onOpenChange(o); }} title={t("rform.title")}
    footer={done ? <><Button onClick={() => { const { code, last4 } = done; setDone(null); show("track", `${code} ${last4}`); }}>{t("rform.done.track")}</Button><Button variant="filled" onClick={() => { setDone(null); onOpenChange(false); }}>{t("rform.done.close")}</Button></> : <Button variant="filled" type="submit" form="remote-form" loading={busy}>{t("rform.submit")}</Button>}>
    {done ? <div className="form sent">
      <Icon name="check" /><h3 ref={title} tabIndex={0}>{t("rform.done.title")}</h3>
      <p>{t("rform.done.code.label")} <b className="code" dir="ltr">{done.code}</b></p>
      {done.newPanel && <p>{t("rform.done.panel")}</p>}
      <p>{done.minutes ? t("rsuccess.next.urgent", { minutes: done.minutes }) : t("rsuccess.next")}</p>
      <p>{t(tool === "anydesk" ? "rsuccess.tool.anydesk" : tool === "dorsan" ? "rsuccess.tool.dorsandesk" : "rsuccess.tool.other")}</p>
      <p className="apps">{(["anydesk", "dorsan"] as const).filter((a) => tool === "unknown" || tool === a).map((a) => <AppLink key={a} app={a} newtab={t("link.newtab")}>{t("rsuccess.download", { name: a === "anydesk" ? "AnyDesk" : t("rsuccess.tool.dorsandesk.name") })}</AppLink>)}</p>
    </div> : <form id="remote-form" className="form" noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); if (!busy) void submit(urgent); }}>
      <p role="status">{state ? t(`presence.modal.${state}`, { n: presence!.online }) : t("presence.long.unknown")}</p>
      <p>{t("rform.lead")}</p>
      <div className="two">
        <Contact of={who} texts="rform" />
        <label><span>{t("rform.os.label")}</span><Select value={os} onValueChange={setOs} items={items("os", OS)} /></label>
        <label><span>{t("rform.category.label")}</span><Select value={kind} onValueChange={setKind} items={items("category", KIND)} /></label>
        <label><span>{t("rform.tool.label")}</span><Select value={tool} onValueChange={setTool} items={[{ value: "anydesk", label: "AnyDesk" }, ...items("tool", ["dorsan", "unknown"])]} /></label>
        <label><span>{t("rform.channel.label")}</span><Select value={channel} onValueChange={setChannel} items={items("channel", CHANNEL)} /></label>
      </div>
      <label><span>{t("rform.problem.label")}</span><textarea id="remote-problem" rows={3} maxLength={1000} placeholder={t("rform.problem.placeholder")} value={problem} onChange={(e) => setProblem(e.target.value)} /></label>
      <p className="fine">{t("rform.cost.1")} {n(15)} {t("rform.cost.2")} {n(TOMAN)} {t("rform.cost.3")} <button type="button" className="link" onClick={() => { onOpenChange(false); setTimeout(() => go("plans"), 60); }}>{t("rform.cost.link")}</button></p>
      <div className="cell"><label className="tick"><Checkbox id="remote-consent" aria-invalid={refused && !ok} aria-describedby="remote-consent-bad" checked={ok} onCheckedChange={setOk} /><span>{t("rform.consent")}</span></label><span id="remote-consent-bad" className="bad">{refused && !ok && t("rform.error.consent")}</span></div>
      {canUrge && offer.current && <label className="tick"><Checkbox id="remote-urgent" checked={urgent} onCheckedChange={setUrgent} /><span>{t("rform.urgent", { fee: offer.current.urgentFeeCredits, minutes: offer.current.urgentMinutes })}</span></label>}
      <Problem>{short ? <><p>{t("rform.urgent.short")}</p><div className="row">{portal && <a className="cta" href={portal("/customer/credits")} target="_blank" rel="noopener noreferrer">{t("rform.urgent.buy")}</a>}<Button onClick={() => { setUrgent(false); void submit(false); }}>{t("rform.urgent.without")}</Button></div></> : error && t(error)}</Problem>
      <p className="fine" role="status">{busy && t("humancheck.status")}</p>
      <Privacy />
    </form>}
  </Modal>{gate}</>;
}
