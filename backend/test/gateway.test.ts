import "./env.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fakeGateway, zarinpalGateway } from "../src/payments/gateway.js";

const MERCHANT = "merchant-secret-123";
function stub(responses: unknown[]) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    const r = responses.shift();
    if (r === "timeout") throw Object.assign(new Error("aborted"), { name: "TimeoutError" });
    return new Response(JSON.stringify(r), { status: 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("gateways", () => {
  it("fake verify succeeds once per authority, then reports already verified", async () => {
    const g = fakeGateway("http://portal");
    const { authority } = await g.request({ amountToman: 420_000, description: "x", callbackUrl: "http://cb" });
    assert.deepEqual(await g.verify({ authority, amountToman: 420_000 }), { ok: false, code: "NOT_PAID" });
    assert.equal(g.pay(authority), true);
    assert.deepEqual(await g.verify({ authority, amountToman: 420_000 }), { ok: true, refId: `FAKE-${authority}` });
    assert.deepEqual(await g.verify({ authority, amountToman: 420_000 }), { ok: true, refId: `FAKE-${authority}`, already: true });
    assert.deepEqual(await g.verify({ authority, amountToman: 1 }), { ok: false, code: "AMOUNT_MISMATCH" });
  });
  it("fake cancel makes verify fail", async () => {
    const g = fakeGateway("http://portal");
    const { authority } = await g.request({ amountToman: 1, description: "x", callbackUrl: "c" });
    g.cancel(authority);
    assert.deepEqual(await g.verify({ authority, amountToman: 1 }), { ok: false, code: "CANCELLED" });
  });
  it("zarinpal request posts merchant_id, the amount in Rial and callback, returns the StartPay url", async () => {
    const { f, calls } = stub([{ data: { code: 100, authority: "A0000001" }, errors: [] }]);
    const r = await zarinpalGateway(MERCHANT, f).request({ amountToman: 1_995_000, description: "خرید ۳۰۰ اعتبار", callbackUrl: "https://api/cb", mobile: "09120000000" });
    assert.equal(r.authority, "A0000001");
    assert.equal(r.redirectUrl, "https://payment.zarinpal.com/pg/StartPay/A0000001");
    assert.equal(calls[0].url, "https://payment.zarinpal.com/pg/v4/payment/request.json");
    assert.deepEqual(calls[0].body, { merchant_id: MERCHANT, amount: 19_950_000, callback_url: "https://api/cb", description: "خرید ۳۰۰ اعتبار", metadata: { mobile: "09120000000" } });
  });
  it("zarinpal verify sends the same Rial amount as the request", async () => {
    const { f, calls } = stub([{ data: { code: 100, ref_id: 1 } }]);
    await zarinpalGateway(MERCHANT, f).verify({ authority: "A1", amountToman: 1_995_000 });
    assert.deepEqual(calls[0].body, { merchant_id: MERCHANT, amount: 19_950_000, authority: "A1" });
  });
  it("zarinpal verify maps 100 and 101 to ok, anything else to failed", async () => {
    const { f } = stub([{ data: { code: 100, ref_id: 77, card_pan: "6037****1234" } }, { data: { code: 101, ref_id: 77 } }, { data: [], errors: { code: -51 } }, { data: [], errors: { code: -9 } }]);
    const g = zarinpalGateway(MERCHANT, f);
    assert.deepEqual(await g.verify({ authority: "A1", amountToman: 10_000 }), { ok: true, refId: "77", cardPanMasked: "6037****1234" });
    assert.deepEqual(await g.verify({ authority: "A1", amountToman: 10_000 }), { ok: true, refId: "77", already: true });
    assert.deepEqual(await g.verify({ authority: "A1", amountToman: 10_000 }), { ok: false, code: "-51", final: true });
    // any other refusal (bad input, server trouble) is not proof the customer didn't pay: check again later
    assert.deepEqual(await g.verify({ authority: "A1", amountToman: 10_000 }), { ok: false, code: "-9", final: false });
  });
  it("zarinpal verify timeout throws GATEWAY_TIMEOUT, not a failure", async () => {
    const { f } = stub(["timeout"]);
    await assert.rejects(zarinpalGateway(MERCHANT, f).verify({ authority: "A1", amountToman: 1 }), /GATEWAY_TIMEOUT/);
  });
  it("the merchant id never appears in errors", async () => {
    const { f } = stub([{ data: [], errors: { code: -9, message: `bad merchant ${MERCHANT}` } }]);
    await assert.rejects(zarinpalGateway(MERCHANT, f).request({ amountToman: 1, description: "x", callbackUrl: "c" }), (e: Error) => !e.message.includes(MERCHANT));
  });
});
