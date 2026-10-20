import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { admin, phoneNumber, twoFactor } from "better-auth/plugins";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { sendToOutbox } from "../dev-outbox/outbox.js";
import { promoteWhenContactVerified } from "../applications/transitions.js";

/** Iranian mobile numbers, Latin digits (the portal converts Persian digits before sending). */
export const MOBILE_RE = /^09\d{9}$/;

// Endpoints from Better Auth plugins that this project does not use: they would allow
// password-less sign-in (phone OTP) or bypass the technician sign-up rules.
const BLOCKED_PATHS = ["/sign-in/phone-number", "/phone-number/request-password-reset", "/phone-number/reset-password"];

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
      await sendToOutbox("email", user.email, "Reset your password", url);
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    sendVerificationEmail: async ({ user, url }) => {
      await sendToOutbox("email", user.email, "Verify your email", url);
    },
  },
  user: {
    additionalFields: {
      isSenior: { type: "boolean", required: false, defaultValue: false, input: false },
    },
  },
  rateLimit: { enabled: config.authRateLimit, window: 60, max: 30 },
  advanced: { ipAddress: { ipAddressHeaders: ["x-forwarded-for"] } }, // set from the socket in setup-app.ts
  plugins: [
    // System roles: "admin" and "technician" (new accounts default to technician).
    admin({ defaultRole: "technician", adminRoles: ["admin"] }),
    twoFactor({ issuer: "Poshtiban PC" }),
    phoneNumber({
      otpLength: 6,
      expiresIn: 300,
      allowedAttempts: 5,
      phoneNumberValidator: (n) => MOBILE_RE.test(n),
      sendOTP: async ({ phoneNumber: to, code }) => {
        await sendToOutbox("sms", to, "Mobile verification code", code);
      },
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
      if (ctx.path === "/phone-number/send-otp" && overHttp && !(await getSessionFromHeaders(ctx.headers))) {
        throw new APIError("UNAUTHORIZED");
      }
      if (ctx.path === "/phone-number/verify" && ctx.body?.updatePhoneNumber !== true) {
        throw new APIError("FORBIDDEN", { message: "updatePhoneNumber required" });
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
  },
  databaseHooks: {
    session: {
      create: {
        after: async (session) => {
          await writeAudit({ action: "auth.sign_in", actorId: session.userId, ip: session.ipAddress ?? null });
          // Q-S5-2: every sign-in starts as "away"; the technician switches to available in the portal.
          await prisma.technicianPresence.updateMany({ where: { userId: session.userId }, data: { available: false } });
        },
      },
    },
    user: {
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
