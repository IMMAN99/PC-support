import { Component, type ReactNode } from "react";
import { makeSite, type Lang } from "./lib";

/** The approved 404 and 50x texts (assets/pages) in this site's look. Links only, no script; the pages the web server sends say it in both languages. */
export function ErrorPage({ code, langs }: { code: "404" | "50x"; langs: Lang[] }) {
  return <><div className="sky" aria-hidden="true" /><main className="oops" id="main"><div className="surface">{langs.map((lang, i) => {
    const { t } = makeSite(lang, () => undefined), Title = i ? "h2" : "h1";
    return <div key={lang} lang={lang} dir={lang === "fa" ? "rtl" : "ltr"}>
      {code === "404" && <p className="fine">{t("error.404.code")}</p>}
      <Title>{t(`error.${code}.title`)}</Title><p>{t(`error.${code}.text`)}</p><a className="cta" href={import.meta.env.BASE_URL + (lang === "en" ? "?lang=en" : "")}>{t(`error.${code}.action`)}</a></div>;
  })}</div></main></>;
}

/** If the page itself breaks, show the approved «not available» text instead of an empty window. */
export class Guard extends Component<{ lang: Lang; children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  render() { return this.state.broken ? <ErrorPage code="50x" langs={[this.props.lang]} /> : this.props.children; }
}
