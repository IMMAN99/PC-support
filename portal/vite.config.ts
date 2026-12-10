import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** P-01: the shared Vazirmatn CSS carries its fonts as base64. For the build, split them into real .woff2 files
 *  (Vite emits them as separate hashed assets, which can be cached for a year) and keep every @font-face rule as is. */
function vazirmatnFiles() {
  return {
    name: "vazirmatn-files", apply: "build" as const, enforce: "pre" as const,
    resolveId(source: string) {
      if (!source.endsWith("vazirmatn-inlined.css")) return null;
      const out = resolve(here, "node_modules/.cache/vazirmatn");
      mkdirSync(out, { recursive: true });
      let n = 0;
      const css = readFileSync(resolve(here, "../assets/vazirmatn-inlined.css"), "utf8").replace(/url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\)/g, (_m, b64: string) => {
        const name = `vazirmatn-${n++}.woff2`;
        writeFileSync(resolve(out, name), Buffer.from(b64, "base64"));
        return `url(./${name})`;
      });
      writeFileSync(resolve(out, "vazirmatn.css"), css);
      return resolve(out, "vazirmatn.css");
    },
  };
}

// The portal calls the API on the same origin; Vite forwards /api to the backend (local only).
const proxy = { "/api": { target: "http://127.0.0.1:3000", changeOrigin: false } };

export default defineConfig({
  plugins: [vazirmatnFiles(), react()],
  server: { host: "127.0.0.1", port: 5173, strictPort: true, proxy },
  preview: { host: "127.0.0.1", port: 5173, strictPort: true, proxy },
  test: { environment: "jsdom", globals: true, setupFiles: ["src/test/setup.ts"] },
});
