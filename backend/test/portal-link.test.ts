import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, approvedTechnician, adminWithTotp, customerAgent, makeApp, ORIGIN, prisma, request, resetAll } from "./helpers.js";
import { config } from "../src/config.js";

const STATE = "s".repeat(32);
const page = async (agent: Agent, to = "/dashboard/my/credits?need=30", state = STATE) => {
  const r = await agent.get("/api/portal-link").query({ to, state });
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"], /text\/html/);
  assert.match(r.headers["cache-control"], /no-store/);
  const url = new URL(/content="0;url=([^"]+)"/.exec(r.text)![1].replaceAll("&amp;", "&"));
  assert.equal(url.origin, new URL(config.portalUrl).origin);
  return { path: url.pathname + url.search, ticket: new RegExp(`^#signin=([\\w-]+)\\.${state}$`).exec(url.hash)?.[1] ?? null, hash: url.hash };
};
const spend = (agent: Agent, token: string) => agent.post("/api/auth/one-time-token/verify").set("Origin", ORIGIN).send({ token });

describe("one-time link: a customer signed in on the website arrives signed in at the portal", () => {
  let app: INestApplication;
  const fresh = () => request.agent(app.getHttpServer()) as Agent;
  before(async () => { app = await makeApp(); await resetAll(); });
  after(async () => { await app.close(); });

  it("the ticket signs in the same customer, once", async () => {
    const c = await customerAgent(app), portal = fresh(), second = fresh();
    const { path, ticket } = await page(c.agent);
    assert.equal(path, "/dashboard/my/credits?need=30");
    assert.equal((await spend(portal, ticket!)).status, 200);
    assert.equal((await portal.get("/api/me")).body.id, c.userId);
    assert.equal((await spend(second, ticket!)).status, 400);
    assert.equal((await second.get("/api/me")).status, 401);
  });
  it("two tries at the same moment: one gets in", async () => {
    const c = await customerAgent(app), { ticket } = await page(c.agent);
    const got = await Promise.all([spend(fresh(), ticket!), spend(fresh(), ticket!)]);
    assert.deepEqual(got.map((r) => r.status).sort(), [200, 400]);
  });
  it("ends after a minute, and the database never holds the readable ticket", async () => {
    const c = await customerAgent(app), { ticket } = await page(c.agent);
    const rows = await prisma.verification.findMany({ where: { identifier: { startsWith: "one-time-token:" } } });
    assert.ok(rows.length && rows.every((r) => !r.identifier.includes(ticket!)));
    assert.ok(rows.every((r) => r.expiresAt.getTime() <= Date.now() + 60_000));
    await prisma.verification.updateMany({ where: { identifier: { startsWith: "one-time-token:" } }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await spend(fresh(), ticket!)).status, 400);
  });
  it("signing out on the website ends the ticket and the portal's sign-in too", async () => {
    const c = await customerAgent(app), portal = fresh();
    await spend(portal, (await page(c.agent)).ticket!);
    const later = (await page(c.agent)).ticket!;
    await c.agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
    assert.equal((await portal.get("/api/me")).status, 401);
    assert.equal((await spend(fresh(), later)).status, 400);
  });
  it("signed out: the same page without a ticket", async () => {
    assert.deepEqual(await page(fresh()), { path: "/dashboard/my/credits?need=30", ticket: null, hash: "" });
  });
  it("a worker arrives with what the website proved, never more; nobody can make a ticket themselves", async () => {
    const admin = (await adminWithTotp(app)).agent;
    const tech = await approvedTechnician(app, admin, "link-tech@example.test");
    for (const a of [admin, tech.agent]) assert.notEqual((await a.get("/api/auth/one-time-token/generate")).status, 200);
    const { phoneNumber } = await prisma.user.findUniqueOrThrow({ where: { id: tech.userId } });
    const site = await customerAgent(app, phoneNumber!), portal = fresh();   // the website's SMS sign-in, with a worker's number
    assert.equal(site.userId, tech.userId);
    assert.equal((await spend(portal, (await page(site.agent)).ticket!)).status, 200);
    const me = (await portal.get("/api/me")).body;
    assert.deepEqual([me.id, me.more], [tech.userId, true]);
    assert.equal((await portal.get("/api/customer/requests")).body.message, "MORE_PROOF");
    assert.equal((await portal.get("/api/queue")).body.message, "MORE_PROOF");
  });
  it("a banned customer gets no ticket, and an old one doesn't open anything", async () => {
    const c = await customerAgent(app), portal = fresh(), { ticket } = await page(c.agent);
    await prisma.user.update({ where: { id: c.userId }, data: { banned: true } });
    await spend(portal, ticket!);   // the library answers 200, but the ban check ends the session before anything is read
    assert.equal((await portal.get("/api/me")).status, 401);
    assert.equal((await page(c.agent)).ticket, null);
  });
  it("a customer's ticket never replaces a staff sign-in", async () => {
    const admin = (await adminWithTotp(app, "link-admin@example.test")).agent, c = await customerAgent(app);
    const r = await spend(admin, (await page(c.agent)).ticket!);
    assert.equal(r.status, 403);
    assert.equal((await admin.get("/api/me")).body.role, "admin");
  });
  it("no ticket without the portal's secret, and a strange secret is never written back", async () => {
    const c = await customerAgent(app);
    for (const state of ["", "short", "x".repeat(65), "a".repeat(30) + "\"><b>"]) assert.equal((await page(c.agent, "/dashboard/my", state)).hash, "", state);
  });
  it("start goes to the website's address with the page and the secret, or straight to the page", async () => {
    const at = async (q: object) => new URL(/content="0;url=([^"]+)"/.exec((await fresh().get("/api/portal-link/start").query(q)).text)![1].replaceAll("&amp;", "&"));
    const u = await at({ to: "/dashboard/my/credits?need=30", state: STATE });
    assert.equal(u.origin + u.pathname, `${new URL(config.baseUrl).origin}/api/portal-link`);
    assert.deepEqual(Object.fromEntries(u.searchParams), { to: "/dashboard/my/credits?need=30", state: STATE });
    assert.equal((await at({ to: "//evil.example", state: STATE })).searchParams.get("to"), "/dashboard/my");
    assert.equal((await at({ to: "/dashboard/my/credits" })).href, `${config.portalUrl}/dashboard/my/credits`);
  });
  it("only ever opens the customer pages of our own portal", async () => {
    const c = await customerAgent(app);
    for (const to of ["https://evil.example/customer", "//evil.example", "/\\evil.example", "/admin", "/customer/../admin", "/customer/%2e%2e/admin", "/customerx", "/customer/x\"><script>", "", "/customer/" + "a".repeat(400),
      "/dashboard", "/dashboard/office", "/dashboard/my/../office", "/dashboard/my/%2e%2e/office", "/dashboard/my\\..\\office", "/dashboard/myx", "/dashboard/tech"]) {
      const { path } = await page(c.agent, to);
      assert.match(path, /^\/(customer|dashboard\/my)(\/|\?|$)/, to);
      assert.ok(!path.includes("<") && !path.includes('"'), to);
    }
    assert.equal((await page(c.agent, "/customer/credits?need=30")).path, "/customer/credits?need=30");   // an address from before the one dashboard still works
    const r = await c.agent.get("/api/portal-link?to=/customer/credits&to=/admin");
    assert.equal(r.status, 400);   // the app refuses a repeated question value everywhere
  });
});
