import { StrictMode } from "react";
import { App } from "./App";
import { ErrorPage, Guard } from "./error";
import type { Lang } from "./lib";

/** One tree for the browser and for the build-time HTML (prerender.tsx): React can only take over HTML that has the same shape. */
export const Root = ({ lang, page }: { lang: Lang; page?: "404" | "50x" }) =>
  <StrictMode><Guard lang={lang}>{page ? <ErrorPage code={page} lang={lang} /> : <App first={lang} />}</Guard></StrictMode>;
