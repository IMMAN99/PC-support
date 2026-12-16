import "./env.js";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import nodemailer from "nodemailer";
import { sendEmailVia, sendSms } from "../src/messaging/messaging.js";
import { config, productionProblems } from "../src/config.js";

type Seen = { method: string; url: string; headers: IncomingMessage["headers"]; body: string };
let server: Server, base = "", seen: Seen[] = [], reply: { status: number; json: unknown } = { status: 200, json: {} };

describe("SMS providers (mock server, no real messages)", () => {
  before(async () => {
    server = createServer((req, res) => {
      let body = ""; req.on("data", (c) => (body += c));
      req.on("end", () => { seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
        res.writeHead(reply.status, { "Content-Type": "application/json" }); res.end(JSON.stringify(reply.json)); });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(() => new Promise<void>((r) => server.close(() => r())));

  const smsir = { provider: "smsir", apiKey: "TEST-KEY", template: "123456", param: "Code", base: "" };
  const kavenegar = { provider: "kavenegar", apiKey: "TEST-KEY", template: "poshtiban-code", param: "", base: "" };

  it("sms.ir: POST /v1/send/verify with the key header and the code as a template parameter", async () => {
    seen = []; reply = { status: 200, json: { status: 1, message: "موفق", data: { messageId: 1, cost: 1 } } };
    await sendSms({ ...smsir, base }, "09121234567", "482913");
    assert.equal(seen[0].method, "POST");
    assert.equal(seen[0].url, "/v1/send/verify");
    assert.equal(seen[0].headers["x-api-key"], "TEST-KEY");
    assert.deepEqual(JSON.parse(seen[0].body), { mobile: "09121234567", templateId: 123456, parameters: [{ name: "Code", value: "482913" }] });
  });

  it("sms.ir: a refused send fails without echoing the key or the code", async () => {
    reply = { status: 200, json: { status: 0, message: "خطا" } };
    await assert.rejects(sendSms({ ...smsir, base }, "09121234567", "482913"), (e: Error) => e.message === "SMS_FAILED");
  });

  it("Kavenegar: GET /v1/{key}/verify/lookup.json with receptor, token and template", async () => {
    seen = []; reply = { status: 200, json: { return: { status: 200, message: "تایید شد" }, entries: [] } };
    await sendSms({ ...kavenegar, base }, "09121234567", "482913");
    const u = new URL(seen[0].url, base);
    assert.equal(seen[0].method, "GET");
    assert.equal(u.pathname, "/v1/TEST-KEY/verify/lookup.json");
    assert.deepEqual(Object.fromEntries(u.searchParams), { receptor: "09121234567", token: "482913", template: "poshtiban-code" });
  });

  it("Kavenegar: a non-200 return.status fails", async () => {
    reply = { status: 400, json: { return: { status: 418, message: "اعتبار کافی نیست" } } };
    await assert.rejects(sendSms({ ...kavenegar, base }, "09121234567", "482913"), (e: Error) => e.message === "SMS_FAILED");
  });

  it("an unknown provider fails", async () => {
    await assert.rejects(sendSms({ ...smsir, provider: "nope", base }, "09121234567", "1"), (e: Error) => e.message === "SMS_FAILED");
  });
});

describe("email", () => {
  it("sends from the configured address", async () => {
    const t = nodemailer.createTransport({ jsonTransport: true });
    const info = await sendEmailVia(t, "Poshtiban PC <no-reply@poshtiban.example>", "tech@example.test", "Verify your email", "https://x/verify");
    const m = JSON.parse(String(info.message));
    assert.equal(m.to[0].address, "tech@example.test");
    assert.equal(m.from.address, "no-reply@poshtiban.example");
    assert.equal(m.subject, "Verify your email");
    assert.equal(m.text, "https://x/verify");
  });
});

describe("launch checks for messaging", () => {
  const launch = { ...config, isDev: false, authRateLimit: true, baseUrl: "https://p.example", trustProxy: "loopback", trustedOrigins: ["https://p.example"],
    portalUrl: "https://p.example/portal", smtpUrl: "smtps://u:p@mail.example:465", smtpFrom: "no-reply@p.example",
    paymentGateway: "zarinpal" as const, zarinpalMerchantId: "merchant" };
  it("a real provider needs its key and template; email needs a sender", () => {
    const p = productionProblems({ ...launch, sms: { provider: "smsir", apiKey: "", template: "", param: "Code", base: "" }, smtpFrom: "" });
    for (const n of ["SMS_API_KEY", "SMS_TEMPLATE", "SMTP_FROM"]) assert.ok(p.some((x: string) => x.startsWith(n)), `${n}: ${JSON.stringify(p)}`);
    assert.deepEqual(productionProblems({ ...launch, sms: { provider: "kavenegar", apiKey: "K", template: "t", param: "", base: "" } }), []);
  });
});
