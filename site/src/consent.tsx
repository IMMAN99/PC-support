/* Cookie and browser-storage choice. The rules, storage names and record are the live page's own file (assets/js/site/consent.js),
   unchanged: main.tsx runs it. Only the banner and the settings window are drawn here. */
import { useState } from "react";
import { Button, Modal, Switch } from "glisse";
import { say, useSite } from "./lib";
import type { Show } from "./sections";

interface ConsentRules { consentAllows(what: "preferences"): boolean; consentStore(key: string, value: string): boolean; consentChoose(prefs: boolean): void; consentRegionFor(zone: string): "us" | "eu" | "other"; CONSENT_VERSION: string; __poshtibanThemeMode?: string; PoshtibanI18n?: { shown(): string } }
export const rules = () => window as unknown as ConsentRules;
const record = (): { v: string; prefs: boolean } | null => { try { return JSON.parse(localStorage.getItem("poshtiban_consent") ?? "null"); } catch { return null; } };
/** False: never asked, or asked for an older version of the texts. */
export const chosen = () => record()?.v === rules().CONSENT_VERSION;
/** The language kept from an earlier visit; only with a yes. */
export const keptLang = () => { try { return record()?.prefs === true ? localStorage.getItem("poshtiban_lang") : null; } catch { return null; } };

function useChoice(done: () => void) {
  const { t, lang } = useSite();
  const region = rules().consentRegionFor(Intl.DateTimeFormat().resolvedOptions().timeZone), us = region === "us";
  const choose = (prefs: boolean) => {
    rules().PoshtibanI18n = { shown: () => lang };   // consentChoose keeps the language shown now
    rules().consentChoose(prefs); say(t(prefs ? "consent.toast.saved" : "consent.toast.essential")); done();
  };
  return { t, choose, text: t(`consent.banner.${region}`) + (us && (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl ? t("consent.banner.gpc") : ""),
    buttons: <><Button size="lg" onClick={() => choose(true)}>{t(us ? "consent.btn.ok" : "consent.btn.acceptall")}</Button><Button size="lg" onClick={() => choose(false)}>{t(us ? "consent.btn.off" : "consent.btn.essential")}</Button></> };
}
function Links() {
  const { t, open } = useSite();
  return <p className="legal-links"><button type="button" className="link" onClick={() => open("cookies")}>{t("consent.link.cookies")}</button><button type="button" className="link" onClick={() => open("privacy")}>{t("consent.link.privacy")}</button></p>;
}

export function Consent({ done }: { done: () => void }) {
  const { open } = useSite(), { t, text, buttons } = useChoice(done);
  return <div className="consent surface" role="region" aria-label={t("consent.title")}>
    <h3>{t("consent.title")}</h3><p>{text}</p><Links />
    <div className="row">{buttons}<Button size="lg" onClick={() => open("consent")}>{t("consent.more")}</Button></div>
  </div>;
}

export const ConsentSettings = ({ open, onOpenChange, done }: Show & { done: () => void }) =>
  <Modal className="modal" size="lg" open={open} onOpenChange={onOpenChange} title={useSite().t("consent.title")}>{open && <Choices done={done} />}</Modal>;   // the ready-made HTML knows no region
function Choices({ done }: { done: () => void }) {
  const { t, choose, text, buttons } = useChoice(done), [prefs, setPrefs] = useState(() => rules().consentAllows("preferences"));
  return <div className="form switches"><p>{text}</p><Links />
    <label><span><b>{t("consent.essential.title")}</b> {t("consent.essential.text")}</span><Switch aria-label={t("consent.essential.title")} checked disabled /></label>
    <label><span><b>{t("consent.prefs.title")}</b> {t("consent.prefs.text")}</span><Switch aria-label={t("consent.prefs.title")} checked={prefs} onCheckedChange={setPrefs} /></label>
    <p className="fine">{t("consent.none")}</p>
    <div className="row"><Button size="lg" variant="filled" onClick={() => choose(prefs)}>{t("consent.save")}</Button>{buttons}</div></div>;
}
