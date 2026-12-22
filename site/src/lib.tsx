import { createContext, useContext, type CSSProperties, type ReactNode } from "react";
import { SegmentedControl, TabBar, type SegmentedControlProps, type TabBarProps } from "glisse";
import copy from "./copy.json";

export type Lang = "fa" | "en";
export type Problem = "bsod" | "slow" | "wifi" | "fan";
export const PROBLEMS: Problem[] = ["bsod", "slow", "wifi", "fan"];

const DICT = copy as Record<Lang, Record<string, string>>;
/** Words the live site does not have, because only a prototype needs them. New copy: not approved yet. */
const DEMO: Record<Lang, Record<string, string>> = {
  fa: { "demo.note": "این یک نمونهٔ طراحی است؛ چیزی فرستاده یا ثبت نمی‌شود.", "demo.foot": "نمونهٔ طراحی با Glisse", "demo.login": "ورود" },
  en: { "demo.note": "This is a design prototype; nothing is sent or saved.", "demo.foot": "Design prototype with Glisse", "demo.login": "Sign in" },
};

export interface Site { lang: Lang; t: (key: string, p?: Record<string, string | number>) => string; n: (v: number) => string; open: (what: "remote" | "booking" | "track" | "menu" | "chat" | "login" | null, service?: string) => void }
export const makeSite = (lang: Lang, open: Site["open"]): Site => {
  const n = (v: number) => v.toLocaleString(lang === "fa" ? "fa-IR" : "en-US");
  return { lang, n, open, t: (k, p) => (DICT[lang][k] ?? DEMO[lang][k] ?? DICT.fa[k] ?? k).replace(/\{(\w+)\}/g, (m, x: string) => (p && x in p ? (typeof p[x] === "number" ? n(p[x]) : p[x]) : m)) };
};
export const Ctx = createContext<Site>(null!);
export const useSite = () => useContext(Ctx);

/** Glisse 1.0.2 counts the highlight of SegmentedControl and TabBar from the left, so in RTL it lands on the wrong item.
 *  Both run left-to-right here, with their items reversed in Persian. `w` is the width of one item. */
export function Segmented({ items, w = 116, ...rest }: SegmentedControlProps & { w?: number }) {
  const { lang } = useSite();
  items = items.map((i) => ({ ...i, label: <bdi dir={lang === "fa" ? "rtl" : "ltr"}>{i.label}</bdi> }));   // the control runs ltr, its Persian labels do not
  return <div className="segrow"><SegmentedControl size="lg" {...rest} dir="ltr" style={{ "--lg-tab-width": `${Math.round(lang === "fa" ? w : w * 1.32)}px` } as CSSProperties} items={lang === "fa" ? [...items].reverse() : items} /></div>;
}
export function Tabs({ items, ...rest }: TabBarProps) {
  const { lang } = useSite();
  return <TabBar {...rest} dir="ltr" items={lang === "fa" ? [...items].reverse() : items} />;
}

/** An Iranian mobile number, typed with Persian, Arabic or Latin digits. */
export const isMobile = (s: string) => /^09\d{9}$/.test(s.trim().replace(/[۰-۹٠-٩]/g, (d) => String(d.charCodeAt(0) & 15)));

const PATHS = {
  photo: <><rect x="3" y="5" width="18" height="14" rx="3" /><circle cx="9" cy="10.5" r="1.6" /><path d="M4 17l5-4 3.5 3 3.5-3.5 4.5 4" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 20c1-4 4-6 8-6s7 2 8 6" /></>,
  chat: <path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4.5 3.5V17H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z" />,
  spark: <path d="M12 3l1.9 5.6L19.5 10.5 13.9 12.4 12 18l-1.9-5.6L4.5 10.5l5.6-1.9zM19 16v4M17 18h4" />,
  screen: <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>,
  logo: <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4M7 10h2l1.5-2.5L13 12l1.5-2H17" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" /></>,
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
  arrow: <path d="M14.5 5.5L8 12l6.5 6.5" />,
} satisfies Record<string, ReactNode>;
export type IconName = keyof typeof PATHS;
/** `arrow` points to "next": left in Persian, right in English (DESIGN.md). */
export const Icon = ({ name }: { name: IconName }) =>
  <svg className="ic" data-arrow={name === "arrow" ? "next" : undefined} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>;
