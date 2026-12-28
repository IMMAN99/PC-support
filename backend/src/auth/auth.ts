import { createHmac, randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { admin, emailOTP, oneTimeToken, phoneNumber, twoFactor, username, USERNAME_ERROR_CODES } from "better-auth/plugins";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { sendEmail, sendSmsCode } from "../messaging/messaging.js";
import { promoteWhenContactVerified } from "../applications/transitions.js";
import { beginSend, checkCodeLimit, endSend, recordCodeSent } from "../customers/code-limit.js";
import { verifyHumanCheck } from "../human-check/human-check.js";
import { hashPassword, verifyPassword } from "./password.js";
import { isFresh } from "./fresh.js";
import { type LockKind, LOGIN, failureCount, lockedNow, lockKey, recordFailure, recordSuccess, SECOND_STEP } from "./lockout.js";
import { isValidUsername, normalizeUsername } from "./username.js";

/** A mail sent after the reply: a failure is logged without the address, never shown to the requester. */
function sendInBackground(p: Promise<void>): void {
  p.catch((e: unknown) => console.error("email send failed:", e instanceof Error ? e.name : "error"));
}

/** Iranian mobile numbers, Latin digits (the portal converts Persian digits before sending). */
export const MOBILE_RE = /^09\d{9}$/;

// Endpoints from Better Auth plugins that this project does not use: they would allow
// password-less sign-in (phone or email OTP) or bypass the technician sign-up rules. Email OTP is only for
// changing the email. Admins cannot rename accounts either: names change only by change request (T-2).
const BLOCKED_PATHS = ["/sign-in/phone-number", "/phone-number/request-password-reset", "/phone-number/reset-password",
  "/email-otp/send-verification-otp", "/email-otp/verify-email", "/email-otp/check-verification-otp",
  "/email-otp/request-password-reset", "/email-otp/reset-password", "/sign-in/email-otp", "/forget-password/email-otp",
  "/admin/update-user",
  // Answered anyone, unlimited by the human check: a list of staff usernames (S-06). Sign-up says "taken" after its puzzle.
  "/is-username-available"];

/** Anyone can call these and each one sends an SMS or email: they need a solved human check (sign-in needs it only after 3 failures). */
const CHECKED_PATHS = ["/phone-number/send-otp", "/request-password-reset"];

function humanCheck(headers: Headers | undefined, signIn = false): void {
  const header = headers?.get("x-human-check") ?? undefined;
  const code = signIn && !header ? "HUMAN_CHECK_REQUIRED" : "HUMAN_CHECK_FAILED";
  try { if (code === "HUMAN_CHECK_FAILED") return verifyHumanCheck(header, ipOf(headers) ?? ""); } catch { /* fall through to the error below */ }
  throw new APIError("BAD_REQUEST", { code, message: code });
}

/** Changing username, email or mobile takes over an account, so staff need a sign-in from the last 10 minutes (audit F-02). */
const FRESH_PATHS = ["/update-user", "/email-otp/request-email-change", "/email-otp/change-email", "/phone-number/verify"];
/** Admin and technician sessions: an absolute maximum after sign-in, so a stolen staff cookie stops working within a day. */
const STAFF_SESSION_MAX_MS = 24 * 3600_000;

/** Customers have no email; Better Auth needs one, so they get a placeholder that can never receive mail. */
export const customerEmail = (phone: string) => `${phone}@customer.invalid`;

/** True when no account has this mobile, or the account that has it is a customer. */
export async function assertCustomerNumber(phone: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { phoneNumber: phone }, select: { role: true } });
  return !user || user.role === "customer";
}

/** Who is changing their username, email or mobile and the value before, read in hooks.before and audited in
 *  hooks.after (keyed by the request body). */
const changing = new WeakMap<object, { userId: string; value: string | null }>();
const CHANGE_AUDIT: Record<string, string> = {
  "/update-user": "account.username_changed", "/email-otp/change-email": "account.email_changed", "/phone-number/verify": "account.mobile_changed",
};

/** Codes are kept as a keyed hash, so nobody who reads the database can use one. The number is part of the key: a hash fits one number only. */
const codeKey = (to: string, code: string) => createHmac("sha256", config.authSecret).update(`code:${to}:${code}`).digest("hex");

