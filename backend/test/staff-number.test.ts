import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, createRequest, customerAgent, makeApp, nextMobile, ORIGIN, prisma, resetAll, withHumanCheck } from "./helpers.js";
import { post } from "./job-helpers.js";
import { staff } from "./money-helpers.js";
import { holders } from "../src/staff-messages/notify.js";
import { workingAdmins } from "../src/technicians/tech-work.js";

describe("staff work only with a confirmed mobile number", () => {
  let app: INestApplication, md: { agent: Agent; id: string }, support: { agent: Agent; id: string }, worker: { agent: Agent; id: string };
  const number = (id: string, phoneNumber: string | null, phoneNumberVerified: boolean | null) => prisma.user.update({ where: { id }, data: { phoneNumber, phoneNumberVerified } });
  before(async () => {
    app = await makeApp(); await resetAll();
    md = await staff(app, "sn-md@example.test", ["md"]); support = await staff(app, "sn-support@example.test", ["support"]); worker = await staff(app, "sn-worker@example.test", ["technician_work"]);
    for (const p of [md, support, worker]) await number(p.id, null, null);
  });
  after(async () => { await app.close(); });

  it("without one every work page refuses, and says why", async () => {
    const res = await support.agent.get("/api/admin/requests").expect(403);
    assert.equal(res.body.message, "POLICY_DENIED:number-not-confirmed");
    await number(support.id, nextMobile(), false); // typed, but the code was never entered
    await support.agent.get("/api/admin/requests").expect(403);
    await worker.agent.get("/api/queue").expect(403);
    const r = await createRequest(app);
    await post(worker.agent, `/api/queue/${r.id}/claim`).expect(403);
    assert.equal((await post(worker.agent, "/api/presence/heartbeat", { available: true })).status, 403);
    assert.deepEqual((await support.agent.get("/api/me/permissions").expect(200)).body.actions, []);
  });
  it("such a person is given no work and no message; the managing director stands in", async () => {
    assert.deepEqual(await workingAdmins(), [md.id]);
    assert.deepEqual(await holders(prisma, "reservations.handle", undefined, "support"), [md.id]);
  });
  it("the managing director keeps working, so a broken SMS service can't lock the company out", async () => {
    await md.agent.get("/api/admin/requests").expect(200);
    assert.equal((await md.agent.get("/api/me").expect(200)).body.numberNeeded, false);
  });
  it("entering the code from the SMS opens the work at once", async () => {
    assert.equal((await support.agent.get("/api/me").expect(200)).body.numberNeeded, true);
    const phoneNumber = nextMobile(), send = (path: string, body: object) => withHumanCheck(support.agent.post(`/api/auth/phone-number/${path}`)).set("Origin", ORIGIN).send(body);
    const o = await send("send-otp", { phoneNumber }); assert.equal(o.status, 200, JSON.stringify(o.body));
    const { body: code } = await prisma.devOutbox.findFirstOrThrow({ where: { recipient: phoneNumber }, orderBy: { createdAt: "desc" } });
    const v = await send("verify", { phoneNumber, code: /\d{6}/.exec(code)![0], updatePhoneNumber: true }); assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.equal((await support.agent.get("/api/me").expect(200)).body.numberNeeded, false);
    await support.agent.get("/api/admin/requests").expect(200);
    assert.deepEqual(await holders(prisma, "reservations.handle", undefined, "support"), [support.id]);
  });
  it("the exception ends with the first managing director who confirms: a new admin, who starts with that role, has to confirm too", async () => {
    const second = await staff(app, "sn-md2@example.test", ["md"]);   // the helper confirms a number for this one
    assert.equal((await md.agent.get("/api/me").expect(200)).body.numberNeeded, true);
    await md.agent.get("/api/admin/requests").expect(403);
    await second.agent.get("/api/admin/requests").expect(200);
    assert.deepEqual(await holders(prisma, "requests.assign"), [second.id]);
    // the only confirmed one is gone: the others can work again
    await prisma.user.update({ where: { id: second.id }, data: { banned: true } });
    await md.agent.get("/api/admin/requests").expect(200);
  });
  it("customers and technicians are not asked for it here", async () => {
    assert.equal((await (await customerAgent(app)).agent.get("/api/me").expect(200)).body.numberNeeded, false);
  });
});
