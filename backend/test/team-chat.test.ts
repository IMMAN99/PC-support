import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { type Agent, approvedTechnician, customerAgent, makeApp, makeInside, ORIGIN, prisma, resetAll, resetRequests, signInFull } from "./helpers.js";
import { staff } from "./money-helpers.js";
import { setAccess } from "./old-roles.js";
import { eraseOldTeamMessages } from "../src/retention/retention.js";
import { tehranAt } from "../src/reservations/office-days.js";
import { sweepStaffSms } from "../src/staff-messages/sms.js";

type P = { agent: Agent; id: string };
const MIN = 60_000;

describe("the chat between the office and a technician", () => {
  let app: INestApplication, md: P, lead: P, lead2: P, worker: P, t1: P, t2: P, n = 0;
  const call = (a: Agent, method: "get" | "post", path: string, body?: object) => { const r = a[method](`/api/${path}`).set("Origin", ORIGIN); return body ? r.send(body) : r; };
  const office = (t = t1) => `admin/team/${t.id}/messages`, OWN = "technician/messages";
  const say = (who: P, path: string, body: unknown = "سلام", o: object = {}) => call(who.agent, "post", path, { body, key: randomUUID(), ...o });
  const ok = async (r: ReturnType<typeof call>, status = 200) => { const x = await r; assert.equal(x.status, status, JSON.stringify(x.body)); return x.body; };
  const read = (who: P, path: string) => ok(call(who.agent, "get", path));
  const bell = async (who: P) => { const b = await ok(call(who.agent, "get", "messages")); return { unread: b.unread, kinds: b.items.filter((i: { unread: boolean }) => i.unread).map((i: { kind: string; link: string }) => `${i.kind} ${i.link}`) }; };
  const closed = () => prisma.teamThread.updateMany({ data: { technicianOpenAt: null, officeOpenAt: null } });
  const job = (data: object = {}) => prisma.serviceRequest.create({ data: { code: `TC-${Date.now()}-${++n}`, type: "remote", category: "x", description: "راز", status: "new", ...data } });
  before(async () => {
    app = await makeApp(); await resetAll();
    md = await staff(app, "tc-md@example.test", ["md"]);
    lead = await staff(app, "tc-lead@example.test", ["team.contact"]); lead2 = await staff(app, "tc-lead2@example.test", ["team.contact"]);
    worker = await staff(app, "tc-work@example.test", ["technician_work", "dispatcher"]);
    const t = async (email: string) => { const x = await approvedTechnician(app, md.agent, email); return { agent: x.agent, id: x.userId }; };
    t1 = await t("tc-t1@example.test"); t2 = await t("tc-t2@example.test");
  });
  beforeEach(async () => { await resetRequests(); for (const t of [prisma.teamMessage, prisma.teamThread, prisma.staffMessage, prisma.staffPanel, prisma.devOutbox, prisma.technicianPresence]) await (t as typeof prisma.devOutbox).deleteMany(); });
  after(async () => { await app.close(); });

  it("one thread per technician, the same for the whole office; nobody else's", async () => {
    await ok(say(lead, office(), "کجایی؟"), 201); await ok(say(t1, OWN, "  در راهم\nتا ده دقیقه  "), 201); await ok(say(lead2, office(), "ممنون"), 201); await ok(say(t2, OWN, "من دومم"), 201);
    const a = await read(lead, office()), b = await read(lead2, office()), mine = await read(t1, OWN);
    assert.deepEqual(a.messages.map((m: { body: string }) => m.body), ["کجایی؟", "در راهم\nتا ده دقیقه", "ممنون"]);
    assert.deepEqual(b.messages.map((m: { id: number }) => m.id), a.messages.map((m: { id: number }) => m.id));
    assert.deepEqual(a.messages.map((m: { mine: boolean }) => m.mine), [true, false, true]);
    assert.deepEqual(mine.messages.map((m: { mine: boolean }) => m.mine), [false, true, false]);
    assert.ok(a.messages[0].author && !("author" in mine.messages[0]), "the office sees who wrote; for the technician it is the office");
    assert.ok(!JSON.stringify(mine).includes("من دومم"));
  });
  it("who may: an admin and the job; not other staff, customers or another technician", async () => {
    const c = await customerAgent(app);
    for (const who of [worker, t1, { agent: c.agent, id: c.userId }]) { assert.equal((await call(who.agent, "get", office(t2))).status, 403); assert.equal((await say(who, office(t2))).status, 403); assert.equal((await call(who.agent, "get", `admin/team/${t2.id}/requests`)).status, 403); }
    for (const who of [md, lead, { agent: c.agent, id: c.userId }]) { assert.equal((await call(who.agent, "get", OWN)).status, 403); assert.equal((await say(who, OWN)).status, 403); }
    await read(md, office());
    for (const id of [worker.id, c.userId, randomUUID()]) { assert.equal((await call(lead.agent, "get", `admin/team/${id}/messages`)).status, 404); assert.equal((await say(lead, `admin/team/${id}/messages`)).status, 404); }
  });

  describe("sending", () => {
    it("trimmed, 1 to 1000 letters, text only, no NUL", async () => {
      for (const body of ["", "   \n ", "\u200c\u200b", null, 5, ["x"], { a: 1 }, "x".repeat(1001), "a\u0000b"]) assert.equal((await say(t1, OWN, body)).status, 400, JSON.stringify(body)?.slice(0, 20));
      await ok(say(t1, OWN, ` ${"x".repeat(1000)} `), 201);
      const html = '<img src=x onerror="alert(1)">';
      await ok(say(t1, OWN, html), 201);
      assert.equal((await read(lead, office())).messages.at(-1).body, html);
      for (const key of [undefined, "x", 1]) assert.equal((await call(t1.agent, "post", OWN, { body: "x", key })).status, 400);
    });
    it("a double press sends once, also at the same moment", async () => {
      const key = randomUUID(), all = await Promise.all([1, 2, 3].map(() => call(t1.agent, "post", OWN, { body: "یک بار", key })));
      assert.deepEqual([...new Set(all.map((r) => r.status))], [201]);
      assert.equal(new Set(all.map((r) => r.body.id)).size, 1);
      assert.equal(await prisma.teamMessage.count(), 1);
      await ok(call(lead.agent, "post", office(), { body: "کلید دیگری", key }), 201); // another person's key is another message
    });
    it("at most 30 a minute per person, whatever the thread", async () => {
      await prisma.teamMessage.createMany({ data: Array.from({ length: 29 }, () => ({ technicianId: t2.id, authorId: lead.id, fromOffice: true, body: "x", clientKey: randomUUID() })) });
      const key = randomUUID();
      const both = await Promise.all([call(lead.agent, "post", office(), { body: "a", key }), say(lead, office(), "b")]);
      assert.deepEqual(both.map((r) => r.status).sort(), [201, 429]);
      await ok(say(lead2, office()), 201); await ok(say(t1, OWN), 201);
      await prisma.teamMessage.updateMany({ where: { authorId: lead.id }, data: { createdAt: new Date(Date.now() - 61_000) } });
      await ok(say(lead, office()), 201);
    });
    it("leaves no text in the activity log or the bell", async () => {
      await ok(say(lead, office(), "متنِ پنهان"), 201);
      assert.equal(await prisma.auditLog.count({ where: { details: { string_contains: "متنِ پنهان" } } }), 0);
      const rows = JSON.stringify([await prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 20 }), await prisma.staffMessage.findMany()]);
      assert.ok(!rows.includes("پنهان"));
    });
  });

  describe("a request on a message", () => {
    const asTech = async () => (await read(t1, OWN)).messages.at(-1).request;
    it("only one that exists, and only from the office", async () => {
      assert.equal((await say(lead, office(), "x", { requestId: randomUUID() })).status, 404);
      assert.equal((await say(lead, office(), "x", { requestId: 5 })).status, 400);
      const r = await job();
      await ok(say(t1, OWN, "x", { requestId: r.id }), 201);
      assert.equal((await prisma.teamMessage.findFirstOrThrow()).requestId, null);
    });
    it("the technician sees code and kind while it is in their queue, and takes it by the usual way", async () => {
      const r = await job();
      await ok(say(lead, office(), "این را بردار", { requestId: r.id }), 201);
      assert.deepEqual(await asTech(), { id: r.id, code: r.code, type: "remote", mine: false, take: true });
      assert.deepEqual((await read(lead, office())).messages[0].request, { id: r.id, code: r.code, type: "remote" });
      await ok(call(t1.agent, "post", `queue/${r.id}/claim`));
      assert.deepEqual(await asTech(), { id: r.id, code: r.code, type: "remote", mine: true, take: false });
    });
    it("no «take» while busy, over the debt limit or for their own request", async () => {
      const r = await job(); await ok(say(lead, office(), "x", { requestId: r.id }), 201);
      const busy = await job({ status: "in_progress", assigneeId: t1.id });
      assert.equal((await asTech()).take, false);
      await prisma.serviceRequest.delete({ where: { id: busy.id } });
      await prisma.techWalletEntry.create({ data: { technicianId: t1.id, change: -2_000_001, reason: "direct_job_share" } });
      assert.equal((await asTech()).take, false);
      await prisma.techWalletEntry.create({ data: { technicianId: t1.id, change: 2_000_001, reason: "repayment" } });
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { customerId: t1.id } });
      assert.equal((await asTech()).take, false);
    });
    it("one they can't see in the queue stays unnamed: taken by another, in person, for seniors", async () => {
      for (const data of [{ status: "assigned", assigneeId: t2.id }, { type: "onsite" }, { status: "escalated" }]) {
        const r = await job(data); await ok(say(lead, office(), "x", { requestId: r.id }), 201);
        const body = await read(t1, OWN);
        assert.deepEqual(body.messages.at(-1).request, { gone: true });
        assert.ok(!JSON.stringify(body).includes(r.code) && !JSON.stringify(body).includes(r.id));
      }
    });
    it("the office picks from what waits in that technician's queue; nothing of a customer", async () => {
      const r = await job({ customerName: "نام مشتری" }); await job({ type: "onsite" }); await job({ status: "resolved" });
      assert.deepEqual(await read(lead, `admin/team/${t1.id}/requests`), [{ id: r.id, code: r.code, type: "remote" }]);
    });
  });

  describe("seen, and the bell", () => {
    it("the bell tells the technician; opening the thread clears it and shows «seen» to the office", async () => {
      await ok(say(lead, office()), 201);
      assert.deepEqual(await bell(t1), { unread: 1, kinds: ["team_message /dashboard/tech/messages"] });
      assert.equal((await read(lead, office())).messages[0].seen, false);
      await read(t1, OWN);
      assert.equal((await bell(t1)).unread, 0);
      assert.ok((await prisma.staffMessage.findFirstOrThrow({ where: { userId: t1.id } })).readAt);
      assert.equal((await read(lead, office())).messages[0].seen, true);
    });
    it("the office: everybody with the job hears it, one reader is enough for all; also the admin who wrote last", async () => {
      await ok(say(md, office()), 201); await ok(say(t1, OWN, "جواب"), 201); await ok(say(t1, OWN, "یکی دیگر"), 201);
      for (const who of [lead, lead2, md]) assert.deepEqual(await bell(who), { unread: 1, kinds: [`team_reply /dashboard/office/team/${t1.id}`] }, "one row per person, kind and thread");
      assert.equal((await bell(worker)).unread, 0);
      assert.equal((await ok(call(lead.agent, "get", "admin/team"))).people.find((p: P) => p.id === t1.id).unread, 2);
      await read(lead2, office());
      for (const who of [lead, lead2, md]) assert.equal((await bell(who)).unread, 0);
      assert.equal((await read(t1, OWN)).messages.at(-1).seen, true);
    });
    it("doesn't ring while the other side has the thread open, but isn't lost when they leave without seeing it", async () => {
      await read(t1, OWN);
      await ok(say(lead, office()), 201);
      assert.equal((await bell(t1)).unread, 0);
      await prisma.teamThread.updateMany({ data: { technicianOpenAt: new Date(Date.now() - 13_000) } });
      assert.equal((await bell(t1)).unread, 1);
      await read(lead2, office());
      await ok(say(t1, OWN), 201);
      assert.equal((await bell(lead)).unread, 0, "somebody of the office is reading");
      await closed();
      assert.equal((await bell(lead)).unread, 1);
    });
    it("the right is asked again when reading the bell", async () => {
      await ok(say(t1, OWN), 201);
      await setAccess(lead2.id, []);
      try { assert.equal((await bell(lead2)).unread, 0); } finally { await setAccess(lead2.id, ["team.contact"]); }
      assert.equal((await bell(lead2)).unread, 1);
    });
    it("loading older messages marks nothing newer, and one that came in between stays unseen", async () => {
      await prisma.teamMessage.createMany({ data: Array.from({ length: 65 }, (_, i) => ({ technicianId: t1.id, authorId: lead.id, fromOffice: true, body: `م${i}`, clientKey: randomUUID(), createdAt: new Date(Date.now() - 2 * MIN) })) });
      const one = await read(t1, OWN);
      assert.deepEqual([one.messages.length, one.messages[0].body, one.messages.at(-1).body, one.more], [30, "م35", "م64", true]);
      assert.equal(await prisma.teamMessage.count({ where: { seenAt: null } }), 0, "up to the newest one shown");
      await ok(say(lead, office(), "تازه"), 201);
      const two = await read(t1, `${OWN}?before=${one.messages[0].id}`), three = await read(t1, `${OWN}?before=${two.messages[0].id}`);
      assert.deepEqual([two.messages[0].body, two.more, three.messages.map((m: { body: string }) => m.body), three.more], ["م5", true, ["م0", "م1", "م2", "م3", "م4"], false]);
      assert.equal(await prisma.teamMessage.count({ where: { seenAt: null } }), 1);
      for (const before of ["x", "-1", "1.5", "99999999999", ""]) assert.equal((await call(t1.agent, "get", `${OWN}?before=${before}`)).status, 400, before);
    });
    it("an SMS only after five minutes unread, counted from the first message, with no content", async () => {
      const noon = tehranAt("2026-12-23", 12), at = (min: number) => new Date(noon.getTime() + min * MIN), phone = (await prisma.user.findUniqueOrThrow({ where: { id: t1.id } })).phoneNumber!;
      const sms = async () => (await prisma.devOutbox.findMany({ where: { recipient: phone, channel: "sms", body: { not: { contains: "کد" } } } })).map((m) => m.body);
      await ok(say(lead, office(), "اول"), 201);
      const row = () => prisma.staffMessage.findFirstOrThrow({ where: { userId: t1.id, kind: "team_message" } });
      const first = await row();
      assert.ok(Math.abs(first.smsRetryAt!.getTime() - first.createdAt.getTime() - 5 * MIN) < 1000);
      await ok(say(lead, office(), "دوم"), 201);
      assert.deepEqual((await row()).smsRetryAt, first.smsRetryAt, "a second message doesn't put it off");
      await prisma.staffMessage.update({ where: { id: first.id }, data: { createdAt: at(4), smsRetryAt: at(5) } });
      await prisma.staffPanel.upsert({ where: { userId: t1.id }, create: { userId: t1.id, lastSeenAt: at(5) }, update: { lastSeenAt: at(5) } });
      assert.equal(await sweepStaffSms(at(4.9), { only: t1.id }), 0);
      assert.equal(await sweepStaffSms(at(5), { only: t1.id }), 1);
      assert.deepEqual((await sms()).slice(-1), ["۱"]);
      await ok(say(lead, office(), "سوم"), 201);
      assert.ok((await row()).smsRetryAt! > new Date(), "told already: five minutes again");
      await read(t1, OWN);
      await prisma.staffMessage.updateMany({ data: { readAt: null, smsRetryAt: null } });
      assert.equal(await sweepStaffSms(at(60), { only: t1.id }), 0, "seen: nothing to tell");
    });
  });

  it("a stopped technician neither reads nor writes; the office still reads, and finds it on the team page", async () => {
    await ok(say(t2, OWN, "پیش از توقف"), 201);
    const { id } = await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: t2.id } });
    for (const step of ["suspend", "revoke"]) {
      await ok(call(md.agent, "post", `admin/applications/${id}/${step}`, { reason: "test" }));
      const back = (await signInFull(app, "tc-t2@example.test")).agent;
      assert.equal((await call(back, "get", OWN)).status, 403); assert.equal((await say({ agent: back, id: t2.id }, OWN)).status, 403);
      const seen = await read(lead, office(t2));
      assert.deepEqual([seen.canWrite, seen.messages.length], [false, 1]);
      assert.equal((await say(lead, office(t2))).status, 409);
      assert.deepEqual((await ok(call(lead.agent, "get", "admin/team"))).stopped.map((p: P) => p.id), [t2.id]);
      assert.equal((await ok(call(lead.agent, "get", "admin/team"))).people.some((p: P) => p.id === t2.id), false);
    }
    await prisma.technicianApplication.update({ where: { id }, data: { status: "approved" } });
  });
  it("kept 12 months, gone with the technician's account; a leaving colleague's messages stay without a name", async () => {
    const day = 86_400_000, old = (days: number) => prisma.teamMessage.create({ data: { technicianId: t1.id, authorId: t1.id, fromOffice: false, body: "x", clientKey: randomUUID(), createdAt: new Date(Date.now() - days * day) } });
    await old(366); const kept = await old(364);
    assert.equal(await eraseOldTeamMessages(new Date()), 1);
    assert.deepEqual((await prisma.teamMessage.findMany()).map((m) => m.id), [kept.id]);
    const gone = await approvedTechnician(app, md.agent, "tc-gone@example.test"), clerk = await staff(app, "tc-clerk@example.test", ["team.contact"]);
    await ok(say(clerk, office(), "از همکار"), 201); await ok(say(clerk, `admin/team/${gone.userId}/messages`), 201);
    await read(lead, `admin/team/${gone.userId}/messages`);
    await prisma.user.delete({ where: { id: clerk.id } });
    assert.equal((await read(lead, office())).messages.at(-1).author, null);
    await prisma.user.delete({ where: { id: gone.userId } });
    assert.deepEqual([await prisma.teamMessage.count({ where: { technicianId: gone.userId } }), await prisma.teamThread.count({ where: { technicianId: gone.userId } })], [0, 0]);
  });
  it("an owner inside an account can't read or write there, on either side, and marks nothing as seen", async () => {
    const tech = await approvedTechnician(app, md.agent, "tc-in@example.test"), clerk = await staff(app, "tc-inoff@example.test", ["team.contact"]);
    await ok(say(lead, `admin/team/${tech.userId}/messages`), 201);
    await prisma.user.update({ where: { id: md.id }, data: { isOwner: true } });
    await makeInside(tech.userId, md.id); await makeInside(clerk.id, md.id);
    for (const [who, path] of [[{ agent: tech.agent, id: tech.userId }, OWN], [clerk, `admin/team/${tech.userId}/messages`]] as const)
      for (const r of [await call(who.agent, "get", path), await say(who, path)]) assert.deepEqual([r.status, r.body.message], [403, "INSIDE_CLOSED"]);
    assert.equal(await prisma.teamMessage.count({ where: { technicianId: tech.userId, seenAt: null } }), 1);
  });
});
