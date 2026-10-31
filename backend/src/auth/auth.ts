import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { admin, phoneNumber, twoFactor, username, USERNAME_ERROR_CODES } from "better-auth/plugins";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { sendEmail, sendSmsCode } from "../messaging/messaging.js";
import { promoteWhenContactVerified } from "../applications/transitions.js";
import { checkCodeLimit } from "../customers/code-limit.js";
import { isValidUsername, normalizeUsername } from "./username.js";

/** Iranian mobile numbers, Latin digits (the portal converts Persian digits before sending). */
export const MOBILE_RE = /^09\d{9}$/;

// Endpoints from Better Auth plugins that this project does not use: they would allow
// password-less sign-in (phone OTP) or bypass the technician sign-up rules.
const BLOCKED_PATHS = ["/sign-in/phone-number", "/phone-number/request-password-reset", "/phone-number/reset-password"];

/** Customers have no email; Better Auth needs one, so they get a placeholder that can never receive mail. */
export const customerEmail = (phone: string) => `${phone}@customer.invalid`;

/** True when no account has this mobile, or the account that has it is a customer. */
export async function assertCustomerNumber(phone: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { phoneNumber: phone }, select: { role: true } });
  return !user || user.role === "customer";
}

/** The username before an /update-user call, read in hooks.before and audited in hooks.after (keyed by the request body). */
const usernameBefore = new WeakMap<object, string | null>();

const phonePlugin = phoneNumber({
  otpLength: 6,
  expiresIn: 300,
  allowedAttempts: 5,
  phoneNumberValidator: (n) => MOBILE_RE.test(n),
  // A new number that verifies becomes a customer account (role set in databaseHooks.user.create.before).
  signUpOnVerification: { getTempEmail: customerEmail },
  sendOTP: async ({ phoneNumber: to, code }) => {
    // Staff sign in with password (+ TOTP), never by code: no SMS goes to a staff number. The reply is the same.
    if (!(await assertCustomerNumber(to))) return;
    await sendSmsCode(to, code);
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
    sendResetPassword: async ({ user, url }) => {
      await sendEmail(user.email, "Reset your password", url);
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    sendVerificationEmail: async ({ user, url }) => {
      await sendEmail(user.email, "Verify your email", url);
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
  advanced: {
    ipAddress: { ipAddressHeaders: ["x-forwarded-for"] }, // set from the socket in setup-app.ts
    ...(config.cookieDomain ? { crossSubDomainCookies: { enabled: true, domain: config.cookieDomain } } : {}),
  },
  plugins: [
    // System roles: "admin" and "technician" (new accounts default to technician).
    admin({ defaultRole: "technician", adminRoles: ["admin"] }),
    twoFactor({ issuer: "Poshtiban PC" }),
    phonePlugin,
    username({
      minUsernameLength: 3, maxUsernameLength: 30,
      usernameNormalization: normalizeUsername, usernameValidator: isValidUsername,
      validationOrder: { username: "post-normalization" },
    }),
  ],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      const overHttp = !!ctx.request;
      if (BLOCKED_PATHS.some((p) => ctx.path.startsWith(p))) {
        throw new APIError("FORBIDDEN", { message: "Not available" });
      }
      if (ctx.path === "/sign-up/email" && overHttp) {
        throw new APIError("FORBIDDEN", { message: "USE_TECHNICIAN_SIGN_UP" });
      }
      if (ctx.path === "/sign-in/username" || ctx.path === "/is-username-available") {
        // The plugin checks these two un-normalized; normalize first so «SARA_K» and «علي» find «sara_k» and «علی».
        const name = normalizeUsername(String(ctx.body?.username ?? ""));
        // Bad format gets the same answer as a wrong password (the plugin would answer 422 and hint at the rules).
        if (ctx.path === "/sign-in/username" && !isValidUsername(name)) {
          throw APIError.from("UNAUTHORIZED", USERNAME_ERROR_CODES.INVALID_USERNAME_OR_PASSWORD);
        }
        if (ctx.body) ctx.body.username = name;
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
        if (session) usernameBefore.set(body, (session.user as { username?: string | null }).username ?? null);
      }
      if (ctx.path === "/phone-number/send-otp" && overHttp) {
        // Per-number limit for everyone, signed in or not (customer accounts are free). Staff numbers pass here too
        // (same reply); sendOTP skips them.
        const n = String(ctx.body?.phoneNumber ?? "");
        if (MOBILE_RE.test(n)) await checkCodeLimit(n);
      }
      if (ctx.path === "/phone-number/verify") {
        const session = await getSessionFromHeaders(ctx.headers);
        if (session) {
          // Signed in (technician mobile check): only updating the own number, never a sign-in.
          if (ctx.body?.updatePhoneNumber !== true) throw new APIError("FORBIDDEN", { message: "updatePhoneNumber required" });
          // A customer's number is their identity (placeholder email is derived from it); changing it would strand the old number.
          if (session.user.role === "customer") throw new APIError("FORBIDDEN", { message: "CUSTOMER_NUMBER_FIXED" });
        } else if (!(await assertCustomerNumber(String(ctx.body?.phoneNumber ?? "")))) {
          // Verify without updatePhoneNumber signs in whoever owns the number; for staff that would skip
          // password + TOTP. Same reply as a wrong code, so the number's owner is not revealed.
          throw APIError.from("BAD_REQUEST", phonePlugin.$ERROR_CODES.INVALID_OTP);
        }
      }
      if (!ctx.path.startsWith("/admin/")) return;
      // Better Auth's own /admin/* endpoints bypass Nest guards, so the TOTP rule is enforced here too.
      if (ctx.path.startsWith("/admin/impersonate")) {
        throw new APIError("FORBIDDEN", { message: "Impersonation is disabled" });
      }
      const session = ctx.context.session ?? (await getSessionFromHeaders(ctx.headers));
      if (session && session.user.role === "admin" && !session.user.twoFactorEnabled) {
        throw new APIError("FORBIDDEN", { message: "TOTP_REQUIRED" });
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/update-user" || !ctx.body || !usernameBefore.has(ctx.body)) return;
      if (ctx.context.returned instanceof Error) return;
      const from = usernameBefore.get(ctx.body) ?? null;
      const to = normalizeUsername(String(ctx.body.username));
      const session = await getSessionFromHeaders(ctx.headers);
      if (session && from !== to) {
        await writeAudit({ action: "account.username_changed", actorId: session.user.id, target: session.user.id, details: { from, to } });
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

async function getSessionFromHeaders(headers: Headers | undefined) {
  if (!headers) return null;
  return auth.api.getSession({ headers });
}
