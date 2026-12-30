import { ConflictException } from "@nestjs/common";
import { missingInAccount, PENDING } from "../applications/account.js";
import type { Prisma } from "../generated/prisma/client.js";
import type { ApplicationStatus } from "../generated/prisma/enums.js";
import { prisma } from "../prisma.js";

/** One person, one account (claude/Poshtiban_PC_Staff_From_Customer_Plan.md): a customer's account becomes a staff account, and goes back when they leave. */

/** Every way in that was opened under the old rules: sign-ins, unfinished ones, reset links and codes given in person. */
async function endEntries(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.session.deleteMany({ where: { userId } });
  await tx.signInTry.deleteMany({ where: { userId } });
  await tx.accountRecovery.deleteMany({ where: { userId } });
  await tx.verification.deleteMany({ where: { identifier: { startsWith: "reset-password:" }, value: userId } });
}
/** Nothing from an earlier time as staff stays behind, whichever way the account goes. */
async function dropAccess(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.staffJob.deleteMany({ where: { userId } });
  await tx.staffRoleGrant.deleteMany({ where: { userId } });
}
/** Counts as active now, so the clean-up of inactive customers leaves an account alone that has just changed. */
const active = (tx: Prisma.TransactionClient, userId: string) => {
  const lastActiveAt = new Date();
  return tx.customerProfile.upsert({ where: { userId }, create: { userId, lastActiveAt }, update: { lastActiveAt } });
};

const TECHNICIAN: ApplicationStatus[] = ["approved", "suspended", "revoked"];

/** A complete customer account becomes a staff account without any access. All or nothing. */
export async function becomeStaff(userId: string, actorId: string): Promise<{ id: string; name: string; existing: true }> {
  return prisma.$transaction(async (tx) => {
    const u = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true, banned: true, name: true } });
    if (u.banned) throw new ConflictException("ACCOUNT_BLOCKED");
    if (u.role === "admin") throw new ConflictException("ALREADY_STAFF");
    // takes the row: of two admins at once only one goes on, and what is checked below stays as it is
    if (!(await tx.user.updateMany({ where: { id: userId, role: "customer" }, data: { role: "admin" } })).count) {
      throw new ConflictException((await tx.user.findUnique({ where: { id: userId }, select: { role: true } }))?.role === "admin" ? "ALREADY_STAFF" : "TECHNICIAN_ACCOUNT");
    }
    const application = await tx.technicianApplication.findUnique({ where: { userId }, select: { status: true } });
    if (application && TECHNICIAN.includes(application.status)) throw new ConflictException("TECHNICIAN_ACCOUNT");
    if (application && PENDING.includes(application.status)) throw new ConflictException("APPLICATION_WAITS");
    const missing = await missingInAccount(userId, tx);
    if (missing.length) throw new ConflictException({ message: "ACCOUNT_INCOMPLETE", missing });
    await dropAccess(tx, userId);
    await active(tx, userId);
    await endEntries(tx, userId);
    await tx.auditLog.create({ data: { action: "admin.created", actorId, target: userId, details: { via: "customer" } } });
    return { id: userId, name: u.name, existing: true as const };
  });
}

/** Not staff any more. With a confirmed number the person stays as a customer; without one nobody could sign in as a customer, so the account is blocked. False: somebody else was faster. */
export async function leaveStaff(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
  const now = { id: userId, role: "admin", OR: [{ banned: false }, { banned: null }] };
  if ((await tx.user.updateMany({ where: { ...now, phoneNumber: { not: null }, phoneNumberVerified: true }, data: { role: "customer" } })).count) await active(tx, userId);
  else if (!(await tx.user.updateMany({ where: now, data: { banned: true, banReason: "Admin rights removed" } })).count) return false;
  await dropAccess(tx, userId);
  await endEntries(tx, userId);
  return true;
}
