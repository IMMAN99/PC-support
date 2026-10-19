import { Controller, Get, UseGuards } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { prisma } from "../prisma.js";
import { ApprovedTechnicianGuard } from "./approved.guard.js";

@Controller("technician")
@UseGuards(ApprovedTechnicianGuard)
export class TechnicianDashboardController {
  /** S3 placeholder; the request queue is added in S4. */
  @Get("dashboard")
  async dashboard(@Session() s: UserSession) {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: s.user.id }, select: { name: true, isSenior: true } });
    return { name: user.name, isSenior: !!user.isSenior, queue: null };
  }
}
