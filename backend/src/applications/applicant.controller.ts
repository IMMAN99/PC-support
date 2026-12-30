import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Req, UploadedFile, UseInterceptors } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { FileInterceptor } from "@nestjs/platform-express";
import { Roles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { checkPassword } from "../auth/check-password.js";
import { parse } from "../auth/proofs.js";
import { config } from "../config.js";
import * as svc from "./applicant.service.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";

/** The signed-in person's own application. They stay a customer until it is approved (transitions.ts); office staff don't have one. */
@Controller("applications/me")
@OpenInside()
@Roles(["customer", "technician"])
export class ApplicantController {
  @Get()
  get(@Session() s: UserSession) { return svc.overview(s.user.id); }

  @Post("start")
  @OpenInside(false) // accepts the rules too
  @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async start(@Session() s: UserSession, @Body() body: { acceptTerms?: unknown; acceptPrivacy?: unknown }, @Req() req: Request) { return { status: (await svc.start(s.user.id, body, req.ip ?? null)).status }; }

  @Put("profile")
  @HttpCode(204)
  async profile(@Session() s: UserSession, @Body() body: Partial<svc.ProfileInput>) { await svc.saveProfile(s.user.id, body); }

  @Post("documents")
  @Throttle({ default: { limit: 10, ttl: 60_000 } }) // files are held in memory: a tighter limit than the general one (audit A-13)
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: config.maxDocumentBytes, files: 1, fields: 5, parts: 6 } }))
  upload(@Session() s: UserSession, @Body("type") type: string, @UploadedFile() file?: Express.Multer.File) {
    return svc.addDocument(s.user.id, type, file);
  }

  @Delete("documents/:id")
  @HttpCode(204)
  async remove(@Session() s: UserSession, @Param("id", ParseUUIDPipe) id: string) { await svc.deleteDocument(s.user.id, id); }

  @Post("declarations")
  @OpenInside(false) // rules are accepted, and an application is sent, only by the person
  @HttpCode(204)
  async declarations(@Session() s: UserSession, @Body("keys") keys: unknown) { await svc.acceptDeclarations(s.user.id, keys); }

  @Post("submit")
  @OpenInside(false)
  @HttpCode(200)
  async submit(@Session() s: UserSession, @Body() body: { password?: unknown }, @Req() req: Request) {
    // an SMS code alone doesn't send it: with a stolen SIM somebody else could become a technician here
    if (!parse((s.session as { proofs?: string }).proofs).some((p) => p === "password" || p === "app")) {
      if (body?.password === undefined) throw new ForbiddenException("PASSWORD_NEEDED");
      await checkPassword(s.user.id, body.password, req.ip ?? null);
    }
    return { status: (await svc.submit(s.user.id)).status };
  }

  @Post("withdraw")
  @HttpCode(200)
  async withdraw(@Session() s: UserSession) { return { status: (await svc.withdraw(s.user.id)).status }; }

  @Post("reapply")
  @HttpCode(200)
  async reapply(@Session() s: UserSession) { return { status: (await svc.reapply(s.user.id)).status }; }
}
