import type { Prisma } from "../generated/prisma/client.js";

/** A customer becomes a worker. A password they set by a reset before that: the way of that reset is no second proof now (proofs.ts), as if they had been a worker then. */
export async function keepResetWay(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  const last = await tx.auditLog.findFirst({ where: { target: userId, action: { in: ["account.password_reset", "account.password_changed"] } }, orderBy: { createdAt: "desc" }, select: { action: true, details: true } });
  const way = last?.action === "account.password_reset" ? (last.details as { way?: string } | null)?.way : null;
  if (way && ["sms", "email", "app"].includes(way)) await tx.user.update({ where: { id: userId }, data: { lastResetWay: way } });
}
