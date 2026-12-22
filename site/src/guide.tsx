import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent, type ReactNode } from "react";
import { Button, Glass, Input, ScrollArea, Sheet } from "glisse";
// The site's own built-in guide, unchanged: rule-based, runs in the page, no network, no storage, no AI model.
import "../../assets/js/ai/guide-knowledge.js";
import "../../assets/js/ai/local-guide.js";
import { Icon, Segmented, useSite } from "./lib";

interface Reply { route: string; markdown: string }
type Case = object;
const Guide = (window as unknown as { PoshtibanGuide: { createCase(): Case; respond(k: Case, text: string, o: { lang: string }): Reply } }).PoshtibanGuide;

const inline = (s: string): ReactNode[] => s.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((x, i) => (x.startsWith("**") ? <strong key={i}>{x.slice(2, -2)}</strong> : x.startsWith("`") ? <code key={i} dir="ltr">{x.slice(1, -1)}</code> : x));
/** The small Markdown subset the guide writes: one heading, bold, bullets, numbered lines. Text only, never HTML. */
export function Answer({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let items: ReactNode[] = [], kind = "";
  const flush = () => { if (items.length) out.push(kind === "ol" ? <ol key={out.length}>{items}</ol> : <ul key={out.length}>{items}</ul>); items = []; };
  text.split("\n").forEach((line, i) => {
    const li = /^(?:([-•])|[\d۰-۹]+[.)])\s+(.*)$/.exec(line);
    if (li) { const k = li[1] ? "ul" : "ol"; if (k !== kind) flush(); kind = k; items.push(<li key={i}>{inline(li[2])}</li>); return; }
    flush();
    if (line.startsWith("#")) out.push(<h3 key={i}>{inline(line.replace(/^#+\s*/, ""))}</h3>); else if (line.trim()) out.push(<p key={i}>{inline(line)}</p>);
  });
  flush();
  return <div className="md" dir="auto">{out}</div>;
}

/** The full sentences the live page's quick examples fill in; the guide reads them better than the short Persian labels. */
const FULL = ["سیستم روشن میشه ولی تصویر نمیده و فن‌ها با دور بالا کار میکنن", "ویندوز موقع بالا اومدن صفحه آبی با کد CRITICAL_PROCESS_DIED میده", "هارد دیسکم صدای تیک‌تیک میده و تسک‌منیجر مصرف ۱۰۰٪ دیسک رو نشون میده"];
const EXAMPLES = [1, 2, 3], SYMPTOMS = ["heat", "display", "slow", "bsod"];
const MAX = 10 * 1024 * 1024;

/** The troubleshooter section. `ask` arrives from the hero's box; a new `id` runs it again. */
export function Check({ ask }: { ask: { id: number; text: string } }) {
  const { t, lang, open } = useSite();
  const [tab, setTab] = useState("prompt"), [text, setText] = useState(""), [notes, setNotes] = useState("");
  const [photo, setPhoto] = useState<{ url: string; name: string } | null>(null), [symptom, setSymptom] = useState("");
  const [hint, setHint] = useState(""), [answer, setAnswer] = useState(""), [more, setMore] = useState("");
  const kase = useRef<Case>(Guide.createCase()), out = useRef<HTMLDivElement>(null);
  const run = (q: string, fresh = true) => {
    if (!q.trim()) { setHint(t("ai.hint.empty")); return; }
    if (fresh) kase.current = Guide.createCase();
    setHint(""); setMore(""); setAnswer(Guide.respond(kase.current, q, { lang }).markdown);
    setTimeout(() => out.current?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }), 60);
  };
  useEffect(() => { if (ask.id) { setTab("prompt"); setText(ask.text); run(ask.text); } }, [ask.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setAnswer(""); setHint(""); setSymptom(""); }, [lang]);
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);
  const take = (f?: File) => {
    if (!f) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type) || f.size > MAX) { setHint(t("ai.drop.zone.formats")); return; }
    setHint(""); setPhoto({ url: URL.createObjectURL(f), name: f.name });
  };
  const pickTab = (v: string) => { setTab(v); setHint(""); setAnswer(""); };
  return (
    <section id="check" aria-labelledby="h-check">
      <h2 id="h-check">{t("ai.title")}</h2><p className="lead">{t("ai.lead")}</p>
      <Segmented w={138} aria-label={t("ai.title")} value={tab} onValueChange={pickTab} items={["prompt", "vision", "standard"].map((v) => ({ value: v, label: t(`ai.tab.${v}`) }))} />
      <div className={answer ? "check has-answer" : "check"}>
        <Glass className="ask-card" variant="regular">
          {tab === "prompt" && <form onSubmit={(e) => { e.preventDefault(); run(text); }}>
            <label htmlFor="problem">{t("ai.problem.heading")}</label>
            <textarea id="problem" rows={4} maxLength={1000} placeholder={t("ai.problem.input.placeholder")} value={text} onChange={(e) => { setText(e.target.value); setHint(""); }} />
            <p className="fine">{t("ai.examples.label")}</p>
            <div className="row">{EXAMPLES.map((i) => <Button key={i} onClick={() => { setText(lang === "fa" ? FULL[i - 1] : t(`ai.example.${i}`)); setHint(""); }}>{t(`ai.example.${i}`)}</Button>)}</div>
            <Button size="lg" variant="filled" type="submit">{t("ai.btn.label")}</Button>
          </form>}
          {tab === "vision" && <form onSubmit={(e) => { e.preventDefault(); if (!notes.trim()) setHint(t("ai.ocr.disabled")); else run(notes); }}>
            <h3>{t("ai.vision.title")}</h3>
            {photo ? <figure><img src={photo.url} alt={t("ai.image.preview.alt")} /><figcaption dir="auto">{photo.name}</figcaption><Button onClick={() => setPhoto(null)}>{t("ai.drop.zone.remove")}</Button></figure>
              : <label className="drop" onDragOver={(e: DragEvent) => e.preventDefault()} onDrop={(e: DragEvent) => { e.preventDefault(); take(e.dataTransfer.files[0]); }}>
                <input type="file" accept="image/jpeg,image/png,image/webp" aria-label={t("ai.drop.zone.area.aria")} onChange={(e: ChangeEvent<HTMLInputElement>) => take(e.target.files?.[0])} />
                <Icon name="photo" /><b>{t("ai.drop.zone.hint")}</b><span className="fine">{t("ai.drop.zone.formats")}</span></label>}
            <label htmlFor="notes">{t("ai.vision.notes.label")}</label>
            <Input id="notes" size="lg" maxLength={1000} placeholder={t("ai.vision.notes.placeholder")} value={notes} onValueChange={(v) => { setNotes(v); setHint(""); }} />
            <p className="fine">{t("ai.ocr.disabled")}</p>
            <Button size="lg" variant="filled" type="submit" disabled={!photo}>{t("ai.btn.label")}</Button>
          </form>}
          {tab === "standard" && <div className="symptoms" role="group" aria-label={t("ai.tab.standard")}>{SYMPTOMS.map((s) => <button key={s} type="button" aria-pressed={symptom === s} onClick={() => { setSymptom(s); run(s === "display" && lang === "fa" ? FULL[0] : `${t(`ai.symptom.${s}.title`)}. ${t(`ai.symptom.${s}.text`)}`); }}>
            <b>{t(`ai.symptom.${s}.title`)}</b><span>{t(`ai.symptom.${s}.text`)}</span></button>)}</div>}
          <p className="demo" role="status">{hint}</p>
        </Glass>
        {answer && <div ref={out} className="land"><Glass className="answer-card" variant="regular">
          <p className="fine">{t("ai.badge.placeholder")}</p>
          <div aria-live="polite"><Answer text={answer} /></div>
          <form className="line" onSubmit={(e: FormEvent) => { e.preventDefault(); if (more.trim()) run(more, false); }}>
            <Input size="lg" aria-label={t("drawer.input.aria")} placeholder={t("drawer.input.placeholder")} maxLength={1000} value={more} onValueChange={setMore} /><Button size="lg" type="submit">{t("drawer.send")}</Button></form>
          <div className="row"><Button size="lg" variant="filled" onClick={() => open("booking")}>{t("ai.report.book")}</Button><Button size="lg" onClick={() => open("remote")}>{t("header.remote.long")}</Button></div>
        </Glass></div>}
      </div>
    </section>
  );
}

