import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UploadedFile, UseInterceptors } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { FileInterceptor } from "@nestjs/platform-express";
import { Roles, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { config } from "../config.js";
import * as svc from "./applicant.service.js";

/** The signed-in technician's own application. Admins don't have one. */
@Controller("applications/me")
@Roles(["technician"])
export class ApplicantController {
  @Get()
  get(@Session() s: UserSession) { return svc.overview(s.user.id); }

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
  @HttpCode(204)
  async declarations(@Session() s: UserSession, @Body("keys") keys: unknown) { await svc.acceptDeclarations(s.user.id, keys); }

  @Post("submit")
  @HttpCode(200)
  async submit(@Session() s: UserSession) { return { status: (await svc.submit(s.user.id)).status }; }

  @Post("withdraw")
  @HttpCode(200)
  async withdraw(@Session() s: UserSession) { return { status: (await svc.withdraw(s.user.id)).status }; }

  @Post("reapply")
  @HttpCode(200)
  async reapply(@Session() s: UserSession) { return { status: (await svc.reapply(s.user.id)).status }; }
}
