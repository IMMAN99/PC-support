import { Component, type ReactNode } from "react";
import { makeSite, type Lang } from "./lib";

/** The approved 404 and 50x texts (assets/pages) in the prototype's look. Links only, so it works when nothing else does. */
export function ErrorPage({ code, lang }: { code: "404" | "50x"; lang: Lang }) {
  const { t } = makeSite(lang, () => undefined);
  return <><div className="sky" aria-hidden="true" /><main className="oops" id="main"><div className="surface">
    {code === "404" && <p className="fine">{t("error.404.code")}</p>}
    <h1>{t(`error.${code}.title`)}</h1><p>{t(`error.${code}.text`)}</p><a className="cta" href="./">{t(`error.${code}.action`)}</a>
  </div></main></>;
}

/** If the page itself breaks, show the approved «not available» text instead of an empty window. */
export class Guard extends Component<{ lang: Lang; children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  render() { return this.state.broken ? <ErrorPage code="50x" lang={this.props.lang} /> : this.props.children; }
}
