import { HttpException } from "@nestjs/common";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { admin, emailOTP, oneTimeToken, phoneNumber, twoFactor, username } from "better-auth/plugins";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { sendEmail, sendSmsCode } from "../messaging/messaging.js";
import { promoteWhenContactVerified } from "../applications/transitions.js";
import { beginSend, checkCodeLimit, endSend, recordCodeSent } from "../customers/code-limit.js";
import { acting } from "./acting.js";
import { checkPassword } from "./check-password.js";
import { codeKey, customerEmail, humanCheck, ipOf, MOBILE_RE } from "./codes.js";
import { changeNumber, endResets, realEmail, tellNumberChanged, tellPasswordChanged } from "./number-change.js";
import { hashPassword, verifyPassword } from "./password.js";
import { isFresh } from "./fresh.js";
import { forgetOwner, inside, isBlocked, ownerOf, STAFF_SESSION_MAX_MS } from "./inside.js";
import { type LockKind, LOGIN, lockedNow, lockKey, recordFailure, recordSuccess, SECOND_STEP } from "./lockout.js";
import { arriveWith, endLinked } from "./linked.js";
import { login } from "./login.js";
import { passwordReset } from "./reset.js";
import { accountOf, add, isFull, parse, type Proof, setupOnly } from "./proofs.js";
import { isValidUsername, normalizeUsername } from "./username.js";

/** A mail sent after the reply: a failure is logged without the address, never shown to the requester. */
function sendInBackground(p: Promise<void>): void {
  p.catch((e: unknown) => console.error("email send failed:", e instanceof Error ? e.name : "error"));
}

// Endpoints from Better Auth plugins that this project does not use: they would allow
// password-less sign-in (phone or email OTP) or bypass the technician rules of an application. Email OTP is only for
// changing the email. Admins cannot rename accounts either: names change only by change request (T-2).
const BLOCKED_PATHS = ["/sign-in/phone-number", "/phone-number/request-password-reset", "/phone-number/reset-password",
  "/email-otp/send-verification-otp", "/email-otp/verify-email", "/email-otp/check-verification-otp",
  "/email-otp/request-password-reset", "/email-otp/reset-password", "/sign-in/email-otp", "/forget-password/email-otp",
  "/admin/update-user",
  // One login for everybody: login.ts. The library's own sign-ins would open a session with the password alone.
  "/sign-in/email", "/sign-in/username", "/two-factor/send-otp", "/two-factor/verify-otp",
  // Answered anyone, unlimited by the human check: a list of staff usernames (S-06). Choosing one (update-user) says "taken" to a signed-in person only.
  "/is-username-available"];

/** Anyone can call these and each one sends an SMS or email: they need a solved human check. */
const CHECKED_PATHS = ["/phone-number/send-otp", "/email-otp/request-email-change"];
/** Codes to a new email per account and rolling 24 hours: customer accounts are free, so they must not become a way to fill mailboxes. */
const EMAIL_CODES_PER_DAY = 10;

/** What a sign-in that isn't full yet may still reach (proofs.ts): going on, going out, and what is open to a visitor too. Everything else is closed. */
const ANY_SIGN_IN = ["/login/", "/reset/", "/inside/leave", "/get-session", "/sign-out", "/one-time-token/verify", "/phone-number/send-otp", "/verify-email", "/send-verification-email", "/reset-password", "/ok", "/error"];
/** What a worker without a second way may reach with the password alone. */
const SETUP = ["/two-factor/enable", "/two-factor/verify-totp", "/phone-number/verify"];

/** What takes over an account or makes it less safe needs a sign-in from the last 10 minutes (audit F-02). */
const FRESH_PATHS = ["/change-password", "/two-factor/enable", "/two-factor/disable", "/two-factor/generate-backup-codes", "/update-user", "/email-otp/request-email-change", "/email-otp/change-email", "/phone-number/verify"];

/** Who is changing their username, email or mobile and the value before, read in hooks.before and audited in
 *  hooks.after (keyed by the request body). */
