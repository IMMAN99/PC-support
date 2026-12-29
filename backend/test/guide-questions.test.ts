import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { cleanQuestion } from "../src/guide-questions/clean.js";
import { prisma } from "../src/prisma.js";
import { eraseOldGuideQuestions } from "../src/retention/retention.js";
import { makeApp, ORIGIN, request } from "./helpers.js";

describe("guide questions", () => {
  let app: INestApplication;
  const send = (body: object) => request(app.getHttpServer()).post("/api/guide-questions").set("Origin", ORIGIN).send(body);
  const texts = async () => (await prisma.guideQuestion.findMany()).map((r) => r.text);
  before(async () => { app = await makeApp(); });
  beforeEach(async () => { config.guideQuestions = true; config.guideQuestionsPerDay = 500; await prisma.guideQuestion.deleteMany(); });
  after(async () => { config.guideQuestions = false; await prisma.guideQuestion.deleteMany(); await app.close(); });

  it("switched off: 404 and nothing saved", async () => {
    config.guideQuestions = false;
    assert.equal((await send({ text: "لپ‌تاپم روشن نمی‌شود" })).status, 404);
    assert.deepEqual(await texts(), []);
  });
  it("saves only the text and the day", async () => {
    assert.equal((await send({ text: " لپ‌تاپم روشن نمی‌شود ", name: "x" })).status, 204);
    const [row] = await prisma.guideQuestion.findMany();
    assert.deepEqual(Object.keys(row!).sort(), ["day", "id", "text"]);
    assert.equal(row!.text, "لپ‌تاپم روشن نمی‌شود");
    assert.equal(row!.day.getUTCHours() + row!.day.getUTCMinutes(), 0);
  });
  it("refuses what is not a question", async () => {
    for (const text of [undefined, 5, "", "۱", "x".repeat(2001)]) assert.equal((await send({ text })).status, 400);
  });
  it("stops quietly at the daily limit", async () => {
    config.guideQuestionsPerDay = 1;
    assert.equal((await send({ text: "سؤال اول" })).status, 204);
    assert.equal((await send({ text: "سؤال دوم" })).status, 204);
    assert.deepEqual(await texts(), ["سؤال اول"]);
  });
  it("removes contact details and keeps error codes", () => {
    for (const [raw, clean] of [
      ["شماره من ۰۹۱۲ ۳۴۵ ۶۷۸۹ است", "شماره من […] است"], ["zang bezan +989123456789", "zang bezan […]"], ["mail ali@example.com bezan", "mail […] bezan"],
      ["کارت 6037-9911-2222-3333 کار نمی‌کند", "کارت […] کار نمی‌کند"], ["site https://a.ir/x?y=1 baz nemishe", "site […] baz nemishe"],
      ["خطای 0x0000007B و KB5034441 روی ویندوز 11", "خطای 0x0000007B و KB5034441 روی ویندوز 11"],
    ]) assert.equal(cleanQuestion(raw!), clean);
  });
  it("does not save a message that gives a password", async () => {
    for (const text of ["رمز وای‌فای من ali1234 است وصل نمی‌شود", "password: hunter", "my password is hunter", "کد تأیید ۴۸۲۹۱۰ آمد"]) assert.equal((await send({ text })).status, 204);
    assert.deepEqual(await texts(), []);
    assert.equal(cleanQuestion("رمز وای‌فای را فراموش کرده‌ام"), "رمز وای‌فای را فراموش کرده‌ام");
  });
  it("deletes questions after 12 months", async () => {
    const at = (days: number) => new Date(Date.now() - days * 86_400_000);
    await prisma.guideQuestion.createMany({ data: [{ text: "old", day: at(367) }, { text: "new", day: at(300) }] });
    assert.equal(await eraseOldGuideQuestions(), 1);
    assert.deepEqual(await texts(), ["new"]);
  });
});
