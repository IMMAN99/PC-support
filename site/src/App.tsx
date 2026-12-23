import { startTransition, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { Button, Glass, Toolbar } from "glisse";
import { Ctx, Icon, loadCopy, makeSite, Tabs, Toast, type Lang, type Problem, type Site } from "./lib";
import { Legal, type LegalKey } from "./legal";
import { Faq, Footer, Help, Hero, Office, Plans, Remote, Slow } from "./sections";
import { Booking } from "./booking";
import { Chat, Check } from "./guide";
import { AiKey } from "./aikey";
import { oldKey } from "./ai";
import { chosen, Consent, ConsentSettings, rules } from "./consent";
import { Login, MenuSheet } from "./overlays";
import { Track } from "./track";
import { useLive } from "./live";
import { RemoteForm } from "./remote";

export const LINKS: [id: string, key: string][] = [["check", "nav.ai"], ["remote", "nav.remote"], ["slow", "nav.slow"], ["plans", "nav.plans"], ["office", "nav.office"]];
/** Section addresses of the page before this one: links to them are in use (assets/pages, saved links). */
const OLD: Record<string, string> = { "ai-diagnostic": "check", "remote-support": "remote", "slow-pc": "slow", "get-help": "help", overview: "top" };
export const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });

export function App({ first = "fa" }: { first?: Lang }) {
  const [lang, setLang] = useState<Lang>(first);
  const [dark, setDark] = useState(false);
  const [askCookies, setAskCookies] = useState(false), [keys, setKeys] = useState(false);   // the key window lies over the chat, which stays as it was
  const [ask, setAsk] = useState({ id: 0, text: "" }), [arg, setArg] = useState<string | null>(null);   // what a window opens with: a booking's service, or a tracking code and four digits
  const [shown, setShown] = useState<Parameters<Site["open"]>[0]>(null);
  const [legal, setLegal] = useState<LegalKey | null>(null);   // over the other windows, so a half-filled form stays under it
  const [problem, setProblem] = useState<Problem>("bsod");
  const [here, setHere] = useState("top");
  const site = useMemo(() => makeSite(lang, (what, s) => { if (what === "privacy" || what === "terms" || what === "cookies") return setLegal(what); if (what === "aikey") return setKeys(true); setArg(s ?? null); setShown(what); }), [lang]);
  const { t } = site, { portal, session } = useLive(), account = session ? session.name || t("login.panel") : t("login.label");

  useLayoutEffect(() => { setAskCookies(!chosen()); setKeys(oldKey()); setDark(document.documentElement.dataset.theme === "dark"); }, []);   // after the ready-made HTML, which is the same for everyone
  useEffect(() => {
    const r = document.documentElement, meta = (q: string, v: string) => document.querySelector(`meta[${q}]`)?.setAttribute("content", v);
    r.lang = lang; r.dir = lang === "fa" ? "rtl" : "ltr"; document.title = t("meta.title"); meta('name="description"', t("meta.description")); meta('property="og:locale"', lang === "fa" ? "fa_IR" : "en_US");
  }, [lang, t]);
  useEffect(() => {
    const look = () => { const to = location.hash.slice(1); if (to === "privacy" || to === "terms" || to === "cookies") setLegal(to); else if (OLD[to]) document.getElementById(OLD[to])?.scrollIntoView(); };
    look(); window.addEventListener("hashchange", look);
    return () => window.removeEventListener("hashchange", look);
  }, []);
  useEffect(() => {
    const seen = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) setHere(e.target.id); }), { rootMargin: "-45% 0px -50% 0px" });
    document.querySelectorAll("main > section[id]").forEach((s) => seen.observe(s));
    return () => seen.disconnect();
  }, []);

  const flip = () => { const mode = document.documentElement.dataset.theme = dark ? "light" : "dark"; rules().__poshtibanThemeMode = mode; rules().consentStore("poshtiban_theme", mode); startTransition(() => setDark(!dark)); }, other: Lang = lang === "fa" ? "en" : "fa";
  const speak = () => void loadCopy(other).then(() => {
    const u = new URL(location.href); if (other === "en") u.searchParams.set("lang", "en"); else u.searchParams.delete("lang"); history.replaceState(null, "", u);
    rules().consentStore("poshtiban_lang", other); setLang(other); });
  const theme = t("theme.label", { mode: t(dark ? "theme.dark" : "theme.light") });
  // each part is drawn again only when its own content changes, not on every scroll step, theme change or opened window
  const page = useMemo(() => <>
    <main id="main" tabIndex={-1}>
      <Hero problem={problem} pick={setProblem} run={(text) => { setAsk((x) => ({ id: x.id + 1, text })); go("check"); }} />
      <Help /><Check ask={ask} /><Remote /><Slow /><Plans /><Office /><Faq />
    </main>
    <Footer />
  </>, [problem, ask]);
  const head = useMemo(() =>
    <header className="head">
      <Glass className="brand" variant="regular"><a href="#top" aria-label={t("header.logo.aria")}><Icon name="logo" />{t("header.logo")}</a></Glass>
      <nav className="wide" aria-label={t("nav.aria")}>
        <Toolbar aria-label={t("nav.aria")} items={[LINKS.map(([id, k]) => ({ label: t(k), href: `#${id}` }))]} />
      </nav>
      <div className="tools">
        <Button size="lg" className="wide" icon={<Icon name="chat" />} aria-label={t("drawer.launcher")} title={t("drawer.launcher")} onClick={() => setShown("chat")} />
        {portal !== null && <Button size="lg" className="wide" icon={<Icon name="user" />} aria-label={account} title={account} onClick={() => setShown("login")} />}
        <Button size="lg" className="wide" icon={<Icon name="search" />} aria-label={t("header.track.aria")} title={t("header.track.aria")} onClick={() => setShown("track")} />
        <Button size="lg" lang={lang === "fa" ? "en" : "fa"} aria-label={lang === "fa" ? "English" : "فارسی"} onClick={speak}>{lang === "fa" ? "EN" : "فا"}</Button>
        <Button size="lg" icon={<Icon name={dark ? "moon" : "sun"} />} aria-label={theme} title={theme} onClick={flip} />
        <Button size="lg" className="wide" variant="filled" onClick={() => setShown("remote")}>{t("header.remote.long")}</Button>
        <Button size="lg" className="narrow" icon={<Icon name="menu" />} aria-label={t("header.menu.aria")} onClick={() => setShown("menu")} />
      </div>
    </header>, [dark, t, portal, account]);
  const dock = useMemo(() =>
    <div className="dock narrow">
      <Tabs aria-label={t("nav.aria")} value={here === "check" || here === "remote" || here === "plans" || here === "office" ? here : null} onValueChange={go} items={[
        { value: "check", label: t(lang === "fa" ? "footer.help.title" : "nav.ai"), icon: <Icon name="spark" /> }, { value: "remote", label: t("header.remote.short"), icon: <Icon name="screen" /> },
        { value: "plans", label: t("nav.plans"), icon: <Icon name="tag" /> }, { value: "office", label: t("nav.office"), icon: <Icon name="pin" /> }]} />
    </div>, [here, t]);
  const shut = (o: boolean) => { if (!o) setShown(null); };
  return (
    <Ctx.Provider value={site}>
      <div className="sky" data-glisse-backdrop="" aria-hidden="true" />
      <a className="skip" href="#main">{t("skip.link")}</a>
      {head}
      {page}
      {dock}
      <MenuSheet open={shown === "menu"} onOpenChange={shut} />
      <RemoteForm open={shown === "remote"} onOpenChange={shut} />
      <Track open={shown === "track"} onOpenChange={shut} find={arg} />
      <Booking open={shown === "booking"} onOpenChange={shut} service={arg} />
      <Chat open={shown === "chat"} onOpenChange={shut} />
      <Login open={shown === "login"} onOpenChange={shut} />
      <AiKey open={keys} onOpenChange={setKeys} />
      <ConsentSettings open={shown === "consent"} onOpenChange={shut} done={() => { setShown(null); setAskCookies(false); }} />
      <Legal which={legal} onOpenChange={(o) => { if (o) return; setLegal(null); if (/^#(privacy|terms|cookies)$/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search); }} />
      {askCookies && <Consent done={() => setAskCookies(false)} />}
      <Toast />
    </Ctx.Provider>
  );
}