let sendMs = 50; // running average of real SMS send times; skipped sends wait about as long (S-07)
const phonePlugin = phoneNumber({
  otpLength: 6,
  expiresIn: 300,
  allowedAttempts: 5,
  phoneNumberValidator: (n) => MOBILE_RE.test(n),
  // A new number that verifies becomes a customer account (role set in databaseHooks.user.create.before).
  signUpOnVerification: { getTempEmail: customerEmail },
  sendOTP: async ({ phoneNumber: to, code }, ctx) => {
    await prisma.verification.updateMany({ where: { identifier: `phone-number-otp-${to}`, value: `${code}:0` }, data: { value: `${codeKey(to, code)}:0` } }); // the plugin stored it readable
    const ip = ipOf(ctx?.headers);
    const owner = await prisma.user.findUnique({ where: { phoneNumber: to }, select: { role: true } });
    // Staff sign in with password (+ TOTP), never by code: no SMS goes to a staff number. A customer's number still gets its
    // code when a technician enters it: a person who is both learns from verify that the number is on their customer account.
    if (owner && owner.role !== "customer") {
      // Same wait and same quota row as a real send, so neither the reply time nor the per-number limits tell the number's owner (S-07).
      try {
        await new Promise((r) => setTimeout(r, sendMs * (0.75 + Math.random() * 0.5)));
        await recordCodeSent(to, ip);
      } finally { endSend(to); }
      return;
    }
    const started = Date.now();
    try {
      await sendSmsCode(to, code);
      sendMs = sendMs * 0.8 + (Date.now() - started) * 0.2;
      await recordCodeSent(to, ip); // only a delivered send counts against the number (audit C-13)
    } finally { endSend(to); }
  },
});

