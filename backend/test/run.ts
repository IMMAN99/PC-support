// `npm test`: migrate the test database, then run every *.test.js file (one process per file, one at a time).
import "./env.js";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const npx = process.platform === "win32" ? "npx.cmd" : "npx";
const migrate = spawnSync(npx, ["prisma", "migrate", "deploy"], { cwd: root, stdio: "inherit", env: process.env, shell: process.platform === "win32" });
if (migrate.status !== 0) process.exit(migrate.status ?? 1);
const files = readdirSync(here).filter((f) => f.endsWith(".test.js")).map((f) => join(here, f));
const run = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...files], { stdio: "inherit", env: process.env });
process.exit(run.status ?? 1);
