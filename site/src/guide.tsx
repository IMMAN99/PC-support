import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import { Button, Input, ScrollArea, Sheet } from "glisse";
import { answer, answerPhoto, hasKey, retryAi, timing, type Answered, type Case, type Photo } from "./ai";
import { KeyStatus } from "./aikey";
import { Answer, Icon, Segmented, TEL, Toast, useEarly, useSite } from "./lib";

/** The full sentences the live page's quick examples fill in; the guide reads them better than the short Persian labels. */
const FULL = ["سیستم روشن میشه ولی تصویر نمیده و فن‌ها با دور بالا کار میکنن", "ویندوز موقع بالا اومدن صفحه آبی با کد CRITICAL_PROCESS_DIED میده", "هارد دیسکم صدای تیک‌تیک میده و تسک‌منیجر مصرف ۱۰۰٪ دیسک رو نشون میده"];
const EXAMPLES = [1, 2, 3], SYMPTOMS = ["heat", "display", "slow", "bsod"];
const MAX = 10 * 1024 * 1024;

/** One question at a time. A newer one, or `drop`, makes the older answer void; `skip` ends the wait for the AI and the guide answers. */
function useAnswer() {
  const [busy, setBusy] = useState(false), [trying, setTrying] = useState(false), now = useRef<AbortController | null>(null);
  const run = async (job: (signal: AbortSignal, local: () => void) => Promise<Answered & { kase: Case | null }>) => {
    now.current?.abort();
    const mine = now.current = new AbortController(), timer = hasKey() ? setTimeout(() => { if (now.current === mine) setTrying(true); }, timing.notice) : 0;
    const local = () => { clearTimeout(timer); if (now.current === mine) setTrying(false); };
    setBusy(true); setTrying(false);
    try { const r = await job(mine.signal, local); return now.current === mine ? r : null; }
    finally { local(); if (now.current === mine) { now.current = null; setBusy(false); } }
  };
  const drop = () => { const c = now.current; now.current = null; c?.abort(); setBusy(false); setTrying(false); };
  useEffect(() => drop, []);
  return { busy, trying, run, drop, skip: () => now.current?.abort() };
}
/** Always in the page, so its text is read out when it comes. */
function Trying({ on, skip }: { on: boolean; skip: () => void }) {
  const { t } = useSite();
  return <div className="trying"><span role="status">{on && t("ai.trying")}</span>{on && <Button onClick={skip}>{t("ai.trying.skip")}</Button>}</div>;
}
/** An answer with its source, and what went wrong with the AI if anything did. */
function Said({ r, again }: { r: Answered; again: () => void }) {
  const { t } = useSite(), [asked, setAsked] = useState(false);
  return <><p className="fine">{r.by ? t("ai.source.live", { name: r.by }) : t("ai.badge.placeholder")}</p><Answer text={r.text} />
    {r.help && <p><a href={TEL}>{t("ai.help.call")}</a></p>}
    {r.note && <p className="fine">{r.note} {r.retry && !asked && <button type="button" className="link" onClick={() => { retryAi(); setAsked(true); again(); }}>{t("ai.note.retry")}</button>}</p>}</>;
}

