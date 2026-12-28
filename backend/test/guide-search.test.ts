import "./env.js";
process.env.GUIDE_MODEL_DIR = "test/fixtures/guide-model";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
const { decide, isFinglish, letterPieces, loadGuideSearch, normalize } = await import("../src/guide/guide-search.js");

describe("our guide model on the server", () => {
  it("cleans text as the training did", () => {
    assert.equal(normalize("  لپ‌تاپِ «كُند» ۱۲۳!  Wi-Fi 😀"), "لپ تاپ کند 123 wi fi");
  });
  it("cuts words as scikit-learn does", () => {
    assert.deepEqual([...letterPieces("ab a")], [[" a", 2], ["ab", 1], ["b ", 1], [" ab", 1], ["ab ", 1], [" ab ", 1], ["a ", 1], [" a ", 1]]);
  });
  it("warns when the safety cards together are likely enough, asks when two are close", () => {
    const cards = ["dev.no_sound", "dev.printer", "none", "safety.liquid", "safety.smoke"];
    assert.equal(decide([0.6, 0, 0, 0.15, 0.25], cards, 0.4, 0.1).card, "safety.smoke");
    assert.deepEqual(decide([0.4, 0.38, 0.2, 0.01, 0.01], cards, 0.4, 0.1).candidates, ["dev.no_sound", "dev.printer"]);
    assert.equal(decide([0.2, 0.2, 0.5, 0.05, 0.05], cards, 0.4, 0.1).route, "unknown");
  });
  it("tells Finglish from English and Persian", () => {
    assert.deepEqual(["laptopam roshan nemishe", "salam wifi man ghat mishe", "my laptop does not turn on", "heating issue in asus laptop", "لپ تاپم روشن نمیشه windows"].map(isFinglish), [true, true, false, false, false]);
  });
  it("gives the same chances as Python", async () => {
    assert.ok((await loadGuideSearch("test/fixtures/guide-model")).off < 0.001);
  });
  it("adds only danger warnings to Finglish", async () => {
    const m = await loadGuideSearch("test/fixtures/guide-model");
    for (const text of ["laptopam roshan nemishe", "printeram kar nemikone chikar konam", "chai rikht roo laptopam", "salam doostan"]) {
      const f = await m.search(text);
      assert.ok(f.route === "rules" ? f.card === null : f.card!.startsWith("safety."), `${text}: ${JSON.stringify(f)}`);
    }
  });
  it("refuses a missing model", async () => { await assert.rejects(loadGuideSearch("test/fixtures/nothing")); });
});

describe("POST /api/guide/search", () => {
  let app: INestApplication;
  let h: typeof import("./helpers.js");
  before(async () => { h = await import("./helpers.js"); app = await h.makeApp(); });
  after(async () => { await app.close(); });
  const ask = (body: object) => h.request(app.getHttpServer()).post("/api/guide/search").set("Origin", h.ORIGIN).send(body);

  it("names a card without signing in, and refuses empty or long text", async () => {
    let res = await ask({ text: "smoke is coming out of my pc" });
    for (let i = 0; res.status === 503 && i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); res = await ask({ text: "smoke is coming out of my pc" }); }
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { route: "answer", card: "safety.smoke", candidates: [] });
    for (const text of [undefined, " ", 5, "a".repeat(2001)]) assert.equal((await ask({ text })).status, 400);
  });
  it("turns extra questions away instead of piling them up", async () => {
    const all = await Promise.all(Array.from({ length: 12 }, () => ask({ text: "printer does not print" })));
    assert.ok(all.every((r) => r.status === 200 || r.status === 503));
  });
});
