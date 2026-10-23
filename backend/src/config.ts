// Loads .env when present (Node built-in); real environment variables win.
try { process.loadEnvFile(); } catch { /* no .env file: use the real environment */ }

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name} (see .env.example)`);
  return value;
}

const secret = required("BETTER_AUTH_SECRET");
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
  customerCodesPerIpPerHour: 10,
  // Local addresses of the public site and the portal (plan §4).
  portalUrl: process.env.PORTAL_URL ?? "http://127.0.0.1:5173",
  trustedOrigins: ["http://127.0.0.1:8899", "http://127.0.0.1:5173"],
  // Private documents: outside any served folder (git-ignored).
  storageDir: process.env.STORAGE_DIR ?? "storage/private",
  policiesDir: process.env.POLICIES_DIR ?? "../policies",
  maxDocumentBytes: 10 * 1024 * 1024, // owner decision 2026-10-19
  maxDocumentsPerApplicant: 10,
  reapplyAfterDays: 30,
  retentionDaysRejected: 90, // A-18
  retentionDaysAfterLeaving: 365, // A-18
  requestRetentionDays: 365, // owner decision 2026-10-20: customer personal data kept 12 months after closing
  customerRetentionDays: 365, // Part B: a customer account with no activity for 12 months is deleted
  releaseAfterWaitingMinutes: 15, // A-28
  unclaimedAlertMinutes: 15,
  presenceFreshSeconds: 120, // Q-S5-1: no heartbeat for 2 minutes = not online
};
