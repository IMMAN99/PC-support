import { useState, type FormEvent } from "react";
import { Button, Checkbox, Input, Modal, Select, Sheet } from "glisse";
import { go, LINKS } from "./App";
import { Icon, useSite, type Problem } from "./lib";

interface Show { open: boolean; onOpenChange: (open: boolean) => void }

export function MenuSheet({ open, onOpenChange }: Show) {
  const { t, open: show } = useSite();
  return <Sheet open={open} onOpenChange={onOpenChange} title={t("header.menu.aria")} closeButton>
    <nav className="menu" aria-label={t("header.menu.aria")}>
      {[...LINKS, ["faq", "footer.faq"] as [string, string]].map(([id, k]) => <button key={id} type="button" onClick={() => { onOpenChange(false); setTimeout(() => go(id), 60); }}>{t(k)}<Icon name="arrow" /></button>)}
      <button type="button" onClick={() => show("track")}>{t("header.track.aria")}<Icon name="arrow" /></button>
      <Button size="lg" variant="filled" onClick={() => show("remote")}>{t("header.remote.aria")}</Button>
    </nav>
  </Sheet>;
}

/** The troubleshooter's sample answer for the picked problem (approved hero copy). */
export function Answer({ open, onOpenChange, problem }: Show & { problem: Problem }) {
  const { t, open: show } = useSite();
  return <Sheet open={open} onOpenChange={onOpenChange} title={t("hero.scan.result", { label: t(`hero.p.${problem}.label`) })} closeButton>
    <div className="answer">
      <h3>{t("hero.causes.title")}</h3><p>{t(`hero.p.${problem}.causes`)}</p>
      <h3>{t("hero.self.title")}</h3><p>{t(`hero.p.${problem}.self`)}</p>
      <p className="fine">{t("hero.scan.sample")} · {t("ai.badge.placeholder")}</p>
      <Button size="lg" variant="filled" onClick={() => { if (problem === "bsod") show("remote"); else { onOpenChange(false); setTimeout(() => go("office"), 60); } }}>{t(`hero.p.${problem}.next`)}</Button>
    </div>
  </Sheet>;
}

const opts = (t: (k: string) => string, group: string, ids: string[]) => ids.map((value) => ({ value, label: t(`rform.${group}.${value}`) }));
export function RemoteForm({ open, onOpenChange }: Show) {
  const { t, n } = useSite();
  const [name, setName] = useState(""), [phone, setPhone] = useState(""), [ok, setOk] = useState(false), [demo, setDemo] = useState(false);
  const send = (e: FormEvent) => { e.preventDefault(); setDemo(true); };
  return <Modal className="modal" size="lg" open={open} onOpenChange={(o) => { setDemo(false); onOpenChange(o); }} title={t("rform.title")}
    footer={<Button variant="filled" type="submit" form="remote-form">{t("rform.submit")}</Button>}>
    <form id="remote-form" className="form" onSubmit={send}>
      <p>{t("rform.lead")}</p>
      <div className="two">
        <label><span>{t("rform.name.label")}</span><Input required minLength={2} autoComplete="name" placeholder={t("rform.name.placeholder")} value={name} onValueChange={setName} /></label>
        <label><span>{t("rform.phone.label")}</span><Input required dir="ltr" inputMode="tel" autoComplete="tel" placeholder={t("rform.phone.placeholder")} value={phone} onValueChange={setPhone} /></label>
        <label><span>{t("rform.os.label")}</span><Select items={opts(t, "os", ["win10", "win7", "mac", "linux", "other"])} /></label>
        <label><span>{t("rform.category.label")}</span><Select items={opts(t, "category", ["windows", "network", "software", "security", "drivers", "backup", "other"])} /></label>
      </div>
      <label><span>{t("rform.problem.label")}</span><textarea rows={3} placeholder={t("rform.problem.placeholder")} /></label>
      <label className="tick"><Checkbox required checked={ok} onCheckedChange={setOk} /><span>{t("rform.consent")}</span></label>
      <p className="fine">{t("plans.lead.1")} {n(15)} {t("plans.lead.2").split(/(?<=\.)\s/)[0]}</p>
      <p className="demo" role="status">{demo && t("demo.note")}</p>
    </form>
  </Modal>;
}

export function Track({ open, onOpenChange }: Show) {
  const { t } = useSite();
  const [code, setCode] = useState(""), [last, setLast] = useState(""), [demo, setDemo] = useState(false);
  return <Modal className="modal" size="lg" open={open} onOpenChange={(o) => { setDemo(false); onOpenChange(o); }} title={t("track.title")}
    footer={<Button variant="filled" type="submit" form="track-form">{t("track.submit")}</Button>}>
    <form id="track-form" className="form" onSubmit={(e) => { e.preventDefault(); setDemo(true); }}>
      <p>{t("track.lead")}</p>
      <div className="two">
        <label><span>{t("track.code.aria")}</span><Input required dir="ltr" placeholder={t("track.code.placeholder")} value={code} onValueChange={setCode} /></label>
        <label><span>{t("track.last4.aria")}</span><Input required dir="ltr" inputMode="numeric" maxLength={4} placeholder={t("track.last4.placeholder")} value={last} onValueChange={setLast} /></label>
      </div>
      <p className="demo" role="status">{demo && t("demo.note")}</p>
    </form>
  </Modal>;
}
