// Loads .env when present (Node built-in); real environment variables win.
try { process.loadEnvFile(); } catch { /* no .env file: use the real environment */ }

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name} (see .env.example)`);
  return value;
}

const secret = required("BETTER_AUTH_SECRET");
/** Non-negative integer from the environment; a typo (not a number, negative, fractional) gives the default. */
const intEnv = (v: string | undefined, d: number) => (v !== undefined && /^\d+$/.test(v.trim()) ? Number(v) : d);
const list = (v: string | undefined) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
if (secret.length < 32) throw new Error("BETTER_AUTH_SECRET must be at least 32 characters");

export const config = {
  databaseUrl: required("DATABASE_URL"),
  authSecret: secret,
  baseUrl: process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3000",
  port: Number(process.env.PORT ?? 3000),
  isDev: process.env.NODE_ENV === "development",
  // Tests sign in many times per minute; test/ratelimit.test.ts checks the limiter with it switched on.
  authRateLimit: process.env.AUTH_RATE_LIMIT !== "off",
  // Customer sign-in codes (Part B); both follow authRateLimit.
  customerCodesPerNumberPerHour: 3,
  customerCodesPerIpPerHour: 30, // per IP; carriers share addresses, the per-number limits protect each number (audit C-15)
  customerCodeGapSeconds: 60, // owner decision 2026-11-14 (SEC-02): minimum wait between codes to one number
  accountLockFailures: 10, accountLockMinutes: 15, secondStepLockFailures: 5, // audit F-02: this many wrong passwords within the time from one address lock the account for the time
  accountLockFailuresAnyIp: 50, secondStepLockFailuresAnyIp: 25, // the same from all addresses together (one address cannot lock out everyone else until this)
  customerCodesPerNumberPerDay: 10, // owner decision 2026-11-14 (SEC-02), rolling 24 hours
  customerCodesPerNumberPerDayAnyIp: Number(process.env.CUSTOMER_CODES_PER_NUMBER_PER_DAY_ANY_IP ?? 25), // all addresses together, rolling 24 hours (rotating addresses cannot drain the SMS budget on one number)
  customerCodesReservedForCustomers: intEnv(process.env.CUSTOMER_CODES_RESERVED_FOR_CUSTOMERS, 150), // of the global cap: only numbers of existing customers may use it, so a flood of new numbers cannot lock customers out
  customerCodesNewPerIpPerDay: intEnv(process.env.CUSTOMER_CODES_NEW_PER_IP_PER_DAY, 100), // codes per address per 24 h to numbers that are not customers yet, so one address cannot use up the new-customer share of the global cap
  technicianSignUpsPerIpPerDay: intEnv(process.env.TECHNICIAN_SIGNUPS_PER_IP_PER_DAY, 20), // started applications; the name of the variable is from the former sign-up
  technicianSignUpsPerDayGlobal: intEnv(process.env.TECHNICIAN_SIGNUPS_PER_DAY_GLOBAL, 300),
  customerCodesPerDayGlobal: Number(process.env.CUSTOMER_CODES_PER_DAY_GLOBAL ?? 500), // audit F-01: all customer SMS sends per rolling 24 hours (cost cap)
  // Customer requests (SEC-04, owner decision 2026-11-14): open at once, and new ones per rolling 24 hours.
  customerOpenRequestsMax: 3,
  customerRequestsPerDay: 10,
  // Local addresses of the public site and the portal (plan §4).
  portalUrl: process.env.PORTAL_URL ?? "http://127.0.0.1:5173",
  // Online: the real website and portal addresses (TRUSTED_ORIGINS, comma-separated).
  trustedOrigins: list(process.env.TRUSTED_ORIGINS).length ? list(process.env.TRUSTED_ORIGINS) : ["http://127.0.0.1:8899", "http://127.0.0.1:5173"],
  // Parent domain for one sign-in on the website and the portal. Refused online: the public website would get the staff cookie too.
  cookieDomain: process.env.COOKIE_DOMAIN || undefined,
  // Behind a reverse proxy: Express "trust proxy" value (e.g. "loopback" when the proxy runs on the same machine).
  // Unset: the connection address is the visitor (no proxy), and a client-sent X-Forwarded-For is ignored.
  trustProxy: process.env.TRUST_PROXY || undefined,
  // Where SMS codes go: "outbox" (development: stored, never sent), "smsir" or "kavenegar" (src/messaging/messaging.ts).
  // SMS_TEMPLATE is the provider's approved OTP template (sms.ir: its number; Kavenegar: its name).
  sms: { provider: process.env.SMS_PROVIDER ?? "outbox", apiKey: process.env.SMS_API_KEY ?? "", template: process.env.SMS_TEMPLATE ?? "",
    param: process.env.SMS_TEMPLATE_PARAM ?? "Code", base: process.env.SMS_API_BASE ?? "" },
  // plan renewal reminder template (money project 3); empty = reminders skipped online
  smsPlanTemplate: process.env.SMS_PLAN_TEMPLATE ?? "",
  // Office reservations: reminder (Date, Time), cancelled time (Date). Without one that message is skipped.
  smsReminderTemplate: process.env.SMS_REMINDER_TEMPLATE ?? "", smsCancelledTemplate: process.env.SMS_CANCELLED_TEMPLATE ?? "",
  // to a customer: the work is finished (Code)
  smsDoneTemplate: process.env.SMS_DONE_TEMPLATE ?? "",
  smsHomeOfferTemplate: process.env.SMS_HOME_OFFER_TEMPLATE ?? "", // staff offer to come instead of the office
  smsVisitTemplate: process.env.SMS_VISIT_TEMPLATE ?? "", // a home visit's time or technician was set or changed
  // In-person handover: the customer has to choose; the reminder a day later; closed without an answer.
  smsHandoverTemplate: process.env.SMS_HANDOVER_TEMPLATE ?? "", smsChoiceReminderTemplate: process.env.SMS_CHOICE_REMINDER_TEMPLATE ?? "", smsChoiceClosedTemplate: process.env.SMS_CHOICE_CLOSED_TEMPLATE ?? "",
  // to a customer: a price waits for their answer; still waiting a day later; a technician took the request (Code)
  smsPriceTemplate: process.env.SMS_PRICE_TEMPLATE ?? "", smsPriceReminderTemplate: process.env.SMS_PRICE_REMINDER_TEMPLATE ?? "", smsTakenTemplate: process.env.SMS_TAKEN_TEMPLATE ?? "",
  // to workers: how many messages wait in their panel (Count)
  smsStaffTemplate: process.env.SMS_STAFF_TEMPLATE ?? "",
  // to the person: their password, or the number of their account, was changed (Date)
  smsPasswordChangedTemplate: process.env.SMS_PASSWORD_CHANGED_TEMPLATE ?? "", smsNumberChangedTemplate: process.env.SMS_NUMBER_CHANGED_TEMPLATE ?? "",
  // Neshan map of the booking form: a web key (shown to the browser, limited to the site's domain at Neshan) and a service key (stays here). Without both, no map.
  neshan: { webKey: process.env.NESHAN_WEB_KEY ?? "", serviceKey: process.env.NESHAN_SERVICE_KEY ?? "", base: process.env.NESHAN_API_BASE ?? "", timeoutMs: 10_000,
    callsPerDay: Number(process.env.NESHAN_CALLS_PER_DAY || 3000) }, // all lookups together (cost cap)
  // Email (technician verification, password reset): smtp:// or smtps:// URL; empty = development outbox.
  smtpUrl: process.env.SMTP_URL ?? "",
  smtpFrom: process.env.SMTP_FROM ?? "",
  // money project 1: "fake" until the owner's Zarinpal merchant account exists; never log or return the merchant id
  paymentGateway: (process.env.PAYMENT_GATEWAY ?? "fake") as "fake" | "zarinpal",
  zarinpalMerchantId: process.env.ZARINPAL_MERCHANT_ID ?? "",
  paymentsPendingPerCustomer: 3,
  paymentsPerCustomerPerDay: 20,
  cashoutsPerCustomerPerDay: 5,
  // Private documents: outside any served folder (git-ignored).
  storageDir: process.env.STORAGE_DIR ?? "storage/private",
  policiesDir: process.env.POLICIES_DIR ?? "../policies",
  maxDocumentBytes: 10 * 1024 * 1024, // owner decision 2026-10-19
  maxDocumentsPerApplicant: 10,
  reapplyAfterDays: 30,
  retentionDaysRejected: 90, // A-18
  retentionDaysAfterLeaving: 365, // A-18
  retentionDaysAbandoned: 90, // draft / contact_unverified / info_requested application with no change: documents deleted
  requestRetentionDays: 365, // owner decision 2026-10-20: customer personal data kept 12 months after closing
  auditDetailsRetentionDays: 365, // audit_log.details is emptied 12 months after the row was written
  auditIpRetentionDays: 183, // audit_log.ip is set to NULL 6 months after the row was written
  customerRetentionDays: 365, // Part B: a customer account with no activity for 12 months is deleted
  releaseAfterWaitingMinutes: 15, // A-28
  unclaimedAlertMinutes: 15,
  // Guide questions a visitor agreed to have saved. Off until the owner and the lawyer approve the privacy text; the page has its own switch.
  guideQuestions: process.env.GUIDE_QUESTIONS === "on", guideQuestionsPerDay: 500, guideQuestionRetentionDays: 365,
  presenceFreshSeconds: 120, // Q-S5-1: no heartbeat for 2 minutes = not online
  adminListLimit: 200, // C-18: most rows an admin or technician list returns in one answer
  humanCheckMaxNumber: intEnv(process.env.HUMAN_CHECK_MAX_NUMBER, 100_000), // proof-of-work puzzle difficulty (largest hidden number)
  presenceCacheMs: Number(process.env.PRESENCE_CACHE_MS ?? 10_000), // C-16: the public online count is kept in memory this long
};

/** What must be set before the API may run online (main.ts refuses to start in production otherwise). */
/** Anything but development is online; development on an https address is online too (a wrong env file), so it is checked
 *  and refused rather than serving the dev outbox to the world (audit A-12). */
export const mustPassLaunchChecks = (c: typeof config) => !c.isDev || c.baseUrl.startsWith("https://");

export function productionProblems(c: typeof config): string[] {
  const p: string[] = [];
  const https = (u: string) => u.startsWith("https://");
  if (c.isDev) p.push("NODE_ENV must be production (development shows test messages)");
  if (!https(c.baseUrl)) p.push("BETTER_AUTH_URL must be the site's https:// address");
  if (!c.trustedOrigins.length || !c.trustedOrigins.every(https)) p.push("TRUSTED_ORIGINS must list the https:// website and portal addresses");
  if (!https(c.portalUrl)) p.push("PORTAL_URL must be the portal's https:// address");
  if (!c.authRateLimit) p.push("AUTH_RATE_LIMIT=off is for tests only; remove it online (it switches off every sign-in and SMS limit)");
  if (!c.trustProxy) p.push("TRUST_PROXY must be set when the API runs behind the reverse proxy (e.g. loopback)");
  else if (c.trustProxy.split(",").some((e) => /^(true|\*)$|\/0$/i.test(e.trim()))) p.push("TRUST_PROXY must name the proxy (e.g. loopback), not trust every hop: clients could choose their own address");
  if (!["smsir", "kavenegar"].includes(c.sms.provider)) p.push("SMS_PROVIDER must be smsir or kavenegar (codes would never reach customers)");
  else {
    if (!c.sms.apiKey) p.push("SMS_API_KEY must be the SMS provider's key");
    if (!c.sms.template) p.push("SMS_TEMPLATE must be the provider's approved code template");
  }
  if (c.cookieDomain) p.push("COOKIE_DOMAIN must be empty online: it would send the staff sign-in cookie to the public website too");
  if (!Number.isInteger(c.neshan.callsPerDay) || c.neshan.callsPerDay < 0) p.push("NESHAN_CALLS_PER_DAY must be a whole number");
  if (c.neshan.base) p.push("NESHAN_API_BASE is for tests only; leave it empty online");
  if (c.sms.base) p.push("SMS_API_BASE is for tests only; leave it empty online");
  // reset and verification links travel in the mail: smtps://, or smtp:// that refuses to go on without STARTTLS (audit A-11)
  if (!/^smtps:\/\//.test(c.smtpUrl) && !(/^smtp:\/\//.test(c.smtpUrl) && /[?&]requireTLS=true(&|$)/.test(c.smtpUrl)))
    p.push("SMTP_URL must be set, encrypted: smtps://…:465, or smtp://…:587?requireTLS=true (technician email verification and password reset)");
  if (!c.smtpFrom) p.push("SMTP_FROM must be the sender address, e.g. Poshtiban PC <no-reply@your-domain>");
  if (c.paymentGateway !== "zarinpal") p.push("PAYMENT_GATEWAY must be zarinpal online (fake credits customers without real payment)");
  else if (!c.zarinpalMerchantId) p.push("ZARINPAL_MERCHANT_ID must be the Zarinpal merchant code");
  return p;
}
