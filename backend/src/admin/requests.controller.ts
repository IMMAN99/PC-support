import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import { assertCan, Can } from "../policy/can.decorator.js";
import { skipOf } from "../policy/skip.js";
import type { Request } from "express";
import type { RequestStatus, RequestType } from "../generated/prisma/enums.js";
import { normalizeUsername } from "../auth/username.js";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { config } from "../config.js";
import { workingAdmins } from "../technicians/tech-work.js";
import { prisma } from "../prisma.js";
import { allTopics } from "../requests/topics.js";
import { adminAssign, adminUnassign, move } from "../requests/moves.js";
import { Prisma } from "../generated/prisma/client.js";
import { searchPage } from "../search/engine.js";
import { orderedByIds, runSearch } from "../search/run.js";

type AdminReq = Request & { session: { user: { id: string } } };
const STATUSES: RequestStatus[] = ["new", "assigned", "in_progress", "waiting_customer", "escalated", "appointment_scheduled", "awaiting_choice", "resolved", "cancelled"];

const ROW_SELECT = { id: true, code: true, type: true, status: true, category: true, customerName: true, assigneeId: true,
  createdAt: true, updatedAt: true, isSample: true, urgent: true } as const;

/** The list row shared by GET and the search: assignee name and the unclaimed alert are added to the selected columns. */
async function withAssignees<R extends { assigneeId: string | null; status: string; createdAt: Date }>(rows: R[]) {
  const people = await prisma.user.findMany({ where: { id: { in: rows.flatMap((r) => (r.assigneeId ? [r.assigneeId] : [])) } }, select: { id: true, name: true } });
  const alertBefore = Date.now() - config.unclaimedAlertMinutes * 60_000;
  return rows.map((r) => ({ ...r, assignee: people.find((p) => p.id === r.assigneeId) ?? null,
    unclaimedAlert: r.status === "new" && r.createdAt.getTime() < alertBefore }));
}

@Controller("admin")
@OpenInside()
@AdminOnly()
export class AdminRequestsController {
  @Get("requests")
  @Can("requests.view_all")
  async list(@Query("status") status?: string, @Query("type") type?: string, @Query("customerUsername") customerUsername?: string, @Query("topic") topic?: string) {
    if (status && !STATUSES.includes(status as RequestStatus)) throw new BadRequestException("UNKNOWN_STATUS");
    if (type && type !== "remote" && type !== "onsite") throw new BadRequestException("UNKNOWN_TYPE");
    if (topic && !(await allTopics()).includes(topic)) throw new BadRequestException("UNKNOWN_TOPIC");
    const rows = await prisma.serviceRequest.findMany({
      where: { ...(status ? { status: status as RequestStatus } : {}), ...(type ? { type: type as RequestType } : {}),
        ...(topic ? { category: { contains: topic } } : {}), // in-person bookings join several services into one category
        // Usernames are stored normalized; an unknown one matches nothing.
        ...(customerUsername ? { customer: { is: { username: normalizeUsername(String(customerUsername)) } } } : {}) },
      orderBy: { createdAt: "desc" }, take: 200,
      select: ROW_SELECT,
    });
    return withAssignees(rows);
  }

  /** S-1 (spec Part S): the query travels in the body, never in the URL, and is never logged, audited or recorded. */
  @Post("requests/search")
  @Can("requests.view_all")
  @HttpCode(200)
  async search(@Body() body: unknown) {
    const topics = await allTopics();
    return runSearch("requests", body, async ({ b, words, cursor }) => {
      const { status, type, topic } = b;
      const where = [status ? Prisma.sql`r.status = ${status}::"RequestStatus"` : null, type ? Prisma.sql`r.type = ${type}::"RequestType"` : null,
        topic ? Prisma.sql`position(${topic}::text in r.category) > 0` : null]
        .filter((x): x is Prisma.Sql => x !== null);
      const page = await searchPage(
        { from: Prisma.sql`service_request r`, text: Prisma.sql`r."searchText"`, createdAt: Prisma.sql`r."createdAt"`, id: Prisma.sql`r.id`, where },
        words, cursor, (b.limit ?? 50) as number, { status: status ? String(status) : undefined, type: type ? String(type) : undefined, topic: topic ? String(topic) : undefined });
      const rows = await prisma.serviceRequest.findMany({ where: { id: { in: page.ids } }, select: ROW_SELECT });
      const items = await withAssignees(orderedByIds(page.ids, rows));
      return { mode: page.mode, results: items.length, response: { items, nextCursor: page.nextCursor, total: page.total, mode: page.mode } };
    }, { validate: ({ status, type, topic }) => {
      if (topic != null && topic !== "" && (typeof topic !== "string" || !topics.includes(topic))) throw new BadRequestException("UNKNOWN_TOPIC");
      if (status && !STATUSES.includes(status as RequestStatus)) throw new BadRequestException("UNKNOWN_STATUS");
      if (type && type !== "remote" && type !== "onsite") throw new BadRequestException("UNKNOWN_TYPE");
    } });
  }

  /** Approved technicians and admins (always senior) for the assign menu, with whether they are free (one active request each). */
  @Get("technicians")
  @Can("requests.assign")
  async technicians() {
    const approved = await prisma.technicianApplication.findMany({ where: { status: "approved" }, select: { userId: true } });
    const users = await prisma.user.findMany({ select: { id: true, name: true, isSenior: true, role: true },
      where: { AND: [{ OR: [{ banned: false }, { banned: null }] },
        { OR: [{ id: { in: approved.map((a) => a.userId) } }, { id: { in: await workingAdmins() } }] }] } });
    const busy = await prisma.serviceRequest.findMany({ where: { status: { in: ["assigned", "in_progress", "waiting_customer"] } }, select: { assigneeId: true } });
    return users.map(({ role, ...u }) => ({ ...u, isSenior: role === "admin" ? true : u.isSenior, busy: busy.some((b) => b.assigneeId === u.id) }));
  }

  @Post("requests/:id/assign")
  @Can("requests.assign")
  @HttpCode(200)
  async assign(@Param("id", ParseUUIDPipe) id: string, @Body() body: { technicianId?: unknown }, @Req() req: AdminReq) {
    if (typeof body.technicianId !== "string") throw new BadRequestException("TECHNICIAN_REQUIRED");
    const r = await adminAssign(id, body.technicianId, req.session.user.id);
    return { id: r.id, status: r.status };
  }

  @Post("requests/:id/unassign")
  @Can("requests.assign")
  @HttpCode(200)
  async unassign(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    const r = await adminUnassign(id, req.session.user.id);
    return { id: r.id, status: r.status };
  }

  @Post("requests/:id/cancel")
  @Can("requests.cancel")
  @HttpCode(200)
  async cancel(@Param("id", ParseUUIDPipe) id: string, @Body() body: { note?: string; byCustomer?: boolean }, @Req() req: AdminReq) {
    const own = await prisma.serviceRequest.findUnique({ where: { id }, select: { customerId: true } });
    await assertCan(req.session.user.id, "requests.cancel", { customerId: own?.customerId }, skipOf(req), id);
    const r = await move(id, "cancelled", { kind: "admin", id: req.session.user.id }, { note: body.note, byCustomer: body.byCustomer });
    return { id: r.id, status: r.status };
  }
}
