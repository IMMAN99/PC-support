import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import type { RequestStatus, RequestType } from "../generated/prisma/enums.js";
import { normalizeUsername } from "../auth/username.js";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { adminAssign, adminUnassign, move } from "../requests/moves.js";
import { Prisma } from "../generated/prisma/client.js";
import { searchPage } from "../search/engine.js";
import { recordSearch } from "../search/metrics.js";
import { codePointLength, validateQuery } from "../search/normalize.js";

type AdminReq = Request & { session: { user: { id: string } } };
const STATUSES: RequestStatus[] = ["new", "assigned", "in_progress", "waiting_customer", "escalated", "appointment_scheduled", "resolved", "cancelled"];

const ROW_SELECT = { id: true, code: true, type: true, status: true, category: true, customerName: true, assigneeId: true,
  createdAt: true, updatedAt: true, isSample: true } as const;

/** The list row shared by GET and the search: assignee name and the unclaimed alert are added to the selected columns. */
async function withAssignees<R extends { assigneeId: string | null; status: string; createdAt: Date }>(rows: R[]) {
  const people = await prisma.user.findMany({ where: { id: { in: rows.flatMap((r) => (r.assigneeId ? [r.assigneeId] : [])) } }, select: { id: true, name: true } });
  const alertBefore = Date.now() - config.unclaimedAlertMinutes * 60_000;
  return rows.map((r) => ({ ...r, assignee: people.find((p) => p.id === r.assigneeId) ?? null,
    unclaimedAlert: r.status === "new" && r.createdAt.getTime() < alertBefore }));
}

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
      select: ROW_SELECT,
    });
    return withAssignees(rows);
  }

  /** S-1 (spec Part S): the query travels in the body, never in the URL, and is never logged, audited or recorded. */
  @Post("requests/search")
  @HttpCode(200)
  async search(@Body() body: unknown) {
    const t0 = performance.now();
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const metric = { list: "requests" as const, mode: "none" as "exact" | "typo" | "all" | "none", words: 0, queryLength: 0, digitsOnly: false,
      results: 0, page: b.cursor == null ? 1 : 2, latencyMs: 0, status: 200 };
    try {
      const { q, status, type, cursor } = b;
      if (q != null && typeof q !== "string") throw new BadRequestException("BAD_QUERY");
      if (cursor != null && (typeof cursor !== "string" || !cursor)) throw new BadRequestException("BAD_CURSOR");
      if (status && !STATUSES.includes(status as RequestStatus)) throw new BadRequestException("UNKNOWN_STATUS");
      if (type && type !== "remote" && type !== "onsite") throw new BadRequestException("UNKNOWN_TYPE");
      if (typeof q === "string") metric.queryLength = codePointLength(q);
      const words = typeof q === "string" ? validateQuery(q) : null;
      if (words) Object.assign(metric, { words: words.length, digitsOnly: /^[0-9]+$/.test(words.join("")) });
      const where = [status ? Prisma.sql`r.status = ${status}::"RequestStatus"` : null, type ? Prisma.sql`r.type = ${type}::"RequestType"` : null]
        .filter((x): x is Prisma.Sql => x !== null);
      const page = await searchPage(
        { from: Prisma.sql`service_request r`, text: Prisma.sql`r."searchText"`, createdAt: Prisma.sql`r."createdAt"`, id: Prisma.sql`r.id`, where },
        words, (cursor as string | undefined) ?? null, (b.limit ?? 50) as number,
        { status: status ? String(status) : undefined, type: type ? String(type) : undefined });
      const rows = await prisma.serviceRequest.findMany({ where: { id: { in: page.ids } }, select: ROW_SELECT });
      const byId = new Map(rows.map((r) => [r.id, r]));
      // A row deleted between the two queries is simply left out.
      const items = await withAssignees(page.ids.flatMap((id) => byId.get(id) ?? []));
      Object.assign(metric, { mode: page.mode, results: items.length });
      return { items, nextCursor: page.nextCursor, total: page.total, mode: page.mode };
    } catch (e) {
      metric.status = e instanceof BadRequestException ? 400 : 500;
      throw e;
    } finally {
      recordSearch({ ...metric, latencyMs: performance.now() - t0 });
    }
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
