import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { setOwner } from "../src/cli/owner.js";
import { CustomerController } from "../src/customers/customer.controller.js";
import { GuideQuestionsController } from "../src/guide-questions/guide-questions.controller.js";
import { OpenInside } from "../src/auth/full-sign-in.guard.js";
import { prisma as db } from "../src/prisma.js";
import { acting } from "../src/auth/acting.js";
import { pruneExpiredAuth } from "../src/retention/retention.js";
import { adminWithTotp, type Agent, approvedTechnician, createRequest, customerAgent, lastOutbox, loginPost, makeApp, ORIGIN, PASSWORD, prisma, prove, request, resetAll, resetRequests, totp, withHumanCheck } from "./helpers.js";
import { staff } from "./money-helpers.js";

type Owner = { agent: Agent; secret: string; id: string };
const MIN = 60_000, REASON = "کمک به ثبت درخواست";
const said = (r: { status: number; body: { message?: string } }) => [r.status, r.body.message];
/** What this browser still holds under a name of the sign-in's cookies. */
const jar = (a: Agent) => (a as unknown as { jar: { getCookie(n: string, i: object): { value: string } | undefined; setCookie(c: string, d?: string, p?: string): void } }).jar;
const cookie = (a: Agent, name: string) => jar(a).getCookie(`better-auth.${name}`, { path: "/", domain: "127.0.0.1", secure: false, script: false })?.value || null;
const put = (a: Agent, name: string, value: string | null) => jar(a).setCookie(`better-auth.${name}=${value ?? ""}; Path=/`, "127.0.0.1", "/");
/** The route is marked in its controller by the list in permissions.test.ts; these tests need only these two. */
const open = (proto: object, name: string) => OpenInside()(proto, name, Object.getOwnPropertyDescriptor(proto, name)!);

