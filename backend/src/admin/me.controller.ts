import { Controller, Get } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { loadEnv, loadPerson } from "../policy/load.js";
import { numberNeeded } from "../policy/rules.js";
import { prisma } from "../prisma.js";

/** Any signed-in account (the global guard rejects anonymous requests). */
@Controller("me")
export class MeController {
  @Get()
  async me(@Session() session: UserSession) {
    const u = session.user as UserSession["user"] & { role?: string; twoFactorEnabled?: boolean; isSenior?: boolean };
    const [row, application] = await Promise.all([
      prisma.user.findUnique({ where: { id: u.id }, select: { phoneNumber: true, username: true, displayUsername: true, isOwner: true } }),
      u.role === "technician" ? prisma.technicianApplication.findUnique({ where: { userId: u.id }, select: { status: true } }) : null,
    ]);
    return {
      id: u.id, email: u.email, name: u.name, role: u.role, isSenior: !!u.isSenior, twoFactorEnabled: !!u.twoFactorEnabled,
      isOwner: !!row?.isOwner, username: row?.username ?? null, displayUsername: row?.displayUsername ?? null, phoneNumber: row?.phoneNumber ?? null, applicationStatus: application?.status ?? null,
      numberNeeded: u.role === "admin" && numberNeeded({ person: await loadPerson(u.id), env: await loadEnv() }), // the portal then shows only «اطلاعات من»
    };
  }
}
