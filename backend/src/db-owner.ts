import { prisma } from "./prisma.js";

/** Online the API must not own its tables: an owner can switch off the triggers that protect the audit log and money lines (deploy/db-roles.sql). */
export async function tableOwnerProblem(): Promise<string | null> {
  const [r] = await prisma.$queryRaw<{ owner: boolean }[]>`SELECT pg_has_role(current_user, tableowner, 'USAGE') AS owner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'audit_log'`;
  return r?.owner ? "DATABASE_URL must use the API's own database user, not the owner of the tables; see guides/launch.md §2 and deploy/db-roles.sql" : null;
}
