import "./env.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { ONSITE_TOPICS, REMOTE_TOPICS } from "../src/requests/topics.js";
import { adminWithTotp, createRequest, makeApp, ORIGIN, prisma, resetAll, resetRequests, signUpTechnician, type Agent } from "./helpers.js";

// Admin request search by problem type: category, description and technician name in searchText, and the `topic` filter.
const BSOD = "خطاهای ویندوز و صفحهٔ آبی";
const NET = "شبکه، اینترنت و وای‌فای";
const SSD = "ارتقای SSD";
const RAM = "ارتقای رم";
type Item = { code: string };

describe("admin request search by problem type", () => {
  let app: INestApplication;
  let admin: Agent;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); await prisma.$disconnect(); });
  beforeEach(async () => { await resetRequests(); await resetAll(); admin = (await adminWithTotp(app)).agent; });

  const search = (body: object) => admin.post("/api/admin/requests/search").set("Origin", ORIGIN).send(body);
  const codes = async (body: object) => {
    const res = await search(body);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return (res.body.items as Item[]).map((i) => i.code).sort();
  };
  const listCodes = async (qs: string) => {
    const res = await admin.get(`/api/admin/requests?${qs}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return (res.body as Item[]).map((i) => i.code).sort();
  };
  const remote = (category: string, description = "") => createRequest(app, { category, description });
  const onsite = (category: string) => createRequest(app, { type: "onsite", category, description: "", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱" });
  async function technician(email: string, name: string) {
    await signUpTechnician(app, email);
    return prisma.user.update({ where: { email }, data: { name } });
  }

  it("topic lists equal the portal's lists", () => {
    const fa = readFileSync(resolve(process.cwd(), "../portal/src/fa.ts"), "utf8");
    const list = (name: string) => JSON.parse(new RegExp(`export const ${name} = (\\[[^\\]]*\\])`).exec(fa)![1]) as string[];
    assert.deepEqual([...REMOTE_TOPICS], list("REMOTE_TOPICS"));
    assert.deepEqual([...ONSITE_TOPICS], list("ONSITE_TOPICS"));
  });

  it("finds by a category word (typo tolerant) and by a description word", async () => {
    const a = await remote(BSOD, "کامپیوتر خاموش می‌شود");
    await remote(NET, "اینترنت قطع است");
    assert.deepEqual(await codes({ q: "صفحه آبی" }), [a.code]);
    assert.deepEqual(await codes({ q: "صفحهٔ آبی" }), [a.code]);
    assert.deepEqual(await codes({ q: "صفحه ابی" }), [a.code]); // آ and ا are one letter in search (troubleshoot portal #9)
    assert.deepEqual(await codes({ q: "ویندوس" }), [a.code]);
    assert.deepEqual(await codes({ q: "خاموش" }), [a.code]);
  });

  it("finds by the assigned technician's name and follows a rename and an unassign", async () => {
    const t = await technician("cat-tech@example.test", "مهرداد قنبری");
    const r = await remote(NET);
    await remote(NET);
    assert.deepEqual(await codes({ q: "مهرداد" }), []);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { assigneeId: t.id } });
    assert.deepEqual(await codes({ q: "مهرداد" }), [r.code]);
    await prisma.user.update({ where: { id: t.id }, data: { name: "کیانوش پاکزاد" } });
    assert.deepEqual(await codes({ q: "مهرداد" }), []);
    assert.deepEqual(await codes({ q: "کیانوش" }), [r.code]);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { assigneeId: null } });
    assert.deepEqual(await codes({ q: "کیانوش" }), []);
  });

  it("after erasure the description, name and phone no longer match; category and technician still do", async () => {
    const t = await technician("cat-tech2@example.test", "مهرداد قنبری");
    const r = await remote(BSOD, "توضیح محرمانه");
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { assigneeId: t.id, customerPhone: "09127776655" } });
    assert.deepEqual(await codes({ q: "09127776655" }), [r.code]);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { customerName: null, customerPhone: null, description: "", personalDataErasedAt: new Date() } });
    for (const q of ["محرمانه", "09127776655", "مشتری آزمایشی"]) assert.deepEqual(await codes({ q }), [], q);
    assert.deepEqual(await codes({ q: "صفحه آبی" }), [r.code]);
    assert.deepEqual(await codes({ q: "مهرداد" }), [r.code]);
    // an erased request still follows the technician's rename
    await prisma.user.update({ where: { id: t.id }, data: { name: "کیانوش پاکزاد" } });
    assert.deepEqual(await codes({ q: "کیانوش" }), [r.code]);
  });

  it("topic filter on the list and on the search, including an in-person request with two services", async () => {
    const a = await remote(BSOD);
    await remote(NET);
    const both = await onsite(`${SSD}، ${RAM}`);
    const ram = await onsite(RAM);
    assert.deepEqual(await listCodes(`topic=${encodeURIComponent(BSOD)}`), [a.code]);
    assert.deepEqual(await listCodes(`topic=${encodeURIComponent(SSD)}`), [both.code]);
    assert.deepEqual(await listCodes(`topic=${encodeURIComponent(RAM)}`), [both.code, ram.code].sort());
    assert.deepEqual(await codes({ topic: RAM }), [both.code, ram.code].sort());
    assert.deepEqual(await codes({ topic: SSD }), [both.code]);
    assert.deepEqual(await codes({ topic: RAM, type: "remote" }), []);
    assert.deepEqual(await codes({ topic: RAM, q: "ارتقای" }), [both.code, ram.code].sort());
  });

  it("an unknown topic is 400 UNKNOWN_TOPIC on the list and on the search", async () => {
    const l = await admin.get(`/api/admin/requests?topic=${encodeURIComponent("چیز دیگر")}`);
    assert.equal(l.status, 400);
    assert.equal(l.body.message, "UNKNOWN_TOPIC");
    const s = await search({ topic: "چیز دیگر" });
    assert.equal(s.status, 400);
    assert.equal(s.body.message, "UNKNOWN_TOPIC");
    assert.equal((await search({ topic: 5 })).status, 400);
  });
});
