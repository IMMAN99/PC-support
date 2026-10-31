import { Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import type { RequestStatus } from "../generated/prisma/enums.js";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";
import { ApprovedTechnicianGuard } from "../technicians/approved.guard.js";
import { claim, move, release, type MoveInput, type RequestActor } from "./moves.js";
import { ACTIVE, summarize } from "./rules.js";

const SUMMARY = { id: true, code: true, type: true, category: true, os: true, tool: true, description: true, createdAt: true, isSample: true,
  escalationNote: true } as const;

async function techActor(userId: string): Promise<RequestActor> {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { isSenior: true } });
  return { kind: "technician", id: userId, isSenior: !!u.isSenior };
}

/** Customer contact is never part of these summaries; it is shown only to the assignee (GET /api/requests/:id). */
function toSummary(r: { description: string; escalationNote: string | null } & Record<string, unknown>) {
  return { ...r, description: summarize(r.description), escalationNote: r.escalationNote ? summarize(r.escalationNote) : null };
}

@Controller()
@UseGuards(ApprovedTechnicianGuard)
export class QueueController {
  @Get("queue")
  async queue(@Session() s: UserSession) {
    const me = await techActor(s.user.id);
    const [waiting, escalated, mine, appointments] = await Promise.all([
      prisma.serviceRequest.findMany({ where: { status: "new" }, orderBy: { createdAt: "asc" }, select: SUMMARY }),
      me.isSenior ? prisma.serviceRequest.findMany({ where: { status: "escalated" }, orderBy: { updatedAt: "asc" }, select: SUMMARY }) : [],
      prisma.serviceRequest.findFirst({ where: { assigneeId: me.id, status: { in: ACTIVE } }, select: { id: true, code: true, status: true } }),
      prisma.serviceRequest.findMany({ where: { assigneeId: me.id, status: "appointment_scheduled" }, orderBy: { appointmentAt: "asc" },
        select: { id: true, code: true, appointmentKind: true, appointmentAt: true } }),
    ]);
    return { isSenior: me.isSenior, waiting: waiting.map(toSummary), escalated: escalated.map(toSummary), mine, appointments };
  }

  @Post("queue/:id/claim")
  @HttpCode(200)
  async claim(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession) {
    const r = await claim(id, await techActor(s.user.id));
    return { id: r.id, status: r.status };
  }

  @Post("requests/:id/release")
  @HttpCode(200)
  async release(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession) {
    const r = await release(id, await techActor(s.user.id));
    return { id: r.id, status: r.status };
  }
}

/** Assignee (approved technician) or admin with TOTP. Contact details are returned here only, and each view is audited. */
@Controller("requests")
export class RequestDetailController {
  private async actor(user: { id: string; role?: string | null; twoFactorEnabled?: boolean | null }): Promise<RequestActor> {
    if (user.role === "admin") {
      if (!user.twoFactorEnabled) throw new ForbiddenException("TOTP_REQUIRED");
      return { kind: "admin", id: user.id };
    }
    const app = await prisma.technicianApplication.findUnique({ where: { userId: user.id }, select: { status: true } });
    if (user.role !== "technician" || app?.status !== "approved") throw new ForbiddenException("NOT_APPROVED");
    return techActor(user.id);
  }

  @Get(":id")
  async detail(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession, @Req() req: Request) {
    const actor = await this.actor(s.user as never);
    const r = await prisma.serviceRequest.findUnique({ where: { id }, include: { events: { orderBy: { createdAt: "asc" } } } });
    if (!r) throw new NotFoundException();
    if (actor.kind === "technician" && r.assigneeId !== actor.id) throw new ForbiddenException("NOT_YOUR_REQUEST");
    await writeAudit({ action: "request.viewed", actorId: actor.id, target: r.id, ip: req.ip ?? null });
    const assignee = r.assigneeId ? await prisma.user.findUnique({ where: { id: r.assigneeId }, select: { id: true, name: true } }) : null;
    const customerDevices = r.customerId ? await prisma.customerDevice.findMany({ where: { userId: r.customerId }, orderBy: { createdAt: "asc" } }) : undefined;
    const customerUsername = actor.kind === "admin" && r.customerId
      ? (await prisma.user.findUnique({ where: { id: r.customerId }, select: { displayUsername: true } }))?.displayUsername ?? null : undefined;
    return { ...r, assignee, ...(customerDevices ? { customerDevices } : {}), ...(customerUsername !== undefined ? { customerUsername } : {}) };
  }

  @Post(":id/move")
  @HttpCode(200)
  async move(@Param("id", ParseUUIDPipe) id: string, @Body() body: MoveInput & { to?: string }, @Session() s: UserSession) {
    const actor = await this.actor(s.user as never);
    const r = await move(id, body.to as RequestStatus, actor, body);
    return { id: r.id, status: r.status };
  }
}