describe("an owner inside another account (auth/inside.ts)", () => {
  let app: INestApplication, owner: Owner, tech: { agent: Agent; userId: string }, customer: Awaited<ReturnType<typeof customerAgent>>;
  const makeOwner = async (email: string): Promise<Owner> => ({ ...await adminWithTotp(app, email), id: await setOwner(email, true) });
  before(async () => { app = await makeApp(); open(CustomerController.prototype, "cancel"); open(GuideQuestionsController.prototype, "save"); });
  after(async () => { config.guideQuestions = false; await app.close(); });
  beforeEach(async () => {
    await resetRequests(); await resetAll();
    owner = await makeOwner("in-owner@example.test");
    tech = await approvedTechnician(app, owner.agent, "in-tech@example.test");
    customer = await customerAgent(app);
  });

  const post = (a: Agent, path: string, body: object = {}) => a.post(path).set("Origin", ORIGIN).send(body);
  const enter = async (userId: unknown, o = owner, more: object = {}) => {
    await prisma.user.update({ where: { id: o.id }, data: { ownerSkipCode: null } }); // the same 30 seconds serve several tests
    return post(o.agent, "/api/auth/inside/enter", { userId, reason: REASON, code: totp(o.secret), ...more });
  };
  const goIn = async (userId: string, o = owner) => { const r = await enter(userId, o); assert.deepEqual([r.status, r.body], [200, { entered: true }], JSON.stringify(r.body)); };
  const leave = (a = owner.agent) => post(a, "/api/auth/inside/leave");
  const me = async (a = owner.agent) => { const r = await a.get("/api/me"); return r.status === 200 ? r.body.id as string : r.status; };
  const insides = () => prisma.session.findMany({ where: { impersonatedBy: { not: null } } });
  const ownSession = () => prisma.session.findFirstOrThrow({ where: { userId: owner.id }, orderBy: { createdAt: "desc" } });
  const age = (id: string, ms: number) => prisma.session.update({ where: { id }, data: { createdAt: new Date(Date.now() - ms) } });
  const rows = (action: string, where: object = {}) => prisma.auditLog.findMany({ where: { action, ...where }, orderBy: { createdAt: "asc" } });

  describe("going in and coming back", () => {
    it("an owner goes into a technician's account and comes back to the same sign-in", async () => {
      const mine = await ownSession();
      await goIn(tech.userId);
      assert.equal(await me(), tech.userId);
      const [s, ...more] = await insides();
      assert.deepEqual([more.length, s.userId, s.impersonatedBy], [0, tech.userId, mine.id]);
      assert.ok(Math.abs(s.expiresAt.getTime() - Date.now() - 30 * MIN) < MIN);
      const r = await leave();
      assert.deepEqual([r.status, r.body], [200, { back: true }]);
      assert.equal(await me(), owner.id);
      assert.deepEqual([(await ownSession()).id, (await insides()).length], [mine.id, 0]);
      assert.deepEqual([cookie(owner.agent, "owner_session"), cookie(owner.agent, "dont_remember")], [null, null]);
      assert.equal((await owner.agent.get("/api/admin/technicians")).status, 200);
      assert.equal(await me(tech.agent), tech.userId, "the person's own sign-in is untouched");
    });

    it("only an owner", async () => {
      const md = await staff(app, "in-md@example.test", ["md"]);
      for (const a of [md.agent, tech.agent, customer.agent]) assert.deepEqual(said(await post(a, "/api/auth/inside/enter", { userId: customer.userId, reason: REASON, code: "123456" })), [403, "OWNER_ONLY"]);
      assert.equal((await post(request.agent(app.getHttpServer()), "/api/auth/inside/enter", { userId: customer.userId, reason: REASON, code: "123456" })).status, 401);
      assert.equal((await insides()).length, 0);
    });

    it("never another owner, the own account, a blocked one, or nobody; and no code is spent on it", async () => {
      const other = await makeOwner("in-owner2@example.test");
      for (const id of [other.id, owner.id]) assert.deepEqual(said(await enter(id)), [403, "OWNER_CLOSED"]);
      await prisma.user.update({ where: { id: customer.userId }, data: { banned: true } });
      for (const id of [customer.userId, "nobody", "a\u0000b", undefined, 5, { contains: "" }]) assert.deepEqual(said(await enter(id)), [404, "USER_NOT_FOUND"], String(id));
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).ownerSkipCode, null);
      await prisma.user.update({ where: { id: customer.userId }, data: { banExpires: new Date(Date.now() - MIN) } });
      await goIn(customer.userId); // the block is over
    });

    it("needs a reason and a fresh app code", async () => {
      for (const reason of [undefined, "", " ab ", "x".repeat(501), "ab\u0000cd", 12345]) assert.deepEqual(said(await enter(tech.userId, owner, { reason })), [400, "REASON_REQUIRED"], String(reason));
      const right = totp(owner.secret), wrong = right === "000000" ? "111111" : "000000";
      for (const code of [undefined, "", "12", 123456, wrong]) assert.deepEqual(said(await enter(tech.userId, owner, { code })), [403, "OWNER_SKIP_CODE_WRONG"], String(code));
      await goIn(tech.userId);
      await leave();
      const used = (await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).ownerSkipCode;
      assert.ok(used);
      assert.deepEqual(said(await post(owner.agent, "/api/auth/inside/enter", { userId: tech.userId, reason: REASON, code: right })), [403, "OWNER_SKIP_CODE_WRONG"], "used");
    });

    it("wrong codes are counted and lock, and a right one does not get past the lock", async () => {
      const wrong = totp(owner.secret) === "000000" ? "111111" : "000000";
      for (let i = 0; i < config.secondStepLockFailures; i++) assert.deepEqual(said(await enter(tech.userId, owner, { code: wrong })), [403, "OWNER_SKIP_CODE_WRONG"]);
      assert.deepEqual(said(await enter(tech.userId)), [429, "ACCOUNT_LOCKED"]);
      assert.equal((await insides()).length, 0);
    });

    it("one account at a time, and nothing else of the sign-in is open inside", async () => {
      await goIn(tech.userId);
      for (const path of ["/inside/enter", "/sign-out", "/change-password", "/update-session", "/revoke-sessions", "/two-factor/disable", "/login/start", "/one-time-token/verify", "/phone-number/send-otp"])
        assert.deepEqual(said(await post(owner.agent, `/api/auth${path}`, { userId: customer.userId, reason: REASON, code: totp(owner.secret, 1), name: "x" })), [403, "INSIDE_CLOSED"], path);
      assert.deepEqual(said(await owner.agent.get("/api/auth/list-sessions")), [403, "INSIDE_CLOSED"]);
      assert.equal((await owner.agent.get("/api/auth/get-session")).body.user.id, tech.userId);
      assert.equal(await me(), tech.userId);
    });

    it("a second way in from the same sign-in ends the first", async () => {
      const kept = cookie(owner.agent, "session_token");
      await goIn(tech.userId);
      put(owner.agent, "session_token", kept);
      await goIn(customer.userId);
      assert.deepEqual((await insides()).map((s) => s.userId), [customer.userId]);
    });

    it("no sign of a sign-in for the person", async () => {
      const old = new Date(Date.now() - 40 * 86_400_000);
      await prisma.customerProfile.update({ where: { userId: customer.userId }, data: { lastActiveAt: old } });
      await prisma.technicianPresence.upsert({ where: { userId: tech.userId }, create: { userId: tech.userId, available: true }, update: { available: true } });
      const traces = () => prisma.auditLog.count({ where: { action: { in: ["auth.sign_in", "customer.signed_in"] }, OR: [{ actorId: { in: [tech.userId, customer.userId] } }, { target: { in: [tech.userId, customer.userId] } }] } });
      const had = await traces();
      for (const id of [tech.userId, customer.userId]) { await goIn(id); assert.equal(await me(), id); await leave(); }
      assert.equal(await traces(), had);
      assert.equal((await prisma.technicianPresence.findUniqueOrThrow({ where: { userId: tech.userId } })).available, true);
      assert.deepEqual((await prisma.customerProfile.findUniqueOrThrow({ where: { userId: customer.userId } })).lastActiveAt, old);
      await goIn(tech.userId);
      const list = await tech.agent.get("/api/auth/list-sessions");
      assert.deepEqual([list.status, list.body.filter((s: { impersonatedBy?: string }) => s.impersonatedBy).length], [200, 0]);
    });
  });

  describe("how it ends", () => {
    it("after 30 minutes, also without the browser's note not to extend it", async () => {
      await goIn(tech.userId);
      put(owner.agent, "dont_remember", null);
      assert.equal(await me(), tech.userId); // the library now pushes the end of the row further
      await age((await insides())[0].id, 29 * MIN);
      assert.equal(await me(), tech.userId);
      await age((await insides())[0].id, 31 * MIN);
      assert.equal(await me(), 401);
      assert.equal((await insides()).length, 0);
      assert.deepEqual((await leave()).body, { back: true });
      assert.equal(await me(), owner.id);
    });

    it("coming back works as the first call after the end, and after the clean-up", async () => {
      await goIn(tech.userId);
      await age((await insides())[0].id, 31 * MIN);
      assert.deepEqual((await leave()).body, { back: true });
      assert.equal(await me(), owner.id);
      await goIn(tech.userId);
      await prisma.session.updateMany({ where: { impersonatedBy: { not: null } }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await pruneExpiredAuth();
      assert.equal((await insides()).length, 0);
      assert.deepEqual((await leave()).body, { back: true });
      assert.equal(await me(), owner.id);
    });

    it("with the owner's own sign-in: signed out elsewhere, over, or older than a day", async () => {
      const ends = [
        (id: string) => prisma.session.delete({ where: { id } }),
        (id: string) => prisma.session.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } }),
        (id: string) => age(id, 25 * 60 * MIN),
      ];
      const kept = cookie(owner.agent, "session_token")!, mine = await ownSession();
      for (const end of ends) {
        await prisma.session.deleteMany({ where: { id: mine.id } });
        await prisma.session.create({ data: mine });
        put(owner.agent, "session_token", kept); put(owner.agent, "dont_remember", null); put(owner.agent, "owner_session", null);
        await goIn(customer.userId);
        await end(mine.id);
        assert.equal(await me(), 401);
        assert.deepEqual([(await leave()).body, (await insides()).length], [{ back: false }, 0]);
        assert.deepEqual(["session_token", "owner_session", "dont_remember"].map((n) => cookie(owner.agent, n)), [null, null, null]);
        assert.equal(await me(), 401);
      }
    });

    it("with the owner level, and with a block of the owner", async () => {
      await goIn(customer.userId);
      await setOwner("in-owner@example.test", false);
      assert.equal(await me(), 401);
      assert.deepEqual((await leave()).body, { back: true });
      assert.equal(await me(), owner.id, "his own sign-in is still good");
      await setOwner("in-owner@example.test", true);
      await goIn(customer.userId);
      await prisma.user.update({ where: { id: owner.id }, data: { banned: true } });
      assert.equal(await me(), 401);
      assert.deepEqual((await leave()).body, { back: false });
    });

    it("when the person changes their password, is blocked or becomes an owner; coming back works", async () => {
      await goIn(tech.userId);
      assert.equal((await post(tech.agent, "/api/auth/change-password", { currentPassword: PASSWORD, newPassword: "another-long-password-1" })).status, 200);
      assert.equal(await me(), 401);
      assert.deepEqual((await leave()).body, { back: true });
      for (const data of [{ banned: true }, { isOwner: true }]) {
        await prisma.user.update({ where: { id: customer.userId }, data: { banned: false } });
        await goIn(customer.userId);
        await prisma.user.update({ where: { id: customer.userId }, data });
        assert.equal(await me(), 401);
        assert.deepEqual((await leave()).body, { back: true });
        assert.equal(await me(), owner.id);
      }
    });

    it("leave gives nothing to another sign-in on this browser, nor after that one signs out", async () => {
      await goIn(tech.userId);
      const kept = cookie(owner.agent, "owner_session")!;
      put(customer.agent, "owner_session", kept);
      assert.deepEqual(said(await leave(customer.agent)), [400, "NOT_INSIDE"]);
      assert.equal(await me(customer.agent), customer.userId);
      await age((await insides())[0].id, 31 * MIN);
      // the time is over and somebody else signs in here
      const a = owner.agent;
      await loginPost(a, "start", { name: customer.phone }, false);
      await loginPost(a, "send", {});
      assert.equal((await prove(a, "sms", (await lastOutbox(customer.phone, "sms")).body)).status, 200);
      assert.equal(cookie(a, "owner_session"), null);
      assert.deepEqual(said(await leave()), [400, "NOT_INSIDE"]);
      assert.equal((await post(a, "/api/auth/sign-out")).status, 200);
      assert.deepEqual((await leave()).body, { back: false });
      assert.equal(await me(), 401);
    });

    it("the library's own way in clears the note too, and so does signing out", async () => {
      const a = request.agent(app.getHttpServer());
      await goIn(tech.userId);
      const kept = cookie(owner.agent, "owner_session")!;
      put(a, "owner_session", kept);
      await withHumanCheck(a.post("/api/auth/phone-number/send-otp")).set("Origin", ORIGIN).send({ phoneNumber: customer.phone });
      assert.equal((await post(a, "/api/auth/phone-number/verify", { phoneNumber: customer.phone, code: (await lastOutbox(customer.phone, "sms")).body })).status, 200);
      assert.equal(cookie(a, "owner_session"), null);
      const b = request.agent(app.getHttpServer());
      put(b, "owner_session", kept);
      await post(b, "/api/auth/sign-out");
      assert.equal(cookie(b, "owner_session"), null);
    });

    it("leave without any sign-in answers no; a half sign-in is one too; and nobody makes the note from their own cookie", async () => {
      const a = request.agent(app.getHttpServer());
      assert.deepEqual([(await leave(a)).status, (await leave(a)).body], [200, { back: false }]);
      await prisma.session.updateMany({ where: { userId: tech.userId }, data: { proofs: "sms" } });
      assert.deepEqual(said(await leave(tech.agent)), [400, "NOT_INSIDE"]);
      put(a, "owner_session", cookie(customer.agent, "session_token"));
      assert.deepEqual((await leave(a)).body, { back: false });
      assert.equal(await me(a), 401);
    });
  });

  describe("who really did it, and no traces", () => {
    it("going in and coming back are recorded, with the reason", async () => {
      await goIn(tech.userId);
      await leave();
      const [i, o] = [await rows("owner.entered", { target: tech.userId }), await rows("owner.left", { target: tech.userId })];
      assert.deepEqual(i.map((r) => [r.actorId, r.details]), [[owner.id, { reason: REASON }]]);
      assert.deepEqual(o.map((r) => r.actorId), [owner.id]);
      await goIn(tech.userId);
      await age((await insides())[0].id, 31 * MIN);
      await leave();
      assert.equal((await rows("owner.left", { target: tech.userId, actorId: owner.id })).length, 2, "also after the time is over");
    });

    it("an action inside carries the owner's name; the same one from outside doesn't", async () => {
      const [r1, r2] = [await createRequest(app, {}, customer), await createRequest(app, {}, customer)];
      await goIn(customer.userId);
      assert.equal((await post(owner.agent, `/api/customer/requests/${r1.code}/cancel`)).status, 200);
      const [row] = await rows("customer.request_cancelled", { target: r1.id });
      assert.deepEqual([row.actorId, row.details], [owner.id, { insideOf: customer.userId }]);
      assert.equal((await post(customer.agent, `/api/customer/requests/${r2.code}/cancel`)).status, 200);
      const [own] = await rows("customer.request_cancelled", { target: r2.id });
      assert.deepEqual([own.actorId, own.details], [customer.userId, {}]);
      assert.equal((await rows("owner.inside_action", { actorId: owner.id })).length, 0, "it had its own record");
      await leave();
      const found = await post(owner.agent, "/api/admin/audit/search", { person: owner.id, action: "customer.request_cancelled" });
      const c = await prisma.user.findUniqueOrThrow({ where: { id: customer.userId } });
      assert.deepEqual(found.body.items.map((i: { insideOfName: string | null }) => i.insideOfName), [c.name]);
      const plain = await post(owner.agent, "/api/admin/audit/search", { person: customer.userId, action: "customer.request_cancelled" });
      assert.deepEqual(plain.body.items.map((i: { insideOfName: string | null }) => i.insideOfName), [null]);
    });

    it("also inside a transaction, and a row that names nobody", async () => {
      const target = `in-${customer.userId}`;
      await acting.run({ inside: { ownerId: owner.id, holderId: customer.userId } }, async () => {
        await db.$transaction(async (tx) => { await tx.auditLog.create({ data: { action: "test.tx", target, details: { a: 1 } } }); });
        await db.$transaction([db.auditLog.create({ data: { action: "test.list", target, actorId: customer.userId } })]);
        assert.equal(acting.getStore()?.recorded, true);
      });
      await db.auditLog.create({ data: { action: "test.outside", target } });
      const got = await prisma.auditLog.findMany({ where: { target }, orderBy: { action: "asc" } });
      assert.deepEqual(got.map((r) => [r.action, r.actorId, r.details]), [["test.list", owner.id, { insideOf: customer.userId }], ["test.outside", null, {}], ["test.tx", owner.id, { a: 1, insideOf: customer.userId }]]);
    });

    it("a change with no record of its own gets one; a refused one and a search don't", async () => {
      config.guideQuestions = true;
      await goIn(customer.userId);
      const ask = (text: string) => post(owner.agent, "/api/guide-questions", { text });
      assert.equal((await ask("x")).status, 400);
      assert.equal((await rows("owner.inside_action", { actorId: owner.id })).length, 0);
      assert.equal((await ask("چطور چاپگر را وصل کنم؟")).status, 204);
      const got = await rows("owner.inside_action", { actorId: owner.id });
      assert.deepEqual(got.map((r) => r.details), [{ method: "POST", route: "/api/guide-questions", insideOf: customer.userId }]);
      await owner.agent.get("/api/customer/me").expect(200);
      assert.equal((await rows("owner.inside_action", { actorId: owner.id })).length, 1, "looking isn't a change");
      await post(customer.agent, "/api/guide-questions", { text: "چطور چاپگر را وصل کنم؟" });
      assert.equal((await rows("owner.inside_action", { actorId: customer.userId })).length, 0);
    });

    it("opening a request inside leaves the technician's message unread", async () => {
      const r = await createRequest(app, {}, customer);
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "assigned", assigneeId: tech.userId } });
      await prisma.staffMessage.deleteMany();
      await prisma.staffMessage.create({ data: { userId: tech.userId, kind: "customer_note", target: r.id } });
      const unread = () => prisma.staffMessage.count({ where: { userId: tech.userId, readAt: null } });
      await goIn(tech.userId);
      assert.equal((await owner.agent.get(`/api/requests/${r.id}`)).status, 200);
      assert.equal(await unread(), 1);
      await tech.agent.get(`/api/requests/${r.id}`).expect(200);
      assert.equal(await unread(), 0);
    });

    it("a customer's last visit is not moved", async () => {
      const old = new Date(Date.now() - 40 * 86_400_000), last = async () => (await prisma.customerProfile.findUniqueOrThrow({ where: { userId: customer.userId } })).lastActiveAt;
      await prisma.customerProfile.update({ where: { userId: customer.userId }, data: { lastActiveAt: old } });
      await goIn(customer.userId);
      await owner.agent.get("/api/customer/me").expect(200);
      assert.deepEqual(await last(), old);
      await customer.agent.get("/api/customer/me").expect(200);
      assert.ok(await last() > old);
    });
  });
});