/** The troubleshooter section. `ask` arrives from the hero's box; a new `id` runs it again. */
export function Check({ ask }: { ask: { id: number; text: string } }) {
  const { t, lang, n, open } = useSite();
  const [tab, setTab] = useState("prompt"), [text, setText] = useState(""), [notes, setNotes] = useState("");
  const [photo, setPhoto] = useState<Photo | null>(null), [symptom, setSymptom] = useState(""), [step, setStep] = useState("");
  const [hint, setHint] = useState(""), [said, setSaid] = useState<Answered | null>(null), [more, setMore] = useState("");
  useEarly("problem", setText);
  const kase = useRef<Case | null>(null), out = useRef<HTMLDivElement>(null), picked = useRef(0);
  const { busy, trying, run: work, drop, skip } = useAnswer();
  const show = (r: Awaited<ReturnType<typeof work>>) => {
    if (!r) return;
    kase.current = r.kase; setSaid({ ...r });
    setTimeout(() => out.current?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }), 60);
  };
  const run = async (q: string, fresh = true) => {
    if (!q.trim()) { setHint(t("ai.hint.empty")); return; }
    setHint(""); setMore("");
    show(await work((signal, local) => answer(fresh ? null : kase.current, q, { t, lang, signal, local })));
  };
  const look = async () => {
    if (!photo) return;
    setHint(""); setStep(t(hasKey() ? "ai.photo.busy" : "ai.ocr.trying"));
    show(await work((signal, local) => answerPhoto(photo, notes, { t, lang, signal, local: () => { local(); setStep(t("ai.ocr.trying")); }, progress: (p) => setStep(t("ai.ocr.progress", { p })) })));
  };
  const reset = () => { drop(); setHint(""); setSaid(null); };
  useEffect(() => { if (ask.id) { setTab("prompt"); setText(ask.text); void run(ask.text); } }, [ask.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { reset(); setSymptom(""); }, [lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const take = async (f?: File) => {
    if (!f) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type) || !f.size || f.size > MAX) { setHint(t("ai.photo.type")); return; }
    const mine = ++picked.current;
    setHint(t("ai.photo.preparing"));
    const p = await import("./photo").then((m) => m.prepare(f)).catch(() => null);
    if (mine === picked.current) { setPhoto(p); setHint(p ? "" : t("ai.photo.failed")); }
  };
  const again = () => (document.getElementById("problem") ?? document.getElementById("more"))?.focus();
  return (
    <section id="check" aria-labelledby="h-check">
      <h2 id="h-check">{t("ai.title")}</h2><p className="lead">{t("ai.lead")}</p>
      <Segmented w={138} aria-label={t("ai.title")} value={tab} onValueChange={(v) => { setTab(v); reset(); }} items={["prompt", "vision", "standard"].map((v) => ({ value: v, label: t(`ai.tab.${v}`) }))} />
      <div className={said ? "check has-answer" : "check"}>
        <div className="ask-card surface">
          {tab === "prompt" && <form method="dialog" onSubmit={(e) => { e.preventDefault(); void run(text); }}>
            <label htmlFor="problem">{t("ai.problem.heading")}</label>
            <textarea id="problem" rows={4} maxLength={1000} placeholder={t("ai.problem.input.placeholder")} value={text} onChange={(e) => { setText(e.target.value); setHint(""); }} />
            <p className="fine">{t("ai.examples.label")}</p>
            <div className="row">{EXAMPLES.map((i) => <Button key={i} onClick={() => { setText(lang === "fa" ? FULL[i - 1] : t(`ai.example.${i}`)); setHint(""); }}>{t(`ai.example.${i}`)}</Button>)}</div>
            <Button size="lg" variant="filled" type="submit" loading={busy}>{t(busy ? "ai.btn.busy" : "ai.btn.label")}</Button>
          </form>}
          {tab === "vision" && <form onSubmit={(e) => { e.preventDefault(); void look(); }}>
            <h3>{t("ai.vision.title")}</h3><p className="fine">{t("ai.vision.lead")}</p>
            {photo ? <figure><img src={photo.url} alt={t("ai.image.preview.alt")} /><figcaption>{t("ai.photo.file", { name: `\u2068${photo.name}\u2069`, kb: n(photo.kb) })}</figcaption><Button onClick={() => { picked.current++; setPhoto(null); reset(); }}>{t("ai.drop.zone.remove")}</Button></figure>
              : <label className="drop" onDragOver={(e: DragEvent) => e.preventDefault()} onDrop={(e: DragEvent) => { e.preventDefault(); void take(e.dataTransfer.files[0]); }}>
                <input type="file" accept="image/jpeg,image/png,image/webp" aria-label={t("ai.drop.zone.area.aria")} onChange={(e: ChangeEvent<HTMLInputElement>) => void take(e.target.files?.[0])} />
                <Icon name="photo" /><b>{t("ai.drop.zone.hint")}</b><span className="fine">{t("ai.drop.zone.formats")}</span></label>}
            <label htmlFor="notes">{t("ai.vision.notes.label")}</label>
            <Input id="notes" size="lg" maxLength={1000} placeholder={t("ai.vision.notes.placeholder")} value={notes} onValueChange={(v) => { setNotes(v); setHint(""); }} />
            <Button size="lg" variant="filled" type="submit" disabled={!photo} loading={busy}>{busy ? step : t("ai.photo.btn")}</Button>
          </form>}
          {tab === "standard" && <div className="symptoms" role="group" aria-label={t("ai.tab.standard")}>{SYMPTOMS.map((s) => <button key={s} type="button" aria-pressed={symptom === s} onClick={() => { setSymptom(s); void run(s === "display" && lang === "fa" ? FULL[0] : `${t(`ai.symptom.${s}.title`)}. ${t(`ai.symptom.${s}.text`)}`); }}>
            <b>{t(`ai.symptom.${s}.title`)}</b><span>{t(`ai.symptom.${s}.text`)}</span></button>)}</div>}
          <p className="demo" role="status">{hint}</p>
          <Trying on={trying} skip={() => { skip(); again(); }} />
        </div>
        {said && <div ref={out} className="land"><div className="answer-card surface">
          <div aria-live="polite" className="said"><Said key={said.text} r={said} again={again} /></div>
          {!said.help && <form className="line" onSubmit={(e: FormEvent) => { e.preventDefault(); if (more.trim()) void run(more, false); }}>
            <Input id="more" size="lg" aria-label={t("drawer.input.aria")} placeholder={t("drawer.input.placeholder")} maxLength={1000} value={more} onValueChange={setMore} /><Button size="lg" type="submit" disabled={busy}>{t("drawer.send")}</Button></form>}
          <div className="row"><Button size="lg" variant="filled" onClick={() => open("booking")}>{t("ai.report.book")}</Button><Button size="lg" onClick={() => open("remote")}>{t("header.remote.long")}</Button></div>
        </div></div>}
      </div>
    </section>
  );
}

