import { createRoot, hydrateRoot } from "react-dom/client";
import "../../assets/vazirmatn-inlined.css";
import "glisse/styles.css";   // in the first paint too: the ready-made HTML needs it before the script runs
import "../../assets/glisse-tokens.css";
import "./site.css";
import "../../assets/js/site/consent.js";   // the live page's own storage rules; it draws nothing here
import { loadCopy } from "./lib";
import { Root } from "./root";

// an older version of the site kept phone numbers and request codes in the browser (as the live page does: app.js)
try { for (const k of ["poshtiban_tickets", "poshtiban_last_phone", "poshtiban_credits"]) localStorage.removeItem(k); } catch { /* storage unavailable */ }
const doc = document.documentElement, page = doc.dataset.page as "404" | "50x" | undefined, box = document.getElementById("root")!;
const persian = () => { doc.lang = "fa"; doc.dir = "rtl"; const tree = <Root lang="fa" page={page} />; if (box.firstChild) hydrateRoot(box, tree); else createRoot(box).render(tree); };   // the built page already holds this HTML (scripts/prerender.mjs)
if (doc.dataset.want !== "en") persian();   // src/theme.js chose the language
else void loadCopy("en").then(() => { doc.lang = "en"; doc.dir = "ltr"; createRoot(box).render(<Root lang="en" page={page} />); }, persian).finally(() => { delete doc.dataset.waiting; });
