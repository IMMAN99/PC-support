// The approved copy stays in one place: this reads it from the live page and assets/i18n and writes src/copy.fa.json and src/copy.en.json. Never edit those by hand.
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
Object.assign(fa, dict.fa, { "meta.title": html.match(/<title>(.*?)<\/title>/)[1], "meta.description": html.match(/<meta name="description" content="([^"]*)"/)[1] });
const src = ["App", "sections", "overlays", "guide", "booking", "legal", "lib", "remote", "request", "track", "live", "consent", "aikey"].map((f) => readFileSync(new URL(`../src/${f}.tsx`, import.meta.url), "utf8")).join("\n");
const prefixes = /^(meta|hero|office|sim|plans|slow|bench|help|remote|faq|rform|booking|consent|drawer|legal|ram|ai|track|footer|theme|unit|price|nav|api|phonecode|rsuccess|humancheck|session|presence|link|form|login|aikey|aisettings)\./;
const pick = (d) => Object.fromEntries(Object.entries(d).filter(([k]) => prefixes.test(k) || src.includes(`"${k}"`)).sort());
const out = { fa: pick(fa), en: pick(dict.en) };
// the approved 404 and 50x pages (assets/pages): title, text and the code line, in both languages
for (const code of ["404", "50x"]) {
  const err = readFileSync(new URL(`assets/pages/${code}.html`, root), "utf8").split('class="en"'), text = (part, tag) => part.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag.split(" ")[0]}>`))?.[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  for (const [l, part, h] of [["fa", err[0].split("<main>")[1], "h1"], ["en", err[1], "h2"]]) {
    const body = part.replace(/<p class="code"[\s\S]*?<\/p>/, "");
    Object.assign(out[l], { [`error.${code}.code`]: text(part, 'p class="code"'), [`error.${code}.title`]: text(part, h), [`error.${code}.text`]: text(body, "p"), [`error.${code}.action`]: text(body, "a class=\"(?:primary|btn)\"") });
  }
}
const missing = Object.keys(out.fa).filter((k) => !(k in out.en));
for (const l of ["fa", "en"]) writeFileSync(new URL(`../src/copy.${l}.json`, import.meta.url), JSON.stringify(out[l], null, 1) + "\n");
console.log(`copy: ${Object.keys(out.fa).length} fa, ${Object.keys(out.en).length} en${missing.length ? `, no English for: ${missing.join(", ")}` : ""}`);
