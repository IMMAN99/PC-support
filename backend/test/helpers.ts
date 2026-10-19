import "./env.js";
import { createHmac } from "node:crypto";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { AppModule } from "../src/app.module.js";
import { setupApp } from "../src/setup-app.js";
import { prisma } from "../src/prisma.js";
import { createAdmin } from "../src/cli/create-admin.js";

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

export type Agent = ReturnType<typeof request.agent>;

export async function signIn(app: INestApplication, email: string, password = PASSWORD): Promise<{ agent: Agent; body: any; status: number }> {
  const agent = request.agent(app.getHttpServer());
  const res = await agent.post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email, password });
  return { agent, body: res.body, status: res.status };
}

/** Admin created by the CLI function, signed in, with TOTP switched on. Returns the agent and TOTP secret. */
export async function adminWithTotp(app: INestApplication, email = "admin@example.test") {
  await createAdmin(email, "Test Admin", PASSWORD);
  const { agent } = await signIn(app, email);
  const en = await agent.post("/api/auth/two-factor/enable").set("Origin", ORIGIN).send({ password: PASSWORD });
  const secret = new URL(en.body.totpURI).searchParams.get("secret")!;
  const ver = await agent.post("/api/auth/two-factor/verify-totp").set("Origin", ORIGIN).send({ code: totp(secret) });
  if (ver.status !== 200) throw new Error(`verify-totp failed: ${ver.status} ${JSON.stringify(ver.body)}`);
  return { agent, secret };
}

export { prisma, createAdmin, request };
