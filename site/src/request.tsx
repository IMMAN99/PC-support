/* Sending a request: the human check, the SMS code when the server asks for it, and one key per filled form. */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button, Input, Modal } from "glisse";
import { call, errorKey, type Failure } from "./api";
import { useLive, type Session } from "./live";
import { useSite } from "./lib";
import { isMobile, latin } from "./logic";

export type Sent = { ok: true; code: string; last4: string; newPanel: boolean } | { ok: false; error: string | null; code?: string };
/** How the code window ended: signed in here, already signed in, or closed. */
type Gate = "new" | "known" | "closed" | "edit";

const newKey = () => crypto.randomUUID?.() ?? "k" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
// The same form sent again after a failure keeps its key: the server then answers with the request it already made (its answer may have been lost).
let pending: { form: string; key: string } | null = null;

/** `send` a form; render `gate` beside the form's window. `editPhone` runs when the visitor says the number was wrong. */
export function useRequest(editPhone: () => void): { send: (body: { phone: string } & Record<string, unknown>) => Promise<Sent>; busy: boolean; gate: ReactNode } {
  const live = useLive(), [busy, setBusy] = useState(false);
  const turn = useRef(0);
  const [ask, setAsk] = useState<{ phone: string; done: (g: Gate, s?: Session) => void } | null>(null);
  const send = async (form: { phone: string } & Record<string, unknown>): Promise<Sent> => {
    const text = JSON.stringify(form);
    if (pending?.form !== text) pending = { form: text, key: newKey() };
    const body = { ...form, clientKey: pending.key };
    let who = live.session, newPanel = false;
    setBusy(true);
    try {
      // The server decides whether a code is needed: this page's idea of the session can be old (another tab).
      let r = await call("/api/requests", body, true);
      if (r.status === 401 && r.data?.message === "PHONE_CODE_REQUIRED") {
        live.setSession(null);
        const gate = await new Promise<Gate>((done) => { turn.current++; setAsk({ phone: form.phone, done: (g, s) => { who = s ?? null; done(g); } }); });
        setAsk(null);
        if (gate === "edit") setTimeout(editPhone, 60);   // after the window gave its focus back
        if (gate === "closed" || gate === "edit") return { ok: false, error: null };
        newPanel = gate === "new";
        r = await call("/api/requests", body, true);
      }
      if (r.status === 201 && /^PC-[A-Z0-9]{6}$/.test(r.data?.code)) {
        pending = null;
        who ??= await live.loadSession();   // signed in elsewhere: the server filed it under that number
        return { ok: true, code: r.data.code, last4: (who?.phone ?? form.phone).slice(-4), newPanel };
      }
      return { ok: false, error: errorKey(r), code: r.data?.message };
    } catch (e) { return { ok: false, error: errorKey(null, e as Failure) }; }
    finally { setBusy(false); }
  };
  return { send, busy, gate: <PhoneCode key={turn.current} ask={ask} /> };
}

function PhoneCode({ ask }: { ask: { phone: string; done: (g: Gate, s?: Session) => void } | null }) {
  const { t, digits } = useSite(), { setSession, loadSession } = useLive();
  const [code, setCode] = useState(""), [bad, setBad] = useState<string | null>(null), [left, setLeft] = useState(0), [busy, setBusy] = useState(false);
  const asked = useRef(false);
  const sms = async () => {
    setLeft(60); setBad(null);
    let key: string | null;
    try { const r = await call("/api/auth/phone-number/send-otp", { phoneNumber: ask!.phone }, true); key = r.status === 200 ? null : r.status === 429 ? "phonecode.toomany" : errorKey(r); }
    catch (e) { key = errorKey(null, e as Failure); }
    if (key) setBad(key);
  };
  useEffect(() => { if (!ask || asked.current) return; asked.current = true; void sms(); }, [ask]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (left <= 0) return; const id = setTimeout(() => setLeft(left - 1), 1000); return () => clearTimeout(id); }, [left]);
  const check = async (e: FormEvent) => {
    e.preventDefault();
    if (!ask || busy) return;
    const digit = latin(code).trim();
    setBad(null);
    if (!/^\d{6}$/.test(digit)) return setBad("phonecode.wrong");
    setBusy(true);
    try {
      const r = await call("/api/auth/phone-number/verify", { phoneNumber: ask.phone, code: digit });
      if (r.status === 200) { const s = { phone: ask.phone, name: r.data?.user?.name && r.data.user.name !== ask.phone ? r.data.user.name : "" }; setSession(s); return ask.done("new", s); }
      if (r.status === 403) {   // also when this browser is already signed in
        const s = await loadSession();
        if (s) return ask.done("known", s);
        setLeft(0); return setBad("phonecode.toomany");   // this code is spent: a new one may be asked for at once
      }
      setBad(r.status >= 500 ? errorKey(r) : r.status === 429 ? "phonecode.toomany" : "phonecode.wrong");
    } catch (err) { setBad(errorKey(null, err as Failure)); }
    finally { setBusy(false); }
  };
  return <Modal className="modal" size="lg" open={!!ask} onOpenChange={(o) => { if (!o) ask?.done("closed"); }} title={t("phonecode.title")}
    footer={<Button variant="filled" type="submit" form="code-form" loading={busy}>{t("phonecode.submit")}</Button>}>
    {ask && <form id="code-form" className="form" onSubmit={check} noValidate>
      <label htmlFor="code-input">{t("phonecode.text", { phone: digits(ask.phone) })}</label>
      <Input id="code-input" autoFocus dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onValueChange={setCode} aria-invalid={!!bad} aria-describedby="code-bad" />
      <p id="code-bad" className="demo" role="alert">{bad && t(bad)}</p>
      <div className="row"><Button disabled={left > 0} onClick={() => void sms()}>{left > 0 ? t("phonecode.resend.wait", { n: digits(left) }) : t("phonecode.resend")}</Button><Button onClick={() => ask.done("edit")}>{t("phonecode.edit")}</Button></div>
    </form>}
  </Modal>;
}