const CHIPS = ["games", "win11", "paste"];
type Turn = { me: string } | { r: Answered };
/** The guide as a conversation: it keeps the case, so «نشد» brings the next steps. */
export function Chat({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t, lang, open: show } = useSite();
  const kase = useRef<Case | null>(null), log = useRef<HTMLDivElement>(null), box = useRef<HTMLFormElement>(null);
  const [turns, setTurns] = useState<Turn[]>([]), [text, setText] = useState("");
  const { busy, trying, run, drop, skip } = useAnswer();
  const reset = () => { drop(); kase.current = null; setTurns([]); setText(""); }, focus = () => box.current?.querySelector("input")?.focus();
  useEffect(reset, [lang]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (turns.length) [...(log.current?.querySelectorAll(".mine") ?? [])].at(-1)?.scrollIntoView({ block: "start" }); }, [turns]);
  const say = async (q: string) => {
    if (!q.trim() || busy) return;
    setTurns((x) => [...x, { me: q }]); setText("");
    const r = await run((signal, local) => answer(kase.current, q, { t, lang, signal, local }));
    if (r) { kase.current = r.kase; setTurns((x) => [...x, { r }]); }
  };
  return <Sheet open={open} onOpenChange={onOpenChange} title={t("drawer.title")} closeButton>
    <div className="chat">
      <ScrollArea className="chat-log" role="log" aria-label={t("drawer.history.aria")}>
        <p className="fine">{t("drawer.welcome.source")}</p>
        <div className="bubble">{t("drawer.welcome")}</div>
        {turns.length === 0 && <div className="row">{CHIPS.map((c) => <Button key={c} onClick={() => void say(t(`drawer.chip.${c}.ask`))}>{t(`drawer.chip.${c}`)}</Button>)}</div>}
        <div ref={log}>{turns.map((x, i) => "me" in x ? <div key={i} className="bubble mine" dir="auto">{x.me}</div> : <div key={i} className="bubble said"><Said r={x.r} again={focus} /></div>)}</div>
        {busy && !trying && <p className="fine">{t("ai.btn.busy")}</p>}
      </ScrollArea>
      <Toast /><Trying on={trying} skip={() => { skip(); focus(); }} />
      <form ref={box} className="line" onSubmit={(e) => { e.preventDefault(); void say(text); }}>
        <Input size="lg" aria-label={t("drawer.input.aria")} placeholder={t("drawer.input.placeholder")} maxLength={1000} value={text} onValueChange={setText} /><Button size="lg" variant="filled" type="submit" disabled={busy}>{t("drawer.send")}</Button></form>
      <div className="row"><Button onClick={reset}>{t("drawer.reset")}</Button><Button onClick={() => show("remote")}>{t("header.remote.long")}</Button><Button onClick={() => show("aikey")}>{t("drawer.settings.menu")}</Button></div>
      {hasKey() && <p className="fine"><KeyStatus /></p>}
    </div>
  </Sheet>;
}
