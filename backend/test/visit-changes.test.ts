import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, createRequest, customerAgent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { type Customer, jobCast, post, priceId, type Tech } from "./job-helpers.js";
import { giveLot, staff } from "./money-helpers.js";
import { balanceOf } from "../src/credits/ledger.js";
import { holdVisitFee } from "../src/jobs/jobs.js";
import { moveApplication } from "../src/applications/transitions.js";
import { cannotGo } from "../src/requests/visit-changes.js";
import { closedDays } from "../src/reservations/closing.js";
import { lockOfficeDays } from "../src/reservations/closing.js";
import { openDays, persianKey, smsDate, smsTime, tehranAt } from "../src/reservations/office-days.js";

const FEE = 50, ADDRESS = "تهران، خیابان آزمایشی ۱۲", BOARD = "تعمیر مادربرد و مدار تغذیه";
type Row = { id: string; code: string };

describe("changes after the choice", () => {
  let app: INestApplication, t1: Tech, t2: Tech, md: { agent: Agent; id: string }, lead: { agent: Agent; id: string }, days: string[], day: { day: string; slot: number };
  before(async () => {
    app = await makeApp(); await resetAll(); await resetRequests();
    ({ t1, t2, md } = await jobCast(app, "vc"));
    lead = await staff(app, "vc-lead@example.test", ["city_lead"]);
    days = openDays(await closedDays(), new Date()).filter((d) => d.slots.length === 2).slice(2).map((d) => d.day);
    day = { day: days[0], slot: 1 };
  });
  beforeEach(async () => { await resetRequests(); await prisma.staffMessage.deleteMany(); });
  after(async () => { await app.close(); });

  const said = (r: { status: number; body: { message?: string } }) => [r.status, r.body.message];
  const ok = (r: { status: number; body: unknown }) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r; };
  const row = (id: string) => prisma.serviceRequest.findUniqueOrThrow({ where: { id } });
  const money = async (c: Customer) => { const b = await balanceOf(c.userId); return [b.available, b.heldForJobs]; };
  const at = (i: number, hour = 11) => tehranAt(days[i], hour).toISOString();
  const tech = (r: Row, what: string, body = {}, t = t1) => post(t.agent, `/api/requests/${r.id}/${what}`, body);
  const city = (r: Row, what: string, body = {}, a = lead.agent) => post(a, `/api/admin/onsite/${r.id}/${what}`, body);
  const mine = (c: Customer, r: Row, what: string, body = {}) => post(c.agent, `/api/customer/requests/${r.code}/${what}`, body);
  const time = (r: Row, when: string, t = t1) => tech(r, "move", { to: "appointment_scheduled", appointmentAt: when }, t);
  const told = (kind: string, r: Row) => prisma.staffMessage.findMany({ where: { kind, target: r.id }, select: { userId: true } }).then((x) => x.map((m) => m.userId));
  const sms = (c: Customer) => prisma.devOutbox.findMany({ where: { recipient: c.phone, subject: "Home visit set" }, orderBy: { createdAt: "asc" } }).then((x) => x.map((m) => m.body));
  /** An in-person request t1 has accepted: at home (cost held) or in the office. */
  const taken = async (visitChoice: "visit" | "office", credits = 80) => {
    const c = await customerAgent(app); await giveLot(c.userId, "purchase", visitChoice === "visit" ? credits - FEE : credits, 7000); // createRequest gives a home visit its cost
    const r = await createRequest(app, { type: "onsite", category: "ارتقای رم", description: "x", visitChoice, ...(visitChoice === "visit" ? { address: ADDRESS, location: { lat: 35.72, lng: 51.4 } } : {}) }, c);
    ok(await post(t1.agent, `/api/queue/${r.id}/claim`));
    return { r, c };
  };
  const HOME = () => ({ ...day, agreed: true, address: ADDRESS, neighbourhood: "ونک", cost: FEE });

  it("the city lead changes nothing on a request they made themselves", async () => {
    const { r } = await taken("visit");
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { customerId: lead.id } });
    for (const [what, body] of [["to-office", { at: at(1) }], ["address", { address: ADDRESS, neighbourhood: "ونک" }], ["offer-home", {}], ["assign", { technicianId: t2.userId }], ["swap", { technicianId: t2.userId }], ["unassign", {}], ["schedule", { at: at(1) }]] as const) assert.equal((await city(r, what, body)).status, 403, what);
  });

  describe("home to office", () => {
    it("by the technician or the city lead, before and after a time: the held cost goes back", async () => {
      for (const [who, timed] of [[tech, false], [tech, true], [city, false], [city, true]] as const) {
        const { r, c } = await taken("visit");
        assert.deepEqual(await money(c), [30, FEE]);
        if (timed) ok(await time(r, at(0)));
        ok(await who(r, "to-office", { at: at(1) }));
        const x = await row(r.id);
        assert.deepEqual([x.status, x.visitChoice, x.appointmentKind, x.appointmentAt?.toISOString()], ["appointment_scheduled", "office", "office", at(1)]);
        assert.deepEqual(await money(c), [80, 0]);
        ok(await tech(r, "move", { to: "cancelled", note: "تست" }));
      }
    });
    it("the city lead changes only the place, at the same hour: the technician hears it, and the home address is gone", async () => {
      const { r } = await taken("visit");
      ok(await time(r, at(0)));
      await prisma.staffMessage.deleteMany();
      ok(await city(r, "to-office", { at: at(0) }));
      assert.deepEqual(await told("visit_changed", r), [t1.userId]);
      const x = await row(r.id);
      assert.deepEqual([x.address, x.neighbourhood, x.locationLat], [null, null, null]);
    });
    it("once the time has come, first say whether somebody was there", async () => {
      const { r, c } = await taken("visit");
      ok(await time(r, at(0)));
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { appointmentAt: new Date(Date.now() - 60_000) } });
      assert.deepEqual(said(await tech(r, "to-office", { at: at(1) })), [409, "VISIT_FEE_OPEN"]);
      assert.deepEqual(await money(c), [30, FEE]);
    });
    it("together with another person setting the time: no lock-up", async () => {
      for (let i = 0; i < 6; i++) {
        const { r } = await taken("visit");
        ok(await time(r, at(0)));
        const res = await Promise.all([tech(r, "to-office", { at: at(1) }), city(r, "schedule", { at: at(2) }), tech(r, "to-office", { at: at(3) })]);
        assert.ok(res.every((x) => x.status === 200 || x.status === 409), JSON.stringify(res.map((x) => [x.status, x.body])));
        ok(await tech(r, "move", { to: "cancelled", note: "تست" }));
      }
      // the technician is just being stopped: that holds the office days first and wants the prices next
      const { r } = await taken("visit");
      let mine!: Promise<{ status: number; body: { message?: string } }>;
      await prisma.$transaction(async (tx) => {
        await lockOfficeDays(tx);
        mine = tech(r, "to-office", { at: at(1) }).then((x) => x);
        await new Promise((done) => setTimeout(done, 600));
        await tx.$queryRaw`SELECT id FROM quote WHERE "requestId" = ${r.id} FOR UPDATE`;
      });
      ok(await mine);
    });
    it("a visit cost that is already paid stays paid", async () => {
      const { r, c } = await taken("visit");
      ok(await time(r, at(0)));
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { appointmentAt: new Date(Date.now() - 60_000) } });
      ok(await tech(r, "visit/happened"));
      ok(await tech(r, "to-office", { at: at(1) }));
      assert.deepEqual(await money(c), [30, 0]);
      assert.equal(await prisma.quote.count({ where: { requestId: r.id, kind: "visit_fee", status: "charged" } }), 1);
    });
    it("refused: closed office, another visit too near, already in the office, no time; nothing changes", async () => {
      const { r, c } = await taken("visit");
      await prisma.setting.upsert({ where: { key: "office.closed_days" }, create: { key: "office.closed_days", value: [persianKey(days[2])], updatedBy: "test" }, update: { value: [persianKey(days[2])] } });
      try { assert.deepEqual(said(await tech(r, "to-office", { at: at(2) })), [409, "DAY_CLOSED"]); } finally { await prisma.setting.deleteMany({ where: { key: "office.closed_days" } }); }
      await prisma.serviceRequest.create({ data: { code: "VC-NEAR", type: "onsite", category: "x", description: "x", visitChoice: "office", status: "appointment_scheduled", appointmentKind: "office", appointmentAt: new Date(at(1, 12)), assigneeId: t1.userId } });
      assert.deepEqual(said(await tech(r, "to-office", { at: at(1) })), [409, "VISIT_CLASH"]);
      assert.deepEqual(said(await tech(r, "to-office")), [409, "APPOINTMENT_DETAILS_REQUIRED"]);
      assert.deepEqual([(await row(r.id)).visitChoice, ...await money(c)], ["visit", 30, FEE]);
      ok(await tech(r, "to-office", { at: at(3) }));
      assert.deepEqual(said(await tech(r, "to-office", { at: at(4) })), [409, "ALREADY_OFFICE"]);
    });
  });

  describe("the address", () => {
    it("corrected by the technician or the city lead: the old map point goes, the log has no address, the technician hears it", async () => {
      const { r } = await taken("visit");
      ok(await tech(r, "address", { address: "خیابان درست ۵", neighbourhood: "ونک" }));
      let x = await row(r.id);
      assert.deepEqual([x.address, x.neighbourhood, x.locationLat, x.locationLng, x.status], ["خیابان درست ۵", "ونک", null, null, "assigned"]);
      assert.deepEqual(await told("visit_changed", r), []); // their own change
      ok(await city(r, "address", { address: "خیابان درست ۶", neighbourhood: "ونک" }));
      x = await row(r.id);
      assert.equal(x.address, "خیابان درست ۶");
      assert.deepEqual(await told("visit_changed", r), [t1.userId]);
      const log = await prisma.auditLog.findMany({ where: { action: "request.address_corrected", target: r.id }, orderBy: { createdAt: "asc" } });
      assert.deepEqual(log.map((l) => l.actorId), [t1.userId, lead.id]);
      assert.ok(!JSON.stringify([log, await prisma.requestEvent.findMany({ where: { requestId: r.id } })]).includes("خیابان"));
    });
    it("refused: empty, an office visit, a closed request", async () => {
      const { r } = await taken("visit");
      assert.deepEqual(said(await tech(r, "address", { address: "x", neighbourhood: "ونک" })), [400, "FIELD_LENGTH:address"]);
      assert.deepEqual(said(await tech(r, "address", { address: ADDRESS })), [400, "FIELD_REQUIRED:neighbourhood"]);
      ok(await tech(r, "move", { to: "cancelled", note: "تست" }));
      assert.deepEqual(said(await city(r, "address", { address: ADDRESS, neighbourhood: "ونک" })), [409, "NOT_HOME_VISIT"]);
      const { r: office } = await taken("office");
      assert.deepEqual(said(await tech(office, "address", { address: ADDRESS, neighbourhood: "ونک" })), [409, "NOT_HOME_VISIT"]);
    });
  });

  describe("the technician can't go", () => {
    it("before a time: back to the queue at once, also from work in progress; the agreed visit stays held", async () => {
      for (const steps of [[], ["in_progress"], ["in_progress", "waiting_customer"]]) {
        const { r, c } = await taken("visit");
        for (const to of steps) ok(await tech(r, "move", { to }));
        ok(await tech(r, "release"));
        const x = await row(r.id);
        assert.deepEqual([x.status, x.type, x.assigneeId, ...await money(c)], ["new", "onsite", null, 30, FEE]);
      }
    });
    it("a home visit that lost its office time has no time yet either: the technician or the city lead's side can take them off it", async () => {
      for (const off of [(r: Row) => tech(r, "release"), (r: Row) => city(r, "unassign")]) {
        const { r, c } = await taken("office");
        ok(await time(r, at(0))); ok(await tech(r, "offer-home")); ok(await mine(c, r, "home", HOME()));
        ok(await off(r));
        const x = await row(r.id);
        assert.deepEqual([x.status, x.assigneeId, x.appointmentKind, x.visitChoice, ...await money(c)], ["new", null, null, "visit", 30, FEE]);
      }
      const { r } = await taken("visit");
      ok(await time(r, at(1)));
      assert.deepEqual(said(await tech(r, "release")), [409, "NOT_RELEASABLE"]); // it has a time: the city lead
    });
    it("the only city lead can't go to their own visit: the managing director hears it", async () => {
      const { r } = await taken("visit");
      ok(await time(r, at(1)));
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { assigneeId: lead.id } });
      await cannotGo(r.id, lead.id);
      assert.deepEqual(await told("visit_stuck", r), [md.id]);
    });
    it("not once they have been there; an online request keeps its old rule", async () => {
      const { r } = await taken("visit");
      ok(await tech(r, "move", { to: "in_progress" }));
      await prisma.quote.updateMany({ where: { requestId: r.id, kind: "visit_fee" }, data: { status: "charged", chargedAt: new Date() } });
      assert.deepEqual(said(await tech(r, "release")), [409, "VISIT_PAID"]);
      ok(await tech(r, "move", { to: "cancelled", note: "تست" }));
      const online = await createRequest(app, {}, await customerAgent(app));
      ok(await post(t1.agent, `/api/queue/${online.id}/claim`)); ok(await tech(online, "move", { to: "in_progress" }));
      assert.deepEqual(said(await tech(online, "release")), [409, "NOT_RELEASABLE"]);
    });
    it("after a time: the city lead hears it until the technician or the time is another one", async () => {
      const { r } = await taken("visit");
      assert.deepEqual(said(await tech(r, "cannot-go")), [409, "NO_VISIT_TIME"]);
      ok(await time(r, at(0)));
      ok(await tech(r, "cannot-go"));
      await prisma.staffMessage.updateMany({ where: { target: r.id, kind: "visit_stuck" }, data: { readAt: new Date() } });
      ok(await tech(r, "cannot-go")); // pressed again: no second message
      assert.equal(await prisma.staffMessage.count({ where: { target: r.id, kind: "visit_stuck", readAt: null } }), 0);
      assert.deepEqual(await told("visit_stuck", r), [lead.id]);
      const bell = (await lead.agent.get("/api/messages")).body as { items: { kind: string; link: string }[] };
      assert.ok(bell.items.some((m) => m.kind === "visit_stuck" && m.link === "/dashboard/office/onsite"));
      ok(await city(r, "swap", { technicianId: t2.userId }));
      assert.deepEqual(await told("visit_stuck", r), []);
      ok(await tech(r, "cannot-go", {}, t2));
      ok(await time(r, at(1), t2));
      assert.deepEqual(await told("visit_stuck", r), []);
    });
  });

  describe("the SMS with name and time", () => {
    it("when a home visit's time is set, changed, or its technician swapped; none for the office or an unchanged address", async () => {
      await prisma.user.update({ where: { id: t1.userId }, data: { name: "علی رضایی" } });
      await prisma.user.update({ where: { id: t2.userId }, data: { name: "مینا" } });
      const { r, c } = await taken("visit"), text = (name: string, when: string) => `${name} ${smsDate(new Date(when))} ${smsTime(new Date(when))}`;
      ok(await time(r, at(0)));
      ok(await city(r, "schedule", { at: at(1) }));
      ok(await city(r, "schedule", { at: at(1), note: "زنگ بزن" })); // the same time, only a note
      ok(await city(r, "swap", { technicianId: t2.userId }));
      ok(await tech(r, "address", { address: ADDRESS, neighbourhood: "ونک" }, t2));
      assert.deepEqual(await sms(c), [text("علی\u200cرضایی", at(0)), text("علی\u200cرضایی", at(1)), text("مینا", at(1))]); // no space inside a value: a provider may refuse it
      ok(await tech(r, "to-office", { at: at(2) }, t2));
      assert.equal((await sms(c)).length, 3);
      const office = await taken("office");
      ok(await time(office.r, at(3)));
      assert.deepEqual(await sms(office.c), []);
    });
    it("one that fails doesn't undo the time", async () => {
      const { r } = await taken("visit");
      await prisma.$executeRawUnsafe(`CREATE FUNCTION test_no_sms() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.subject = 'Home visit set' THEN RAISE EXCEPTION 'no'; END IF; RETURN NEW; END $$`);
      await prisma.$executeRawUnsafe(`CREATE TRIGGER test_no_sms BEFORE INSERT ON dev_outbox FOR EACH ROW EXECUTE FUNCTION test_no_sms()`);
      try { ok(await time(r, at(0))); } finally { await prisma.$executeRawUnsafe("DROP FUNCTION test_no_sms CASCADE"); }
      assert.equal((await row(r.id)).status, "appointment_scheduled");
    });
  });

  describe("office to home", () => {
    const offered = async (c: Customer, r: Row) => ((await c.agent.get(`/api/customer/requests/${r.code}`)).body as { homeOffer: { fee: number } | null }).homeOffer;
    it("nothing changes until the customer agrees; then the cost is held and the visit waits for a new time", async () => {
      for (const [who, timed] of [[tech, false], [city, true]] as const) {
        const { r, c } = await taken("office");
        if (timed) ok(await time(r, at(0)));
        assert.equal(await offered(c, r), null);
        assert.deepEqual(said(await mine(c, r, "home", HOME())), [409, "STATUS_CHANGED"]);
        ok(await who(r, "offer-home"));
        assert.deepEqual(await offered(c, r), { fee: FEE });
        assert.deepEqual([(await row(r.id)).visitChoice, ...await money(c)], ["office", 80, 0]);
        await prisma.staffMessage.deleteMany();
        ok(await mine(c, r, "home", { ...HOME(), note: "زنگ دوم", location: { lat: 35.72, lng: 51.4 } }));
        const x = await row(r.id);
        assert.deepEqual([x.visitChoice, x.address, x.neighbourhood, x.locationLat, x.choiceNote, x.appointmentAt, x.homeOfferedAt, x.assigneeId, x.preferredDay?.toISOString().slice(0, 10)],
          ["visit", ADDRESS, "ونک", 35.72, "زنگ دوم", null, null, t1.userId, day.day]);
        assert.deepEqual([x.status, x.appointmentKind], timed ? ["appointment_scheduled", "onsite"] : ["assigned", null]);
        assert.deepEqual(await money(c), [30, FEE]);
        assert.deepEqual(await told("visit_changed", r), [t1.userId]);
        assert.equal(await offered(c, r), null);
        assert.deepEqual(said(await mine(c, r, "home", HOME())), [409, "STATUS_CHANGED"]);
        ok(await time(r, at(1)));
        assert.equal((await row(r.id)).appointmentKind, "onsite");
        ok(await tech(r, "move", { to: "cancelled", note: "تست" }));
        assert.deepEqual(await money(c), [80, 0]);
      }
    });
    it("a service only for the office can't slip in while the customer accepts the home visit", async () => {
      const { r } = await taken("office");
      let quoted!: Promise<{ status: number; body: { message?: string } }>;
      const board = await priceId(BOARD);
      await prisma.$transaction(async (tx) => {
        await tx.serviceRequest.update({ where: { id: r.id }, data: { visitChoice: "visit" } });
        quoted = tech(r, "quote", { priceItemId: board, credits: 40, reason: "تست" }).then((x) => x);
        await new Promise((done) => setTimeout(done, 600));
      });
      assert.deepEqual(said(await quoted), [409, "REQUEST_CHANGED"]);
    });
    it("an offer ends with its technician and with the in-person request", async () => {
      const { r, c } = await taken("office");
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { handedOverAt: new Date() } });
      ok(await tech(r, "offer-home")); ok(await tech(r, "release")); ok(await post(t1.agent, `/api/queue/${r.id}/claim`));
      assert.equal(await offered(c, r), null);
      ok(await tech(r, "offer-home"));
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { type: "remote" } }); // however it got there
      assert.equal(await offered(c, r), null);
      assert.deepEqual(said(await mine(c, r, "home", HOME())), [409, "STATUS_CHANGED"]);
      assert.deepEqual(await money(c), [80, 0]);
    });
    it("the customer's history has their answers, not the staff's own lines", async () => {
      const { r, c } = await taken("office");
      ok(await tech(r, "offer-home")); ok(await mine(c, r, "stay-office")); ok(await tech(r, "offer-home")); ok(await mine(c, r, "home", HOME()));
      ok(await tech(r, "address", { address: ADDRESS, neighbourhood: "ونک" }));
      const d = (await c.agent.get(`/api/customer/requests/${r.code}`)).body as { events: { toStatus: string; note: string | null; byCustomer: boolean }[] };
      assert.deepEqual(d.events.map((e) => e.toStatus), ["new", "assigned", "assigned", "assigned"]);
      assert.deepEqual(d.events.slice(2).map((e) => [e.byCustomer, e.note]), [[true, "در دفتر می‌مانم"], [true, "آمدن کارشناس را قبول کردم"]]);
    });
    it("the customer gets one SMS about an offer, and the technician hears that they stay with the office", async () => {
      const { r, c } = await taken("office");
      const offers = () => prisma.devOutbox.findMany({ where: { recipient: c.phone, subject: "Home visit offered" } }).then((x) => x.map((m) => m.body));
      ok(await tech(r, "offer-home")); ok(await city(r, "offer-home")); // pressed again by somebody else: the same offer
      assert.deepEqual(await offers(), [r.code]);
      ok(await mine(c, r, "stay-office"));
      assert.deepEqual(await told("offer_declined", r), [t1.userId]);
    });
    it("the customer stays with the office; a new office time also ends the offer", async () => {
      const { r, c } = await taken("office");
      assert.deepEqual(said(await mine(c, r, "stay-office")), [409, "STATUS_CHANGED"]);
      ok(await tech(r, "offer-home")); ok(await mine(c, r, "stay-office"));
      assert.equal(await offered(c, r), null);
      ok(await tech(r, "offer-home")); ok(await time(r, at(0)));
      assert.equal(await offered(c, r), null);
      assert.deepEqual(said(await mine(c, r, "home", HOME())), [409, "STATUS_CHANGED"]);
    });
    it("refused: not agreed, wrong cost, too few credits, an office-only service, a home visit, no customer", async () => {
      const { r, c } = await taken("office", 10);
      ok(await tech(r, "offer-home"));
      assert.deepEqual(said(await mine(c, r, "home", { ...HOME(), agreed: false })), [400, "CONSENT_REQUIRED"]);
      assert.deepEqual(said(await mine(c, r, "home", { ...HOME(), cost: 1 })), [409, `COST_CHANGED:${FEE}`]);
      assert.deepEqual(said(await mine(c, r, "home", HOME())), [409, "NOT_ENOUGH_CREDITS"]);
      assert.deepEqual([(await row(r.id)).visitChoice, ...await money(c)], ["office", 10, 0]);
      assert.equal((await mine(await customerAgent(app), r, "home", HOME())).status, 404);
      const p = await priceId(BOARD);
      await prisma.quote.create({ data: { requestId: r.id, kind: "job", customerId: c.userId, priceItemId: p, byCustomer: true, listCredits: 0, credits: 0, status: "asked" } });
      assert.deepEqual(said(await mine(c, r, "home", HOME())), [409, "OFFICE_ONLY"]);
      ok(await mine(c, r, "stay-office"));
      assert.deepEqual(said(await tech(r, "offer-home")), [409, "OFFICE_ONLY"]);
      ok(await tech(r, "move", { to: "cancelled", note: "تست" }));
      const home = await taken("visit");
      assert.deepEqual(said(await tech(home.r, "offer-home")), [409, "ALREADY_HOME"]);
    });
    it("home, office, home again: exactly one visit cost or none", async () => {
      const { r, c } = await taken("visit");
      ok(await tech(r, "to-office", { at: at(0) })); assert.deepEqual(await money(c), [80, 0]);
      ok(await tech(r, "offer-home")); ok(await mine(c, r, "home", HOME())); assert.deepEqual(await money(c), [30, FEE]);
      ok(await city(r, "to-office", { at: at(1) })); assert.deepEqual(await money(c), [80, 0]);
      ok(await city(r, "offer-home")); ok(await mine(c, r, "home", HOME())); assert.deepEqual(await money(c), [30, FEE]);
    });
    it("the customer agrees in the same moment as staff set an office time: one of them wins as a whole", async () => {
      for (let i = 0; i < 6; i++) {
        const { r, c } = await taken("office");
        ok(await tech(r, "offer-home"));
        const res = await Promise.all([mine(c, r, "home", HOME()), i % 2 ? time(r, at(i)) : mine(c, r, "stay-office")]);
        assert.ok(res.every((x) => x.status === 200 || x.status === 409), JSON.stringify(res.map((x) => x.body)));
        const x = await row(r.id), [, held] = await money(c);
        assert.equal(held, x.visitChoice === "visit" ? FEE : 0);
        if (x.appointmentAt) assert.equal(x.appointmentKind, x.visitChoice === "visit" ? "onsite" : "office");
        ok(await tech(r, "move", { to: "cancelled", note: "تست" }));
      }
    });
    it("staff save an office time they opened before the customer agreed to a home visit: refused", async () => {
      const { r, c } = await taken("office");
      ok(await tech(r, "offer-home"));
      let late!: Promise<{ status: number; body: { message?: string } }>;
      await prisma.$transaction(async (tx) => {
        await tx.serviceRequest.update({ where: { id: r.id }, data: { visitChoice: "visit", homeOfferedAt: null } });
        await holdVisitFee(tx, r.id, c.userId);
        late = time(r, at(0)).then((x) => x);
        await new Promise((done) => setTimeout(done, 700));
      });
      assert.deepEqual(said(await late), [409, "STATUS_CHANGED"]);
    });
  });

  it("only the assigned technician and the city lead; not another technician, a customer or an online request", async () => {
    const { r, c } = await taken("visit");
    const online = await createRequest(app, {}, await customerAgent(app));
    for (const [what, body] of [["to-office", { at: at(0) }], ["address", { address: ADDRESS, neighbourhood: "ونک" }], ["offer-home", {}], ["cannot-go", {}]] as const) {
      assert.deepEqual(said(await tech(r, what, body, t2)), [403, "NOT_YOUR_REQUEST"], what);
      assert.equal((await post(c.agent, `/api/requests/${r.id}/${what}`, body)).status, 403, what);
      if (what === "cannot-go") continue;
      assert.equal((await city(r, what, body, t1.agent)).status, 403, what);
      assert.equal((await city(online, what, body)).status, 404, what);
    }
    await prisma.technicianProfile.update({ where: { userId: t1.userId }, data: { onSite: false } });
    try { assert.deepEqual(said(await tech(r, "to-office", { at: at(0) })), [403, "ONSITE_NOT_ALLOWED"]); }
    finally { await prisma.technicianProfile.update({ where: { userId: t1.userId }, data: { onSite: true } }); }
  });

  it("the technician leaves or the account is deleted while a home visit waits for its time: nothing is stuck", async () => {
    const { r, c } = await taken("office");
    ok(await time(r, at(0))); ok(await tech(r, "offer-home")); ok(await mine(c, r, "home", HOME()));
    const application = await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: t1.userId } }), sessions = await prisma.session.findMany({ where: { userId: t1.userId } });
    await moveApplication(application.id, "suspended", { kind: "admin", id: md.id }, { reason: "تست" });
    await prisma.technicianApplication.update({ where: { id: application.id }, data: { status: "approved" } }); await prisma.session.createMany({ data: sessions });
    assert.deepEqual([(await row(r.id)).status, (await row(r.id)).visitChoice, ...await money(c)], ["new", "visit", 30, FEE]);
    assert.equal((await c.agent.delete("/api/customer/me").set("Origin", "http://127.0.0.1:5173").send({ forfeit: true })).status, 409); // money is held: cancel first
    ok(await mine(c, r, "cancel"));
    assert.deepEqual(await money(c), [80, 0]);
    assert.equal((await c.agent.delete("/api/customer/me").set("Origin", "http://127.0.0.1:5173").send({ forfeit: true })).status, 204);
  });
});
