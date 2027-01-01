import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, approvedTechnician, adminWithTotp, customerAgent, lastOutbox, makeApp, ORIGIN, PASSWORD, prisma, prove, request, resetAll, submittedTechnician } from "./helpers.js";
import { hashPassword } from "../src/auth/password.js";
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
    assert.deepEqual(await page(fresh()), { path: "/dashboard/my/credits?need=30", ticket: null, hash: "#signin=none" });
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
    assert.equal((await spend(portal, ticket!)).status, 403);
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
    for (const state of ["", "short", "x".repeat(65), "a".repeat(30) + "\"><b>"]) assert.equal((await page(c.agent, "/dashboard/my", state)).hash, "#signin=none", state);
  });
  it("start goes to the website's address with the page and the secret, or straight to the page", async () => {
    const at = async (q: object) => new URL(/content="0;url=([^"]+)"/.exec((await fresh().get("/api/portal-link/start").query(q)).text)![1].replaceAll("&amp;", "&"));
    const u = await at({ to: "/dashboard/my/credits?need=30", state: STATE });
    assert.equal(u.origin + u.pathname, `${new URL(config.baseUrl).origin}/api/portal-link`);
    assert.deepEqual(Object.fromEntries(u.searchParams), { to: "/dashboard/my/credits?need=30", state: STATE });
    assert.equal((await at({ to: "//evil.example", state: STATE })).searchParams.get("to"), "/dashboard/my");
    assert.equal((await at({ to: "/dashboard/my/credits" })).href, `${config.portalUrl}/dashboard/my/credits#signin=none`);
  });
  const out = (agent: Agent) => agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
  const who = async (agent: Agent) => { const r = await agent.get("/api/me"); return r.status === 200 ? [r.body.id, !!r.body.more] : r.status; };
  /** A customer with the SMS second step, signed in on the website (SMS alone), and on the portal through the link and the password. */
  const withStep = async () => {
    const c = await customerAgent(app), portal = fresh();
    await prisma.account.create({ data: { id: `a-${c.userId}`, accountId: c.userId, providerId: "credential", userId: c.userId, password: await hashPassword(PASSWORD) } });
    await prisma.user.update({ where: { id: c.userId }, data: { smsSecondStep: true } });
    const go = async (site = c.agent) => (await spend(portal, (await page(site)).ticket!)).status;
    assert.equal(await go(), 200);
    assert.deepEqual(await who(portal), [c.userId, true]);
    assert.equal((await portal.post("/api/auth/login/start").set("Origin", ORIGIN).send({})).body.done, false);
    assert.equal((await prove(portal, "password", PASSWORD)).body.done, true);
    assert.deepEqual(await who(portal), [c.userId, false]);
    return { ...c, portal, go };
  };
  it("second step: signing out on the website signs out the portal, and the other way round", async () => {
    const a = await withStep();
    await out(a.agent);
    assert.equal(await who(a.portal), 401);
    const b = await withStep();
    await out(b.portal);
    assert.equal(await who(b.agent), 401);
  });
  it("second step: signing out ends nobody else's sign-in, nor another browser's", async () => {
    const a = await withStep(), b = await withStep(), other = (await customerAgent(app, a.phone)).agent;
    await out(a.agent);
    assert.deepEqual(await who(b.portal), [b.userId, false]);
    assert.deepEqual((await who(other)), [a.userId, true]);
  });
  it("second step: signed out on the website while the password is being typed in the portal: no sign-in", async () => {
    const c = await customerAgent(app), portal = fresh();
    await prisma.account.create({ data: { id: `a-${c.userId}`, accountId: c.userId, providerId: "credential", userId: c.userId, password: await hashPassword(PASSWORD) } });
    await prisma.user.update({ where: { id: c.userId }, data: { smsSecondStep: true } });
    await spend(portal, (await page(c.agent)).ticket!);
    await portal.post("/api/auth/login/start").set("Origin", ORIGIN).send({});
    await out(c.agent);
    assert.equal((await prove(portal, "password", PASSWORD)).body.code, "SIGN_IN_OVER");
    assert.equal(await who(portal), 401);
  });
  it("the same person comes again: the full sign-in stays, and ends with the website's sign-in of now", async () => {
    const a = await withStep();
    assert.equal(await a.go(), 200);
    assert.deepEqual(await who(a.portal), [a.userId, false]);
    const site = (await customerAgent(app, a.phone)).agent;   // signed in on the website once more
    assert.equal(await a.go(site), 200);
    assert.deepEqual(await who(a.portal), [a.userId, false]);
    await out(site);
    assert.equal(await who(a.portal), 401);
  });
  it("somebody else comes: the sign-in from before is over in the database too", async () => {
    const a = await withStep(), c = await customerAgent(app);
    const was = await prisma.session.findFirstOrThrow({ where: { userId: a.userId, proofs: { contains: "password" } } });
    assert.equal(await a.go(c.agent), 200);
    assert.deepEqual(await who(a.portal), [c.userId, false]);
    assert.equal(await prisma.session.count({ where: { id: was.id } }), 0);
  });
  it("signing out while the portal is finishing the sign-in, or while the same person arrives again: nothing stays open", async () => {
    const a = await withStep(), b = await withStep(), half = fresh();
    await spend(half, (await page(b.agent)).ticket!);
    await half.post("/api/auth/login/start").set("Origin", ORIGIN).send({});
    const { ticket } = await page(a.agent), site = async (userId: string) => (await prisma.session.findFirstOrThrow({ where: { userId, fromSessionId: null } })).id;
    const slow = [await site(a.userId), await site(b.userId)];
    // the website's own session takes a moment to go, so the other call falls in the middle
    await prisma.$executeRawUnsafe(`CREATE FUNCTION test_slow() RETURNS trigger AS $$ BEGIN PERFORM pg_sleep(1.5); RETURN OLD; END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_slow BEFORE DELETE ON "session" FOR EACH ROW WHEN (OLD.id IN ('${slow.join("','")}')) EXECUTE FUNCTION test_slow()`);
    try {
      const going = Promise.all([out(a.agent), out(b.agent)]);
      await new Promise((r) => setTimeout(r, 500));
      await Promise.all([spend(a.portal, ticket!), prove(half, "password", PASSWORD)]);
      assert.deepEqual((await going).map((r) => r.status), [200, 200]);
    } finally { await prisma.$executeRawUnsafe(`DROP FUNCTION test_slow() CASCADE`); }
    for (const agent of [a.portal, b.portal, half]) assert.equal(await who(agent), 401);
    assert.equal(await prisma.session.count({ where: { userId: { in: [a.userId, b.userId] } } }), 0);
  });
  it("a blocked person's ticket doesn't end somebody else's sign-in", async () => {
    const a = await withStep(), c = await customerAgent(app), { ticket } = await page(c.agent);
    await prisma.user.update({ where: { id: c.userId }, data: { banned: true } });
    assert.equal((await spend(a.portal, ticket!)).status, 403);
    assert.deepEqual(await who(a.portal), [a.userId, false]);
  });
  it("a ticket that doesn't work changes nothing", async () => {
    const a = await withStep();
    assert.equal((await spend(a.portal, "x".repeat(32))).status, 400);
    assert.deepEqual(await who(a.portal), [a.userId, false]);
  });
  it("approval ends the sign-ins from before: none of them becomes a technician's on the website", async () => {
    const admin = (await adminWithTotp(app, "link-boss@example.test")).agent, t = await submittedTechnician(app, "link-new@example.test");
    for (const step of ["open", "approve"]) assert.ok((await admin.post(`/api/admin/applications/${t.applicationId}/${step}`).set("Origin", ORIGIN)).status < 300);
    assert.equal(await who(t.agent), 401);
    assert.equal(await prisma.session.count({ where: { userId: t.userId } }), 0);
  });
  it("beside the link: the mail that confirms an address signs nobody in", async () => {
    const c = await customerAgent(app), email = "mail-me@example.test", reader = fresh();
    await prisma.user.update({ where: { id: c.userId }, data: { email, emailVerified: false } });
    assert.equal((await c.agent.post("/api/auth/send-verification-email").set("Origin", ORIGIN).send({ email })).status, 200);
    const url = new URL(/https?:\S+/.exec((await lastOutbox(email, "email")).body)![0]);
    assert.ok((await reader.get(url.pathname + url.search)).status < 400);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).emailVerified, true);
    assert.equal(await who(reader), 401);
  });
  it("too many calls in a minute: still a page that leads to the portal, without a ticket", async () => {
    const was = config.authRateLimit;
    (config as { authRateLimit: boolean }).authRateLimit = true;
    try {
      for (const path of ["/api/portal-link/start", "/api/portal-link"]) {
        let r;
        for (let i = 0; i < 121; i++) r = await fresh().get(path).query({ to: "/dashboard/my/credits", state: STATE });
        assert.equal(r!.status, 429);
        assert.match(r!.headers["content-type"], /text\/html/);
        assert.match(r!.headers["cache-control"], /no-store/);
        assert.ok(r!.text.includes(`0;url=${config.portalUrl}/dashboard/my/credits#signin=none"`));
      }
    } finally { (config as { authRateLimit: boolean }).authRateLimit = was; }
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
