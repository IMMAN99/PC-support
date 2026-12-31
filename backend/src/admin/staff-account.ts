import { ConflictException, NotFoundException } from "@nestjs/common";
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
/** Before anything else of the person is locked: the order of changeNumber and of the clean-up of inactive customers, so nobody waits in a circle.
 *  Counts as active now, so that clean-up leaves an account alone that has just changed. */
async function hold(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`number:${userId}`}))`;
  await tx.customerProfile.updateMany({ where: { userId }, data: { lastActiveAt: new Date() } });
}

const TECHNICIAN: ApplicationStatus[] = ["approved", "suspended", "revoked"];

/** A complete customer account becomes a staff account without any access. All or nothing. */
export async function becomeStaff(userId: string, actorId: string): Promise<{ id: string; name: string; existing: true }> {
  return prisma.$transaction(async (tx) => {
    await hold(tx, userId);
    const u = await tx.user.findUnique({ where: { id: userId }, select: { role: true, banned: true, name: true } });
    if (!u) throw new NotFoundException();
    if (u.banned) throw new ConflictException("ACCOUNT_BLOCKED");
    if (u.role === "admin") throw new ConflictException("ALREADY_STAFF");
    // takes the row: of two admins at once only one goes on, and what is checked below stays as it is
    if (!(await tx.user.updateMany({ where: { id: userId, role: "customer" }, data: { role: "admin" } })).count) {
      const now = await tx.user.findUnique({ where: { id: userId }, select: { role: true } });
      if (!now) throw new NotFoundException();
      throw new ConflictException(now.role === "admin" ? "ALREADY_STAFF" : "TECHNICIAN_ACCOUNT");
    }
    const application = await tx.technicianApplication.findUnique({ where: { userId }, select: { status: true } });
    if (application && TECHNICIAN.includes(application.status)) throw new ConflictException("TECHNICIAN_ACCOUNT");
    if (application && PENDING.includes(application.status)) throw new ConflictException("APPLICATION_WAITS");
    const missing = await missingInAccount(userId, tx);
    if (missing.length) throw new ConflictException({ message: "ACCOUNT_INCOMPLETE", missing });
    // a password set by a reset as a customer: the way of that reset is no second proof for a worker (proofs.ts), as if they had been one then
    const last = await tx.auditLog.findFirst({ where: { target: userId, action: { in: ["account.password_reset", "account.password_changed"] } }, orderBy: { createdAt: "desc" }, select: { action: true, details: true } });
    const way = last?.action === "account.password_reset" ? (last.details as { way?: string } | null)?.way : null;
    if (way && ["sms", "email", "app"].includes(way)) await tx.user.update({ where: { id: userId }, data: { lastResetWay: way } });
    await tx.customerProfile.createMany({ data: { userId }, skipDuplicates: true });
    await dropAccess(tx, userId);
    await endEntries(tx, userId);
    await tx.auditLog.create({ data: { action: "admin.created", actorId, target: userId, details: { via: "customer" } } });
    return { id: userId, name: u.name, existing: true as const };
  });
}

/** Not staff any more. With a confirmed number the person stays as a customer; without one nobody could sign in as a customer, so the account is blocked. False: somebody else was faster. */
export async function leaveStaff(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
  await hold(tx, userId);
  const now = { id: userId, role: "admin", OR: [{ banned: false }, { banned: null }] };
  if ((await tx.user.updateMany({ where: { ...now, phoneNumber: { not: null }, phoneNumberVerified: true }, data: { role: "customer" } })).count) {
    await tx.customerProfile.createMany({ data: { userId }, skipDuplicates: true });
    await tx.user.updateMany({ where: { id: userId, twoFactorEnabled: true }, data: { smsSecondStep: true } }); // as staff the SMS code could take the place of the app; it still can
  } else if (!(await tx.user.updateMany({ where: now, data: { banned: true, banReason: "Admin rights removed" } })).count) return false;
  await dropAccess(tx, userId);
  await endEntries(tx, userId);
  return true;
}
