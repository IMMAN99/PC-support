import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import type { RequestStatus, RequestType } from "../generated/prisma/enums.js";
import { normalizeUsername } from "../auth/username.js";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { adminAssign, adminUnassign, move } from "../requests/moves.js";

type AdminReq = Request & { session: { user: { id: string } } };
const STATUSES: RequestStatus[] = ["new", "assigned", "in_progress", "waiting_customer", "escalated", "appointment_scheduled", "resolved", "cancelled"];

@Controller("admin")
@AdminOnly()
export class AdminRequestsController {
  @Get("requests")
  async list(@Query("status") status?: string, @Query("type") type?: string, @Query("customerUsername") customerUsername?: string) {
    if (status && !STATUSES.includes(status as RequestStatus)) throw new BadRequestException("UNKNOWN_STATUS");
    if (type && type !== "remote" && type !== "onsite") throw new BadRequestException("UNKNOWN_TYPE");
    const rows = await prisma.serviceRequest.findMany({
      where: { ...(status ? { status: status as RequestStatus } : {}), ...(type ? { type: type as RequestType } : {}),
        // Usernames are stored normalized; an unknown one matches nothing.
        ...(customerUsername ? { customer: { is: { username: normalizeUsername(String(customerUsername)) } } } : {}) },
      orderBy: { createdAt: "desc" }, take: 200,
      select: { id: true, code: true, type: true, status: true, category: true, customerName: true, assigneeId: true,
        createdAt: true, updatedAt: true, isSample: true },
    });
    const people = await prisma.user.findMany({ where: { id: { in: rows.flatMap((r) => (r.assigneeId ? [r.assigneeId] : [])) } }, select: { id: true, name: true } });
    const alertBefore = Date.now() - config.unclaimedAlertMinutes * 60_000;
    return rows.map((r) => ({ ...r, assignee: people.find((p) => p.id === r.assigneeId) ?? null,
      unclaimedAlert: r.status === "new" && r.createdAt.getTime() < alertBefore }));
  }

  /** Approved technicians for the assign menu, with whether they are free (one active request each). */
  @Get("technicians")
  async technicians() {
    const approved = await prisma.technicianApplication.findMany({ where: { status: "approved" }, select: { userId: true } });
    const users = await prisma.user.findMany({ where: { id: { in: approved.map((a) => a.userId) } }, select: { id: true, name: true, isSenior: true } });
    const busy = await prisma.serviceRequest.findMany({ where: { status: { in: ["assigned", "in_progress", "waiting_customer"] } }, select: { assigneeId: true } });
    return users.map((u) => ({ ...u, busy: busy.some((b) => b.assigneeId === u.id) }));
  }

  @Post("requests/:id/assign")
  @HttpCode(200)
  async assign(@Param("id", ParseUUIDPipe) id: string, @Body() body: { technicianId?: unknown }, @Req() req: AdminReq) {
    if (typeof body.technicianId !== "string") throw new BadRequestException("TECHNICIAN_REQUIRED");
    const r = await adminAssign(id, body.technicianId, req.session.user.id);
    return { id: r.id, status: r.status };
  }

  @Post("requests/:id/unassign")
  @HttpCode(200)
  async unassign(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    const r = await adminUnassign(id, req.session.user.id);
    return { id: r.id, status: r.status };
  }

  @Post("requests/:id/cancel")
  @HttpCode(200)
  async cancel(@Param("id", ParseUUIDPipe) id: string, @Body() body: { note?: string }, @Req() req: AdminReq) {
    const r = await move(id, "cancelled", { kind: "admin", id: req.session.user.id }, { note: body.note });
    return { id: r.id, status: r.status };
  }
}
