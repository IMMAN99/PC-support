import nodemailer, { type Transporter } from "nodemailer";
import { config } from "../config.js";
import { sendToOutbox } from "../dev-outbox/outbox.js";

/** SMS provider settings (SMS_PROVIDER, SMS_API_KEY, SMS_TEMPLATE, SMS_TEMPLATE_PARAM, SMS_API_BASE for tests). */
export type SmsSettings = { provider: string; apiKey: string; template: string; param: string; base: string };

/** Never carries the key, the number or the code. `doubtful`: no answer came back, so the message may have gone out all the same. */
export class SmsError extends Error { constructor(readonly doubtful = false) { super("SMS_FAILED"); } }
const NEVER_ARRIVED = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"];

/**
 * Sends a one-time code through a template ("OTP") send, so the provider's approved text wraps the code.
 * - smsir: POST https://api.sms.ir/v1/send/verify, X-API-KEY header, success status 1 (sms.ir/rest-api, checked 2026-10-28)
 * - kavenegar: GET https://api.kavenegar.com/v1/{key}/verify/lookup.json?receptor&token&template, success return.status 200
 *   (Kavenegar's official client examples, checked 2026-10-28)
 */
export async function sendSms(s: SmsSettings, to: string, value: string | [name: string, value: string][]): Promise<void> {
  // one value under the configured name (codes, plan reminder), or several with their own names; Kavenegar numbers them token, token2
  const values = typeof value === "string" ? [[s.param || "Code", value]] : value;
  const signal = AbortSignal.timeout(10_000);
  let ok = false, doubtful = false;
  try {
    if (s.provider === "smsir") {
      const res = await fetch(`${s.base || "https://api.sms.ir"}/v1/send/verify`, {
        method: "POST", signal,
        headers: { "X-API-KEY": s.apiKey, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ mobile: to, templateId: Number(s.template), parameters: values.map(([name, v]) => ({ name, value: v })) }),
      });
      doubtful = res.status >= 500; // a gateway error can hide a message that went out
      ok = res.ok && ((await res.json()) as { status?: number })?.status === 1;
    } else if (s.provider === "kavenegar") {
      const q = new URLSearchParams({ receptor: to, template: s.template, ...Object.fromEntries(values.map(([, v], i) => [i ? `token${i + 1}` : "token", v])) });
      const res = await fetch(`${s.base || "https://api.kavenegar.com"}/v1/${encodeURIComponent(s.apiKey)}/verify/lookup.json?${q}`, { signal });
      doubtful = res.status >= 500; // a gateway error can hide a message that went out
      ok = res.ok && ((await res.json()) as { return?: { status?: number } })?.return?.status === 200;
    }
  } catch (e) {
    ok = false;
    doubtful = !NEVER_ARRIVED.includes((e as { cause?: { code?: string } })?.cause?.code ?? "");
  }
  if (!ok) {
    console.error(`SMS send failed (provider: ${s.provider})`);
    throw new SmsError(doubtful);
  }
}

/** A sign-in code: the development outbox, or the configured SMS provider online. */
export async function sendSmsCode(to: string, code: string): Promise<void> {
  if (config.sms.provider === "outbox") return sendToOutbox("sms", to, "Mobile verification code", code);
  await sendSms(config.sms, to, code);
}

/** Plan renewal reminder (plans design §10 rule 11). Online it needs its own approved template (SMS_PLAN_TEMPLATE); without one it is skipped. */
export async function sendPlanReminder(to: string, endDate: string): Promise<boolean> {
  if (config.sms.provider === "outbox") { await sendToOutbox("sms", to, "Plan renewal reminder", endDate); return true; }
  if (!config.smsPlanTemplate) { console.error("plan reminder skipped: SMS_PLAN_TEMPLATE not set"); return false; }
  await sendSms({ ...config.sms, template: config.smsPlanTemplate }, to, endDate);
  return true;
}

/** A message with its own approved template. False when online has no template for it; throws when the provider refuses. */
async function sendNotice(to: string, subject: string, setting: string, template: string, values: [string, string][]): Promise<boolean> {
  if (config.sms.provider === "outbox") { await sendToOutbox("sms", to, subject, values.map(([, v]) => v).join(" ")); return true; }
  if (!template) { console.error(`${subject} skipped: ${setting} not set`); return false; }
  await sendSms({ ...config.sms, template }, to, values);
  return true;
}
// Office reservations (reservations design §5): the day before; the office cancelled the time.
export const sendVisitReminder = (to: string, date: string, time: string) =>
  sendNotice(to, "Office reservation reminder", "SMS_REMINDER_TEMPLATE", config.smsReminderTemplate, [["Date", date], ["Time", time]]);
