// npm test: the page's own rules, the texts and the built HTML. Node's own test runner, so no new package. Needs `npm run build` once for the last block.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { build } from "vite";

const at = (p) => new URL(`../${p}`, import.meta.url), read = (p) => readFileSync(at(p), "utf8");
const out = await build({ logLevel: "silent", configFile: false, root: at(".").pathname, build: { write: false, ssr: "src/logic.ts" } });
const { buy, column, dateText, isMobile, months, morningGone, office, score, TOMAN } = await import(`data:text/javascript;base64,${Buffer.from(out.output[0].code).toString("base64")}`);
const live = read("../assets/js/site/app.js");

test("prices are the live page's prices", () => {
  assert.match(live, new RegExp(`\\b${TOMAN}\\b`));
  assert.deepEqual([60, 300, 900].map((c) => buy(c)), [{ off: 0, toman: 420000 }, { off: 5, toman: 1995000 }, { off: 10, toman: 5670000 }]);
});

test("the slow-computer score names the weakest part", () => {
  assert.deepEqual(score({ cpu: "mid", ram: "mid", storage: "hdd" }), [30, "storage"]);
  assert.deepEqual(score({ cpu: "high", ram: "low", storage: "nvme" }), [60, "ram"]);
  assert.deepEqual(score({ cpu: "high", ram: "high", storage: "nvme" }), [90, "balanced"]);
  assert.deepEqual(score({ cpu: "low", ram: "low", storage: "hdd" }), [25, "storage"]);
});

test("mobile numbers: Persian, Arabic and Latin digits, nothing else", () => {
  for (const ok of ["09121234567", "۰۹۱۲۱۲۳۴۵۶۷", "٠٩١٢١٢٣٤٥٦٧", " 09121234567 "]) assert.ok(isMobile(ok), ok);
  for (const bad of ["9121234567", "0912123456", "02188972211", "", "0912123456a"]) assert.ok(!isMobile(bad), bad);
});

// The live page's own functions, run beside ours (assets/js/site/app.js).
const cut = (a, b) => { const i = live.indexOf(a), j = live.indexOf(b, i); assert.ok(i > 0 && j > i, a); return live.slice(i, j); };
const page = vm.runInNewContext(`const K = (k) => k, T = (k, o) => k + (o ? "|" + o.day : "");
  ${cut("const JALAALI_WEEKDAYS", "\n")} ${cut("const JALAALI_MONTH_NAMES", "\n")} ${cut("const OFFICE_HOLIDAYS", "function renderOfficeNow")}
  ({ officeStatus, days: JALAALI_WEEKDAYS, months: JALAALI_MONTH_NAMES })`);
const DAY = 86_400_000, tehran = (s) => Date.parse(`${s}+03:30`);

test("the calendar offers today until 17:00, up to 60 days ahead, never Thursday or Friday, also over Nowruz", () => {
  for (const [at, today] of [["2026-12-23T09:00", true], ["2026-12-23T16:59", true], ["2026-12-23T17:00", false], ["2026-12-24T09:00", false], ["2027-03-15T10:00", true], ["2026-09-21T03:00", true]]) {
    const now = tehran(at), open = months(now).flatMap((m) => m.days.filter((d) => d.ok)), noon = tehran(at.slice(0, 11) + "12:00");
    assert.equal(open[0].d === noon, today, at);
    assert.ok(open.length >= 40 && open.length <= 46, `${at}: ${open.length}`);
    for (const x of open) { assert.ok(column(x.d) < 5); assert.ok(x.d >= noon && x.d <= noon + 60 * DAY); }
    for (const m of months(now)) assert.deepEqual(m.days.map((x) => x.n), m.days.map((_, i) => i + 1));
  }
});

test("today's morning hours are gone after 13:00", () => {
  const noon = tehran("2026-12-23T12:00");
  assert.deepEqual([morningGone(noon, tehran("2026-12-23T12:59")), morningGone(noon, tehran("2026-12-23T13:00")), morningGone(noon + DAY, tehran("2026-12-23T13:00"))], [false, true, false]);
});

test("the date goes to the staff in the live page's words", () => {
  assert.equal(dateText(tehran("2026-12-23T12:00")), "چهارشنبه، ۲ دی ۱۴۰۵");
  for (const m of months(tehran("2026-12-23T09:00"))) for (const { d } of m.days) {
    const [, w, month] = dateText(d).match(/^(\S+)، \S+ (\S+) [۰-۹]{4}$/); assert.equal(w, page.days[column(d)]); assert.ok(page.months.includes(month), month);
  }
});

test("office open or closed: the same answer as the live page at every hour of three weeks", () => {
  for (let h = 0; h < 21 * 48; h++) {
    const at = tehran("2027-03-10T00:00") + h * DAY / 48, a = office(at), b = page.officeStatus(new Date(at));
    assert.deepEqual([a.open, a.title, a.day ? `${a.sub}|${a.day}` : a.sub], [b.open, b.title, b.sub], new Date(at).toISOString());
  }
});

