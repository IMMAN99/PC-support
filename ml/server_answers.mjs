// Questions (a JSON list) on stdin, the server's own answers on stdout. Used by check_site.py; needs Node 22.15 or newer.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
// the backend's sources name their neighbours .js, as TypeScript wants; here they are still .ts
registerHooks({ resolve: (name, context, next) => next(name.startsWith("./") && context.parentURL?.includes("/backend/src/") ? name.replace(/\.js$/, ".ts") : name, context) });
const { loadGuideSearch } = await import("../backend/src/guide/guide-search.ts");
const model = await loadGuideSearch(process.argv[2]);
const start = performance.now(), texts = JSON.parse(readFileSync(0, "utf8")), out = [];
for (const t of texts) out.push(await model.search(t));
console.log(JSON.stringify({ off: model.off, ms: (performance.now() - start) / texts.length, memory: process.memoryUsage().rss / 1e6, out }));
process.exit(0);
