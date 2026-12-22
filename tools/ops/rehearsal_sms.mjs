// Rehearsal only (tools/ops/rehearse_production.py loads it with node --import): answers the SMS provider's and Zarinpal's API
// inside this process and writes SMS codes to REHEARSAL_SMS_LOG, so nothing leaves the machine. Never used online.
import { randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
const real = globalThis.fetch;
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const payments = new Map();   // authority -> what the payment request said
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname === "api.kavenegar.com") {
    appendFileSync(process.env.REHEARSAL_SMS_LOG, JSON.stringify({ to: url.searchParams.get("receptor"), code: url.searchParams.get("token") }) + "\n");
    return json({ return: { status: 200, message: "rehearsal" }, entries: [] });
  }
  if (url.hostname === "payment.zarinpal.com") {
    const b = JSON.parse(init.body);
    const paid = `${b.amount} ${b.currency ?? "IRR"}`;
    if (url.pathname.endsWith("/request.json")) {
      const authority = `A${randomBytes(17).toString("hex")}`;
      payments.set(authority, paid);
      return json({ data: { code: 100, authority }, errors: [] });
    }
    return json(payments.get(b.authority) === paid ? { data: { code: 100, ref_id: 1 }, errors: [] } : { data: [], errors: { code: -50 } });
  }
  return real(input, init);
};
