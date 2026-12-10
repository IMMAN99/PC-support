import { Controller, Get } from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { prisma } from "../prisma.js";

@Controller("health")
@SkipThrottle()
export class HealthController {
  @Get()
  @AllowAnonymous()
  async health() {
    await prisma.$queryRaw`SELECT 1`;
    return { status: "ok" };
  }
}
