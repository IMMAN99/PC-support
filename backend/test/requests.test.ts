import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { eraseOldRequests } from "../src/retention/retention.js";
import { removeSamples, seedDemo } from "../src/cli/seed-demo.js";
import { adminWithTotp, approvedTechnician, type Agent, createRequest, customerAgent, makeApp, ORIGIN, prisma, request, REMOTE_REQUEST, resetAll, resetRequests, withHumanCheck } from "./helpers.js";
import { openDays, tehranAt } from "../src/reservations/office-days.js";

describe("customer requests and queue", () => {
  let app: INestApplication;
  let admin: Agent;
  let t1: Agent, t2: Agent, senior: Agent;
  let t1Id: string;
  const http = () => request(app.getHttpServer());

  before(async () => {
    app = await makeApp();
    await resetRequests(); await resetAll();
    admin = (await adminWithTotp(app)).agent;
    const a = await approvedTechnician(app, admin, "q1@example.test"); t1 = a.agent; t1Id = a.userId;
    t2 = (await approvedTechnician(app, admin, "q2@example.test")).agent;
    senior = (await approvedTechnician(app, admin, "q3@example.test", true)).agent;
  });
  after(async () => { await app.close(); });
  beforeEach(resetRequests);

  const moveReq = (agent: Agent, id: string, body: Record<string, unknown>) => agent.post(`/api/requests/${id}/move`).set("Origin", ORIGIN).send(body);
  const last4 = (r: { customerPhone: string | null }) => r.customerPhone!.slice(-4);
  const claimReq = (agent: Agent, id: string) => agent.post(`/api/queue/${id}/claim`).set("Origin", ORIGIN);

  it("validates public requests (remote consent, mobile, on-site address) for a signed-in customer", async () => {
    const c = await customerAgent(app);
    const bad = async (body: Record<string, unknown>) => (await withHumanCheck(c.agent.post("/api/requests")).set("Origin", ORIGIN).send(body)).status;
    assert.equal(await bad({ type: "remote", name: "x y", category: "شبکه", description: "مشکل دارم" }), 400, "no consent");
    assert.equal(await bad({ type: "remote", name: "x", category: "شبکه", description: "مشکل", consent: true, os: "ویندوز" }), 400, "short name");
    assert.equal(await bad({ type: "onsite", name: "x y", category: "ارتقای رم", visitChoice: "visit" }), 400, "visit needs address");
    const ok = await createRequest(app, {}, c);
    assert.match(ok.code, /^PC-[2-9A-HJ-NP-Z]{6}$/);
    assert.equal(ok.customerPhone, c.phone);
    const onsite = await createRequest(app, { type: "onsite", category: "ارتقای SSD", description: "", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱" }, c);
    assert.equal(onsite.type, "onsite");
  });

  it("a request without a customer session is refused and nothing is saved", async () => {
    const before = await prisma.serviceRequest.count();
    const res = await withHumanCheck(http().post("/api/requests")).set("Origin", ORIGIN).send(REMOTE_REQUEST);
    assert.equal(res.status, 401);
    assert.equal(res.body.message, "PHONE_CODE_REQUIRED");
    assert.equal(await prisma.serviceRequest.count(), before);
  });

  it("a retried submit with the same key does not create a second request", async () => {
    const c = await customerAgent(app), other = await customerAgent(app);
    const post = (who: typeof c, key: string) => withHumanCheck(who.agent.post("/api/requests")).set("Origin", ORIGIN).send({ ...REMOTE_REQUEST, clientKey: key });
    const first = await post(c, "k-7f3a9c21-retry");
    const again = await post(c, "k-7f3a9c21-retry");
    assert.equal(first.status, 201);
    assert.equal(again.status, 201);
    assert.equal(again.body.code, first.body.code);
    assert.equal(await prisma.serviceRequest.count({ where: { customerId: c.userId } }), 1);
    assert.notEqual((await post(c, "k-another-request")).body.code, first.body.code);   // a new form fill is a new request
    assert.notEqual((await post(other, "k-7f3a9c21-retry")).body.code, first.body.code); // keys are per customer
    assert.equal((await post(c, "bad key!")).status, 400);
  });

  it("a customer may hold 3 open requests; closing one makes room (SEC-04)", async () => {
    const c = await customerAgent(app);
    for (let i = 0; i < 3; i++) await createRequest(app, {}, c);
    const over = await withHumanCheck(c.agent.post("/api/requests")).set("Origin", ORIGIN).send(REMOTE_REQUEST);
    assert.equal(over.status, 429);
    assert.equal(over.body.message, "OPEN_REQUEST_LIMIT");
    assert.equal(await prisma.serviceRequest.count({ where: { customerId: c.userId } }), 3);
    assert.equal((await customerAgent(app).then((o) => withHumanCheck(o.agent.post("/api/requests")).set("Origin", ORIGIN).send(REMOTE_REQUEST))).status, 201); // per customer
    await prisma.serviceRequest.updateMany({ where: { customerId: c.userId }, data: { status: "cancelled" } });
    await createRequest(app, {}, c);
  });

  it("a customer may file 10 requests per rolling 24 hours, closed ones included (SEC-04)", async () => {
    const c = await customerAgent(app);
    for (let i = 0; i < 10; i++) {
      await createRequest(app, {}, c);
      await prisma.serviceRequest.updateMany({ where: { customerId: c.userId }, data: { status: "cancelled" } });
    }
    const over = await withHumanCheck(c.agent.post("/api/requests")).set("Origin", ORIGIN).send(REMOTE_REQUEST);
    assert.equal(over.status, 429);
    assert.equal(over.body.message, "DAILY_REQUEST_LIMIT");
    await prisma.serviceRequest.updateMany({ where: { customerId: c.userId }, data: { createdAt: new Date(Date.now() - 25 * 3600_000) } });
    await createRequest(app, {}, c);
  });

  it("the request uses the signed-in number, not the typed one", async () => {
    const c = await customerAgent(app);
    const r = await createRequest(app, { phone: "09120000000" }, c);
    assert.equal(r.customerPhone, c.phone);
    assert.equal(r.customerId, c.userId);
  });

  it("the first request fills the profile", async () => {
    const c = await customerAgent(app);
    const u0 = await prisma.user.findUniqueOrThrow({ where: { id: c.userId } });
    assert.equal(u0.name, c.phone);
    const p0 = await prisma.customerProfile.findUniqueOrThrow({ where: { userId: c.userId } });
    await createRequest(app, { name: "علی رضایی", contactMethod: "whatsapp" }, c);
    const u1 = await prisma.user.findUniqueOrThrow({ where: { id: c.userId } });
    const p1 = await prisma.customerProfile.findUniqueOrThrow({ where: { userId: c.userId } });
    assert.equal(u1.name, "علی رضایی");
    assert.equal(p1.contactMethod, "whatsapp");
    assert.ok(p1.lastActiveAt > p0.lastActiveAt);
    await createRequest(app, { type: "onsite", name: "نام دیگر", category: "ارتقای SSD", description: "", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱" }, c);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).name, "علی رضایی", "a chosen name is kept");
    assert.equal((await prisma.customerProfile.findUniqueOrThrow({ where: { userId: c.userId } })).address, "تهران، خیابان آزمایشی ۱");
  });

  it("tracking needs the code and the last 4 digits; wrong digits look the same as a wrong code", async () => {
    const r = await createRequest(app);
    const ok = await withHumanCheck(http().post("/api/requests/track")).set("Origin", ORIGIN).send({ code: r.code.toLowerCase(), last4: last4(r).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[+d]) });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.status, "new");
    assert.equal(ok.body.customerPhone, undefined);
    const wrongDigits = await withHumanCheck(http().post("/api/requests/track")).set("Origin", ORIGIN).send({ code: r.code, last4: "0000" });
    const wrongCode = await withHumanCheck(http().post("/api/requests/track")).set("Origin", ORIGIN).send({ code: "PC-ZZZZZZ", last4: "4567" });
    assert.equal(wrongDigits.status, 404);
    assert.deepEqual(wrongDigits.body, wrongCode.body);
  });

  it("queue summaries never contain customer name, mobile or address, and long numbers are hidden", async () => {
    const a = await createRequest(app);
    await createRequest(app, { type: "onsite", category: "ارتقای SSD", visitChoice: "visit", address: "تهران، کوچهٔ محرمانه ۷" });
    const q = await t1.get("/api/queue");
    assert.equal(q.status, 200);
    const raw = JSON.stringify(q.body);
    for (const secret of ["مشتری آزمایشی", a.customerPhone!, "کوچهٔ محرمانه", "۰۹۱۲۳۴۵۶۷۸۹", "customerName", "customerPhone", "address"]) {
      assert.ok(!raw.includes(secret), `queue leaks ${secret}`);
    }
    assert.ok(raw.includes("•••"));
  });

  it("in-person requests go only to technicians who work on site", async () => {
    const onsite = await createRequest(app, { type: "onsite", category: "ارتقای SSD", description: "", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱" });
    await prisma.technicianProfile.update({ where: { userId: t1Id }, data: { onSite: false } });
    const waiting = (await t1.get("/api/queue")).body.waiting as { id: string }[];
    assert.ok(!waiting.some((r) => r.id === onsite.id), "hidden from a remote-only technician");
    const refused = await claimReq(t1, onsite.id);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.message, "ONSITE_NOT_ALLOWED");
    const assign = await admin.post(`/api/admin/requests/${onsite.id}/assign`).set("Origin", ORIGIN).send({ technicianId: t1Id });
    assert.equal(assign.status, 409);
    assert.equal(assign.body.message, "NOT_ONSITE_TECHNICIAN");
    await prisma.technicianProfile.update({ where: { userId: t1Id }, data: { onSite: true, serviceArea: "تهران" } });
    assert.equal((await claimReq(t1, onsite.id)).status, 200);
    await prisma.technicianProfile.update({ where: { userId: t1Id }, data: { onSite: false, serviceArea: null } });
  });

  it("a time is set only on an in-person request, and only by a technician who does in-person work", async () => {
    const D1 = openDays([], new Date()).filter((d) => d.slots.length === 2)[1].day;
    const tech = await approvedTechnician(app, admin, "remote-visit@example.test");
    const make = (type: "remote" | "onsite", visitChoice: string | null) => prisma.serviceRequest.create({ data: { code: `RV-${Date.now()}`, type, visitChoice, category: "x", description: "x", status: "in_progress", assigneeId: tech.userId } });
    const set = (id: string, appointmentKind: string, at: Date) => tech.agent.post(`/api/requests/${id}/move`).set("Origin", ORIGIN)
      .send({ to: "appointment_scheduled", appointmentKind, appointmentAt: at.toISOString() });
    const no = async (id: string, kind: string, status: number, message: string) => {
      const refused = await set(id, kind, tehranAt(D1, 11));
      assert.deepEqual([refused.status, refused.body.message], [status, message]);
      assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id } })).status, "in_progress");
    };
    const online = await make("remote", null);
    for (const kind of ["onsite", "office"]) await no(online.id, kind, 409, "HANDOVER_FIRST"); // the customer agrees to in-person service first (services part 3)
    await prisma.serviceRequest.delete({ where: { id: online.id } });
    const home = await make("onsite", "visit");
    await no(home.id, "onsite", 403, "ONSITE_NOT_ALLOWED");
    await prisma.technicianProfile.update({ where: { userId: tech.userId }, data: { onSite: true, serviceArea: "تهران" } });
    assert.equal((await set(home.id, "onsite", tehranAt(D1, 11))).status, 200);
    assert.equal((await set((await make("onsite", "office")).id, "office", tehranAt(D1, 15))).status, 200);
  });

  it("parallel claims on one request: exactly one wins", async () => {
    const r = await createRequest(app);
    const results = await Promise.all([t1, t2, senior, t1, t2, senior, t1, t2].map((a) => claimReq(a, r.id)));
    assert.equal(results.filter((x) => x.status === 200).length, 1);
    assert.ok(results.filter((x) => x.status !== 200).every((x) => x.status === 409));
  });

  it("one active request per technician, also when claiming several at once", async () => {
    const reqs = await Promise.all([1, 2, 3, 4, 5].map(() => createRequest(app)));
    const results = await Promise.all(reqs.map((r) => claimReq(t1, r.id)));
    assert.equal(results.filter((x) => x.status === 200).length, 1);
    const other = results.find((x) => x.status !== 200)!;
    assert.equal(other.status, 409);
    assert.equal(await prisma.serviceRequest.count({ where: { assigneeId: t1Id, status: { in: ["assigned", "in_progress", "waiting_customer"] } } }), 1);
  });

  it("full path to resolved; the customer sees «resolved» and the public note; wrong moves are refused", async () => {
    const r = await createRequest(app);
    await claimReq(t1, r.id);
    assert.equal((await moveReq(t1, r.id, { to: "resolved", note: "x" })).status, 409, "can't resolve before starting");
    assert.equal((await moveReq(t2, r.id, { to: "in_progress" })).status, 403, "not the assignee");
    assert.equal((await moveReq(t1, r.id, { to: "in_progress" })).status, 200);
    assert.equal((await moveReq(t1, r.id, { to: "waiting_customer" })).status, 200);
    assert.equal((await moveReq(t1, r.id, { to: "in_progress" })).status, 200);
    assert.equal((await moveReq(t1, r.id, { to: "resolved" })).status, 409, "note required");
    assert.equal((await moveReq(t1, r.id, { to: "resolved", note: "درایور پرینتر نصب شد", publicNote: "مشکل حل شد" })).status, 200);
    const track = await withHumanCheck(http().post("/api/requests/track")).set("Origin", ORIGIN).send({ code: r.code, last4: last4(r) });
    assert.equal(track.body.status, "resolved");
    assert.equal(track.body.publicNote, "مشکل حل شد");
    assert.equal((await moveReq(t1, r.id, { to: "in_progress" })).status, 409);
    const events = await prisma.requestEvent.findMany({ where: { requestId: r.id } });
    assert.equal(events.length, 6);
  });

  it("escalation goes to seniors only and frees the technician", async () => {
    const r = await createRequest(app);
    await claimReq(t1, r.id);
    assert.equal((await moveReq(t1, r.id, { to: "escalated" })).status, 409, "note required");
    assert.equal((await moveReq(t1, r.id, { to: "escalated", note: "نیاز به بررسی بیشتر" })).status, 200);
    assert.equal((await t2.get("/api/queue")).body.escalated.length, 0);
    assert.equal((await senior.get("/api/queue")).body.escalated.length, 1);
    assert.equal((await claimReq(t2, r.id)).status, 403);
    assert.equal((await claimReq(senior, r.id)).status, 200);
    const other = await createRequest(app);
    assert.equal((await claimReq(t1, other.id)).status, 200, "escalating freed the slot");
  });

  it("release: any time while assigned; from waiting only after 15 minutes", async () => {
    const r = await createRequest(app);
    await claimReq(t1, r.id);
    assert.equal((await t1.post(`/api/requests/${r.id}/release`).set("Origin", ORIGIN)).status, 200);
    await claimReq(t1, r.id);
    await moveReq(t1, r.id, { to: "in_progress" });
    assert.equal((await t1.post(`/api/requests/${r.id}/release`).set("Origin", ORIGIN)).status, 409, "not from in_progress");
    await moveReq(t1, r.id, { to: "waiting_customer" });
    const early = await t1.post(`/api/requests/${r.id}/release`).set("Origin", ORIGIN);
    assert.equal(early.status, 409);
    assert.match(early.body.message, /RELEASE_AFTER/);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { waitingSince: new Date(Date.now() - 16 * 60_000) } });
    assert.equal((await t2.post(`/api/requests/${r.id}/release`).set("Origin", ORIGIN)).status, 403, "only the assignee");
    assert.equal((await t1.post(`/api/requests/${r.id}/release`).set("Origin", ORIGIN)).status, 200);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).status, "new");
  });

  it("appointment needs a time, keeps its place, frees the slot, and shows on tracking", async () => {
    const inPerson = (onSite: boolean) => prisma.technicianProfile.update({ where: { userId: t1Id }, data: { onSite } });
    await inPerson(true);
    const r = await createRequest(app, { type: "onsite", category: "ارتقای رم", description: "x", visitChoice: "office" });
    await claimReq(t1, r.id);
    await moveReq(t1, r.id, { to: "in_progress" });
    assert.equal((await moveReq(t1, r.id, { to: "appointment_scheduled", appointmentKind: "office" })).status, 409);
    // a date outside a sensible window is refused, not stored or crashed on (audit B-5)
    for (const bad of ["-000001-01-01T00:00:00Z", "+275760-09-13T00:00:00.000Z", new Date(Date.now() - 2 * 86_400_000).toISOString(), new Date(Date.now() + 800 * 86_400_000).toISOString()])
      assert.equal((await moveReq(t1, r.id, { to: "appointment_scheduled", appointmentKind: "office", appointmentAt: bad })).status, 409, bad);
    const at = new Date(Date.now() + 86_400_000).toISOString();
    assert.equal((await moveReq(t1, r.id, { to: "appointment_scheduled", appointmentKind: "office", appointmentAt: at, note: "آوردن دستگاه به دفتر" })).status, 200);
    await inPerson(false);
    const track = await withHumanCheck(http().post("/api/requests/track")).set("Origin", ORIGIN).send({ code: r.code, last4: last4(r) });
    assert.equal(track.body.appointment.kind, "office");
    const other = await createRequest(app);
    assert.equal((await claimReq(t1, other.id)).status, 200);
  });

  it("customer contact only for the assignee and admins; the number only when asked; every view is audited", async () => {
    const r = await createRequest(app);
    const phone = (agent: Agent) => agent.post(`/api/requests/${r.id}/phone`).set("Origin", ORIGIN);
    const views = () => prisma.auditLog.count({ where: { action: "request.viewed", target: r.id } });
    assert.equal((await phone(t1)).status, 403, "not claimed yet");
    assert.equal((await t1.get(`/api/requests/${r.id}`)).status, 403, "not claimed yet");
    await claimReq(t1, r.id);
    const mine = await t1.get(`/api/requests/${r.id}`);
    assert.equal(mine.status, 200);
    assert.ok(!JSON.stringify(mine.body).includes(r.customerPhone!), "the page answer has no number");
    assert.equal(mine.body.hasPhone, true);
    for (const internal of ["customerId", "assigneeId", "clientKey", "searchText"]) assert.ok(!(internal in mine.body), `${internal} is internal (audit SA-15)`);
    assert.equal((await t2.get(`/api/requests/${r.id}`)).status, 403);
    assert.equal((await phone(t2)).status, 403);
    assert.equal((await admin.get(`/api/requests/${r.id}`)).status, 200);
    assert.equal(await views(), 2);
    for (const [agent, n] of [[t1, 3], [admin, 4]] as const) {
      const shown = await phone(agent);
      assert.equal(shown.status, 200);
      assert.deepEqual(shown.body, { customerPhone: r.customerPhone });
      assert.equal(await views(), n, "one record per press");
    }
    const [last] = await prisma.auditLog.findMany({ where: { action: "request.viewed", actorId: t1Id, target: r.id }, orderBy: { createdAt: "desc" }, take: 1 });
    assert.ok(last.ip, "with the address, like the page view");
    assert.equal(await prisma.auditLog.count({ where: { action: "request.viewed", target: r.id, details: { equals: { phone: true } } } }), 2, "a shown number is told apart from an opened page");
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "resolved", address: "تهران، کوچهٔ آزمایشی" } });
    const closed = (await t1.get(`/api/requests/${r.id}`)).body; // the job is over: no contact details any more
    assert.deepEqual([closed.hasPhone, closed.address, closed.customerDevices], [false, null, undefined]);
    const before = await views();
    assert.equal((await phone(t1)).status, 404);
    assert.equal(await views(), before, "nothing shown, nothing recorded");
    assert.equal((await phone(admin)).body.customerPhone, r.customerPhone);
  });

  it("admin: assign (respecting one-active and seniors), unassign, cancel with reason, unclaimed alert", async () => {
    const techs = (await admin.get("/api/admin/technicians")).body as { id: string; isSenior: boolean }[];
    const plain = techs.find((t) => t.id === t1Id)!;
    const a = await createRequest(app);
    const b = await createRequest(app);
    assert.equal((await admin.post(`/api/admin/requests/${a.id}/assign`).set("Origin", ORIGIN).send({ technicianId: plain.id })).status, 200);
    assert.equal((await admin.post(`/api/admin/requests/${b.id}/assign`).set("Origin", ORIGIN).send({ technicianId: plain.id })).status, 409, "busy");
    assert.equal((await admin.post(`/api/admin/requests/${a.id}/unassign`).set("Origin", ORIGIN)).status, 200);
    await prisma.serviceRequest.update({ where: { id: b.id }, data: { status: "escalated" } });
    assert.equal((await admin.post(`/api/admin/requests/${b.id}/assign`).set("Origin", ORIGIN).send({ technicianId: plain.id })).status, 409, "seniors only");
    assert.equal((await admin.post(`/api/admin/requests/${b.id}/cancel`).set("Origin", ORIGIN).send({})).status, 409, "reason required");
    assert.equal((await admin.post(`/api/admin/requests/${b.id}/cancel`).set("Origin", ORIGIN).send({ note: "مشتری تماس گرفت و لغو کرد" })).status, 200);
    await prisma.serviceRequest.update({ where: { id: a.id }, data: { createdAt: new Date(Date.now() - 20 * 60_000) } });
    const list = (await admin.get("/api/admin/requests?status=new")).body as { id: string; unclaimedAlert: boolean }[];
    assert.equal(list.find((x) => x.id === a.id)!.unclaimedAlert, true);
  });

  it("admin: lookup by customer username (normalized); unknown username → empty list", async () => {
    const c1 = await customerAgent(app), c2 = await customerAgent(app);
    const mine = await createRequest(app, {}, c1);
    await createRequest(app, {}, c2);
    await prisma.user.update({ where: { id: c1.userId }, data: { username: "کاربر_1", displayUsername: "کاربر_1" } }); // stored normalized
    await prisma.user.update({ where: { id: c2.userId }, data: { username: "other_user" } });
    const ids = async (q: string) => ((await admin.get(`/api/admin/requests?customerUsername=${encodeURIComponent(q)}`)).body as { id: string }[]).map((r) => r.id);
    assert.deepEqual(await ids("کاربر_1"), [mine.id]);
    assert.deepEqual(await ids("  كاربر_۱ "), [mine.id], "Arabic letters, Persian digits and spaces normalize");
    assert.equal((await ids("Other_User")).length, 1, "case-insensitive");
    const none = await admin.get("/api/admin/requests?customerUsername=nobody_here");
    assert.equal(none.status, 200);
    assert.deepEqual(none.body, []);
    assert.equal((await admin.get("/api/admin/requests")).body.length, 2, "no filter = all");
  });

  it("personal data is erased 12 months after closing; then tracking no longer finds it", async () => {
    const r = await createRequest(app);
    const fresh = await createRequest(app);
    for (const id of [r.id, fresh.id]) {
      await prisma.serviceRequest.update({ where: { id }, data: { status: "resolved", closedAt: new Date(Date.now() - (id === r.id ? 366 : 10) * 86_400_000) } });
    }
    assert.equal(await eraseOldRequests(), 1);
    const old = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
    assert.equal(old.customerPhone, null);
    assert.equal(old.customerName, null);
    assert.equal(old.description, "");
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: fresh.id } })).customerPhone, fresh.customerPhone);
    assert.equal((await withHumanCheck(http().post("/api/requests/track")).set("Origin", ORIGIN).send({ code: r.code, last4: last4(r) })).status, 404);
  });

  it("seed:demo refuses production; creates labelled samples; --remove deletes them", async () => {
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    await assert.rejects(seedDemo(), /production/);
    process.env.NODE_ENV = env;
    const out = await seedDemo();
    const samples = await prisma.serviceRequest.findMany({ where: { isSample: true } });
    assert.equal(samples.length, out.requests);
    assert.ok(samples.every((s) => s.description.startsWith("نمونهٔ آزمایشی") && s.customerName!.includes("نمونهٔ آزمایشی")));
    const techs = await prisma.user.findMany({ where: { email: { endsWith: "@sample.poshtiban.test" } } });
    assert.equal(techs.length, 3);
    assert.ok(techs.every((t) => t.name.startsWith("نمونهٔ آزمایشی")));
    const removed = await removeSamples();
    assert.equal(removed.requests, out.requests);
    assert.equal(await prisma.user.count({ where: { email: { endsWith: "@sample.poshtiban.test" } } }), 0);
  });
});
