import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { prisma } from "../prisma.js";
import type { RequestActor } from "../requests/moves.js";

type WorkUser = { id: string; role?: string | null; twoFactorEnabled?: boolean | null; banned?: boolean | null };

/**
 * Who may do technician work: an approved technician, or an admin with two-step sign-in on. Read fresh from the
 * database, never from the cached session. Returns which of the two it is.
 */
export async function canDoTechWork(user: WorkUser): Promise<"technician" | "admin"> {
  if (user.role === "admin") {
    const u = await prisma.user.findUnique({ where: { id: user.id }, select: { twoFactorEnabled: true, banned: true } });
    if (!u?.twoFactorEnabled) throw new ForbiddenException("TOTP_REQUIRED");
    if (u.banned) throw new ForbiddenException("TECHNICIANS_ONLY");
    return "admin";
  }
  if (user.role !== "technician") throw new ForbiddenException("TECHNICIANS_ONLY");
  const app = await prisma.technicianApplication.findUnique({ where: { userId: user.id }, select: { status: true } });
  if (app?.status !== "approved") throw new ForbiddenException("NOT_APPROVED");
  return "technician";
}

@Injectable()
export class TechWorkGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    await canDoTechWork(context.switchToHttp().getRequest().session?.user ?? {});
    return true;
  }
}

/** Admins always count as senior. */
export async function techActor(userId: string, role: "technician" | "admin"): Promise<RequestActor> {
  if (role === "admin") return { kind: "technician", id: userId, isSenior: true, onSite: true };
  const u = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { isSenior: true } });
  // In-person visits need the on-site documents (criminal record, address): only technicians who work on site take them.
  const p = await prisma.technicianProfile.findUnique({ where: { userId }, select: { onSite: true } });
  return { kind: "technician", id: userId, isSenior: !!u.isSenior, onSite: !!p?.onSite };
}
