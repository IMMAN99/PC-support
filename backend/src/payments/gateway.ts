import { randomUUID } from "node:crypto";
import { ServiceUnavailableException } from "@nestjs/common";
import { config } from "../config.js";

/** One switch for the payment gateway (design §11): "fake" until the owner's Zarinpal merchant account exists. */
export type VerifyResult = { ok: true; refId: string; cardPanMasked?: string; already?: true } | { ok: false; code: string; final?: boolean };
export interface PaymentGateway {
  request(p: { amountToman: number; description: string; callbackUrl: string; mobile?: string }): Promise<{ authority: string; redirectUrl: string }>;
  verify(p: { authority: string; amountToman: number }): Promise<VerifyResult>;
}

/** Dev and tests only (production refuses PAYMENT_GATEWAY=fake): the customer "pays" or cancels on a local page, like on Zarinpal. */
export type FakeGateway = PaymentGateway & { pay(authority: string): boolean; cancel(authority: string): boolean };
export function fakeGateway(base: string): FakeGateway {
  const orders = new Map<string, { amount: number; state: "new" | "paid" | "cancelled"; verified: boolean }>();
  const set = (authority: string, state: "paid" | "cancelled") => { const o = orders.get(authority); if (!o || o.state !== "new") return false; o.state = state; return true; };
  return {
    async request({ amountToman }) {
      const authority = `F${randomUUID().replace(/-/g, "")}`;
      orders.set(authority, { amount: amountToman, state: "new", verified: false });
      return { authority, redirectUrl: `${base}/api/payments/fake/${authority}` };
    },
    async verify({ authority, amountToman }) {
      const o = orders.get(authority);
      if (!o) return { ok: false, code: "UNKNOWN_AUTHORITY" };
      if (o.amount !== amountToman) return { ok: false, code: "AMOUNT_MISMATCH" };
      if (o.state !== "paid") return { ok: false, code: o.state === "cancelled" ? "CANCELLED" : "NOT_PAID" };
      const already = o.verified;
      o.verified = true;
      return already ? { ok: true, refId: `FAKE-${authority}`, already: true } : { ok: true, refId: `FAKE-${authority}` };
    },
    pay: (a) => set(a, "paid"),
    cancel: (a) => set(a, "cancelled"),
  };
}

// Endpoints, fields and codes 100/101 match Zarinpal's docs as quoted by a web search (2026-12-22; the page itself could not be opened).
// Make one small real payment before opening to customers (guides/launch.md section 7).
const ZP = "https://payment.zarinpal.com/pg";
const TIMEOUT_MS = 10_000;
/** Zarinpal's default currency. Its verify call documents the amount in Rial only, so both calls send Rial. */
const rial = (toman: number) => toman * 10;

export function zarinpalGateway(merchantId: string, f: typeof fetch = fetch): PaymentGateway {
  async function call(path: string, body: Record<string, unknown>): Promise<{ data?: Record<string, unknown> | unknown[]; errors?: unknown }> {
    try {
      const res = await f(`${ZP}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ merchant_id: merchantId, ...body }), signal: AbortSignal.timeout(TIMEOUT_MS) });
      return (await res.json()) as { data?: Record<string, unknown> | unknown[]; errors?: unknown };
    } catch {
      throw new ServiceUnavailableException("GATEWAY_TIMEOUT"); // a lost answer is "unknown", never "failed": the payment stays pending
    }
  }
  const codeOf = (r: { data?: unknown; errors?: unknown }) => {
    const d = r.data as { code?: unknown } | undefined, e = r.errors as { code?: unknown } | undefined;
    const code = d && !Array.isArray(d) && d.code !== undefined ? d.code : e?.code;
    return String(code ?? "UNKNOWN"); // only the code: error text may echo the merchant id
  };
  return {
    async request({ amountToman, description, callbackUrl, mobile }) {
      const r = await call("/v4/payment/request.json", { amount: rial(amountToman), callback_url: callbackUrl, description, ...(mobile ? { metadata: { mobile } } : {}) });
      const d = r.data as { code?: number; authority?: string } | undefined;
      if (d?.code !== 100 || !d.authority) throw new ServiceUnavailableException(`GATEWAY_REFUSED:${codeOf(r)}`);
      return { authority: d.authority, redirectUrl: `${ZP}/StartPay/${d.authority}` };
    },
    async verify({ authority, amountToman }) {
      const r = await call("/v4/payment/verify.json", { amount: rial(amountToman), authority });
      const d = r.data as { code?: number; ref_id?: number | string; card_pan?: string } | undefined;
      if (d?.code === 100) return { ok: true, refId: String(d.ref_id), ...(d.card_pan ? { cardPanMasked: d.card_pan } : {}) };
      if (d?.code === 101) return { ok: true, refId: String(d.ref_id), already: true };
      // shortcut: only -51 ("payment failed") is taken as a real "not paid" [unverified against Zarinpal docs]; recheck the list after the first real payment
      const code = codeOf(r);
      return { ok: false, code, final: code === "-51" };
    },
  };
}

let current: PaymentGateway | null = null;
export function gateway(): PaymentGateway {
  current ??= config.paymentGateway === "zarinpal" ? zarinpalGateway(config.zarinpalMerchantId) : fakeGateway(config.baseUrl);
  return current;
}
/** Tests swap in a gateway that times out or refuses. */
export function useGateway(g: PaymentGateway | null) { current = g; }
