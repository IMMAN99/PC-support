import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import { Can } from "../policy/can.decorator.js";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { ApprovedTechnicianGuard } from "../technicians/approved.guard.js";
import * as svc from "./leave.service.js";

type AdminReq = Request & { session: { user: { id: string } } };

@Controller("technician/leave")
@OpenInside()
@UseGuards(ApprovedTechnicianGuard)
export class TechnicianLeaveController {
  @Get()
  list(@Session() s: UserSession) { return svc.listFor(s.user.id); }

  @Post()
  create(@Session() s: UserSession, @Body() body: Record<string, unknown> = {}) { return svc.create(s.user.id, body); }

  @Post(":id/cancel")
  @HttpCode(204)
  async cancel(@Session() s: UserSession, @Param("id", ParseUUIDPipe) id: string) { await svc.cancel(s.user.id, id); }

  @Post(":id/end-request")
  @HttpCode(204)
  async requestEnd(@Session() s: UserSession, @Param("id", ParseUUIDPipe) id: string, @Body() body: Record<string, unknown> = {}) {
    await svc.requestEnd(s.user.id, id, body);
  }
}

@Controller("admin/leave")
@OpenInside()
@AdminOnly()
export class AdminLeaveController {
  @Get()
  @Can("leave.view")
  list() { return svc.adminList(); }

  @Post(":id/approve")
  @Can("leave.decide")
  @HttpCode(204)
  async approve(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) { await svc.approve(req.session.user.id, id); }

  @Post(":id/reject")
  @Can("leave.decide")
  @HttpCode(204)
  async reject(@Param("id", ParseUUIDPipe) id: string, @Body() body: { reason?: unknown } = {}, @Req() req: AdminReq) {
    await svc.reject(req.session.user.id, id, body?.reason);
  }

  @Post(":id/end/approve")
  @Can("leave.decide")
  @HttpCode(204)
  async approveEnd(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) { await svc.approveEnd(req.session.user.id, id); }

  @Post(":id/end/reject")
  @Can("leave.decide")
  @HttpCode(204)
  async rejectEnd(@Param("id", ParseUUIDPipe) id: string, @Body() body: { reason?: unknown } = {}, @Req() req: AdminReq) {
    await svc.rejectEnd(req.session.user.id, id, body?.reason);
  }
}
