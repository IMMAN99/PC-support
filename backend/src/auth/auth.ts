import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { admin, twoFactor } from "better-auth/plugins";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { sendToOutbox } from "../dev-outbox/outbox.js";

export const auth = betterAuth({
  appName: "Poshtiban PC",
  baseURL: config.baseUrl,
  basePath: "/api/auth",
  secret: config.authSecret,
  trustedOrigins: config.trustedOrigins,
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  emailAndPassword: {
    enabled: true,
    disableSignUp: true, // S2: accounts come only from the admin CLI; technician sign-up arrives in S3
    minPasswordLength: 12,
    sendResetPassword: async ({ user, url }) => {
      await sendToOutbox("email", user.email, "Reset your password", url);
    },
  },
  user: {
    additionalFields: {
      isSenior: { type: "boolean", required: false, defaultValue: false, input: false },
    },
  },
  rateLimit: { enabled: true, window: 60, max: 30 },
  advanced: { ipAddress: { ipAddressHeaders: ["x-forwarded-for"] } }, // set from the socket in setup-app.ts
  plugins: [
    // System roles: "admin" and "technician" (new accounts default to technician).
    admin({ defaultRole: "technician", adminRoles: ["admin"] }),
    twoFactor({ issuer: "Poshtiban PC" }),
  ],
  hooks: {
    // Better Auth's own /admin/* endpoints bypass Nest guards, so the TOTP rule is enforced here too.
    before: createAuthMiddleware(async (ctx) => {
      if (!ctx.path.startsWith("/admin/")) return;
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
        },
      },
    },
  },
});

async function getSessionFromHeaders(headers: Headers | undefined) {
  if (!headers) return null;
  return auth.api.getSession({ headers });
}
