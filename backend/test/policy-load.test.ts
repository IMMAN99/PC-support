import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { createAdmin, prisma, PASSWORD, resetUsers } from "./helpers.js";
import { loadEnv, loadPerson, setSetting } from "../src/policy/load.js";

describe("policy loaders", () => {
  before(resetUsers);
  beforeEach(() => prisma.setting.deleteMany());
  after(() => prisma.$disconnect());

  it("loadPerson returns md for a migrated admin", async () => {
    const id = await createAdmin(`a-${randomUUID()}@example.test`, "Admin", PASSWORD);
    const p = await loadPerson(id);
    assert.equal(p.id, id);
    assert.equal(p.accountType, "staff");
    assert.deepEqual([p.admin, p.jobs], [true, []]);
    assert.equal(p.totp, false);
    assert.equal(p.banned, false);
  });

  it("loadPerson gives a technician no access", async () => {
    const id = randomUUID();
    await prisma.user.create({ data: { id, name: "Tech", email: `t-${id}@example.test`, role: "technician", isSenior: true } });
    await prisma.technicianApplication.create({ data: { userId: id, status: "approved" } });
    const p = await loadPerson(id);
    assert.equal(p.accountType, "technician");
    assert.deepEqual([p.admin, p.jobs, p.actions.size], [false, [], 0]);
    assert.equal(p.senior, true);
    assert.equal(p.technicianStatus, "approved");
  });

  it("an old role row or a job name that no longer exists opens nothing and breaks nothing", async () => {
    const id = await createAdmin(`u-${randomUUID()}@example.test`, "Admin", PASSWORD);
    await prisma.staffRoleGrant.create({ data: { userId: id, role: "wizard", grantedBy: "x", reason: "x" } });
    await prisma.staffRoleGrant.updateMany({ where: { userId: id, role: "md" }, data: { role: "finance_manager" } });
    await prisma.staffJob.createMany({ data: ["wizard", "manager:wizards", "manager:constructor", "settings.edit"].map((job) => ({ userId: id, job, grantedBy: "x", reason: "x" })) });
    const p = await loadPerson(id);
    assert.deepEqual([p.admin, [...p.actions]], [false, []]);
  });

  it("loadEnv returns defaults when no rows exist", async () => {
    assert.deepEqual(await loadEnv(), { stage: 0, strict: false, refundLimitCredits: 45, goodwillLimitCredits: 45, cashoutLimitToman: 2_000_000, payoutLimitToman: 20_000_000, mdConfirmed: false });
  });

  it('loadEnv falls back to the default for a bad stored value (stage = "x")', async () => {
    await prisma.setting.create({ data: { key: "stage", value: "x", updatedBy: "test" } });
    await prisma.setting.create({ data: { key: "separation.strict", value: true, updatedBy: "test" } });
    const env = await loadEnv();
    assert.equal(env.stage, 0);
    assert.equal(env.strict, true);
  });

  it("setSetting rejects a wrong type with BadRequestException(INVALID_VALUE)", async () => {
    await assert.rejects(setSetting("stage", "x", "actor"), (e: unknown) => e instanceof BadRequestException && e.message === "INVALID_VALUE");
    await assert.rejects(setSetting("separation.strict", 1, "actor"), (e: unknown) => e instanceof BadRequestException);
    await assert.rejects(setSetting("limits.refund_credits", -1, "actor"), (e: unknown) => e instanceof BadRequestException);
    assert.equal(await prisma.setting.count(), 0);
  });

  it("setSetting writes one setting.changed audit row", async () => {
    const actor = randomUUID();
    await setSetting("limits.refund_credits", 60, actor);
    assert.equal((await loadEnv()).refundLimitCredits, 60);
    const rows = await prisma.auditLog.findMany({ where: { action: "setting.changed", actorId: actor } });
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].details, { key: "limits.refund_credits", from: 45, to: 60 });
  });
});
