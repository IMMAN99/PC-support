import { defineConfig } from "prisma/config";

// Node's built-in .env loader (no dotenv dependency); real environment variables win.
try { process.loadEnvFile(); } catch { /* no .env file */ }

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env["DATABASE_URL"] },
});
