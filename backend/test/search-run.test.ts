import "./env.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { orderedByIds, runSearch } from "../src/search/run.js";

// The shared scaffold of every search route: branches the route tests do not reach.
async function metrics(fn: () => Promise<unknown>) {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  let error: unknown;
  try { await fn(); } catch (e) { error = e; } finally { console.log = log; }
  return { error, metrics: lines.filter((l) => l.includes("search.metrics")).map((l) => JSON.parse(l)) };
}

describe("runSearch / orderedByIds", () => {
  it("an unexpected error in the work is rethrown and recorded once with status 500", async () => {
    const boom = new Error("db down");
    const r = await metrics(() => runSearch("requests", { q: "abcd" }, async () => { throw boom; }));
    assert.equal(r.error, boom);
    assert.deepEqual(r.metrics.map((m) => [m.list, m.status, m.words]), [["requests", 500, 1]]);
  });

  it("emptyWhenNoQuery skips the work, still records one metric; a present q runs it", async () => {
    let calls = 0;
    const work = async () => { calls++; return { mode: "exact" as const, results: 1, response: ["x"] }; };
    for (const body of [{}, { q: null }, null, "text"]) {
      const r = await metrics(async () => assert.deepEqual(await runSearch("people", body, work, { emptyWhenNoQuery: [] }), []));
      assert.deepEqual(r.metrics.map((m) => [m.list, m.mode, m.status, m.page]), [["people", "none", 200, 1]]);
    }
    assert.equal(calls, 0);
    assert.deepEqual(await runSearch("people", { q: "abcd" }, work, { emptyWhenNoQuery: [] }), ["x"]);
  });

  it("orderedByIds keeps the id order and drops ids with no row", () => {
    assert.deepEqual(orderedByIds(["b", "z", "a"], [{ id: "a" }, { id: "b" }]), [{ id: "b" }, { id: "a" }]);
  });
});
