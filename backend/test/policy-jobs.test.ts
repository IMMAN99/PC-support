import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { INestApplication } from "@nestjs/common";
import { makeApp, prisma, resetAll } from "./helpers.js";
import { staff } from "./money-helpers.js";
import { OLD_ROLES, setAccess } from "./old-roles.js";
import { decide } from "../src/policy/engine.js";
import { actionsOf, DEPARTMENTS, isGrant, MANAGEMENT, pairsHeld, tidy } from "../src/policy/jobs.js";
import { loadEnv, loadPerson } from "../src/policy/load.js";
import { type Action, ACTIONS, RULES } from "../src/policy/rules.js";
import { holders } from "../src/staff-messages/notify.js";

const MIGRATION = new URL("../../prisma/migrations/20270102090000_staff_jobs/migration.sql", import.meta.url);
const roles = Object.keys(OLD_ROLES);

describe("jobs by department", () => {
  it("every action is a job of exactly one department, comes with one, or is for an admin only", () => {
    const jobs = Object.values(DEPARTMENTS).flatMap((d) => Object.keys(d));
    assert.equal(new Set(jobs).size, jobs.length, "no job in two departments");
    const open = actionsOf(jobs);
    for (const a of ACTIONS) assert.equal(open.has(a), !MANAGEMENT.includes(a), a);
    for (const a of MANAGEMENT) assert.equal(isGrant(a), false, a);
  });
  it("a job opens itself and what it needs, nothing else of its department", () => {
    assert.deepEqual([...actionsOf(["onsite.assign"])].sort(), ["onsite.assign", "onsite.schedule", "onsite.view"]);
    for (const [name, jobs] of Object.entries(DEPARTMENTS)) for (const [job, needs] of Object.entries(jobs) as [string, readonly string[]][])
      assert.deepEqual([...actionsOf([job])].sort(), [...new Set([job, ...needs, ...needs.flatMap((n) => [...actionsOf([n])])])].sort(), `${name} ${job}`);
  });
  it("a manager has what the department lists now, so a job added later is theirs too", () => {
    for (const [name, jobs] of Object.entries(DEPARTMENTS)) assert.deepEqual(actionsOf([`manager:${name}`]), actionsOf(Object.keys(jobs)), name);
    assert.deepEqual(tidy(["leave.view", "manager:hr", "stats.view", "stats.view"]), ["manager:hr", "stats.view"]);
  });
  it("two sides of one check", () => {
    assert.deepEqual(pairsHeld(["cashouts.prepare", "payouts.approve"]), []);
    for (const pair of [["adjustments.prepare", "adjustments.approve"], ["cashouts.approve", "cashouts.mark_paid"], ["manager:finance"]]) assert.ok(pairsHeld(pair).length, pair.join());
    assert.equal(pairsHeld(["manager:finance"]).length, 5);
    assert.deepEqual(pairsHeld(["codes.prepare", "codes.start"]), ["codes.prepare + codes.start"]);
    assert.deepEqual(pairsHeld(["manager:hr"]), []);
  });
});

