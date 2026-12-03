import { Controller, Get, Res } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import type { Response } from "express";
import { createHumanCheck } from "./human-check.js";

@Controller("human-check")
export class HumanCheckController {
  /** Public: a fresh signed proof-of-work puzzle; never cached. */
  @Get()
  @AllowAnonymous()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  puzzle(@Res({ passthrough: true }) res: Response) {
    res.setHeader("Cache-Control", "no-store");
    return createHumanCheck();
  }
}
