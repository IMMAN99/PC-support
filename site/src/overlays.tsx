import { Button, Modal, Sheet } from "glisse";
import { go, LINKS } from "./App";
import { Icon, useSite } from "./lib";
import { useLive, usePortal } from "./live";
import type { Show } from "./sections";

export function MenuSheet({ open, onOpenChange }: Show) {
  const { t, open: show } = useSite(), { session } = useLive(), portal = usePortal();
  return <Sheet open={open} onOpenChange={onOpenChange} title={t("header.menu.aria")} closeButton>
    <nav className="menu" aria-label={t("header.menu.aria")}>
      {[...LINKS, ["faq", "footer.faq"] as [string, string]].map(([id, k]) => <button key={id} type="button" onClick={() => { onOpenChange(false); setTimeout(() => go(id), 60); }}>{t(k)}<Icon name="arrow" /></button>)}
      <button type="button" onClick={() => show("chat")}>{t("drawer.launcher")}<Icon name="arrow" /></button>
      {portal && <button type="button" onClick={() => show("login")}>{session ? session.name || t("login.panel") : t("login.label")}<Icon name="arrow" /></button>}
      <button type="button" onClick={() => show("track")}>{t("header.track.aria")}<Icon name="arrow" /></button>
      <Button size="lg" variant="filled" onClick={() => show("remote")}>{t("header.remote.aria")}</Button>
    </nav>
  </Sheet>;
}

/** The ways into the portal; a signed-in customer sees the panel and sign-out instead. Shown only where a portal is known. */
export function Login({ open, onOpenChange }: Show) {
  const { t } = useSite(), { session, signOut } = useLive(), portal = usePortal();
  return <Modal className="modal" size="lg" open={open && !!portal} onOpenChange={onOpenChange} title={session ? session.name || t("login.panel") : t("login.label")}>
    {portal && <div className="form">{session ? <><a className="cta" href={portal("/customer")}>{t("login.panel")}</a><Button onClick={() => void signOut().then(() => onOpenChange(false))}>{t("rform.customer.signout")}</Button></>
      : <><a className="cta" href={portal("/customer/signin")}>{t("header.login.customer")}</a><a className="cta plain" href={portal("/signin")}>{t("header.login.tech")}</a><a className="cta plain" href={portal("/signup")}>{t("header.login.join")}</a></>}</div>}
  </Modal>;
}
