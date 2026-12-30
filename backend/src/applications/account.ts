import type { Prisma } from "../generated/prisma/client.js";
import type { ApplicationStatus } from "../generated/prisma/enums.js";
import { realEmail } from "../auth/number-change.js";
import { prisma } from "../prisma.js";

/** The application waits for an answer: what the admin compares (name, email) stays as it was sent. */
export const PENDING: ApplicationStatus[] = ["submitted", "under_review", "info_requested"];

/** What a technician's account needs and a customer's may lack (empty = complete). */
export async function missingInAccount(userId: string, db: Pick<Prisma.TransactionClient, "user" | "account"> = prisma as never): Promise<string[]> {
  const u = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, username: true, email: true, emailVerified: true, phoneNumber: true, phoneNumberVerified: true } });
  const password = await db.account.count({ where: { userId, providerId: "credential", password: { not: null } } });
  return Object.entries({ name: u.name !== u.phoneNumber, username: !!u.username, password: password > 0, email: u.emailVerified && !!realEmail(u.email), mobile: !!u.phoneNumber && !!u.phoneNumberVerified })
    .filter(([, ok]) => !ok).map(([k]) => `account:${k}`);
}

/** Removes an application with everything that hangs on it; the account stays. The rows have no link to the user row, so every deletion of an account calls this too.
 *  Returns the names of the files, to be removed after the commit. */
export async function eraseApplication(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`; // an upload (addDocument) is in, or finds no application
  const docs = await tx.technicianDocument.findMany({ where: { userId }, select: { storedName: true } });
  const changes = await tx.changeRequest.findMany({ where: { userId, storedName: { not: null } }, select: { storedName: true } });
  await tx.technicianDocument.deleteMany({ where: { userId } });
  await tx.changeRequest.deleteMany({ where: { userId } });
  await tx.declarationAcceptance.deleteMany({ where: { userId } });
  await tx.technicianProfile.deleteMany({ where: { userId } });
  await tx.technicianPresence.deleteMany({ where: { userId } });
  await tx.technicianApplication.deleteMany({ where: { userId } }); // notes cascade
  return [...docs, ...changes].map((f) => f.storedName as string);
}
