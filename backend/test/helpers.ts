import "./env.js";
import { addLot } from "../src/credits/ledger.js";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { AppModule } from "../src/app.module.js";
import { setupApp } from "../src/setup-app.js";
import { prisma } from "../src/prisma.js";
import { createAdmin } from "../src/cli/create-admin.js";
import { hashPassword } from "../src/auth/password.js";
import { createHumanCheck, solveForTest } from "../src/human-check/human-check.js";

export const ORIGIN = "http://127.0.0.1:5173";
export const PASSWORD = "correct-horse-battery-staple";

export async function makeApp(): Promise<INestApplication> {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = mod.createNestApplication({ bodyParser: false });
  setupApp(app);
  await app.init();
  return app;
}

export async function resetUsers() {
  await prisma.user.deleteMany(); // cascades to sessions, accounts, two-factor rows
  await prisma.verification.deleteMany();
  await prisma.devOutbox.deleteMany();
}

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), only for tests. */
export function totp(base32Secret: string, offsetSteps = 0): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of base32Secret.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offsetSteps));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Adds a freshly solved human-check header to a supertest request (each puzzle works once). */
/** The address supertest connects from; human-check puzzles are bound to it. */
export const TEST_IP = "127.0.0.1";
export const withHumanCheck = <T extends { set(k: string, v: string): T }>(req: T): T => req.set("x-human-check", solveForTest(createHumanCheck(TEST_IP)));

export type Agent = ReturnType<typeof request.agent>;

/** One step of the sign-in (auth/login.ts). */
export const loginPost = (agent: Pick<Agent, "post">, step: "start" | "send" | "prove", body: object, check = true) => {
  const req = agent.post(`/api/auth/login/${step}`).set("Origin", ORIGIN);
  return (check ? withHumanCheck(req) : req).send(body);
};
export const prove = (agent: Agent, way: string, value: string, check = true) => loginPost(agent, "prove", { way, value }, check);

/** Name, then password. body.done is false while a second step is missing. */
export async function signIn(app: INestApplication, name: string, password = PASSWORD, check = true, agent = request.agent(app.getHttpServer())): Promise<{ agent: Agent; body: any; status: number; headers: Record<string, string> }> {
  const start = await loginPost(agent, "start", { name }, false);
  if (start.status !== 200) return { agent, body: start.body, status: start.status, headers: start.headers };
  const res = await prove(agent, "password", password, check);
  return { agent, body: res.body, status: res.status, headers: res.headers };
}

/** The SMS step of a sign-in: asks for the code and types it. */
export async function proveSms(agent: Agent, phone: string) {
  const sent = await loginPost(agent, "send", {});
  if (sent.status !== 200) throw new Error(`login/send ${sent.status} ${JSON.stringify(sent.body)}`);
  return prove(agent, "sms", (await lastOutbox(phone, "sms")).body);
}

/** Name, password and the SMS code: a full sign-in of a worker with a confirmed number. */
export async function signInFull(app: INestApplication, name: string, password = PASSWORD) {
  const s = await signIn(app, name, password);
  if (s.status !== 200 || s.body.done) return s;
  const u = await prisma.user.findFirstOrThrow({ where: { OR: [{ email: name }, { username: name }, { phoneNumber: name }] } });
  const r = await proveSms(s.agent, u.phoneNumber!);
  return { ...s, body: r.body, status: r.status, headers: r.headers };
}

/** Admin created by the CLI function, signed in, with TOTP switched on. Returns the agent and TOTP secret. */
export async function adminWithTotp(app: INestApplication, email = "admin@example.test") {
  await createAdmin(email, "Test Admin", PASSWORD);
  const { agent } = await signIn(app, email);
  const en = await agent.post("/api/auth/two-factor/enable").set("Origin", ORIGIN).send({ password: PASSWORD });
  const secret = new URL(en.body.totpURI).searchParams.get("secret")!;
  const ver = await agent.post("/api/auth/two-factor/verify-totp").set("Origin", ORIGIN).send({ code: totp(secret) });
  if (ver.status !== 200) throw new Error(`verify-totp failed: ${ver.status} ${JSON.stringify(ver.body)}`);
  await prisma.user.update({ where: { email }, data: { phoneNumber: nextMobile(), phoneNumberVerified: true } }); // staff work only with a confirmed number (staff-number.test.ts)
  return { agent, secret };
}

