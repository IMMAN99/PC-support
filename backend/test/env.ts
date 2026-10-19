// Imported first by every test file: point the app at the throwaway test database before config loads.
try { process.loadEnvFile(); } catch { /* no .env */ }
const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl || !/test/i.test(new URL(testUrl).pathname)) {
  throw new Error("TEST_DATABASE_URL must be set and its database name must contain 'test' (tests delete users)");
}
process.env.DATABASE_URL = testUrl;
process.env.NODE_ENV = process.env.TEST_NODE_ENV ?? "development";