export const auth = betterAuth({
  appName: "Poshtiban PC",
  baseURL: config.baseUrl,
  basePath: "/api/auth",
  secret: config.authSecret,
  trustedOrigins: config.trustedOrigins,
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  emailAndPassword: {
    enabled: true,
    // Sign-up runs only through POST /api/technicians/sign-up (it records policy consent); the
    // public Better Auth route is refused in the hook below.
    minPasswordLength: 12,
    password: { hash: hashPassword, verify: verifyPassword },
    // No session at sign-up, so the library gives a taken email the same answer as a new one (audit N-7); the emailed link signs in.
    autoSignIn: false,
    revokeSessionsOnPasswordReset: true,
    // The reset link reached the mailbox, which is all that email verification proves: the way in for someone who lost the first link.
    onPasswordReset: async ({ user }) => {
      const u = await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true }, select: { phoneNumberVerified: true } });
      if (u.phoneNumberVerified) await promoteWhenContactVerified(user.id);
    },
    // Not awaited: waiting for the mail server would make a known email answer slower than an unknown one.
    sendResetPassword: async ({ user, url }) => {
      sendInBackground(sendEmail(user.email, "بازیابی رمز عبور پشتیبان پی‌سی", `برای گذاشتن رمز تازه، این پیوند را باز کن: ${url}\nاگر این درخواست از طرف تو نبود، این پیام را نادیده بگیر.`));
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url: onApi }) => {
      const url = onApi.replace(config.baseUrl, config.portalUrl); // the link signs in: the cookie belongs to the portal's address, not the website's
      sendInBackground(sendEmail(user.email, "تأیید ایمیل پشتیبان پی‌سی", `برای تأیید ایمیلت، این پیوند را باز کن: ${url}`)); // not awaited, as above
    },
  },
  user: {
    additionalFields: {
      isSenior: { type: "boolean", required: false, defaultValue: false, input: false },
    },
  },
  rateLimit: {
    enabled: config.authRateLimit, window: 60, max: 30,
    customRules: { "/phone-number/send-otp": { window: 3600, max: config.customerCodesPerIpPerHour } },
  },
  // session.cookieCache must stay off (default): the banned-user check in /get-session reads the database on every call and relies on it.
  advanced: {
    ipAddress: { ipAddressHeaders: ["x-forwarded-for"] }, // set from the socket in setup-app.ts
    ...(config.cookieDomain ? { crossSubDomainCookies: { enabled: true, domain: config.cookieDomain } } : {}),
  },
  plugins: [
    // System roles: "admin" and "technician" (new accounts default to technician).
    admin({ defaultRole: "technician", adminRoles: ["admin"] }),
    twoFactor({ issuer: "Poshtiban PC" }),
    phonePlugin,
    // Website → portal without a second code (portal-link.controller.ts): made only by our server, for customers; one use, one minute, stored hashed.
    oneTimeToken({ expiresIn: 1, storeToken: "hashed", disableClientRequest: true }),
    emailOTP({
      storeOTP: { hash: async (otp) => codeKey("email", otp) },
      otpLength: 6, expiresIn: 300, allowedAttempts: 5, changeEmail: { enabled: true },
      sendVerificationOTP: async ({ email, otp, type }) => {
        // Only change-email is reachable; the plugin's other OTP routes are in BLOCKED_PATHS.
        if (type === "change-email") await sendEmail(email, "کد تغییر ایمیل پشتیبان پی‌سی", `کد: ${otp} (۵ دقیقه اعتبار دارد)`);
      },
    }),
    username({
      minUsernameLength: 3, maxUsernameLength: 30,
      usernameNormalization: normalizeUsername, usernameValidator: isValidUsername,
      validationOrder: { username: "post-normalization" },
    }),
  ],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      const overHttp = !!ctx.request;
      // Reading the session ends one that is over (24 hours for staff, a banned account), so no route below still accepts it.
      if (overHttp && ctx.path !== "/get-session" && ctx.headers?.has("cookie")) {
        const session = await getSessionFromHeaders(ctx.headers);
        // a customer's one-time link never replaces a staff sign-in in this browser
        if (session && session.user.role !== "customer" && ctx.path === "/one-time-token/verify") throw new APIError("FORBIDDEN", { message: "STAFF_SIGNED_IN" });
        if (session && PASSWORD_PATHS.includes(ctx.path) && ctx.body) {   // a wrong password here counts like one at sign-in
          const key = lockKey("login", session.user.id);
          if (await lockedNow(LOGIN, key, ipOf(ctx.headers))) throw new APIError("TOO_MANY_REQUESTS", { code: "ACCOUNT_LOCKED", message: "ACCOUNT_LOCKED" });
          tried.set(ctx.body, { kind: LOGIN, key });
        }
      }
      if (BLOCKED_PATHS.some((p) => ctx.path.startsWith(p))) {
        throw new APIError("FORBIDDEN", { message: "Not available" });
      }
      if (overHttp && CHECKED_PATHS.includes(ctx.path)) humanCheck(ctx.headers);
      // "Trust this device" would skip the second step for 30 days; staff always enter the code.
      if (TWO_FACTOR_PATHS.includes(ctx.path) && ctx.body && typeof ctx.body === "object") (ctx.body as { trustDevice?: boolean }).trustDevice = false;
      // Anyone can ask for a verification mail to a registered address; the signed-in technician's resend (portal Verify page) needs no puzzle.
      if (overHttp && ctx.path === "/send-verification-email" && !(await getSessionFromHeaders(ctx.headers))) humanCheck(ctx.headers);
      if (overHttp && FRESH_PATHS.includes(ctx.path)) {
        const current = await getSessionFromHeaders(ctx.headers);
        // The first mobile check (nothing verified yet) is part of onboarding; only changing a verified number needs a fresh sign-in.
        const firstMobileCheck = ctx.path === "/phone-number/verify" && !(current?.user as { phoneNumberVerified?: boolean | null } | undefined)?.phoneNumberVerified;
        if (current && current.user.role !== "customer" && !firstMobileCheck && !isFresh(current.session)) {
          throw new APIError("FORBIDDEN", { code: "FRESH_SIGN_IN_REQUIRED", message: "FRESH_SIGN_IN_REQUIRED" });
        }
      }
      if (ctx.path === "/sign-up/email" && overHttp) {
        throw new APIError("FORBIDDEN", { message: "USE_TECHNICIAN_SIGN_UP" });
      }
      if (ctx.path === "/sign-in/username") {
        // The plugin checks this un-normalized; normalize first so «SARA_K» and «علي» find «sara_k» and «علی».
        const name = normalizeUsername(String(ctx.body?.username ?? ""));
        // Bad format gets the same answer as a wrong password (the plugin would answer 422 and hint at the rules).
        if (ctx.path === "/sign-in/username" && !isValidUsername(name)) {
          throw APIError.from("UNAUTHORIZED", USERNAME_ERROR_CODES.INVALID_USERNAME_OR_PASSWORD);
        }
        if (ctx.body) ctx.body.username = name;
      }
      if (ctx.path === "/sign-in/email" || ctx.path === "/sign-in/username" || TWO_FACTOR_PATHS.includes(ctx.path)) {
        const second = TWO_FACTOR_PATHS.includes(ctx.path);
        const key = second ? await secondStepKey(ctx) : await loginKey(ctx.path, ctx.body);
        if (key && ctx.body) tried.set(ctx.body, { kind: second ? SECOND_STEP : LOGIN, key });
        if (key && await lockedNow(second ? SECOND_STEP : LOGIN, key, ipOf(ctx.headers))) throw new APIError("TOO_MANY_REQUESTS", { code: "ACCOUNT_LOCKED", message: "ACCOUNT_LOCKED" });
        // After 3 wrong passwords from one address, the next password try needs a solved check (the header is spent only then).
        // Before its emailed link is opened, a new technician account answers every password like a wrong one: otherwise signing up and
        // then signing in would tell whether the email was free. The random password takes the normal path (same hash time, same lock).
        if (!second && ctx.body && await awaitsEmailLink(ctx.path, ctx.body)) ctx.body.password = randomUUID();
        if (key && !second && overHttp && await failureCount(key, ipOf(ctx.headers) ?? "") >= 3) humanCheck(ctx.headers, true);
      }
      if (ctx.path === "/update-user" && overHttp) {
        // Name (and image) change only through a change request (T-2); this route is for the username alone.
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (Object.keys(body).some((k) => k !== "username" && k !== "displayUsername")) {
          throw new APIError("FORBIDDEN", { message: "NAME_BY_CHANGE_REQUEST" });
        }
        const typed = typeof body.username === "string" ? body.username.trim() : null;
        // displayUsername is the typed form of the same username, never free text (spec §5); null would clear it.
        if (typed === null || (body.displayUsername !== undefined
          && (typeof body.displayUsername !== "string" || normalizeUsername(body.displayUsername) !== normalizeUsername(typed)))) {
          throw new APIError("BAD_REQUEST", { message: "INVALID_USERNAME" });
        }
        body.username = typed;
        body.displayUsername = typeof body.displayUsername === "string" ? body.displayUsername.trim() : typed;
        const session = await getSessionFromHeaders(ctx.headers);
        if (session) changing.set(body, { userId: session.user.id, value: (session.user as { username?: string | null }).username ?? null });
      }
      if (ctx.path === "/email-otp/request-email-change" || ctx.path === "/email-otp/change-email") {
        const session = await getSessionFromHeaders(ctx.headers);
        // A customer's placeholder email is derived from their number; it is their identity, not a mailbox.
        if (session?.user.role === "customer") throw new APIError("FORBIDDEN", { message: "CUSTOMER_EMAIL_FIXED" });
        if (String(ctx.body?.newEmail ?? "").trim().toLowerCase().endsWith("@customer.invalid")) {
          throw new APIError("BAD_REQUEST", { message: "INVALID_EMAIL" });
        }
        if (session && ctx.body && ctx.path === "/email-otp/change-email") changing.set(ctx.body, { userId: session.user.id, value: session.user.email });
      }
      // The spec signs out every other session on a password change; the client cannot opt out.
      if (ctx.path === "/change-password" && ctx.body) ctx.body.revokeOtherSessions = true;
      if (ctx.path === "/phone-number/send-otp" && overHttp) {
        // Per-number limit for everyone, signed in or not (customer accounts are free). Staff numbers pass here too
        // (same reply); sendOTP skips them.
        const n = String(ctx.body?.phoneNumber ?? "");
        if (MOBILE_RE.test(n)) { await checkCodeLimit(n, ipOf(ctx.headers)); beginSend(n); }
      }
      if (ctx.path === "/phone-number/verify") {
        const session = await getSessionFromHeaders(ctx.headers);
        if (session) {
          // Signed in (technician mobile check): only updating the own number, never a sign-in.
          if (ctx.body?.updatePhoneNumber !== true) throw new APIError("FORBIDDEN", { message: "updatePhoneNumber required" });
          // A customer's number is their identity (placeholder email is derived from it); changing it would strand the old number.
          if (session.user.role === "customer") throw new APIError("FORBIDDEN", { message: "CUSTOMER_NUMBER_FIXED" });
          changing.set(ctx.body, { userId: session.user.id, value: (session.user as { phoneNumber?: string | null }).phoneNumber ?? null });
        } else if (!(await assertCustomerNumber(String(ctx.body?.phoneNumber ?? "")))) {
          // Verify without updatePhoneNumber signs in whoever owns the number; for staff that would skip
          // password + TOTP. A code that can never match lets the plugin answer as for any number (no code sent, wrong, too many tries).
          ctx.body.code = "never";
          return;
        }
        if (ctx.body) ctx.body.code = codeKey(String(ctx.body.phoneNumber ?? ""), String(ctx.body.code ?? ""));
      }
      if (!ctx.path.startsWith("/admin/")) return;
      // Better Auth's own /admin/* endpoints bypass Nest guards and the portal uses none of them: refuse over HTTP.
      // Internal auth.api.* calls (CLI, seed) have no request and keep working.
      if (overHttp) throw new APIError("FORBIDDEN", { message: "Not available" });
    }),
    after: createAuthMiddleware(async (ctx) => {
      const returned = ctx.context.returned;
      if (ctx.path === "/get-session") {
        // Better Auth refuses a banned user at sign-in only; a session that was already open must stop working at once.
        const u = (returned as { user?: { id?: string; banned?: boolean | null; banExpires?: Date | string | null } } | null)?.user;
        if (u?.banned && (!u.banExpires || new Date(u.banExpires).getTime() > Date.now())) {
          await prisma.session.deleteMany({ where: { userId: u.id } });
          return ctx.json(null);
        }
        // Staff sessions end STAFF_SESSION_MAX_MS after sign-in even when used every day (customers keep the 7-day rolling session).
        const s = (returned as { session?: { id?: string; createdAt?: Date | string } } | null)?.session;
        if (u && s?.id && (u as { role?: string | null }).role !== "customer" && s.createdAt && Date.now() - new Date(s.createdAt).getTime() > STAFF_SESSION_MAX_MS) {
          await prisma.session.deleteMany({ where: { id: s.id } });
          return ctx.json(null);
        }
      }
      if (PASSWORD_PATHS.includes(ctx.path)) {
        const attempt = ctx.body ? tried.get(ctx.body) : undefined;
        if (attempt && (returned as APIError | undefined)?.body?.code === "INVALID_PASSWORD") await recordFailure(attempt.kind, attempt.key, ipOf(ctx.headers));
      }
      const was = ctx.body ? changing.get(ctx.body) : undefined;
      if (ctx.path === "/sign-in/email" || ctx.path === "/sign-in/username" || TWO_FACTOR_PATHS.includes(ctx.path)) {
        const attempt = ctx.body ? tried.get(ctx.body) : undefined; // the account was found before the try (a second-step cookie is spent after it)
        if (attempt && (returned as APIError | undefined)?.statusCode === 401) await recordFailure(attempt.kind, attempt.key, ipOf(ctx.headers));
        else if (attempt && !(returned instanceof Error)) await recordSuccess(attempt.kind, attempt.key, ipOf(ctx.headers));
      }
      if (returned instanceof Error) {
        // A number another account owns. Only reached with the right code (the plugin's own checks come first), which
        // only the phone's holder receives, so saying so reveals nothing; missing codes and spent tries still answer
        // as for any free number.
        if (was && ctx.path === "/phone-number/verify" && (returned as APIError).body?.code === "PHONE_NUMBER_EXIST") {
          const phoneNumber = String(ctx.body.phoneNumber);
          const owner = await prisma.user.findFirst({ where: { phoneNumber }, select: { id: true } });
          await writeAudit({ action: "account.mobile_conflict", actorId: was.userId, target: was.userId, details: { phoneNumber, ownerId: owner?.id ?? null } });
          throw new APIError("BAD_REQUEST", { code: "MOBILE_TAKEN", message: "MOBILE_TAKEN" });
        }
        return;
      }
      if (ctx.path === "/change-password") {
        const id = (returned as { user?: { id?: string } } | undefined)?.user?.id;
        if (id) await writeAudit({ action: "account.password_changed", actorId: id, target: id });
        return;
      }
      if (!was || !CHANGE_AUDIT[ctx.path]) return;
      const to = ctx.path === "/update-user" ? normalizeUsername(String(ctx.body.username))
        : ctx.path === "/email-otp/change-email" ? String(ctx.body.newEmail).toLowerCase() : String(ctx.body.phoneNumber);
      if (was.value === to) return;
      await writeAudit({ action: CHANGE_AUDIT[ctx.path], actorId: was.userId, target: was.userId, details: { from: was.value, to } });
      if (ctx.path === "/email-otp/change-email" && was.value) {
        // The change is done and audited; a failed courtesy notice must not make the answer an error (log without address or code).
        try {
          await sendEmail(was.value, "ایمیل حسابت عوض شد",
            "ایمیل حساب پشتیبان پی‌سی تو عوض شد. اگر این کار را خودت نکردی، همین حالا رمز عبورت را عوض کن و به ما خبر بده.");
        } catch { console.error("email change notice failed"); }
      }
    }),
  },
  databaseHooks: {
    session: {
      create: {
        after: async (session) => {
          await writeAudit({ action: "auth.sign_in", actorId: session.userId, ip: session.ipAddress ?? null });
          // Q-S5-2: every sign-in starts as "away"; the technician switches to available in the portal.
          await prisma.technicianPresence.updateMany({ where: { userId: session.userId }, data: { available: false } });
          const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { role: true } });
          if (user?.role === "customer") {
            await prisma.customerProfile.upsert({ where: { userId: session.userId }, create: { userId: session.userId }, update: { lastActiveAt: new Date() } });
            await writeAudit({ action: "customer.signed_in", actorId: session.userId, ip: session.ipAddress ?? null });
          }
        },
      },
    },
    user: {
      create: {
        before: async (user, ctx) => {
          if (!user.email.endsWith("@customer.invalid")) return;
          // Only the SMS-code sign-up may create a customer; a technician sign-up cannot take a customer's placeholder.
          if (ctx?.path !== "/phone-number/verify") throw new APIError("BAD_REQUEST", { message: "INVALID_EMAIL" });
          return { data: { ...user, role: "customer" } };
        },
      },
      update: {
        // Email and mobile verification both update the user row; when both are done the application opens.
        after: async (user) => {
          const u = user as typeof user & { phoneNumberVerified?: boolean | null };
          if (u.emailVerified && u.phoneNumberVerified) await promoteWhenContactVerified(u.id);
        },
      },
    },
  },
});

