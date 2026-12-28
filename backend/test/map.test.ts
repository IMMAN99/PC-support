import "./env.js";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { config, productionProblems } from "../src/config.js";
import { makeApp, request } from "./helpers.js";

type Seen = { url: URL; key: string | undefined };
let seen: Seen[] = [], reply: { status: number; body: string; wait?: number } = { status: 200, body: "{}" };

describe("map lookups through our server (fake Neshan)", () => {
  let app: INestApplication, server: Server;
  const saved = { ...config.neshan };
  before(async () => {
    app = await makeApp();
    server = createServer((req: IncomingMessage, res) => {
      seen.push({ url: new URL(req.url!, "http://x"), key: req.headers["api-key"] as string | undefined });
      setTimeout(() => { res.writeHead(reply.status, { "Content-Type": "application/json" }); res.end(reply.body); }, reply.wait ?? 0);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  });
  beforeEach(() => {
    seen = []; reply = { status: 200, body: "{}" };
    Object.assign(config.neshan, { webKey: "web.TEST", serviceKey: "service.TEST", base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, timeoutMs: 300, callsPerDay: 3000 });
  });
  after(async () => { Object.assign(config.neshan, saved); await app.close(); server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); });
  const get = (path: string) => request(app.getHttpServer()).get(`/api/map${path}`);

  it("gives the page the web key only, and nothing unless both keys are set", async () => {
    assert.deepEqual((await get("")).body, { key: "web.TEST" });
    for (const off of [{ webKey: "" }, { serviceKey: "" }]) {
      Object.assign(config.neshan, { webKey: "web.TEST", serviceKey: "service.TEST" }, off);
      assert.deepEqual((await get("")).body, { key: null });
      assert.deepEqual((await get("/address?lat=35.7&lng=51.4")).body, { address: null, neighbourhood: null });
      assert.deepEqual((await get("/search?q=آزادی&lat=35.7&lng=51.4")).body, { items: [] });
    }
    assert.equal(seen.length, 0);
  });
  it("stops at the daily cap, whoever asks", async () => {
    Object.assign(config.neshan, { callsPerDay: 0 });
    reply = { status: 200, body: JSON.stringify({ formatted_address: "تهران" }) };
    assert.deepEqual((await get("/address?lat=35.7&lng=51.4")).body, { address: null, neighbourhood: null });
    assert.deepEqual((await get("/search?q=آزادی&lat=35.7&lng=51.4")).body, { items: [] });
    assert.equal(seen.length, 0);
    assert.ok(productionProblems({ ...config, neshan: { ...config.neshan, callsPerDay: NaN } }).some((x) => x.includes("NESHAN_CALLS_PER_DAY")));
  });
  it("turns a point into an address", async () => {
    reply.body = JSON.stringify({ status: "OK", formatted_address: "تهران، خیابان آزمایشی", city: "تهران", neighbourhood: " ونک " });
    assert.deepEqual((await get("/address?lat=35.7&lng=51.4")).body, { address: "تهران، خیابان آزمایشی", neighbourhood: "ونک" });
    reply.body = JSON.stringify({ formatted_address: "تهران، خیابان آزمایشی", neighbourhood: null });
    assert.deepEqual((await get("/address?lat=35.7&lng=51.4")).body, { address: "تهران، خیابان آزمایشی", neighbourhood: null });
    assert.equal(seen[0].url.pathname, "/v5/reverse");
    assert.deepEqual([seen[0].url.searchParams.get("lat"), seen[0].url.searchParams.get("lng"), seen[0].key], ["35.7", "51.4", "service.TEST"]);
  });
  it("searches near the point, keeps only Tehran and at most six", async () => {
    const at = (y: number, x: number, title = "میدان آزمایشی") => ({ title, address: "تهران", location: { x, y } });
    reply.body = JSON.stringify({ count: 9, items: [at(36.3, 59.5), { title: "بی‌جا" }, null, ...Array.from({ length: 8 }, () => at(35.71, 51.39))] });
    const { body } = await get(`/search?q=${encodeURIComponent("آزادی")}&lat=35.7&lng=51.4`);
    assert.equal(body.items.length, 6);
    assert.deepEqual(body.items[0], { title: "میدان آزمایشی", address: "تهران", lat: 35.71, lng: 51.39 });
    assert.deepEqual([seen[0].url.pathname, seen[0].url.searchParams.get("term")], ["/v1/search", "آزادی"]);
  });
  it("Neshan failing, silent or talking nonsense never breaks the form, and the log carries no key or place", async () => {
    const lines: string[] = [], real = console.error;
    console.error = (...a: unknown[]) => { lines.push(a.join(" ")); };
    try {
      for (const bad of [{ status: 403, body: "{}" }, { status: 500, body: "oops" }, { status: 200, body: "<html>" }, { status: 200, body: "null" }, { status: 200, body: '{"items":5,"formatted_address":7,"neighbourhood":5}' }, { status: 200, body: "{}", wait: 700 }]) {
        reply = bad;
        const a = await get("/address?lat=35.7&lng=51.4"), s = await get("/search?q=abc&lat=35.7&lng=51.4");
        assert.deepEqual([a.status, a.body, s.status, s.body], [200, { address: null, neighbourhood: null }, 200, { items: [] }], JSON.stringify(bad));
      }
    } finally { console.error = real; }
    assert.ok(lines.length > 0);
    assert.doesNotMatch(lines.join("\n"), /TEST|35\.7|51\.4|abc/);
  });
  it("refuses what isn't a Tehran point or a real search, without asking Neshan", async () => {
    for (const path of ["/address?lat=36.3&lng=59.5", "/address?lat=x&lng=51.4", "/address?lat=&lng=51.4", "/address", "/address?lat=35.7&lat=35.7&lng=51.4", "/search?q=a&lat=35.7&lng=51.4", `/search?q=${"a".repeat(81)}&lat=35.7&lng=51.4`, "/search?lat=35.7&lng=51.4", "/search?q[]=abc&lat=35.7&lng=51.4", "/search?q=abc"])
      assert.equal((await get(path)).status, 400, path);
    assert.equal(seen.length, 0);
  });
  it("the test address is refused online", () => {
    assert.ok(productionProblems({ ...config, neshan: { ...config.neshan, base: "http://x" } }).some((p) => p.startsWith("NESHAN_API_BASE")));
    assert.equal(productionProblems({ ...config, neshan: { ...config.neshan, base: "" } }).some((p) => p.includes("NESHAN")), false);
  });
});