/** Name and mobile number, filled in by the session. `check` marks what is wrong and gives the first wrong field's id. */
export function useContact(id: string) {
  const { session } = useLive(), { digits, lang } = useSite(), was = useRef(session);
  const [name, setName] = useState(""), [phone, setPhone] = useState(""), [bad, setBad] = useState<{ name?: string; phone?: string }>({});
  useEffect(() => {
    const old = was.current; was.current = session;
    if (session) { setPhone(digits(session.phone)); if (session.name) setName((v) => v.trim() ? v : session.name); }
    // the next person on a shared computer must not see what the session filled in; what the visitor typed stays
    else if (old) { setPhone((v) => latin(v) === old.phone ? "" : v); setName((v) => old.name && v === old.name ? "" : v); }
  }, [session, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const check = () => {
    const wrong = { ...(name.trim().length < 2 && { name: "rform.error.name" }), ...(!isMobile(phone) && { phone: "form.phone.invalid" }) };
    setBad(wrong);
    return wrong.name ? `${id}-name` : wrong.phone ? `${id}-phone` : null;
  };
  return { id, name, setName, phone, setPhone, bad, check, value: { name: name.trim(), phone: latin(phone.trim()) } };
}

export function Contact({ of: c, texts }: { of: ReturnType<typeof useContact>; texts: "rform" | "booking" }) {
  const { t, digits } = useSite(), { session, signOut } = useLive();
  const about = (f: "name" | "phone") => ({ id: `${c.id}-${f}`, "aria-invalid": !!c.bad[f], "aria-describedby": `${c.id}-${f}-bad` });
  const why = (f: "name" | "phone") => <span id={`${c.id}-${f}-bad`} className="bad">{c.bad[f] && t(c.bad[f])}</span>;
  return <><label><span>{t(`${texts}.name.label`)}</span><Input {...about("name")} maxLength={100} autoComplete="name" placeholder={t(`${texts}.name.placeholder`)} value={c.name} onValueChange={c.setName} />{why("name")}</label>
    <div className="cell"><label htmlFor={`${c.id}-phone`}>{t(`${texts}.phone.label`)}</label><Input {...about("phone")} dir="ltr" inputMode="tel" autoComplete="tel" placeholder={t(`${texts}.phone.placeholder`)} value={c.phone} onValueChange={c.setPhone} readOnly={!!session} />{why("phone")}
      {session && <span className="fine">{t("session.signedin", { phone: digits(session.phone) })} <button type="button" className="link" onClick={() => void signOut()}>{t("rform.customer.signout")}</button></span>}</div></>;
}

/** What the visitor accepts by sending; the texts open over the form. */
export function Privacy() {
  const { t, open } = useSite();
  return <p className="fine">{t("rform.privacy.1")} <button type="button" className="link" onClick={() => open("terms")}>{t("rform.privacy.terms")}</button> {t("rform.privacy.2")} <button type="button" className="link" onClick={() => open("privacy")}>{t("rform.privacy.privacy")}</button> {t("rform.privacy.3")}</p>;
}

/** A failed send, brought into view: the send button is always visible, the message may not be. */
export function Problem({ children }: { children: ReactNode }) {
  const at = useRef<HTMLDivElement>(null), on = !!children;
  useEffect(() => { if (on) at.current?.scrollIntoView({ block: "center" }); }, [on]);
  return <div ref={at} role="alert" className="bad">{children}</div>;
}
