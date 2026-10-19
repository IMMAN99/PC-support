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
  // Local addresses of the public site and the portal (plan §4).
  trustedOrigins: ["http://127.0.0.1:8899", "http://127.0.0.1:5173"],
};
