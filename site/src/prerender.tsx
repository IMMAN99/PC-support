import { renderToString } from "react-dom/server";
import { loadCopy } from "./lib";
import { Root } from "./root";

export const ready = () => loadCopy("en");   // the error pages speak both languages
/** Used by scripts/prerender.mjs at build time only: the Persian pages as HTML. */
export const html = (page?: "404" | "50x") => renderToString(<Root lang="fa" page={page} />);
