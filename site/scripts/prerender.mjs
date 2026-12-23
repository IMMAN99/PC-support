// Puts the ready Persian pages into the built *.html, so the first paint does not wait for the script; main.tsx then takes the same HTML over.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";
const dist = resolve(process.env.SITE_OUT ?? "dist"), base = process.env.SITE_BASE ?? "./", offline = !!process.env.VITE_OFFLINE;
const out = fileURLToPath(new URL("../node_modules/.cache/prerender/", import.meta.url));
await build({ logLevel: "error", build: { ssr: "src/prerender.tsx", outDir: out, emptyOutDir: true, copyPublicDir: false, rolldownOptions: { input: "src/prerender.tsx", output: { entryFileNames: "prerender.js" } } } });
const { html, ready } = await import(pathToFileURL(resolve(out, "prerender.js")));
await ready();
for (const [name, page] of [["index"], ...(offline ? [] : [["404", "404"], ["50x", "50x"]])]) {
  const file = resolve(dist, `${name}.html`), body = html(page).replaceAll('src="/assets/', `src="${base}assets/`);   // same picture names (content hash), only the folder prefix differs
  let shell = readFileSync(file, "utf8");
  if (!shell.includes('<div id="root"></div>') || !body.includes("<h1")) throw new Error(`prerender: nothing to insert in ${name}`);
  if (page) shell = shell.replace(/\s*<(script type="module"|link rel="modulepreload")[^>]*>(<\/script>)?/g, "");   // an error page is only text and links
  writeFileSync(file, shell.replace('<div id="root"></div>', () => `<div id="root">${body}</div>`));
  console.log(`prerender: ${name}.html, ${Math.round(body.length / 1024)} KB`);
}
rmSync(out, { recursive: true });
