import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { MOVES } from "../src/applications/transitions.js";
import { adminWithTotp, approvedTechnician, completeDraft, createRequest, customerAgent, fixture, lastOutbox, makeApp, ORIGIN, PASSWORD, prisma, request, resetAll, signUpTechnician,
  signIn, signInFull, submittedTechnician, verifyContact, type Agent, withHumanCheck } from "./helpers.js";

describe("technician onboarding", () => {
  let app: INestApplication;
  let admin: Agent;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(async () => { await resetAll(); admin = (await adminWithTotp(app)).agent; });

  it("sign-up needs both policies accepted; public Better Auth sign-up is refused", async () => {
    const http = request(app.getHttpServer());
    const noConsent = await withHumanCheck(http.post("/api/technicians/sign-up")).set("Origin", ORIGIN)
      .send({ name: "آزمایش", email: "t0@example.test", username: "t0_user", password: "correct-horse-battery-staple", acceptTerms: true });
    assert.equal(noConsent.status, 400);
    const direct = await http.post("/api/auth/sign-up/email").set("Origin", ORIGIN)
      .send({ name: "x", email: "t1@example.test", password: "correct-horse-battery-staple" });
    assert.equal(direct.status, 403);
    assert.equal(await prisma.user.count({ where: { role: "technician" } }), 0);
  });

  it("sign-up whose second step fails leaves no account behind and the email stays usable (audit C-07)", async () => {
    const email = "half@example.test";
    const body = { name: "کارشناس آزمایشی", email, username: "u_half", password: "correct-horse-battery-staple", acceptTerms: true, acceptPrivacy: true };
    const delegate = prisma.technicianApplication as any, real = delegate.create;
    delegate.create = () => { throw new Error("db down"); };
    try {
      assert.equal((await withHumanCheck(request(app.getHttpServer()).post("/api/technicians/sign-up")).set("Origin", ORIGIN).send(body)).status, 500);
    } finally { delegate.create = real; }
    assert.equal(await prisma.user.count({ where: { email } }), 0);
    assert.equal((await withHumanCheck(request(app.getHttpServer()).post("/api/technicians/sign-up")).set("Origin", ORIGIN).send(body)).status, 201);
  });

  it("sign-up never tells whether the email has an account; its owner is mailed once a day", async () => {
    const run = Date.now().toString(36); // the audit log keeps earlier runs, and a username stays used up for a day
    const http = () => request(app.getHttpServer());
    const signUp = (email: string, username: string, password = PASSWORD) => withHumanCheck(http().post("/api/technicians/sign-up")).set("Origin", ORIGIN)
      .send({ name: "کارشناس آزمایشی", email, username, password, acceptTerms: true, acceptPrivacy: true });
    const signInAs = (email: string, password: string) => signIn(app, email, password, false);
    const shape = (r: { status: number; body: { code?: string; message?: string } }) => [r.status, r.body.code, r.body.message];

    await signUpTechnician(app, "taken@example.test");
    const mine = "another-long-password-1";
    const fresh = await signUp("free@example.test", `u_free_${run}`, mine);
    const taken = await signUp("Taken@example.test", `u_taken2_${run}`, mine);
    assert.deepEqual([taken.status, taken.body], [fresh.status, fresh.body]);
    assert.equal(await prisma.user.count({ where: { username: `u_taken2_${run}` } }), 0);
    // the username typed with it looks used up in both cases
    assert.deepEqual(shape(await signUp("other1@example.test", `U_Taken2_${run}`)), shape(await signUp("other2@example.test", `u_free_${run}`)));
    // nor does trying to sign in with the password just chosen: an account works only after its emailed link
    assert.deepEqual(shape(await signInAs("free@example.test", mine)), shape(await signInAs("taken@example.test", mine)));

    const notices = () => prisma.devOutbox.count({ where: { recipient: "taken@example.test", body: { contains: "رمز عبور" } } });
    await lastOutbox("taken@example.test", "email", /رمز عبور/);
    await signUp("taken@example.test", `u_taken3_${run}`);
    assert.equal(await notices(), 1);
    assert.equal(await prisma.auditLog.count({ where: { action: "technician.sign_up_existing", target: (await prisma.user.findUniqueOrThrow({ where: { email: "taken@example.test" } })).id } }), 2);
  });

  it("the emailed link signs in; so does a password reset from the same mailbox", async () => {
    const send = (email: string, username: string) => withHumanCheck(request(app.getHttpServer()).post("/api/technicians/sign-up")).set("Origin", ORIGIN)
      .send({ name: "کارشناس آزمایشی", email, username, password: PASSWORD, acceptTerms: true, acceptPrivacy: true });
    await send("link@example.test", "u_link");
    const agent = request.agent(app.getHttpServer());
    const link = new URL((await lastOutbox("link@example.test", "email")).body.match(/https?:\/\/\S+/)![0]);
    assert.equal(link.origin, config.portalUrl); // the session cookie must land on the portal, not on the website
    await agent.get(link.pathname + link.search);
    assert.equal((await agent.get("/api/me")).body.email, "link@example.test");
    assert.equal((await signIn(app, "link@example.test")).status, 200);

    await send("lost-link@example.test", "u_lost_link");
    await lastOutbox("lost-link@example.test", "email");
    await withHumanCheck(request(app.getHttpServer()).post("/api/auth/request-password-reset")).set("Origin", ORIGIN).send({ email: "lost-link@example.test", redirectTo: "http://127.0.0.1:5173/reset" });
    const reset = (await lastOutbox("lost-link@example.test", "email", /reset-password/)).body.match(/reset-password\/([^?\s]+)/)![1];
    const done = await request(app.getHttpServer()).post("/api/auth/reset-password").set("Origin", ORIGIN).send({ token: reset, newPassword: "a-new-long-password-9" });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal((await signIn(app, "lost-link@example.test", "a-new-long-password-9")).status, 200);
  });

  it("sign-up → contact_unverified; both email and mobile must be verified to reach draft", async () => {
    const agent = await signUpTechnician(app, "t2@example.test");
    let me = await agent.get("/api/applications/me");
    assert.equal(me.body.status, "contact_unverified");
    assert.deepEqual(me.body.declarations.filter((d: { acceptedAt: string | null }) => d.acceptedAt).map((d: { key: string }) => d.key).sort(), ["privacy", "terms"]);
    // profile editing is not allowed yet
    assert.equal((await agent.put("/api/applications/me/profile").set("Origin", ORIGIN).send({ skills: ["printers"], tools: ["anydesk"], yearsExperience: 1 })).status, 403);
    await verifyContact(agent, "t2@example.test");
    me = await agent.get("/api/applications/me");
    assert.equal(me.body.status, "draft");
    assert.equal(me.body.contact.phoneNumberVerified, true);
    assert.equal(me.body.contact.emailVerified, true);
  });

  it("onboarding: verifying a mobile another account owns answers MOBILE_TAKEN (with the right code) and stays unverified", async () => {
    const c = await customerAgent(app);
    const agent = await signUpTechnician(app, "t2b@example.test");
    assert.equal((await withHumanCheck(agent.post("/api/auth/phone-number/send-otp")).set("Origin", ORIGIN).send({ phoneNumber: c.phone })).status, 200);
    const code = (await lastOutbox(c.phone, "sms")).body;
    const res = await agent.post("/api/auth/phone-number/verify").set("Origin", ORIGIN).send({ phoneNumber: c.phone, code, updatePhoneNumber: true });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, "MOBILE_TAKEN");
    assert.equal((await agent.get("/api/applications/me")).body.contact.phoneNumberVerified, false);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "t2b@example.test" } });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.mobile_conflict", actorId: user.id } });
    assert.deepEqual(audit.details, { phoneNumber: `${c.phone.slice(0, 4)}***${c.phone.slice(-4)}`, ownerId: c.userId }); // masked by the audit_log trigger
  });

  it("phone OTP: wrong code refused; phone password login and reset are disabled; signed-in verify needs updatePhoneNumber", async () => {
    const agent = await signUpTechnician(app, "t3@example.test");
    const http = request(app.getHttpServer());
    await withHumanCheck(agent.post("/api/auth/phone-number/send-otp")).set("Origin", ORIGIN).send({ phoneNumber: "09120000002" });
    const bad = await agent.post("/api/auth/phone-number/verify").set("Origin", ORIGIN).send({ phoneNumber: "09120000002", code: "000000", updatePhoneNumber: true });
    assert.notEqual(bad.status, 200);
    for (const path of ["/api/auth/sign-in/phone-number", "/api/auth/phone-number/request-password-reset"]) {
      assert.equal((await http.post(path).set("Origin", ORIGIN).send({ phoneNumber: "09120000002", password: "x" })).status, 403, path);
    }
    // Anonymous send/verify is the customer sign-in (test/customers-auth.test.ts).
    const noUpdate = await agent.post("/api/auth/phone-number/verify").set("Origin", ORIGIN).send({ phoneNumber: "09120000002", code: "123456" });
    assert.equal(noUpdate.status, 403);
  });

  it("submit is refused until profile, required documents and code of conduct are complete", async () => {
    const agent = await signUpTechnician(app, "t4@example.test");
    await verifyContact(agent, "t4@example.test");
    const early = await agent.post("/api/applications/me/submit").set("Origin", ORIGIN).send({});
    assert.equal(early.status, 409);
    assert.deepEqual([...early.body.missing].sort(), ["declaration:code_of_conduct", "doc:national_id", "profile"]);
    // on-site work needs three more documents and a service area (A-17)
    await completeDraft(agent);
    await agent.put("/api/applications/me/profile").set("Origin", ORIGIN).send({ skills: ["hardware"], tools: ["anydesk"], yearsExperience: 2, onSite: true });
    const onsite = await agent.post("/api/applications/me/submit").set("Origin", ORIGIN).send({});
    assert.deepEqual([...onsite.body.missing].sort(), ["doc:agreement", "doc:criminal_record", "doc:proof_of_address", "profile:serviceArea"]);
  });

  it("full path: submitted → under_review → info_requested → resubmit → approved → dashboard opens", async () => {
    const { agent, applicationId } = await submittedTechnician(app, "t5@example.test");
    assert.equal((await agent.get("/api/technician/dashboard")).status, 403);
    assert.equal((await agent.put("/api/applications/me/profile").set("Origin", ORIGIN).send({ skills: ["printers"], tools: ["anydesk"], yearsExperience: 1 })).status, 403, "no edits while submitted");

    assert.equal((await admin.post(`/api/admin/applications/${applicationId}/approve`).set("Origin", ORIGIN)).status, 409, "can't approve before opening");
    assert.equal((await admin.post(`/api/admin/applications/${applicationId}/open`).set("Origin", ORIGIN)).status, 200);
    const ask = await admin.post(`/api/admin/applications/${applicationId}/request-info`).set("Origin", ORIGIN)
      .send({ items: ["doc:national_id"], message: "عکس کارت واضح نیست" });
    assert.equal(ask.status, 200);

    // only the requested item is editable
    assert.equal((await agent.put("/api/applications/me/profile").set("Origin", ORIGIN).send({ skills: ["printers"], tools: ["anydesk"], yearsExperience: 1 })).status, 403);
    const me = await agent.get("/api/applications/me");
    assert.deepEqual(me.body.requestedItems, ["doc:national_id"]);
    const old = me.body.documents[0].id;
    assert.equal((await agent.delete(`/api/applications/me/documents/${old}`).set("Origin", ORIGIN)).status, 204);
    assert.equal((await agent.post("/api/applications/me/documents").set("Origin", ORIGIN).field("type", "national_id")
      .attach("file", fixture("national-id-sample.jpg"), "id.jpg")).status, 201);
    assert.equal((await agent.post("/api/applications/me/submit").set("Origin", ORIGIN).send({})).status, 200);

    await admin.post(`/api/admin/applications/${applicationId}/open`).set("Origin", ORIGIN);
    assert.equal((await admin.put(`/api/admin/applications/${applicationId}/interview`).set("Origin", ORIGIN)
      .send({ heldAt: new Date().toISOString(), outcome: "passed", notes: "مصاحبهٔ تصویری" })).status, 204);
    assert.equal((await admin.post(`/api/admin/applications/${applicationId}/approve`).set("Origin", ORIGIN)).status, 200);
    assert.equal((await agent.get("/api/technician/dashboard")).body.message, "MORE_PROOF", "from approval on a sign-in needs a second proof");
    const dash = await (await signInFull(app, "t5@example.test")).agent.get("/api/technician/dashboard");
    assert.equal(dash.status, 200);
    assert.equal(dash.body.queue, null);
  });

  it("reject needs a reason; reapply is blocked for 30 days, then allowed", async () => {
    const { agent, applicationId } = await submittedTechnician(app, "t6@example.test");
    await admin.post(`/api/admin/applications/${applicationId}/open`).set("Origin", ORIGIN);
    assert.equal((await admin.post(`/api/admin/applications/${applicationId}/reject`).set("Origin", ORIGIN).send({})).status, 400);
    assert.equal((await admin.post(`/api/admin/applications/${applicationId}/reject`).set("Origin", ORIGIN).send({ reason: "سابقهٔ کار کافی نیست" })).status, 200);
    const me = await agent.get("/api/applications/me");
    assert.equal(me.body.decisionReason, "سابقهٔ کار کافی نیست");
    const early = await agent.post("/api/applications/me/reapply").set("Origin", ORIGIN).send({});
    assert.equal(early.status, 409);
    assert.match(early.body.message, /REAPPLY_AFTER/);
    await prisma.technicianApplication.update({ where: { id: applicationId }, data: { decidedAt: new Date(Date.now() - 31 * 86_400_000) } });
    assert.equal((await agent.post("/api/applications/me/reapply").set("Origin", ORIGIN).send({})).status, 200);
  });

  it("suspend and revoke close the dashboard; reinstate reopens it", async () => {
    const { agent, applicationId } = await submittedTechnician(app, "t7@example.test");
    await admin.post(`/api/admin/applications/${applicationId}/open`).set("Origin", ORIGIN);
    await admin.post(`/api/admin/applications/${applicationId}/approve`).set("Origin", ORIGIN);
    assert.equal((await admin.post(`/api/admin/applications/${applicationId}/suspend`).set("Origin", ORIGIN).send({ reason: "بررسی شکایت" })).status, 200);
    assert.equal((await agent.get("/api/technician/dashboard")).status, 401); // sessions end with the suspension
    assert.equal((await admin.post(`/api/admin/applications/${applicationId}/reinstate`).set("Origin", ORIGIN)).status, 200);
    const again = (await signInFull(app, "t7@example.test")).agent;
    assert.equal((await again.get("/api/technician/dashboard")).status, 200);
    assert.equal((await admin.post(`/api/admin/applications/${applicationId}/revoke`).set("Origin", ORIGIN).send({ reason: "پایان همکاری" })).status, 200);
    assert.equal((await again.get("/api/technician/dashboard")).status, 401);
    assert.equal((await admin.post(`/api/admin/applications/${applicationId}/reinstate`).set("Origin", ORIGIN)).status, 409);
  });

  for (const move of ["suspend", "revoke"] as const) {
    it(`${move}: the technician's held request goes back to the queue and their sessions end`, async () => {
      const t = await approvedTechnician(app, admin, `t-${move}@example.test`);
      const r = await createRequest(app);
      assert.equal((await t.agent.post(`/api/queue/${r.id}/claim`).set("Origin", ORIGIN)).status, 200);
      assert.equal((await t.agent.post(`/api/requests/${r.id}/move`).set("Origin", ORIGIN).send({ to: "in_progress" })).status, 200);
      const adminId = (await prisma.user.findUniqueOrThrow({ where: { email: "admin@example.test" } })).id;
      assert.equal((await admin.post(`/api/admin/applications/${t.applicationId}/${move}`).set("Origin", ORIGIN).send({ reason: "بررسی" })).status, 200);
      const after = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
      assert.equal(after.status, "new");
      assert.equal(after.assigneeId, null);
      const ev = await prisma.requestEvent.findFirstOrThrow({ where: { requestId: r.id, toStatus: "new", fromStatus: "in_progress" } });
      assert.equal(ev.actorId, adminId);
      assert.match(ev.note ?? "", /technician/);
      assert.ok(await prisma.auditLog.findFirst({ where: { action: "request.unassigned", target: r.id, actorId: adminId } }));
      assert.equal(await prisma.session.count({ where: { userId: t.userId } }), 0);
      assert.equal((await t.agent.get("/api/technician/dashboard")).status, 401);
    });
  }

  it("every move outside the allowed table returns 409 (exhaustive over statuses × admin actions)", async () => {
    const { applicationId } = await submittedTechnician(app, "t8@example.test");
    const actions: Record<string, string> = { open: "under_review", approve: "approved", reject: "rejected",
      "request-info": "info_requested", suspend: "suspended", reinstate: "approved", revoke: "revoked" };
    const statuses = ["contact_unverified", "draft", "submitted", "under_review", "info_requested", "approved", "rejected", "suspended", "revoked", "withdrawn"] as const;
    for (const from of statuses) {
      for (const [action, to] of Object.entries(actions)) {
        await prisma.technicianApplication.update({ where: { id: applicationId }, data: { status: from } });
        // "approve" and "reinstate" both lead to approved, but each only from its own starting status
        const pinned: Record<string, string> = { approve: "under_review", reinstate: "suspended" };
        const allowed = MOVES.some((m) => m.from === from && m.to === to && m.by === "admin") && (!pinned[action] || pinned[action] === from);
        const res = await admin.post(`/api/admin/applications/${applicationId}/${action}`).set("Origin", ORIGIN)
          .send({ reason: "دلیل آزمایشی", items: ["profile"], message: "پیام آزمایشی" });
        if (allowed) assert.equal(res.status, 200, `${from} --${action}--> should be allowed`);
        else assert.equal(res.status, 409, `${from} --${action}--> should be refused (got ${res.status})`);
      }
    }
  });

  it("applicant transitions refused from wrong states", async () => {
    const agent = await signUpTechnician(app, "t9@example.test");
    assert.equal((await agent.post("/api/applications/me/withdraw").set("Origin", ORIGIN)).status, 409);
    assert.equal((await agent.post("/api/applications/me/reapply").set("Origin", ORIGIN)).status, 409);
  });

  it("senior level: only for approved technicians; audited", async () => {
    const { applicationId, userId } = await submittedTechnician(app, "t10@example.test");
    assert.equal((await admin.post(`/api/admin/technicians/${userId}/senior`).set("Origin", ORIGIN).send({ isSenior: true })).status, 409);
    await admin.post(`/api/admin/applications/${applicationId}/open`).set("Origin", ORIGIN);
    await admin.post(`/api/admin/applications/${applicationId}/approve`).set("Origin", ORIGIN);
    assert.equal((await admin.post(`/api/admin/technicians/${userId}/senior`).set("Origin", ORIGIN).send({ isSenior: true, reason: "سابقهٔ زیاد" })).status, 204);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).isSenior, true);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "technician.senior_set", target: userId } }));
  });

  it("admins: add (without a role), list, remove; an admin can't remove an admin, themselves included", async () => {
    const add = await admin.post("/api/admin/admins").set("Origin", ORIGIN).send({ email: "second@example.test", name: "مدیر دوم", password: "correct-horse-battery-staple" });
    // nobody else ever knows a new admin's password: a typed one is ignored, and the emailed link sets it
    assert.equal((await signIn(app, "second@example.test")).status, 401);
    const token = (await lastOutbox("second@example.test", "email", /reset-password/)).body.match(/reset-password\/([^?\s]+)/)![1];
    assert.equal((await request(app.getHttpServer()).post("/api/auth/reset-password").set("Origin", ORIGIN).send({ token, newPassword: "chosen-by-herself-1" })).status, 200);
    assert.equal((await signIn(app, "second@example.test", "chosen-by-herself-1")).status, 200);
    assert.equal(add.status, 201);
    const list = await admin.get("/api/admin/admins");
    assert.equal(list.body.length, 2);
    assert.equal(list.body[1].phoneConfirmed, false);
    assert.equal(await prisma.staffRoleGrant.count({ where: { userId: add.body.id } }), 0, "a new staff account starts without access");
    await prisma.user.update({ where: { id: add.body.id }, data: { phoneNumber: "09120000001", phoneNumberVerified: true } });
    const again = (await admin.get("/api/admin/admins")).body[1];
    assert.deepEqual([again.phoneConfirmed, "phoneNumber" in again], [true, false]); // yes or no, never the number
    assert.equal((await admin.delete(`/api/admin/admins/${add.body.id}`).set("Origin", ORIGIN)).status, 204);
    const me = await admin.get("/api/me");
    assert.equal((await admin.delete(`/api/admin/admins/${me.body.id}`).set("Origin", ORIGIN)).status, 403);
  });
});
