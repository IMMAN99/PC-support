// Imported first by every test file: point the app at the throwaway test database before config loads.
try { process.loadEnvFile(); } catch { /* no .env */ }
const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl || !/test/i.test(new URL(testUrl).pathname)) {
  throw new Error("TEST_DATABASE_URL must be set and its database name must contain 'test' (tests delete users)");
}
// The tests wipe users: a development database that is also the test database loses its data on every run.
// Checked once in the runner; the test processes it starts inherit the already-switched DATABASE_URL. CI has only the throwaway test database.
if (!process.env.CI && !process.env.POSHTIBAN_TEST_DB_SWITCHED && process.env.DATABASE_URL && process.env.DATABASE_URL === testUrl) {
  throw new Error("DATABASE_URL and TEST_DATABASE_URL name the same database; give the tests their own database (tests delete users)");
}
process.env.DATABASE_URL = testUrl;
process.env.POSHTIBAN_TEST_DB_SWITCHED = "1";
process.env.NODE_ENV = process.env.TEST_NODE_ENV ?? "development";
process.env.STORAGE_DIR = process.env.TEST_STORAGE_DIR ?? "storage/test-private";
process.env.AUTH_RATE_LIMIT = process.env.TEST_AUTH_RATE_LIMIT ?? "off";
// the audit log is append-only, so earlier runs' sign-ups from 127.0.0.1 would trip the daily ceiling on started applications (join.test.ts sets it itself)
process.env.TECHNICIAN_SIGNUPS_PER_IP_PER_DAY ??= "1000000";
process.env.TECHNICIAN_SIGNUPS_PER_DAY_GLOBAL ??= "1000000";
process.env.PRESENCE_CACHE_MS = "0"; // the online count is cached in production (C-16); tests need it live
process.env.CUSTOMER_CODES_PER_DAY_GLOBAL = "1000000"; // the audit log is append-only, so repeated runs fill the real cap; only ratelimit-global and the reserve test set their own
process.env.CUSTOMER_CODES_RESERVED_FOR_CUSTOMERS = "0";
process.env.CUSTOMER_CODES_NEW_PER_IP_PER_DAY = "1000000"; // every test sends from one address; only the per-address test sets its own
process.env.HUMAN_CHECK_MAX_NUMBER = "50"; // small puzzles so tests solve instantly
