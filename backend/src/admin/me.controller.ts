import { Controller, Get } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { loadEnv, loadPerson } from "../policy/load.js";
import { numberNeeded } from "../policy/rules.js";
import { hasPassword } from "../auth/security.controller.js";
import { AnySignIn } from "../auth/full-sign-in.guard.js";
import { accountOf, isFull, setupOnly } from "../auth/proofs.js";
import { prisma } from "../prisma.js";

/** Any signed-in account (the global guard rejects anonymous requests). */
@Controller("me")
export class MeController {
  @Get()
  @AnySignIn()
  async me(@Session() session: UserSession) {
    const u = session.user as UserSession["user"] & { role?: string; twoFactorEnabled?: boolean; isSenior?: boolean };
    const proofs = (session.session as { proofs?: string }).proofs, account = await accountOf(u.id);
    const [row, application, password] = await Promise.all([
      prisma.user.findUnique({ where: { id: u.id }, select: { name: true, phoneNumber: true, username: true, displayUsername: true, isOwner: true } }),
      u.role !== "admin" ? prisma.technicianApplication.findUnique({ where: { userId: u.id }, select: { status: true } }) : null,
      hasPassword(u.id),
    ]);
    return {
      // more: a proof is still missing (the portal asks for it); setup: a worker who has no second way yet
      more: !account || !isFull(account, proofs), setup: !!account && setupOnly(account, proofs),
      hasPassword: password, smsStep: !!account?.smsOn, emailConfirmed: !!account?.email, // «ورود و امنیت»; a customer's email may be a placeholder
      nameNeeded: u.role === "customer" && !!row && row.name === row.phoneNumber, // no name given yet: the number stands in for it
      id: u.id, email: u.email, name: u.name, role: u.role, isSenior: !!u.isSenior, twoFactorEnabled: !!u.twoFactorEnabled,
      isOwner: !!row?.isOwner, username: row?.username ?? null, displayUsername: row?.displayUsername ?? null, phoneNumber: row?.phoneNumber ?? null, applicationStatus: application?.status ?? null,
      numberNeeded: u.role === "admin" && numberNeeded({ person: await loadPerson(u.id), env: await loadEnv() }), // the portal then shows only «اطلاعات من»
    };
  }
}
