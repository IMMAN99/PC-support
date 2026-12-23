import { Controller, Get, Res } from "@nestjs/common";
import type { Response } from "express";
import { SkipThrottle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { prisma } from "../prisma.js";
import { jobsLate } from "./jobs-clock.js";

@Controller("health")
@SkipThrottle()
export class HealthController {
  @Get()
  @AllowAnonymous()
  async health() {
    await prisma.$queryRaw`SELECT 1`;
    return { status: "ok" };
  }

  /** For the outside uptime check: 503 when a timed job has not finished in time. One word, nothing about which or why. */
  @Get("jobs")
  @AllowAnonymous()
  jobs(@Res({ passthrough: true }) res: Response) {
    const late = jobsLate();
    if (late) res.status(503);
    return { status: late ? "late" : "ok" };
  }
}
