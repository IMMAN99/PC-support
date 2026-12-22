import { createRoot, hydrateRoot } from "react-dom/client";
import "../../assets/vazirmatn-inlined.css";
import "glisse/styles.css";   // in the first paint too: the ready-made HTML needs it before the script runs
import "../../assets/glisse-tokens.css";
import "./site.css";
import { saved } from "./App";
import { loadCopy } from "./lib";
import { Root } from "./root";

const doc = document.documentElement, page = doc.dataset.page as "404" | "50x" | undefined, box = document.getElementById("root")!;
const lang = saved("glisse-lang") === "en" ? "en" : "fa", tree = <Root lang={lang} page={page} />;
if (lang === "fa" && box.firstChild) hydrateRoot(box, tree);   // the built page already holds this HTML (scripts/prerender.mjs)
else void loadCopy(lang).then(() => { doc.lang = lang; doc.dir = lang === "fa" ? "rtl" : "ltr"; createRoot(box).render(tree); });