export const sendVisitCancelled = (to: string, date: string) =>
  sendNotice(to, "Office reservation cancelled", "SMS_CANCELLED_TEMPLATE", config.smsCancelledTemplate, [["Date", date]]);
/** To a customer: the work on this request is finished; they have jobs.dispute_hours to object. */
export const sendWorkDone = (to: string, code: string) =>
  sendNotice(to, "Work finished", "SMS_DONE_TEMPLATE", config.smsDoneTemplate, [["Code", code]]);
/** To a customer: the technician handed the request over to in-person service; the page asks for office or home (services design §7). */
export const sendHandover = (to: string, code: string) =>
  sendNotice(to, "In-person service needed", "SMS_HANDOVER_TEMPLATE", config.smsHandoverTemplate, [["Code", code]]);
export const sendChoiceReminder = (to: string, code: string) =>
  sendNotice(to, "In-person choice reminder", "SMS_CHOICE_REMINDER_TEMPLATE", config.smsChoiceReminderTemplate, [["Code", code]]);
export const sendChoiceClosed = (to: string, code: string) =>
  sendNotice(to, "Closed without an answer", "SMS_CHOICE_CLOSED_TEMPLATE", config.smsChoiceClosedTemplate, [["Code", code]]);
/** To a customer: who comes to their home and when (services design §7). A provider may refuse a value with a space in it, so the name has half-spaces. */
export const sendVisitSet = (to: string, name: string, date: string, time: string) =>
  sendNotice(to, "Home visit set", "SMS_VISIT_TEMPLATE", config.smsVisitTemplate, [["Name", name.trim().replace(/\s+/g, "\u200c")], ["Date", date], ["Time", time]]);
/** To a customer: staff offer to come instead of the office; the answer is given on the request page. */
export const sendHomeOffer = (to: string, code: string) =>
  sendNotice(to, "Home visit offered", "SMS_HOME_OFFER_TEMPLATE", config.smsHomeOfferTemplate, [["Code", code]]);
/** To a customer who isn't on the request's page (jobs/customer-sms.ts): a price waits for their answer; still waiting a day later; a technician took the request. */
export const sendPriceReady = (to: string, code: string) =>
  sendNotice(to, "Price ready", "SMS_PRICE_TEMPLATE", config.smsPriceTemplate, [["Code", code]]);
export const sendPriceReminder = (to: string, code: string) =>
  sendNotice(to, "Price reminder", "SMS_PRICE_REMINDER_TEMPLATE", config.smsPriceReminderTemplate, [["Code", code]]);
export const sendTaken = (to: string, code: string) =>
  sendNotice(to, "Request taken", "SMS_TAKEN_TEMPLATE", config.smsTakenTemplate, [["Code", code]]);
/** To a worker: only how many messages wait in the panel (staff notifications design §4). */
export const sendStaffNotice = (to: string, count: string) =>
  sendNotice(to, "New messages in the panel", "SMS_STAFF_TEMPLATE", config.smsStaffTemplate, [["Count", count]]);

/** To the person themselves, after a change of their password or number (login design §11). The second one goes to the old number. */
export const sendPasswordChanged = (to: string, date: string) =>
  sendNotice(to, "Password changed", "SMS_PASSWORD_CHANGED_TEMPLATE", config.smsPasswordChangedTemplate, [["Date", date]]);
export const sendNumberChanged = (to: string, date: string) =>
  sendNotice(to, "Number changed", "SMS_NUMBER_CHANGED_TEMPLATE", config.smsNumberChangedTemplate, [["Date", date]]);

export function sendEmailVia(t: Transporter, from: string, to: string, subject: string, text: string) {
  return t.sendMail({ from, to, subject, text });
}

let transport: Transporter | null = null;
/** Email (verification, password reset, account changes): the development outbox, or SMTP online. */
export async function sendEmail(to: string, subject: string, text: string): Promise<void> {
  if (to.endsWith("@customer.invalid")) return; // a customer without an email
  if (!config.smtpUrl) return sendToOutbox("email", to, subject, text);
  transport ??= nodemailer.createTransport(config.smtpUrl);
  await sendEmailVia(transport, config.smtpFrom, to, subject, text);
}
