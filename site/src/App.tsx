import { startTransition, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { Button, Glass, Toolbar } from "glisse";
import { Ctx, Icon, loadCopy, makeSite, Tabs, type Lang, type Problem, type Site } from "./lib";
import { Legal, type LegalKey } from "./legal";
import { Faq, Footer, Help, Hero, Office, Plans, Remote, Slow } from "./sections";
import { Booking } from "./booking";
import { Chat, Check } from "./guide";
import { Consent, Login, MenuSheet } from "./overlays";
import { Track } from "./track";
import { useLive } from "./live";
import { RemoteForm } from "./remote";

export const LINKS: [id: string, key: string][] = [["check", "nav.ai"], ["remote", "nav.remote"], ["slow", "nav.slow"], ["plans", "nav.plans"], ["office", "nav.office"]];
export const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
export const saved = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const save = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } };

const drop = (k: string) => { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } };

export function App({ first = "fa" }: { first?: Lang }) {
  const [lang, setLang] = useState<Lang>(first);
  const [dark, setDark] = useState(false);
  const [allowed, setAllowed] = useState<boolean | null | undefined>(undefined);   // undefined: not read yet; the ready-made HTML is the same for everyone
  const [ask, setAsk] = useState({ id: 0, text: "" }), [arg, setArg] = useState<string | null>(null);   // what a window opens with: a booking's service, or a tracking code and four digits
  const [shown, setShown] = useState<Parameters<Site["open"]>[0]>(null);
  const [legal, setLegal] = useState<LegalKey | null>(null);   // over the other windows, so a half-filled form stays under it
  const [problem, setProblem] = useState<Problem>("bsod");
  const [here, setHere] = useState("top");
  const site = useMemo(() => makeSite(lang, (what, s) => { if (what === "privacy" || what === "terms" || what === "cookies") return setLegal(what); setArg(s ?? null); setShown(what); }), [lang]);
  const { t } = site, { portal, session } = useLive(), account = session ? session.name || t("login.panel") : t("login.label");

  useLayoutEffect(() => { const c = saved("glisse-consent"); setAllowed(c === null ? null : c === "yes"); setDark(document.documentElement.dataset.theme === "dark"); }, []);
  useEffect(() => { const r = document.documentElement; r.lang = lang; r.dir = lang === "fa" ? "rtl" : "ltr"; }, [lang]);
  useEffect(() => {
    if (allowed === undefined) return;
    if (allowed) { save("glisse-lang", lang); save("glisse-theme", dark ? "dark" : "light"); }
    else { drop("glisse-lang"); drop("glisse-theme"); }
  }, [allowed, lang, dark]);
  useEffect(() => {
    const seen = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) setHere(e.target.id); }), { rootMargin: "-45% 0px -50% 0px" });
    document.querySelectorAll("main > section[id]").forEach((s) => seen.observe(s));
    return () => seen.disconnect();
  }, []);

  const flip = () => { document.documentElement.dataset.theme = dark ? "light" : "dark"; startTransition(() => setDark(!dark)); }, other: Lang = lang === "fa" ? "en" : "fa";
  const choose = (prefs: boolean) => { save("glisse-consent", prefs ? "yes" : "no"); setAllowed(prefs); };
  const theme = t("theme.label", { mode: t(dark ? "theme.dark" : "theme.light") });
  // each part is drawn again only when its own content changes, not on every scroll step, theme change or opened window
  const page = useMemo(() => <>
    <main id="main" tabIndex={-1}>
      <Hero problem={problem} pick={setProblem} run={(text) => { setAsk((x) => ({ id: x.id + 1, text })); go("check"); }} />
      <Help /><Check ask={ask} /><Remote /><Slow /><Plans /><Office /><Faq />
    </main>
    <Footer cookies={() => setAllowed(null)} />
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
        <Button size="lg" lang={lang === "fa" ? "en" : "fa"} aria-label={lang === "fa" ? "English" : "فارسی"} onClick={() => void loadCopy(other).then(() => setLang(other))}>{lang === "fa" ? "EN" : "فا"}</Button>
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
      <Legal which={legal} onOpenChange={(o) => { if (!o) setLegal(null); }} />
      {allowed === null && <Consent choose={choose} />}
    </Ctx.Provider>
  );
}
