import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Glass, SegmentedControl, TabBar, type SegmentedControlProps, type TabBarProps } from "glisse";
import fa from "./copy.fa.json";
import { markOrder, rowKeys } from "../../assets/glisse-rtl";

export type Lang = "fa" | "en";
export type Problem = "bsod" | "slow" | "wifi" | "fan";
export const PROBLEMS: Problem[] = ["bsod", "slow", "wifi", "fan"];

const DICT: Record<Lang, Record<string, string>> = { fa, en: {} };
/** Persian comes with the page (it is also the fallback); English is downloaded when someone chooses it. */
export const loadCopy = async (lang: Lang) => { if (lang === "en") DICT.en = (await import("./copy.en.json")).default; };
/** Words the live site does not have, because only a prototype needs them. New copy: not approved yet. `demo.from` (price line, approved 2026-12-23) stays in the real site. */
const DEMO: Record<Lang, Record<string, string>> = {
  fa: { "demo.note": "این یک نمونهٔ طراحی است؛ چیزی فرستاده یا ثبت نمی‌شود.", "demo.foot": "نمونهٔ طراحی با Glisse", "demo.from": "{min} دقیقهٔ اول ریموت رایگان؛ کارها از {credits} اعتبار ({toman} تومان)" },
  en: { "demo.note": "This is a design prototype; nothing is sent or saved.", "demo.foot": "Design prototype with Glisse", "demo.from": "First {min} minutes of remote help free; jobs from {credits} credits ({toman} Toman)" },
};

export interface Site { lang: Lang; t: (key: string, p?: Record<string, string | number>) => string; n: (v: number) => string; digits: (v: string | number) => string; open: (what: "remote" | "booking" | "track" | "menu" | "chat" | "login" | "aikey" | "consent" | "privacy" | "terms" | "cookies" | null, arg?: string) => void }
export const makeSite = (lang: Lang, open: Site["open"]): Site => {
  const n = (v: number) => v.toLocaleString(lang === "fa" ? "fa-IR" : "en-US");
  const digits = (v: string | number) => lang === "fa" ? String(v).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[+d]) : String(v);   // a phone number or code: no grouping
  return { lang, n, digits, open, t: (k, p) => (DICT[lang][k] ?? DEMO[lang][k] ?? DICT.fa[k] ?? k).replace(/\{(\w+)\}/g, (m, x: string) => (p && x in p ? (typeof p[x] === "number" ? n(p[x]) : p[x]) : m)) };
};
export const Ctx = createContext<Site>(null!);
export const useSite = () => useContext(Ctx);
export const TEL = "tel:+982188972211";
/** A short message at the bottom of the page. A window over the page needs a <Toast /> of its own to be heard. */
export const say = (text: string) => { window.dispatchEvent(new CustomEvent("pp-say", { detail: text })); };
export function Toast() {
  const [text, setText] = useState("");
  useEffect(() => {
    let timer = 0;
    const hear = (e: Event) => { setText((e as CustomEvent<string>).detail); clearTimeout(timer); timer = window.setTimeout(() => setText(""), 5000); };
    window.addEventListener("pp-say", hear);
    return () => { clearTimeout(timer); window.removeEventListener("pp-say", hear); };
  }, []);
  return <p className="toast" role="status">{text}</p>;
}
/** What a visitor typed or chose in the ready-made page before the script ran: it stays on screen, but React does not hear of it. */
export const useEarly = (id: string, set: (value: string) => void) =>
  useEffect(() => { const v = (document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement).value; if (v) set(v); }, []);   // eslint-disable-line react-hooks/exhaustive-deps

/** Glisse's SegmentedControl and TabBar, run left-to-right with their items reversed in Persian (why: assets/glisse-rtl.ts). `w` is the widest one item gets. */
export function Segmented({ items, w = 116, ...rest }: SegmentedControlProps & { w?: number }) {
  const { lang } = useSite(), rev = lang === "fa", ref = useRef<HTMLDivElement>(null);
  useEffect(() => markOrder(ref.current, rev));
  items = items.map((i) => ({ ...i, label: <bdi dir={rev ? "rtl" : "ltr"}>{i.label}</bdi> }));   // the control runs ltr, its Persian labels do not
  return <div className="segrow"><SegmentedControl ref={ref} size="lg" {...rest} dir="ltr" onKeyDownCapture={rowKeys(rev)} style={{ "--lg-tab-width": `${Math.round(rev ? w : w * 1.32)}px` } as CSSProperties} items={rev ? [...items].reverse() : items} /></div>;
}
export function Tabs({ items, ...rest }: TabBarProps) {
  const { lang } = useSite(), rev = lang === "fa", ref = useRef<HTMLDivElement>(null);
  useEffect(() => markOrder(ref.current, rev));
  return <TabBar ref={ref} {...rest} dir="ltr" onKeyDownCapture={rowKeys(rev)} items={rev ? [...items].reverse() : items} />;
}

/** A pane of glass over a photo. The glass is a layer behind the content, so no Glisse control ever sits inside a Glass. */
export const Pane = ({ children }: { children: ReactNode }) => <div className="pane"><Glass className="pane-glass" variant="regular" aria-hidden="true" />{children}</div>;