const changing = new WeakMap<object, { userId: string; value: string | null; confirmed?: boolean }>();
const CHANGE_AUDIT: Record<string, string> = {
  "/update-user": "account.username_changed", "/email-otp/change-email": "account.email_changed", "/phone-number/verify": "account.mobile_changed",
};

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
    try {
      await sendSmsCode(to, code);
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
    // Nobody signs up with an email: accounts start with an SMS code, and the public route is refused in the hook below.
    minPasswordLength: 12,
    password: { hash: hashPassword, verify: verifyPassword },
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
    autoSignInAfterVerification: false, // whoever opens the mail has only shown that the address works
    sendVerificationEmail: async ({ user, url: onApi }) => {
      const url = onApi.replace(config.baseUrl, config.portalUrl);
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
    customRules: { "/login/prove": { window: 10, max: 10 } /* two steps each, and offices share one address; wrong tries lock in lockout.ts */, "/login/send": { window: 3600, max: config.customerCodesPerIpPerHour }, "/reset/prove": { window: 10, max: 10 }, "/reset/send": { window: 3600, max: config.customerCodesPerIpPerHour }, "/phone-number/send-otp": { window: 3600, max: config.customerCodesPerIpPerHour } },
  },
  session: { additionalFields: { proofs: { type: "string", required: false, defaultValue: "", input: false } /* proofs.ts */, fromSessionId: { type: "string", required: false, input: false } /* linked.ts */ } },
  // session.cookieCache must stay off (default): the banned-user check in /get-session reads the database on every call and relies on it.
  advanced: {
    ipAddress: { ipAddressHeaders: ["x-forwarded-for"] }, // set from the socket in setup-app.ts
    ...(config.cookieDomain ? { crossSubDomainCookies: { enabled: true, domain: config.cookieDomain } } : {}),
  },
  plugins: [
    // System roles: "admin" and "technician" (new accounts are customers; approval makes a technician).
    admin({ defaultRole: "customer", adminRoles: ["admin"] }),
    twoFactor({ issuer: "Poshtiban PC" }),
    login(),
    inside(),
    passwordReset(),
    phonePlugin,
    // Website → portal without a second code (portal-link.controller.ts): made only by our server; one use, one minute, stored hashed.
    oneTimeToken({ expiresIn: 1, storeToken: "hashed", disableClientRequest: true, disableSetSessionCookie: true /* hooks.after decides which sign-in stays */ }),
    emailOTP({
      storeOTP: { hash: async (otp) => codeKey("email", otp) },
      otpLength: 6, expiresIn: 300, allowedAttempts: 5, changeEmail: { enabled: true },
      sendVerificationOTP: async ({ email, otp, type }) => {
        // Only change-email is reachable; the plugin's other OTP routes are in BLOCKED_PATHS.
        // Not awaited, as above: a taken address sends nothing and must not answer faster.
        if (type === "change-email") sendInBackground(sendEmail(email, "کد تغییر ایمیل پشتیبان پی‌سی", `کد: ${otp} (۵ دقیقه اعتبار دارد)`));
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
        // an owner inside another account: only the way back. Signing out, passwords, numbers and emails belong to the person
        if (session?.session.impersonatedBy && ctx.path !== "/inside/leave") throw new APIError("FORBIDDEN", { code: "INSIDE_CLOSED", message: "INSIDE_CLOSED" });
        // the default is closed: an SMS code alone must not change a worker's email, password or number
        if (session && !ANY_SIGN_IN.some((p) => ctx.path.startsWith(p))) {
          const a = await accountOf(session.user.id), proofs = (session.session as { proofs?: string }).proofs;
          if (!a || !(isFull(a, proofs) || (setupOnly(a, proofs) && SETUP.includes(ctx.path)))) throw new APIError("FORBIDDEN", { code: "MORE_PROOF", message: "MORE_PROOF" });
        }
        // a customer's one-time link never replaces a staff sign-in in this browser
        if (session && session.user.role !== "customer" && ctx.path === "/one-time-token/verify") throw new APIError("FORBIDDEN", { message: "STAFF_SIGNED_IN" });
        if (session && ctx.path === "/sign-out") await endLinked(session.session);
        if (session && PASSWORD_PATHS.includes(ctx.path) && ctx.body) {   // a wrong password here counts like one at sign-in
          const key = lockKey("login", session.user.id);
          if (await lockedNow(LOGIN, key, ipOf(ctx.headers))) throw new APIError("TOO_MANY_REQUESTS", { code: "ACCOUNT_LOCKED", message: "ACCOUNT_LOCKED" });
          tried.set(ctx.body, { kind: LOGIN, key });
        }
      }
      if (BLOCKED_PATHS.some((p) => ctx.path.startsWith(p))) {
        throw new APIError("FORBIDDEN", { message: "Not available" });
      }
      // Forgotten password: reset.ts. A link would open an owner's account with the email alone; the office still mails one to new staff (people.controller.ts).
      if (overHttp && ctx.path === "/request-password-reset") throw new APIError("FORBIDDEN", { message: "Not available" });
      if (overHttp && CHECKED_PATHS.includes(ctx.path)) humanCheck(ctx.headers);
      // "Trust this device" would skip the second step for 30 days; staff always enter the code.
      if (TWO_FACTOR_PATHS.includes(ctx.path) && ctx.body && typeof ctx.body === "object") (ctx.body as { trustDevice?: boolean }).trustDevice = false;
      // Anyone can ask for a verification mail to a registered address; the signed-in technician's resend (portal Verify page) needs no puzzle.
      if (overHttp && ctx.path === "/send-verification-email" && !(await getSessionFromHeaders(ctx.headers))) humanCheck(ctx.headers);
      if (overHttp && FRESH_PATHS.includes(ctx.path)) {
        const current = await getSessionFromHeaders(ctx.headers);
        // The first mobile check (nothing verified yet) is part of onboarding; only changing a verified number needs a fresh sign-in.
        const firstMobileCheck = ctx.path === "/phone-number/verify" && !(current?.user as { phoneNumberVerified?: boolean | null } | undefined)?.phoneNumberVerified;
        if (current && !firstMobileCheck && !isFresh(current.session)) {
          throw new APIError("FORBIDDEN", { code: "FRESH_SIGN_IN_REQUIRED", message: "FRESH_SIGN_IN_REQUIRED" });
        }
      }
      if (overHttp && ctx.path.startsWith("/email-otp/")) {   // the email resets the password, so an SMS code alone must not choose a new one
        const session = await getSessionFromHeaders(ctx.headers), proofs = parse((session?.session as { proofs?: string } | undefined)?.proofs);
        if (session && !proofs.includes("password") && !proofs.includes("app") && await prisma.account.count({ where: { userId: session.user.id, providerId: "credential", password: { not: null } } })) {
          const password = (ctx.body as { password?: unknown } | undefined)?.password;
          if (password === undefined) throw new APIError("FORBIDDEN", { code: "PASSWORD_FOR_EMAIL", message: "PASSWORD_FOR_EMAIL" });
          await checkPassword(session.user.id, password, ipOf(ctx.headers)).catch((e: unknown) => {
            if (!(e instanceof HttpException)) throw e;
            throw new APIError(e.getStatus() === 429 ? "TOO_MANY_REQUESTS" : "BAD_REQUEST", { code: e.message, message: e.message });
          });
        }
      }
      if (ctx.path === "/two-factor/disable" || ctx.path === "/two-factor/enable") {
        const session = await getSessionFromHeaders(ctx.headers), userId = session?.user.id, a = userId ? await accountOf(userId) : null;
        // an owner signs in with the app only (proofs.ts): without it nobody could let them in again. Another worker keeps a second way, and a way back without the app: the email.
        const no = ctx.path === "/two-factor/enable" ? (a && !(await prisma.account.count({ where: { userId, providerId: "credential" } })) ? "PASSWORD_FIRST" : null)
          : a?.owner ? "OWNER_NEEDS_APP" : a?.worker && a.app && !a.phone ? "WORKER_NEEDS_STEP" : a?.worker && a.app && !a.email ? "LAST_WAY"
          // SMS is what remains: it must have arrived in this sign-in, or a dead number would lock them out
          : a?.app && a.phone && (a.worker || a.smsOn) && !parse((session?.session as { proofs?: string } | undefined)?.proofs).includes("sms") ? "SMS_FIRST" : null;
        if (no) throw new APIError("FORBIDDEN", { code: no, message: no });
      }
      if (ctx.path === "/sign-up/email" && overHttp) {
        throw new APIError("FORBIDDEN", { message: "USE_TECHNICIAN_SIGN_UP" });
      }
      if (TWO_FACTOR_PATHS.includes(ctx.path)) {
        const session = await getSessionFromHeaders(ctx.headers);
        if (!session) throw new APIError("FORBIDDEN", { message: "Not available" }); // signing in with an app code: login.ts
        const key = lockKey("second", session.user.id);
        if (ctx.body) tried.set(ctx.body, { kind: SECOND_STEP, key });
        if (await lockedNow(SECOND_STEP, key, ipOf(ctx.headers))) throw new APIError("TOO_MANY_REQUESTS", { code: "ACCOUNT_LOCKED", message: "ACCOUNT_LOCKED" });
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
        if (String(ctx.body?.newEmail ?? "").trim().toLowerCase().endsWith("@customer.invalid")) {
          throw new APIError("BAD_REQUEST", { message: "INVALID_EMAIL" });
        }
        if (session && ctx.body && ctx.path === "/email-otp/change-email") changing.set(ctx.body, { userId: session.user.id, value: realEmail(session.user.email) });
        if (session && ctx.path === "/email-otp/request-email-change") {
          if (String(ctx.body?.newEmail ?? "").trim().toLowerCase() === session.user.email) throw new APIError("BAD_REQUEST", { code: "EMAIL_SAME", message: "EMAIL_SAME" });
          const sent = { action: "account.email_code_asked", actorId: session.user.id };
          if (await prisma.auditLog.count({ where: { ...sent, createdAt: { gte: new Date(Date.now() - 86_400_000) } } }) >= EMAIL_CODES_PER_DAY) throw new APIError("TOO_MANY_REQUESTS", { code: "TOO_MANY_CODES", message: "TOO_MANY_CODES" });
          await writeAudit(sent); // counted for a taken address too, so the answers stay the same
        }
      }
      // The spec signs out every other session on a password change; the client cannot opt out.
      if (ctx.path === "/change-password" && ctx.body) ctx.body.revokeOtherSessions = true;
      if (ctx.path === "/phone-number/send-otp" && overHttp) {
        // Per-number limit for everyone, signed in or not (customer accounts are free). Workers' numbers too: they
        // sign in on the website the same way.
        const n = String(ctx.body?.phoneNumber ?? "");
        if (MOBILE_RE.test(n)) { await checkCodeLimit(n, ipOf(ctx.headers)); beginSend(n); }
      }
      if (ctx.path === "/phone-number/verify") {
        const session = await getSessionFromHeaders(ctx.headers);
        if (session) {
          // Signed in: only updating the own number, never a sign-in.
          if (ctx.body?.updatePhoneNumber !== true) throw new APIError("FORBIDDEN", { message: "updatePhoneNumber required" });
          const had = session.user as { phoneNumber?: string | null; phoneNumberVerified?: boolean | null };
          changing.set(ctx.body, { userId: session.user.id, value: had.phoneNumber ?? null, confirmed: !!had.phoneNumberVerified });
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
      if (ctx.path === "/one-time-token/verify" && !(returned instanceof Error)) {
        const arrived = returned as Parameters<typeof setSessionCookie>[1], had = await getSessionFromHeaders(ctx.headers);
        if (isBlocked(arrived.user as Parameters<typeof isBlocked>[0])) throw new APIError("FORBIDDEN", { message: "Not available" }); // before anybody else's sign-in ends for it
        if (!await arriveWith(arrived.session, had?.session)) await setSessionCookie(ctx, arrived);
        forgetOwner(ctx);
        return ctx.json({ status: true });
      }
      if (ctx.path === "/sign-out" || (ctx.context.newSession && ctx.path !== "/get-session" && !ctx.path.startsWith("/inside/"))) forgetOwner(ctx);
      if (ctx.path === "/get-session") {
        // Better Auth refuses a banned user at sign-in only; a session that was already open must stop working at once.
        const u = (returned as { user?: { id?: string; banned?: boolean | null; banExpires?: Date | string | null } } | null)?.user;
        if (u && isBlocked(u)) {
          await prisma.session.deleteMany({ where: { userId: u.id } });
          return ctx.json(null);
        }
        // Staff sessions end STAFF_SESSION_MAX_MS after sign-in even when used every day (customers keep the 7-day rolling session).
        const s = (returned as { session?: { id?: string; createdAt?: Date | string; impersonatedBy?: string | null } } | null)?.session;
        if (u?.id && s?.id && s.createdAt && Date.now() - new Date(s.createdAt).getTime() > STAFF_SESSION_MAX_MS
          && ((u as { role?: string | null }).role !== "customer" || (await accountOf(u.id))?.worker)) {
          await prisma.session.deleteMany({ where: { id: s.id } });
          return ctx.json(null);
        }
        if (u?.id && s?.impersonatedBy) {
          const owner = await ownerOf({ impersonatedBy: s.impersonatedBy, createdAt: s.createdAt!, userId: u.id }), store = acting.getStore();
          if (!owner) {
            await prisma.session.deleteMany({ where: { id: s.id } });
            return ctx.json(null);
          }
          if (store) store.inside = { ownerId: owner.id, holderId: u.id };
        }
      }
      if (PASSWORD_PATHS.includes(ctx.path)) {
        const attempt = ctx.body ? tried.get(ctx.body) : undefined;
        if (attempt && (returned as APIError | undefined)?.body?.code === "INVALID_PASSWORD") await recordFailure(attempt.kind, attempt.key, ipOf(ctx.headers));
      }
      const was = ctx.body ? changing.get(ctx.body) : undefined;
      if (TWO_FACTOR_PATHS.includes(ctx.path)) {
        const attempt = ctx.body ? tried.get(ctx.body) : undefined;
        if (attempt && (returned as APIError | undefined)?.statusCode === 401) await recordFailure(attempt.kind, attempt.key, ipOf(ctx.headers));
        else if (attempt && !(returned instanceof Error)) await recordSuccess(attempt.kind, attempt.key, ipOf(ctx.headers));
      }
      if (returned instanceof Error) {
        // Only reached with the right code, which only the mailbox's owner has.
        if (ctx.path === "/email-otp/change-email" && (returned as APIError).body?.message === "Email already in use") throw new APIError("BAD_REQUEST", { code: "EMAIL_IN_USE", message: "EMAIL_IN_USE" });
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
      // a worker who confirms their number has proven it for this sign-in too
      if (ctx.path === "/phone-number/verify" && was) await prisma.session.updateMany({ where: { id: sessionOf(ctx)?.id ?? "" }, data: { proofs: add(sessionOf(ctx)?.proofs, "sms") } });
      if (ctx.path === "/change-password") {
        const id = (returned as { user?: { id?: string } } | undefined)?.user?.id;
        if (id) { await writeAudit({ action: "account.password_changed", actorId: id, target: id }); await endResets(id); await tellPasswordChanged(id); }
        return;
      }
      if (!was || !CHANGE_AUDIT[ctx.path]) return;
      const to = ctx.path === "/update-user" ? normalizeUsername(String(ctx.body.username))
        : ctx.path === "/email-otp/change-email" ? String(ctx.body.newEmail).toLowerCase() : String(ctx.body.phoneNumber);
      if (was.value === to) return;
      await writeAudit({ action: CHANGE_AUDIT[ctx.path], actorId: was.userId, target: was.userId, details: { from: was.value, to } });
      if (ctx.path === "/phone-number/verify" && was.value && was.confirmed) await tellNumberChanged(was.userId, was.value);
      if (ctx.path === "/email-otp/change-email") await endResets(was.userId);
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
        /** login.ts says itself what was proven. The library makes a session in a few other places: it keeps what the one before it had, plus what this step proved. */
        before: async (session, ctx) => {
          if ((session as { proofs?: string }).proofs || !ctx) return;
          const more: Record<string, Proof[]> = { "/phone-number/verify": ["sms"], "/verify-email": ["link"], "/two-factor/verify-totp": ["app"], "/change-password": ["password"] };
          const old = sessionOf(ctx), same = old?.userId === session.userId ? old.proofs : "";
          return { data: { ...session, proofs: add(same, ...(more[ctx.path ?? ""] ?? [])) } };
        },
        after: async (session) => {
          if ((session as { impersonatedBy?: string | null }).impersonatedBy) return; // an owner went in (inside.ts): the person didn't sign in
          await writeAudit({ action: "auth.sign_in", actorId: session.userId, ip: session.ipAddress ?? null });
          // Q-S5-2: every sign-in starts as "away"; the technician switches to available in the portal.
          // Not for a worker's SMS code on the website: that one opens no work, so it must not take them out of it either.
          const a = await accountOf(session.userId);
          if (a && isFull(a, (session as { proofs?: string }).proofs)) await prisma.technicianPresence.updateMany({ where: { userId: session.userId }, data: { available: false } });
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
          // Only the SMS code may create a customer; no other way takes the placeholder of one.
          if (ctx?.path !== "/phone-number/verify" && ctx?.path !== "/login/prove") throw new APIError("BAD_REQUEST", { message: "INVALID_EMAIL" });
          return { data: { ...user, role: "customer" } };
        },
      },
      update: {
        /** The library only sets the number here; what belongs to it moves in the same moment (number-change.ts). */
        before: async (user, ctx) => {
          const to = (user as { phoneNumber?: string | null }).phoneNumber, session = ctx ? sessionOf(ctx) : undefined;
          if (!to || !session || ctx?.path !== "/phone-number/verify") return;
          await changeNumber(session.userId, to, session.id);
          return { data: { phoneNumber: undefined, phoneNumberVerified: undefined } }; // written already; again, outside that transaction, it could undo a second change
        },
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

/** The sign-in this request came with, as the library read it. */
const sessionOf = (ctx: { context?: { session?: { session: object } | null } }) => ctx.context?.session?.session as { id: string; userId: string; proofs?: string } | undefined;

async function getSessionFromHeaders(headers: Headers | undefined) {
  if (!headers) return null;
  return auth.api.getSession({ headers });
}
