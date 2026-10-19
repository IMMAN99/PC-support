import { Controller, Get } from "@nestjs/common";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { prisma } from "../prisma.js";

@Controller("health")
export class HealthController {
  @Get()
  @AllowAnonymous()
  async health() {
    await prisma.$queryRaw`SELECT 1`;
    return { status: "ok" };
  }
}
