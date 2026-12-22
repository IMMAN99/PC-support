import { renderToString } from "react-dom/server";
import { Root } from "./root";

/** Used by scripts/prerender.mjs at build time only: the Persian pages as HTML. */
export const html = (page?: "404" | "50x") => renderToString(<Root lang="fa" page={page} />);
