import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { cpSync, createReadStream, existsSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { vazirmatnFiles } from "../portal/vazirmatn-files";

const here = dirname(fileURLToPath(import.meta.url));
const OCR = "assets/vendor/tesseract-7.0.0", ocrFrom = resolve(here, "..", OCR);
/** Photo reading: the library goes beside the page under the live page's address. The page asks for it only when a photo is read. */
const photoReading: Plugin = {
  name: "photo-reading", apply: (c, { command }) => command === "serve" || !c.build?.ssr,
  writeBundle: ({ dir }) => cpSync(ocrFrom, resolve(dir!, OCR), { recursive: true }),
  configureServer: (s) => void s.middlewares.use(`/${OCR}`, (q, r, next) => { const f = resolve(ocrFrom, basename(q.url!.split("?")[0])); if (!existsSync(f) || f === ocrFrom) return next(); if (f.endsWith(".js")) r.setHeader("Content-Type", "text/javascript"); createReadStream(f).pipe(r); }),
};
const offline = !!process.env.VITE_OFFLINE;
/** The script that runs before the first paint stays a plain file (Vite bundles only modules), named by its content like the others. */
const beforePaint: Plugin = {
  name: "before-paint", apply: "build",
  transformIndexHtml: { order: "post", handler(html, { bundle }) {
    const source = readFileSync(resolve(here, "src/theme.js"), "utf8"), name = `assets/js/theme.${createHash("sha256").update(source).digest("hex").slice(0, 10)}.js`;
    if (!html.includes('"/src/theme.js"')) throw new Error("before-paint: no theme script in the page");
    if (bundle && !bundle[name]) this.emitFile({ type: "asset", fileName: name, source });
    return html.replace("/src/theme.js", () => base + name);
  } },
};
// The web server lets browsers keep assets/{js,fonts,img,vendor} for a year (deploy/Caddyfile), so every name there carries its content's hash; the stylesheet lies in assets/js for that reason.
const folder = (name = "") => /\.woff2$/.test(name) ? "fonts" : /\.(webp|png|svg)$/.test(name) ? "img" : "js";
// SITE_BASE: "./" (default) also opens from a sub-folder; the real site uses "/". VITE_OFFLINE: everything in as few files as possible, for the one-file page (tools/ops/build_glisse_site.py).
// Port 5174: it runs beside the portal (5173). 404 and 50x are pages of their own, for the web server.
const base = process.env.SITE_BASE ?? "./";
export default defineConfig({ base, plugins: [vazirmatnFiles(here), react(), beforePaint, !offline && photoReading], server: { host: "127.0.0.1", port: 5174, strictPort: true, fs: { allow: [".."] } },
  build: { outDir: process.env.SITE_OUT ?? "dist", emptyOutDir: true, license: { fileName: "licenses.md" }, chunkSizeWarningLimit: 900, ...(offline && { assetsInlineLimit: () => true, cssCodeSplit: false }),
    rolldownOptions: { input: offline ? ["index.html"] : ["index.html", "404.html", "50x.html"], output: { entryFileNames: "assets/js/[name].[hash].js", chunkFileNames: "assets/js/[name].[hash].js", assetFileNames: (a) => `assets/${folder(a.names[0])}/[name].[hash][extname]`, ...(offline && { codeSplitting: false }) } } } });
