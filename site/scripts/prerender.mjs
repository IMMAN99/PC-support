// Puts the ready Persian pages into dist/*.html, so the first paint does not wait for the script; main.tsx then takes the same HTML over.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "vite";
const out = fileURLToPath(new URL("../node_modules/.cache/prerender/", import.meta.url));
await build({ logLevel: "error", build: { ssr: "src/prerender.tsx", outDir: out, emptyOutDir: true, copyPublicDir: false, rolldownOptions: { input: "src/prerender.tsx" } } });
const { html } = await import(new URL("../node_modules/.cache/prerender/prerender.js", import.meta.url));
for (const [name, page] of [["index"], ["404", "404"], ["50x", "50x"]]) {
  const file = new URL(`../dist/${name}.html`, import.meta.url), shell = readFileSync(file, "utf8");
  const body = html(page).replaceAll('src="/assets/', 'src="./assets/');   // same picture names (content hash), only the folder prefix differs
  if (!shell.includes('<div id="root"></div>') || !body.includes("<h1")) throw new Error(`prerender: nothing to insert in ${name}`);
  writeFileSync(file, shell.replace('<div id="root"></div>', () => `<div id="root">${body}</div>`));
  console.log(`prerender: ${name}.html, ${Math.round(body.length / 1024)} KB`);
}
rmSync(out, { recursive: true });
