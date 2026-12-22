import { useEffect, useMemo, useState } from "react";
import { Button, Glass, Toolbar } from "glisse";
import { Ctx, Icon, makeSite, Tabs, type Lang, type Problem, type Site } from "./lib";
import { Faq, Footer, Help, Hero, Office, Plans, Remote, Slow } from "./sections";
import { Answer, MenuSheet, RemoteForm, Track } from "./overlays";

export const LINKS: [id: string, key: string][] = [["help", "nav.ai"], ["remote", "nav.remote"], ["slow", "nav.slow"], ["plans", "nav.plans"], ["office", "nav.office"]];
export const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
const saved = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const save = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } };

export function App() {
  const [lang, setLang] = useState<Lang>(() => (saved("glisse-lang") === "en" ? "en" : "fa"));
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === "dark");
  const [shown, setShown] = useState<Parameters<Site["open"]>[0]>(null);
  const [problem, setProblem] = useState<Problem>("bsod");
  const [here, setHere] = useState("top");
  const site = useMemo(() => makeSite(lang, (what, p) => { if (p) setProblem(p); setShown(what); }), [lang]);
  const { t } = site;

  useEffect(() => { const r = document.documentElement; r.lang = lang; r.dir = lang === "fa" ? "rtl" : "ltr"; save("glisse-lang", lang); }, [lang]);
  useEffect(() => { document.documentElement.dataset.theme = dark ? "dark" : "light"; }, [dark]);
  useEffect(() => {
    const seen = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) setHere(e.target.id); }), { rootMargin: "-45% 0px -50% 0px" });
    document.querySelectorAll("main > section[id]").forEach((s) => seen.observe(s));
    return () => seen.disconnect();
  }, []);

  const flip = () => { save("glisse-theme", dark ? "light" : "dark"); setDark(!dark); };
  const theme = t("theme.label", { mode: t(dark ? "theme.dark" : "theme.light") });
  const shut = (o: boolean) => { if (!o) setShown(null); };
  return (
    <Ctx.Provider value={site}>
      <div className="sky" data-glisse-backdrop="" aria-hidden="true" />
      <a className="skip" href="#main">{t("skip.link")}</a>
      <header className="head">
        <Glass className="brand" variant="regular"><a href="#top" aria-label={t("header.logo.aria")}><Icon name="logo" />{t("header.logo")}</a></Glass>
        <nav className="wide" aria-label={t("nav.aria")}>
          <Toolbar aria-label={t("nav.aria")} items={[LINKS.map(([id, k]) => ({ label: t(k), href: `#${id}` }))]} />
        </nav>
        <div className="tools">
          <Button size="lg" className="wide" icon={<Icon name="search" />} aria-label={t("header.track.aria")} title={t("header.track.aria")} onClick={() => setShown("track")} />
          <Button size="lg" lang={lang === "fa" ? "en" : "fa"} aria-label={lang === "fa" ? "English" : "فارسی"} onClick={() => setLang(lang === "fa" ? "en" : "fa")}>{lang === "fa" ? "EN" : "فا"}</Button>
          <Button size="lg" icon={<Icon name={dark ? "moon" : "sun"} />} aria-label={theme} title={theme} onClick={flip} />
          <Button size="lg" className="wide" variant="filled" onClick={() => setShown("remote")}>{t("header.remote.long")}</Button>
          <Button size="lg" className="narrow" icon={<Icon name="menu" />} aria-label={t("header.menu.aria")} onClick={() => setShown("menu")} />
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <Hero problem={problem} pick={setProblem} />
        <Help /><Remote /><Slow /><Plans /><Office /><Faq />
      </main>
      <Footer />
      <div className="dock narrow">
        <Tabs aria-label={t("nav.aria")} value={here === "help" || here === "remote" || here === "plans" || here === "office" ? here : null} onValueChange={go} items={[
          { value: "help", label: t(lang === "fa" ? "footer.help.title" : "nav.ai"), icon: <Icon name="spark" /> }, { value: "remote", label: t("header.remote.short"), icon: <Icon name="screen" /> },
          { value: "plans", label: t("nav.plans"), icon: <Icon name="tag" /> }, { value: "office", label: t("nav.office"), icon: <Icon name="pin" /> }]} />
      </div>
      <MenuSheet open={shown === "menu"} onOpenChange={shut} />
      <RemoteForm open={shown === "remote"} onOpenChange={shut} />
      <Track open={shown === "track"} onOpenChange={shut} />
      <Answer open={shown === "answer"} onOpenChange={shut} problem={problem} />
    </Ctx.Provider>
  );
}
