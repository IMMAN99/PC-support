import { BadRequestException, Body, Controller, HttpCode, NotFoundException, Post } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { cleanQuestion } from "./clean.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";

@Controller("guide-questions")
@OpenInside()
export class GuideQuestionsController {
  /** Public: one question to the guide, sent only after the visitor ticked the permission. Nothing about the visitor is kept. */
  @Post()
  @HttpCode(204)
  @AllowAnonymous()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async save(@Body() body: { text?: unknown } | undefined): Promise<void> {
    if (!config.guideQuestions) throw new NotFoundException();
    const raw = body?.text;
    if (typeof raw !== "string" || raw.trim().length < 3 || raw.length > 2000) throw new BadRequestException({ code: "INVALID_TEXT" });
    const text = cleanQuestion(raw);
    if (!text || await prisma.guideQuestion.count({ where: { day: new Date() } }) >= config.guideQuestionsPerDay) return;
    await prisma.guideQuestion.create({ data: { text } });
  }
}
