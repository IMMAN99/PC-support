// The approved copy stays in one place: this reads it from the live page and assets/i18n and writes src/copy.json. Never edit copy.json by hand.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import vm from "node:vm";
const root = new URL("../../", import.meta.url);
const page = readdirSync(root).find((f) => f.endsWith(".html"));
const html = readFileSync(new URL(encodeURIComponent(page), root), "utf8");
const dict = {}, window = { PoshtibanI18n: { register: (l, o) => (dict[l] = { ...dict[l], ...o }) } };
for (const l of ["fa", "en"]) vm.runInNewContext(readFileSync(new URL(`assets/i18n/${l}.js`, root), "utf8"), { window });
const fa = {};
for (const m of html.matchAll(/<([a-z0-9]+)\b[^>]*\bdata-i18n="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)) fa[m[2]] ??= m[3].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
for (const m of html.matchAll(/<[^>]*data-i18n-attr="([^"]+)"[^>]*>/g)) for (const p of m[1].split(/[;,]/)) {
  const [a, k] = p.split(":").map((x) => x.trim()), v = m[0].match(new RegExp(` ${a}="([^"]*)"`));
  if (k && v) fa[k] ??= v[1];
}
Object.assign(fa, dict.fa);
const src = ["App", "sections", "overlays", "guide", "booking", "lib"].map((f) => readFileSync(new URL(`../src/${f}.tsx`, import.meta.url), "utf8")).join("\n");
const prefixes = /^(hero|office|sim|plans|slow|bench|help|remote|faq|rform|booking|consent|drawer|ram|ai|track|footer|theme|unit|price|nav)\./;
const pick = (d) => Object.fromEntries(Object.entries(d).filter(([k]) => prefixes.test(k) || src.includes(`"${k}"`)).sort());
const out = { fa: pick(fa), en: pick(dict.en) };
const missing = Object.keys(out.fa).filter((k) => !(k in out.en));
writeFileSync(new URL("../src/copy.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
console.log(`copy: ${Object.keys(out.fa).length} fa, ${Object.keys(out.en).length} en${missing.length ? `, no English for: ${missing.join(", ")}` : ""}`);
