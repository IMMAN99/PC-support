import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { cpSync, createReadStream, existsSync } from "node:fs";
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
// base "./": the build also opens from a sub-folder. Port 5174: it runs beside the portal (5173). 404 and 50x are pages of their own, for the web server.
export default defineConfig({ base: "./", plugins: [vazirmatnFiles(here), react(), photoReading], server: { host: "127.0.0.1", port: 5174, strictPort: true, fs: { allow: [".."] } },
  build: { license: { fileName: "licenses.md" }, chunkSizeWarningLimit: 900, rolldownOptions: { input: ["index.html", "404.html", "50x.html"] } } });