test("every text the code asks for exists in Persian and English", () => {
  const fa = JSON.parse(read("src/copy.fa.json")), en = JSON.parse(read("src/copy.en.json")), own = read("src/lib.tsx");
  const code = readdirSync(at("src")).filter((f) => f.endsWith(".tsx")).map((f) => read(`src/${f}`)).join("\n");
  const keys = new Set([...code.matchAll(/\bt\("([a-z][\w.]+)"/g)].map((m) => m[1]));
  for (const m of (code + read("src/ai.ts")).matchAll(/"((?:ai|aikey|aisettings)\.[a-z][\w.]+)"/g)) keys.add(m[1]);
  for (const m of read("src/photo.ts").matchAll(/"((?:image|notes|noocr|none|text)\.[a-z.]+|title|limit)"/g)) keys.add(`ai.ocr.r.${m[1]}`);
  assert.ok(keys.size > 150, `${keys.size}`);
  for (const k of keys) if (!k.startsWith("own.")) { assert.ok(fa[k], `fa ${k}`); assert.ok(en[k], `en ${k}`); } else assert.equal(own.split(`"${k}"`).length, 3, k);
  assert.deepEqual(Object.keys(fa).filter((k) => !(k in en)), []);
});

test("the built page is ready before the script, light, and talks only to our own server through one file", { skip: !existsSync(at("dist/index.html")) && "run npm run build first" }, () => {
  const html = read("dist/index.html"), css = readdirSync(at("dist/assets/js")).filter((f) => f.endsWith(".css"));
  assert.match(html, /<h1[^>]*>عیب‌یاب هوشمند/);
  for (const e of ["404", "50x"]) assert.match(read(`dist/${e}.html`), /<h1>/);
  assert.equal(css.length, 1);
  assert.ok(readFileSync(at(`dist/assets/js/${css[0]}`)).length < 120_000, "fonts must stay outside the CSS");
  for (const f of readdirSync(at("src")).filter((x) => /\.tsx?$/.test(x) && x !== "api.ts" && x !== "ai.ts")) assert.doesNotMatch(read(`src/${f}`), /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket/, `${f}: only api.ts talks to a server`);
  assert.deepEqual([...read("src/api.ts").matchAll(/\bfetch\(([^,]*)/g)].map((m) => m[1]), ["BASE + path"], "and only to our own");
  assert.equal(read("src/ai.ts").match(/\bfetch\(/g).length, 1, "ai.ts: one call, to the service the visitor chose (extras.test.tsx: never without a key)");
  assert.ok(existsSync(at("dist/assets/vendor/tesseract-7.0.0/worker.min.js")), "photo reading comes from our own site");
  assert.doesNotMatch(html, /tesseract/i, "and is not loaded with the page");
});

test("the build carries the licences of the packages inside it", { skip: !existsSync(at("dist/index.html")) && "run npm run build first" }, () => {
  const text = read("dist/licenses.md");
  for (const name of ["glisse", "react", "react-dom"]) assert.match(text, new RegExp(`^## ${name} - `, "m"));
  assert.match(text, /Permission is hereby granted, free of charge/);
});

test("light and dark share Glisse's shine values, so a theme change redraws no rim (G-02)", () => {
  const dark = read("node_modules/glisse/dist/styles.css").match(/:root\[data-theme="?dark"?\][^{]*\{[^}]*\}|\[data-theme="?dark"?\][^{]*\{[^}]*\}/g).join(""), ours = read("../assets/glisse-tokens.css");
  for (const name of ["--lg-rim-shine", "--lg-field-shine"]) assert.equal(ours.match(new RegExp(`${name}: ([\\d.]+)`))?.[1], dark.match(new RegExp(`${name}: ([\\d.]+)`))[1].replace(/^\./, "0."));
});

test("before the first paint: the live page's rule for theme and language", () => {
  const boot = read("src/theme.js"), html = read(`../${readdirSync(at("..")).find((f) => f.endsWith(".html"))}`), i = html.indexOf("chooseLang: function"), choose = vm.runInNewContext(`(${html.slice(i + 12, html.indexOf("},\n", i) + 1)})`, { URLSearchParams });
  const yes = { poshtiban_consent: '{"prefs":true}' }, no = { poshtiban_consent: '{"prefs":false}' };
  for (const kept of [{}, { ...yes, poshtiban_lang: "en", poshtiban_theme: "dark" }, { ...no, poshtiban_lang: "en", poshtiban_theme: "dark" }, { ...yes, poshtiban_lang: "xx", poshtiban_theme: "auto" }, { poshtiban_consent: "{", poshtiban_lang: "en" }])
    for (const search of ["", "?lang=en", "?lang=fa", "?lang=de", "?lang=en&lang=en", "?lang=en&lang=fa", "?x=1&lang=en"]) for (const page of [undefined, "404"]) {
      const root = { lang: "fa", dir: "rtl", dataset: { ...(page && { page }) } };
      vm.runInNewContext(boot, { document: { documentElement: root }, location: { search }, URLSearchParams, setTimeout() {}, matchMedia: () => ({ matches: false }), localStorage: { getItem: (k) => kept[k] ?? null } });
      const allowed = kept.poshtiban_consent === yes.poshtiban_consent, want = page ? "fa" : choose(search, () => allowed ? kept.poshtiban_lang : null);
      assert.deepEqual([root.lang, root.dir, root.dataset.theme], [want, want === "en" ? "ltr" : "rtl", allowed && kept.poshtiban_theme === "dark" ? "dark" : "light"], `${search} ${JSON.stringify(kept)}`);
    }
});

test("title and description are the live page's; no prototype words are left", () => {
  const live = read(`../${readdirSync(at("..")).find((f) => f.endsWith(".html"))}`), fa = JSON.parse(read("src/copy.fa.json")), page = read("index.html");
  assert.equal(page.match(/<title>(.*)<\/title>/)[1], live.match(/<title>(.*)<\/title>/)[1]); assert.equal(fa["meta.title"], page.match(/<title>(.*)<\/title>/)[1]); assert.ok(live.includes(`content="${fa["meta.description"]}"`));
  const words = readdirSync(at("src")).filter((f) => f.includes(".")).map((f) => read(`src/${f}`)).join("");
  assert.doesNotMatch(words, /نمونهٔ طراحی|design prototype/i);
});