export { prisma, createAdmin, request };

// ---------------- S3 onboarding helpers ----------------
export const FIXTURES = new URL("../../fixtures/synthetic/", import.meta.url);
export const fixture = (name: string) => readFileSync(new URL(name, FIXTURES));

/**
 * Latest dev-outbox message for a recipient (what would have been emailed or texted). Reset and verification emails
 * are sent in the background (audit A-1), so this waits up to 3 s for a message, and for one whose body matches `match`.
 */
export async function lastOutbox(recipient: string, channel: "email" | "sms", match?: RegExp) {
  for (let i = 0; ; i++) {
    const m = await prisma.devOutbox.findFirst({ where: { recipient, channel }, orderBy: { createdAt: "desc" } });
    if (m && (!match || match.test(m.body))) return m;
    if (i >= 60) throw new Error(`no ${channel} for ${recipient}${match ? ` matching ${match}` : ""}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

let phoneSeq = 0;
export function nextMobile() { phoneSeq++; return `0912${String(process.pid % 1000).padStart(3, "0")}${String(phoneSeq).padStart(4, "0")}`; }

/** Unique, valid username for a test email: "u_" + the local part. */
export const usernameFor = (email: string) => `u_${email.split("@")[0].toLowerCase().replace(/[^a-z0-9_.]/g, "_")}`.slice(0, 30);

/** An applicant: a customer whose account has a name, username, password and confirmed email (written directly; join.test.ts goes through every route), and who began an application. Status: draft. */
export async function signUpTechnician(app: INestApplication, email: string, phone = nextMobile()) {
  const { agent, userId } = await customerAgent(app, phone), username = usernameFor(email);
  await prisma.user.update({ where: { id: userId }, data: { name: "کارشناس آزمایشی", email: email.toLowerCase(), emailVerified: true, username, displayUsername: username } });
  for (const [path, body, ok] of [["/api/account/password", { password: PASSWORD }, 204], ["/api/applications/me/start", { acceptTerms: true, acceptPrivacy: true }, 201]] as const) {
    const res = await agent.post(path).set("Origin", ORIGIN).send(body);
    if (res.status !== ok) throw new Error(`applicant ${path} ${res.status} ${JSON.stringify(res.body)}`);
  }
  return agent;
}

/** An applicant account of the former sign-up page: role technician, no number yet, status contact_unverified. Such accounts can still exist. */
export async function oldApplicant(app: INestApplication, email: string) {
  const id = `old-${randomUUID()}`, username = usernameFor(email);
  await prisma.user.create({ data: { id, name: "کارشناس آزمایشی", email, emailVerified: true, role: "technician", username, displayUsername: username } });
  await prisma.account.create({ data: { id, accountId: id, providerId: "credential", userId: id, password: await hashPassword(PASSWORD) } });
  await prisma.technicianApplication.create({ data: { userId: id } });
  return (await signIn(app, email)).agent;
}

export const numberOf = async (email: string) => (await prisma.user.findUniqueOrThrow({ where: { email } })).phoneNumber!;

/** Customer signed in by SMS code (send-otp, code from the outbox, verify). */
export async function customerAgent(app: INestApplication, phone = nextMobile()): Promise<{ agent: Agent; userId: string; phone: string }> {
  const agent = request.agent(app.getHttpServer());
  const send = await withHumanCheck(agent.post("/api/auth/phone-number/send-otp")).set("Origin", ORIGIN).send({ phoneNumber: phone });
  if (send.status !== 200) throw new Error(`send-otp failed ${send.status} ${JSON.stringify(send.body)}`);
  const code = (await lastOutbox(phone, "sms")).body;
  const ok = await agent.post("/api/auth/phone-number/verify").set("Origin", ORIGIN).send({ phoneNumber: phone, code });
  if (ok.status !== 200) throw new Error(`customer verify failed ${ok.status} ${JSON.stringify(ok.body)}`);
  return { agent, userId: ok.body.user.id, phone };
}

export const PROFILE = { skills: ["windows_boot", "network_wifi"], tools: ["anydesk"], yearsExperience: 4, onSite: false };

/** Profile + national ID + code of conduct. Ready to submit. */
export async function completeDraft(agent: Agent) {
  const p = await agent.put("/api/applications/me/profile").set("Origin", ORIGIN).send(PROFILE);
  if (p.status !== 204) throw new Error(`profile ${p.status} ${JSON.stringify(p.body)}`);
  const d = await agent.post("/api/applications/me/documents").set("Origin", ORIGIN).field("type", "national_id")
    .attach("file", fixture("national-id-sample.png"), "id.png");
  if (d.status !== 201) throw new Error(`upload ${d.status} ${JSON.stringify(d.body)}`);
  const c = await agent.post("/api/applications/me/declarations").set("Origin", ORIGIN).send({ keys: ["code_of_conduct"] });
  if (c.status !== 204) throw new Error(`declarations ${c.status}`);
}

/** A technician whose application has reached `submitted`. Returns agent and application id. */
export async function submittedTechnician(app: INestApplication, email: string) {
  const agent = await signUpTechnician(app, email);
  await completeDraft(agent);
  const s = await agent.post("/api/applications/me/submit").set("Origin", ORIGIN).send({});
  if (s.status !== 200) throw new Error(`submit ${s.status} ${JSON.stringify(s.body)}`);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  const appRow = await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: user.id } });
  return { agent, applicationId: appRow.id, userId: user.id };
}

export async function resetAll() {
  await resetUsers();
  await prisma.technicianDocument.deleteMany();
  await prisma.technicianProfile.deleteMany();
  await prisma.technicianApplication.deleteMany();
  await prisma.declarationAcceptance.deleteMany();
  await prisma.technicianPresence.deleteMany();
}

// ---------------- S4 helpers ----------------
/** Approved technician (optionally senior). Uses the admin agent to open + approve. */
export async function approvedTechnician(app: INestApplication, admin: Agent, email: string, senior = false) {
  const t = await submittedTechnician(app, email);
  await admin.post(`/api/admin/applications/${t.applicationId}/open`).set("Origin", ORIGIN);
  const before = await prisma.session.findMany({ where: { userId: t.userId } });
  await admin.post(`/api/admin/applications/${t.applicationId}/approve`).set("Origin", ORIGIN);
  // approval ends the sign-ins from before, and from then on a worker needs two proofs: it comes back with them here instead of a new sign-in in every test
  await prisma.session.deleteMany({ where: { userId: t.userId } });
  await prisma.session.createMany({ data: before.map((s) => ({ ...s, proofs: "password,sms" })) });
  if (senior) await prisma.user.update({ where: { id: t.userId }, data: { isSenior: true } });
  return t;
}

export const REMOTE_REQUEST = { type: "remote", name: "مشتری آزمایشی", phone: "09121234567", os: "ویندوز ۱۰ / ۱۱",
  category: "شبکه", tool: "anydesk", contactMethod: "phone", consent: true, description: "پرینتر دیده نمی‌شود؛ شمارهٔ من ۰۹۱۲۳۴۵۶۷۸۹ است" };

/** Creates a request through a signed-in customer (a fresh one unless `customer` is given). */
export async function createRequest(app: INestApplication, overrides: Record<string, unknown> = {}, customer?: Awaited<ReturnType<typeof customerAgent>>) {
  const c = customer ?? await customerAgent(app);
  if (overrides.visitChoice === "visit") {   // a technician visit holds the visit fee (job money §6.4)
    await prisma.$transaction((tx) => addLot(tx, { userId: c.userId, source: "purchase", credits: 50, tomanPerCredit: 7000, reason: "purchase" }));
  }
  const res = await withHumanCheck(c.agent.post("/api/requests")).set("Origin", ORIGIN).send({ ...REMOTE_REQUEST, ...overrides });
  if (res.status !== 201) throw new Error(`create request ${res.status} ${JSON.stringify(res.body)}`);
  return prisma.serviceRequest.findUniqueOrThrow({ where: { code: res.body.code } });
}

export async function resetRequests() {
  await prisma.serviceRequest.deleteMany();
}

/** Turns this person's sign-in into one an owner made to look into their account (src/auth/inside.ts), without going through the portal's window. */
export async function makeInside(holderId: string, ownerId: string) {
  const [holder, owner] = await Promise.all([holderId, ownerId].map((userId) => prisma.session.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: "desc" } })));
  await prisma.session.update({ where: { id: holder.id }, data: { impersonatedBy: owner.id } });
}
