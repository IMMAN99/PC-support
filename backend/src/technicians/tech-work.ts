import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { assertCan } from "../policy/can.decorator.js";
import { decide } from "../policy/engine.js";
import { loadEnv, loadPerson } from "../policy/load.js";
import { RULES } from "../policy/rules.js";
import { readSkip } from "../policy/skip.js";
import { CAN_WORK } from "../auth/can-work.js";
import { prisma } from "../prisma.js";
import { workMoneyOpen } from "../wallet/wallet.js";
import type { RequestActor } from "../requests/moves.js";

type WorkUser = { id: string; role?: string | null; banned?: boolean | null };

/**
 * Who may do technician work: an approved technician, or an admin. Read fresh from the
 * database, never from the cached session. Returns which of the two it is.
 */
export async function canDoTechWork(user: WorkUser): Promise<"technician" | "admin"> {
  if (user.role === "admin") {
    const u = await prisma.user.findUnique({ where: { id: user.id }, select: { banned: true } });
    if (!u || u.banned) throw new ForbiddenException("TECHNICIANS_ONLY");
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

/** The wallet stays open to a technician whose work was stopped, and to former staff while money is open, so they can take out what they earned; nothing else does. */
@Injectable()
export class TechWalletGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const user = context.switchToHttp().getRequest().session?.user ?? {};
    if (user.role === "technician") {
      const app = await prisma.technicianApplication.findUnique({ where: { userId: user.id }, select: { status: true } });
      if (app?.status === "suspended" || app?.status === "revoked") return true;
    }
    if (user.role === "customer" && await workMoneyOpen(prisma, user.id)) return true;
    await canDoTechWork(user);
    return true;
  }
}

/** Unbanned admins with a second way to sign in who also hold requests.work: the only staff who may be given a request. */
export async function workingAdmins(): Promise<string[]> {
  const admins = await prisma.user.findMany({ where: { role: "admin", ...CAN_WORK }, select: { id: true } });
  const env = await loadEnv();
  const people = await Promise.all(admins.map((a) => loadPerson(a.id)));
  return people.filter((person) => decide(RULES, { person, action: "requests.work", env }).allowed).map((x) => x.id);
}

/** Nobody takes a request they made as a customer: someone else always does it. */
export async function assertNotOwnRequest(requestId: string, user: WorkUser, req: Request): Promise<void> {
  const r = await prisma.serviceRequest.findUnique({ where: { id: requestId }, select: { customerId: true } });
  if (!r || r.customerId !== user.id) return;
  if (user.role !== "admin") throw new ForbiddenException("OWN_REQUEST");
  await assertCan(user.id, "requests.work", { customerId: r.customerId }, await readSkip(req), requestId);
}

/** Admins need requests.work and always count as senior. */
export async function techActor(userId: string, role: "technician" | "admin"): Promise<RequestActor> {
  if (role === "admin") {
    await assertCan(userId, "requests.work");
    return { kind: "technician", id: userId, isSenior: true, onSite: true };
  }
  const u = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { isSenior: true } });
  // In-person visits need the on-site documents (criminal record, address): only technicians who work on site take them.
  const p = await prisma.technicianProfile.findUnique({ where: { userId }, select: { onSite: true } });
  return { kind: "technician", id: userId, isSenior: !!u.isSenior, onSite: !!p?.onSite };
}
