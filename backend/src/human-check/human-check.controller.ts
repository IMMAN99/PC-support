import { Controller, Get, Req, Res } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import type { Request, Response } from "express";
import { createHumanCheck } from "./human-check.js";

@Controller("human-check")
export class HumanCheckController {
  /** Public: a fresh signed proof-of-work puzzle; never cached. */
  @Get()
  @AllowAnonymous()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  puzzle(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    res.setHeader("Cache-Control", "no-store");
    return createHumanCheck(String(req.headers["x-forwarded-for"] ?? ""));
  }
}
