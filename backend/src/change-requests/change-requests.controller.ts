import { Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req, Res, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { Can } from "../policy/can.decorator.js";
import { Throttle } from "@nestjs/throttler";
import { FileInterceptor } from "@nestjs/platform-express";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request, Response } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { writeAudit } from "../audit/audit.js";
import { config } from "../config.js";
import { streamStoredFile } from "../documents/serve.js";
import { prisma } from "../prisma.js";
import { TechnicianGuard } from "../technicians/technician.guard.js";
import * as svc from "./change-requests.service.js";

type AdminReq = Request & { session: { user: { id: string } } };

@Controller("technician/change-requests")
@OpenInside()
@UseGuards(TechnicianGuard) // name requests are open to applicants; the service keeps document subjects approved-only
export class TechnicianChangeRequestsController {
  @Get()
  list(@Session() s: UserSession) { return svc.listFor(s.user.id); }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } }) // files are held in memory: a tighter limit than the general one (audit A-13)
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: config.maxDocumentBytes, files: 1, fields: 5, parts: 6 } }))
  create(@Session() s: UserSession, @Body() body: Record<string, unknown> = {}, @UploadedFile() file?: Express.Multer.File) {
    return svc.create(s.user.id, body, file);
  }

  @Post(":id/withdraw")
  @HttpCode(204)
  async withdraw(@Session() s: UserSession, @Param("id", ParseUUIDPipe) id: string) { await svc.withdraw(s.user.id, id); }
}

@Controller("admin/change-requests")
@OpenInside()
@AdminOnly()
export class AdminChangeRequestsController {
  @Get()
  @Can("change_requests.view")
  list() { return svc.adminList(); }

  @Get(":id")
  @Can("change_requests.view")
  detail(@Param("id", ParseUUIDPipe) id: string) { return svc.adminDetail(id); }

  /** Streams the technician's upload through this route only; every view is audited (no file name or content). */
  @Get(":id/file")
  @Can("change_requests.view")
  async file(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq, @Res({ passthrough: true }) res: Response) {
    const row = await prisma.changeRequest.findUnique({ where: { id } });
    if (!row?.storedName || !row.mimeType) throw new NotFoundException("CHANGE_REQUEST_NOT_FOUND");
    await writeAudit({ action: "document.viewed", actorId: req.session.user.id, target: row.id,
      details: { type: row.subject, owner: row.userId, changeRequest: row.id }, ip: req.ip ?? null });
    return streamStoredFile(res, { storedName: row.storedName, mimeType: row.mimeType });
  }

  @Post(":id/approve")
  @Can("change_requests.decide")
  @HttpCode(204)
  async approve(@Param("id", ParseUUIDPipe) id: string, @Body() body: { newName?: unknown } = {}, @Req() req: AdminReq) {
    await svc.approve(req.session.user.id, id, body?.newName);
  }

  @Post(":id/reject")
  @Can("change_requests.decide")
  @HttpCode(204)
  async reject(@Param("id", ParseUUIDPipe) id: string, @Body() body: { reason?: unknown } = {}, @Req() req: AdminReq) {
    await svc.reject(req.session.user.id, id, body?.reason);
  }
}