const CHIPS = ["games", "win11", "paste"];
interface Turn { me: boolean; text: string }
/** The guide as a conversation: it keeps the case, so «نشد» brings the next steps. */
export function Chat({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t, lang, open: show } = useSite();
  const kase = useRef<Case>(Guide.createCase()), log = useRef<HTMLDivElement>(null);
  const [turns, setTurns] = useState<Turn[]>([]), [text, setText] = useState("");
  const reset = () => { kase.current = Guide.createCase(); setTurns([]); setText(""); };
  useEffect(reset, [lang]);
  useEffect(() => { if (turns.length) [...(log.current?.querySelectorAll(".mine") ?? [])].at(-1)?.scrollIntoView({ block: "start" }); }, [turns]);
  const say = (q: string) => { if (!q.trim()) return; const r = Guide.respond(kase.current, q, { lang }); setTurns((x) => [...x, { me: true, text: q }, { me: false, text: r.markdown }]); setText(""); };
  return <Sheet open={open} onOpenChange={onOpenChange} title={t("drawer.title")} closeButton>
    <div className="chat">
      <ScrollArea className="chat-log" role="log" aria-label={t("drawer.history.aria")}>
        <p className="fine">{t("drawer.welcome.source")}</p>
        <div className="bubble">{t("drawer.welcome")}</div>
        {turns.length === 0 && <div className="row">{CHIPS.map((c) => <Button key={c} onClick={() => say(t(`drawer.chip.${c}.ask`))}>{t(`drawer.chip.${c}`)}</Button>)}</div>}
        <div ref={log}>{turns.map((x, i) => <div key={i} className={x.me ? "bubble mine" : "bubble"} dir="auto">{x.me ? x.text : <Answer text={x.text} />}</div>)}</div>
      </ScrollArea>
      <form className="line" onSubmit={(e) => { e.preventDefault(); say(text); }}>
        <Input size="lg" aria-label={t("drawer.input.aria")} placeholder={t("drawer.input.placeholder")} maxLength={1000} value={text} onValueChange={setText} /><Button size="lg" variant="filled" type="submit">{t("drawer.send")}</Button></form>
      <div className="row"><Button onClick={reset}>{t("drawer.reset")}</Button><Button onClick={() => show("remote")}>{t("header.remote.long")}</Button></div>
    </div>
  </Sheet>;
}