/** The account and kind of a sign-in or second-step try, read in hooks.before and used in hooks.after (keyed by the request body). */
const tried = new WeakMap<object, { kind: LockKind; key: string }>();
/** Signed-in routes that check the current password. */
const PASSWORD_PATHS = ["/verify-password", "/change-password", "/two-factor/enable", "/two-factor/disable", "/two-factor/get-totp-uri", "/two-factor/generate-backup-codes"];
const TWO_FACTOR_PATHS = ["/two-factor/verify-totp", "/two-factor/verify-backup-code"];

async function awaitsEmailLink(path: string, body: Record<string, unknown>): Promise<boolean> {
  const where = path === "/sign-in/email" ? { email: String(body.email ?? "").trim().toLowerCase() } : { username: String(body.username ?? "") };
  return !!(await prisma.user.findFirst({ where: { ...where, role: "technician", emailVerified: false }, select: { id: true } }));
}

async function loginKey(path: string, body: Record<string, unknown> | undefined): Promise<string | null> {
  const email = path === "/sign-in/email" ? String(body?.email ?? "").trim().toLowerCase() : null;
  const name = path === "/sign-in/username" ? String(body?.username ?? "") : null;
  if (!email && !name) return null;
  const user = email ? await prisma.user.findUnique({ where: { email }, select: { id: true } })
    : await prisma.user.findFirst({ where: { username: name! }, select: { id: true } });
  return lockKey("login", user?.id ?? email ?? name!);
}

/** The account a second-step try is for: the signed-in user, else the one the password step set in its signed cookie. */
async function secondStepKey(ctx: { headers?: Headers; context: { createAuthCookie: (n: string) => { name: string }; secret: string; internalAdapter: { findVerificationValue: (id: string) => Promise<{ value: string } | null> } }; getSignedCookie: (n: string, s: string) => Promise<string | false | null | undefined> }): Promise<string | null> {
  const session = await getSessionFromHeaders(ctx.headers);
  if (session) return lockKey("second", session.user.id);
  const id = await ctx.getSignedCookie(ctx.context.createAuthCookie("two_factor").name, ctx.context.secret);
  const row = id ? await ctx.context.internalAdapter.findVerificationValue(id) : null;
  return row ? lockKey("second", row.value) : null;
}

/** The requester address that setup-app.ts puts in x-forwarded-for (from the socket, never from the client). */
function ipOf(headers: Headers | undefined): string | null {
  return headers?.get("x-forwarded-for")?.split(",")[0].trim() || null;
}

async function getSessionFromHeaders(headers: Headers | undefined) {
  if (!headers) return null;
  return auth.api.getSession({ headers });
}
