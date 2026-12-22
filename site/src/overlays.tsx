import { useState } from "react";
import { Button, Input, Modal, Sheet, Switch } from "glisse";
import { go, LINKS } from "./App";
import { Icon, useSite } from "./lib";
import type { Show } from "./sections";

export function MenuSheet({ open, onOpenChange }: Show) {
  const { t, open: show } = useSite();
  return <Sheet open={open} onOpenChange={onOpenChange} title={t("header.menu.aria")} closeButton>
    <nav className="menu" aria-label={t("header.menu.aria")}>
      {[...LINKS, ["faq", "footer.faq"] as [string, string]].map(([id, k]) => <button key={id} type="button" onClick={() => { onOpenChange(false); setTimeout(() => go(id), 60); }}>{t(k)}<Icon name="arrow" /></button>)}
      <button type="button" onClick={() => show("chat")}>{t("drawer.launcher")}<Icon name="arrow" /></button>
      <button type="button" onClick={() => show("login")}>{t("demo.login")}<Icon name="arrow" /></button>
      <button type="button" onClick={() => show("track")}>{t("header.track.aria")}<Icon name="arrow" /></button>
      <Button size="lg" variant="filled" onClick={() => show("remote")}>{t("header.remote.aria")}</Button>
    </nav>
  </Sheet>;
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

/** Sign-in choices. They open the portal when VITE_PORTAL_URL is set (npm run dev beside the portal); the shared preview has no portal. */
const PORTAL = import.meta.env.VITE_PORTAL_URL as string | undefined;
export function Login({ open, onOpenChange }: Show) {
  const { t } = useSite();
  const [demo, setDemo] = useState(false);
  const to = (path: string) => { if (PORTAL) location.href = PORTAL.replace(/\/$/, "") + path; else setDemo(true); };
  return <Modal className="modal" size="lg" open={open} onOpenChange={(o) => { setDemo(false); onOpenChange(o); }} title={t("demo.login")}>
    <div className="form"><Button variant="filled" onClick={() => to("/customer/signin")}>{t("header.login.customer")}</Button><Button onClick={() => to("/signin")}>{t("header.login.tech")}</Button><Button onClick={() => to("/signup")}>{t("header.login.join")}</Button>
      <p className="demo" role="status">{demo && t("demo.note")}</p></div>
  </Modal>;
}

/** Opt-in, as on the live page: the theme and language are remembered only after a yes. */
export function Consent({ choose }: { choose: (prefs: boolean) => void }) {
  const { t, open } = useSite();
  const [more, setMore] = useState(false), [prefs, setPrefs] = useState(false);
  return <div className="consent surface" role="region" aria-label={t("consent.title")}>
    <h3>{t("consent.title")}</h3><p>{t("consent.banner.other")}</p>
    <p className="legal-links"><button type="button" className="link" onClick={() => open("cookies")}>{t("consent.link.cookies")}</button><button type="button" className="link" onClick={() => open("privacy")}>{t("consent.link.privacy")}</button></p>
    {more && <><label><span><b>{t("consent.essential.title")}</b> {t("consent.essential.text")}</span><Switch aria-label={t("consent.essential.title")} checked disabled /></label>
      <label><span><b>{t("consent.prefs.title")}</b> {t("consent.prefs.text")}</span><Switch aria-label={t("consent.prefs.title")} checked={prefs} onCheckedChange={setPrefs} /></label><p className="fine">{t("consent.none")}</p></>}
    <div className="row">{more ? <Button size="lg" variant="filled" onClick={() => choose(prefs)}>{t("consent.save")}</Button> : <>
      <Button size="lg" onClick={() => choose(true)}>{t("consent.btn.acceptall")}</Button><Button size="lg" onClick={() => choose(false)}>{t("consent.btn.essential")}</Button><Button size="lg" onClick={() => setMore(true)}>{t("consent.more")}</Button></>}</div>
  </div>;
}