const PATHS = {
  photo: <><rect x="3" y="5" width="18" height="14" rx="3" /><circle cx="9" cy="10.5" r="1.6" /><path d="M4 17l5-4 3.5 3 3.5-3.5 4.5 4" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 20c1-4 4-6 8-6s7 2 8 6" /></>,
  chat: <path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4.5 3.5V17H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" />,
  spark: <path d="M12 3l1.9 5.6L19.5 10.5 13.9 12.4 12 18l-1.9-5.6L4.5 10.5l5.6-1.9zM19 16v4M17 18h4" />,
  screen: <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>,
  logo: <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4M7 10h2l1.5-2.5L13 12l1.5-2H17" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2.4v2.2M12 19.4v2.2M2.4 12h2.2M19.4 12h2.2M5 5l1.6 1.6M17.4 17.4 19 19M19 5l-1.6 1.6M6.6 17.4 5 19" /></>,
  moon: <path d="M20.6 14.4A8.6 8.6 0 0 1 9.6 3.4a8.6 8.6 0 1 0 11 11z" />,
  shield: <><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" /><path d="M9 12l2.2 2.2L15.5 10" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  tag: <><path d="M3.5 12V4.5H11l9 9-7.5 7.5z" /><circle cx="8" cy="9" r="1.2" /></>,
  pin: <><path d="M12 21c4.5-5 7-8.3 7-11.5a7 7 0 1 0-14 0C5 12.7 7.5 16 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></>,
  phone: <path d="M5 4h4l1.5 5-2.5 1.5a12 12 0 0 0 5.5 5.5L15 13.5l5 1.5v4a1.5 1.5 0 0 1-1.5 1.5A15 15 0 0 1 3.5 5.5 1.5 1.5 0 0 1 5 4z" />,
  wrench: <path d="M14.7 6.300a4 4 0 0 0-5.4 5.400L3.5 17.5a2 2 0 0 0 3 3l5.8-5.800a4 4 0 0 0 5.4-5.400l-2.6 2.6-2.4-.6-.6-2.400z" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  wifi: <><path d="M3 9.5a13 13 0 0 1 18 0M6 13a8.5 8.5 0 0 1 12 0M9 16.300a4.3 4.3 0 0 1 6 0" /><path d="M12 19.5v.1M4 4l16 16" /></>,
  fan: <><circle cx="12" cy="12" r="1.8" /><path d="M12 10.200c-2-3-1-6.7 2-6.7 2.5 0 2.5 4-.5 7.200M13.6 13c3.6-.3 6.3 2.4 4.8 5-1.3 2.2-4.7.2-6-3.900M10.4 13c-1.6 3.2-5.3 4.1-6.8 1.5-1.2-2.2 2.2-4.2 6.5-3.3" /></>,
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  arrow: <path d="M14.5 5.5L8 12l6.5 6.5" />,
} satisfies Record<string, ReactNode>;
export type IconName = keyof typeof PATHS;
/** `arrow` points to "next": left in Persian, right in English (DESIGN.md). */
export const Icon = ({ name }: { name: IconName }) =>
  <svg className="ic" data-arrow={name === "arrow" ? "next" : undefined} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>;

const inline = (s: string): ReactNode[] => s.split(/(\*\*[^*]+\*\*|`[^`]+`|https:\/\/[^\s«»()[\]<>"']*[^\s«»()[\]<>"'.,،؛:!?؟])/).map((x, i) => (x.startsWith("**") ? <strong key={i}>{x.slice(2, -2)}</strong> : x.startsWith("`") ? <code key={i} dir="ltr">{x.slice(1, -1)}</code> : x.startsWith("https://") ? <a key={i} href={x} target="_blank" rel="noopener noreferrer" dir="ltr">{x}</a> : x));
/** The small Markdown subset the guide and the legal texts use: headings, bold, bullets, numbered lines, code and https links. Text only, never HTML. */
export function Answer({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let items: ReactNode[] = [], kind = "", code: string[] | null = null;
  const flush = () => { if (items.length) out.push(kind === "ol" ? <ol key={out.length}>{items}</ol> : <ul key={out.length}>{items}</ul>); items = []; };
  text.split("\n").forEach((line, i) => {
    if (/^\s*```/.test(line)) { flush(); if (code) out.push(<pre key={i} dir="ltr">{code.join("\n")}</pre>); code = code ? null : []; return; }
    if (code) { code.push(line); return; }
    const li = /^\s*(?:([-•*])|[\d۰-۹]+[.)])\s+(.*)$/.exec(line);
    if (li) { const k = li[1] ? "ul" : "ol"; if (k !== kind) flush(); kind = k; items.push(<li key={i}>{inline(li[2])}</li>); return; }
    flush();
    if (line.startsWith("#")) out.push(<h3 key={i}>{inline(line.replace(/^#+\s*/, ""))}</h3>); else if (line.startsWith("> ")) out.push(<p key={i} className="fine">{inline(line.slice(2))}</p>); else if (line.trim()) out.push(<p key={i}>{inline(line)}</p>);
  });
  flush();
  if (code) out.push(<pre key="end" dir="ltr">{(code as string[]).join("\n")}</pre>);
  return <div className="md" dir="auto">{out}</div>;
}
