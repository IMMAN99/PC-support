import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

/** P-01: the shared Vazirmatn CSS carries its fonts as base64. For the build, split them into real .woff2 files
 *  Used by the portal and by site/ (`here` is the app folder). (Vite emits them as separate hashed assets, which can be cached for a year) and keep every @font-face rule as is. */
export function vazirmatnFiles(here: string) {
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
