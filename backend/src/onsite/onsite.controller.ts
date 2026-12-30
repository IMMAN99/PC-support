import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { Can } from "../policy/can.decorator.js";
import { assertNotOwnRequest, workingAdmins } from "../technicians/tech-work.js";
import { prisma } from "../prisma.js";
import { adminAssign, adminUnassign, loadOnsite, scheduleVisit, swapTechnician } from "../requests/moves.js";

type AdminReq = Request & { session: { user: { id: string } } };
const RECENT_MS = 7 * 86_400_000;
// No customerPhone: the assigned technician contacts the customer (owner, 2026-12-16).
const ROW = { id: true, code: true, status: true, category: true, description: true, customerName: true, address: true, neighbourhood: true, handoverText: true, handoverNote: true, choiceNote: true, homeOfferedAt: true, locationLat: true, locationLng: true, preferredDate: true,
  preferredSlot: true, visitChoice: true, appointmentAt: true, appointmentKind: true, appointmentNote: true, isSample: true, assigneeId: true,
  createdAt: true } as const;
const technicianId = (b: { technicianId?: unknown }) => {
  if (typeof b?.technicianId !== "string") throw new BadRequestException("TECHNICIAN_REQUIRED");
  return b.technicianId;
};

/** The city lead's in-person visits (design: claude/Poshtiban_PC_Growth_CityLead_Pages_Design.md). Every write refuses remote requests as not found. */
@Controller("admin/onsite")
@OpenInside()
@AdminOnly()
export class OnsiteController {
  @Get()
  @Can("onsite.view")
  async list() {
    const rows = await prisma.serviceRequest.findMany({ select: ROW, where: { type: "onsite", OR: [
      { status: { notIn: ["resolved", "cancelled"] } }, { closedAt: { gte: new Date(Date.now() - RECENT_MS) } }] } });
    const people = await prisma.user.findMany({ where: { id: { in: rows.flatMap((r) => (r.assigneeId ? [r.assigneeId] : [])) } }, select: { id: true, name: true } });
    const t = (d: Date | null) => d?.getTime() ?? Infinity;
    return rows.sort((a, b) => t(a.appointmentAt) - t(b.appointmentAt) || a.createdAt.getTime() - b.createdAt.getTime())
      .map(({ assigneeId, ...r }) => ({ ...r, assignee: people.find((p) => p.id === assigneeId) ?? null }));
  }

  /** Who may take in-person work: approved, unbanned technicians with on-site work on, and admins (as adminAssign allows). */
  @Get("technicians")
  @Can("onsite.view")
  async technicians() {
    const approved = await prisma.technicianApplication.findMany({ where: { status: "approved" }, select: { userId: true } });
    const onsite = await prisma.technicianProfile.findMany({ where: { onSite: true, userId: { in: approved.map((a) => a.userId) } }, select: { userId: true, serviceArea: true } });
    const users = await prisma.user.findMany({ select: { id: true, name: true, isSenior: true, role: true },
      where: { AND: [{ OR: [{ banned: false }, { banned: null }] },
        { OR: [{ id: { in: onsite.map((o) => o.userId) }, role: "technician" }, { id: { in: await workingAdmins() } }] }] } });
    const busy = await prisma.serviceRequest.findMany({ where: { status: { in: ["assigned", "in_progress", "waiting_customer"] } }, select: { assigneeId: true } });
    // "busy" is the one active job; upcoming visits are counted apart so the city lead sees a full diary too
    const visits = await prisma.serviceRequest.findMany({ where: { status: "appointment_scheduled", appointmentAt: { gte: new Date() } }, select: { assigneeId: true } });
    return users.map(({ role, ...u }) => ({ ...u, isSenior: role === "admin" ? true : u.isSenior, busy: busy.some((b) => b.assigneeId === u.id),
      scheduled: visits.filter((v) => v.assigneeId === u.id).length, serviceArea: onsite.find((o) => o.userId === u.id)?.serviceArea ?? null }));
  }

  @Post(":id/assign")
  @Can("onsite.assign")
  @HttpCode(200)
  async assign(@Param("id", ParseUUIDPipe) id: string, @Body() body: { technicianId?: unknown }, @Req() req: AdminReq) {
    await assertNotOwnRequest(id, req.session.user as never, req);
    const tid = technicianId(body);
    await loadOnsite(id);
    const r = await adminAssign(id, tid, req.session.user.id);
    return { id: r.id, status: r.status };
  }

  @Post(":id/unassign")
  @Can("onsite.assign")
  @HttpCode(200)
  async unassign(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    await assertNotOwnRequest(id, req.session.user as never, req);
    await loadOnsite(id);
    const r = await adminUnassign(id, req.session.user.id);
    return { id: r.id, status: r.status };
  }

  @Post(":id/swap")
  @Can("onsite.assign")
  @HttpCode(200)
  async swap(@Param("id", ParseUUIDPipe) id: string, @Body() body: { technicianId?: unknown }, @Req() req: AdminReq) {
    await assertNotOwnRequest(id, req.session.user as never, req);
    const r = await swapTechnician(id, technicianId(body), req.session.user.id);
    return { id: r.id, status: r.status };
  }

  @Post(":id/schedule")
  @Can("onsite.schedule")
  @HttpCode(200)
  async schedule(@Param("id", ParseUUIDPipe) id: string, @Body() body: { at?: unknown; note?: unknown }, @Req() req: AdminReq) {
    await assertNotOwnRequest(id, req.session.user as never, req);
    if (typeof body?.at !== "string" || !body.at) throw new BadRequestException("AT_REQUIRED");
    const r = await scheduleVisit(id, body.at, typeof body.note === "string" ? body.note : undefined, req.session.user.id);
    return { id: r.id, status: r.status };
  }
}
