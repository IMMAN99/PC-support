import { useEffect, useState, type FormEvent } from "react";
import { Button, Input, Modal, Select } from "glisse";
import { ai, clearKey, isHttps, keyStatus, oldKey, PROVIDERS, removeOldKey, saveKey, serviceName, type Provider } from "./ai";
import { say, useSite } from "./lib";
import type { Show } from "./sections";

export function KeyStatus() {
  const { t } = useSite();
  return <>{t("aisettings.status.label")} <b>{t(keyStatus(), { provider: serviceName(t) })}</b></>;
}

/** The visitor's own AI service and key (optional). No service is chosen beforehand: OpenAI is the one most often unreachable from Iran. */
export function AiKey({ open, onOpenChange }: Show) {
  const { t } = useSite();
  const [provider, setProvider] = useState<Provider | "">(""), [base, setBase] = useState(""), [model, setModel] = useState(""), [key, setKey] = useState(""), [bad, setBad] = useState(""), [old, setOld] = useState(false);
  useEffect(() => { setKey(""); setBad(""); if (open) { setProvider(ai.provider); setBase(ai.base); setModel(ai.model); setOld(oldKey()); } }, [open]);   // the key itself is never put back into the field
  const end = (text: string) => { onOpenChange(false); say(t(text)); };
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!provider) return;
    if (key.trim() && provider === "custom" && !isHttps(base.trim())) return setBad("aikey.toast.https");
    if (key.trim() && !model.trim()) return setBad("aikey.toast.model");
    saveKey({ provider, base: base.trim(), model: model.trim() || PROVIDERS[provider].model, key: key.trim() });
    end(key.trim() ? "aikey.toast.saved" : "aikey.toast.cleared");
  };
  return <Modal className="modal" size="lg" open={open} onOpenChange={onOpenChange} title={t("aisettings.title")}
    footer={<><Button onClick={() => { clearKey(); end(removeOldKey() ? "aikey.toast.all.cleared" : "aikey.toast.legacy.left"); }}>{t("aisettings.clear")}</Button><Button variant="filled" type="submit" form="ai-form" disabled={!provider} aria-describedby={provider ? undefined : "ai-needed"}>{t("aisettings.save")}</Button></>}>
    <form className="form" id="ai-form" noValidate autoComplete="off" onSubmit={save}>
      <p>{t("aisettings.lead")}</p>
      {old && <div className="note"><p>{t("aisettings.legacy.text")}</p><div className="row"><Button onClick={() => { if (removeOldKey()) end("aikey.toast.legacy.cleared"); else setBad("aikey.toast.legacy.kept"); }}>{t("aisettings.legacy.remove")}</Button><Button onClick={() => onOpenChange(false)}>{t("aisettings.legacy.later")}</Button></div></div>}
      <label htmlFor="ai-provider">{t("aisettings.provider.label")}<Select id="ai-provider" size="lg" value={provider} onValueChange={(v) => { setProvider(v as Provider); setModel(v ? PROVIDERS[v as Provider].model : ""); setBad(""); }} items={[
        { value: "", label: t("aisettings.provider.choose") }, { value: "openai", label: "OpenAI" }, { value: "anthropic", label: "Claude (Anthropic)" }, { value: "openrouter", label: "OpenRouter" },
        { value: "gemini", label: t("aisettings.provider.gemini") }, { value: "custom", label: t("aisettings.provider.custom") }]} /></label>
      <p className="fine">{t("aisettings.vpn.note")}</p>
      {!provider && <p className="fine" id="ai-needed">{t("aisettings.provider.needed")}</p>}
      {provider === "custom" && <><label htmlFor="ai-base">{t("aisettings.baseurl.label")}<Input id="ai-base" size="lg" type="url" dir="ltr" spellCheck={false} placeholder="https://…/v1" value={base} onValueChange={(v) => { setBase(v); setBad(""); }} /></label><p className="fine">{t("aisettings.custom.help")}</p></>}
      <label htmlFor="ai-model">{t("aisettings.model.label")}<Input id="ai-model" size="lg" dir="ltr" spellCheck={false} value={model} onValueChange={(v) => { setModel(v); setBad(""); }} /></label>
      <label htmlFor="ai-key">{t("aisettings.key.label")}<Input id="ai-key" size="lg" type="password" dir="ltr" autoComplete="off" spellCheck={false} value={key} onValueChange={(v) => { setKey(v); setBad(""); }} /></label>
      <p className="bad" role="alert">{bad && t(bad)}</p>
      {open && <p className="fine"><KeyStatus /></p>}
    </form>
  </Modal>;
}
