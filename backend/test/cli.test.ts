import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prisma, resetAll } from "./helpers.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli", "create-admin.js");
const run = (input: string) => spawnSync(process.execPath, [cli], { input, env: process.env, encoding: "utf8" });

describe("admin:create CLI (S6)", () => {
  before(resetAll);
  after(async () => { await resetAll(); });

  it("creates the admin from piped answers", async () => {
    const r = run("cli-admin@example.test\nمدیر خط فرمان\ncli-password-1234\ncli-password-1234\n");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Admin created/);
    const u = await prisma.user.findUniqueOrThrow({ where: { email: "cli-admin@example.test" } });
    assert.equal(u.role, "admin");
    assert.equal(u.name, "مدیر خط فرمان");
  });

  it("fails loudly, and creates nothing, when the input ends early or passwords differ", async () => {
    const short = run("cli-short@example.test\nنام\n");
    assert.equal(short.status, 1);
    assert.match(short.stderr, /Input ended/);
    const mismatch = run("cli-mismatch@example.test\nنام\ncli-password-1234\nother-password-123\n");
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /do not match/);
    assert.equal(await prisma.user.count({ where: { email: { in: ["cli-short@example.test", "cli-mismatch@example.test"] } } }), 0);
  });
});
