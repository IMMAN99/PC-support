// Rehearsal only (tools/ops/rehearse_production.py loads it with node --import): answers the SMS provider's API inside
// this process and writes the code to REHEARSAL_SMS_LOG, so no message leaves the machine. Never used online.
import { appendFileSync } from "node:fs";
const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname === "api.kavenegar.com") {
    appendFileSync(process.env.REHEARSAL_SMS_LOG, JSON.stringify({ to: url.searchParams.get("receptor"), code: url.searchParams.get("token") }) + "\n");
    return new Response(JSON.stringify({ return: { status: 200, message: "rehearsal" }, entries: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return real(input, init);
};
