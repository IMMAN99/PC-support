// Imported first by every test file: point the app at the throwaway test database before config loads.
try { process.loadEnvFile(); } catch { /* no .env */ }
const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl || !/test/i.test(new URL(testUrl).pathname)) {
  throw new Error("TEST_DATABASE_URL must be set and its database name must contain 'test' (tests delete users)");
}
process.env.DATABASE_URL = testUrl;
process.env.NODE_ENV = process.env.TEST_NODE_ENV ?? "development";
process.env.STORAGE_DIR = process.env.TEST_STORAGE_DIR ?? "storage/test-private";
process.env.AUTH_RATE_LIMIT = process.env.TEST_AUTH_RATE_LIMIT ?? "off";
process.env.PRESENCE_CACHE_MS = "0"; // the online count is cached in production (C-16); tests need it live
process.env.CUSTOMER_CODES_PER_DAY_GLOBAL = "1000000"; // the audit log is append-only, so repeated runs fill the real cap; only ratelimit-global and the reserve test set their own
process.env.CUSTOMER_CODES_RESERVED_FOR_CUSTOMERS = "0";
process.env.HUMAN_CHECK_MAX_NUMBER = "50"; // small puzzles so tests solve instantly