describe("the change from roles to jobs", () => {
  const backfill = readFileSync(MIGRATION, "utf8").split(/^-- backfill.*$/m)[1]!;
  before(resetAll);
  it("each old role, and each two together, opens exactly what it did; nothing is deleted; a second run changes nothing", async () => {
    const people = [...roles.map((r) => [r]), ...roles.flatMap((a, i) => roles.slice(i + 1).map((b) => [a, b]))].map((held) => ({ id: randomUUID(), held }));
    await prisma.user.createMany({ data: people.map((p) => ({ id: p.id, name: "Old", email: `${p.id}@example.test`, role: "admin", phoneNumberVerified: true, phoneNumber: null })) });
    await prisma.staffRoleGrant.createMany({ data: people.flatMap((p) => p.held.map((role, i) => ({ userId: p.id, role, grantedBy: `giver-${i}`, reason: `why ${role}`, grantedAt: new Date(2026, 0, 1 + i) }))) });
    const md = randomUUID();
    await prisma.user.create({ data: { id: md, name: "Md", email: `${md}@example.test`, role: "admin" } });
    await prisma.staffRoleGrant.create({ data: { userId: md, role: "md", grantedBy: "x", reason: "x" } });
    const grants = await prisma.staffRoleGrant.count();
    await prisma.$executeRawUnsafe(backfill);
    const jobs = await prisma.staffJob.count();
    await prisma.$executeRawUnsafe(backfill);
    assert.deepEqual([await prisma.staffJob.count(), await prisma.staffRoleGrant.count()], [jobs, grants]);
    const env = await loadEnv();
    for (const p of people) {
      const person = { ...await loadPerson(p.id), phone: true };
      assert.deepEqual(ACTIONS.filter((action) => decide(RULES, { person, action, env }).allowed), ACTIONS.filter((a) => p.held.some((r) => OLD_ROLES[r]!.includes(a))), p.held.join(" + "));
      assert.deepEqual(person.jobs.filter((j) => !isGrant(j)), []);
    }
    const shared = people.find((p) => p.held.join() === "dispatcher,support")!;
    assert.deepEqual(await prisma.staffJob.findMany({ where: { userId: shared.id, job: "requests.view_all" }, select: { grantedBy: true, reason: true, grantedAt: true } }), [{ grantedBy: "giver-0", reason: "why dispatcher", grantedAt: new Date(2026, 0, 1) }]);
    const admin = await loadPerson(md);
    assert.deepEqual([admin.admin, admin.jobs], [true, []]);
  });
});

describe("the safety rules hold for a manager and an admin", () => {
  let app: INestApplication, named: { id: string }, manager: { id: string }, md: { id: string };
  before(async () => {
    app = await makeApp(); await resetAll();
    named = await staff(app, "jb-named@example.test", ["payouts.approve", "reservations.handle"]);
    manager = await staff(app, "jb-manager@example.test", ["manager:finance", "manager:requests"]);
    md = await staff(app, "jb-md@example.test", ["md"]);
  });
  after(() => app.close());
  it("never the next step on what they prepared, never their own, never above the limit without an admin", async () => {
    const env = await loadEnv(), ask = async (id: string, action: Action, record: Record<string, unknown>) => { const d = decide(RULES, { person: await loadPerson(id), env, action, record }); return d.allowed || d.rule; };
    for (const { id } of [manager, md]) {
      assert.equal(await ask(id, "payouts.approve", { preparedBy: id }), "money-prepare-approve");
      assert.equal(await ask(id, "payouts.prepare", { technicianId: id }), "payout-not-own");
      assert.equal(await ask(id, "requests.cancel", { customerId: id }), "not-own-request");
      assert.equal(await ask(id, "cashouts.approve", { preparedBy: "x" }), true);
    }
    assert.equal(await ask(manager.id, "payouts.approve", { preparedBy: "x", amountToman: 20_000_001 }), "over-limit-needs-md");
    assert.equal(await ask(md.id, "payouts.approve", { preparedBy: "x", amountToman: 20_000_001 }), true);
    assert.equal(await ask(manager.id, "settings.edit", {}), null);
  });
  it("messages: who has the job by name, else a manager, else an admin", async () => {
    const to = (except: string[] = [], record?: Record<string, unknown>) => holders(prisma, "payouts.approve", record, except);
    assert.deepEqual(await to(), [named.id]);
    assert.deepEqual(await to([named.id]), [manager.id]);
    assert.deepEqual(await to([], { preparedBy: named.id }), [manager.id]);
    assert.deepEqual(await to([named.id, manager.id]), [md.id]);
    assert.deepEqual(await to([], { preparedBy: "x", amountToman: 20_000_001 }), [md.id]);
    assert.deepEqual(await to([named.id, manager.id, md.id]), []);
    await setAccess(named.id, []);
    assert.deepEqual(await to(), [manager.id]);
  });
});
