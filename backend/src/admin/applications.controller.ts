import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import type { ApplicationStatus } from "../generated/prisma/enums.js";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { writeAudit } from "../audit/audit.js";
import { streamStoredFile } from "../documents/serve.js";
import { prisma } from "../prisma.js";
import { moveApplication } from "../applications/transitions.js";
import { REQUESTABLE_ITEMS } from "../applications/rules.js";
import { missingForSubmit } from "../applications/applicant.service.js";
import { Prisma } from "../generated/prisma/client.js";
import { searchPage } from "../search/engine.js";
import { recordSearch } from "../search/metrics.js";
import { codePointLength, validateQuery } from "../search/normalize.js";

type AdminReq = Request & { session: { user: { id: string } } };
const STATUSES: ApplicationStatus[] = ["contact_unverified", "draft", "submitted", "under_review", "info_requested", "approved", "rejected", "suspended", "revoked", "withdrawn"];

function reasonOf(body: { reason?: unknown }) {
  const r = typeof body.reason === "string" ? body.reason.trim() : "";
  if (r.length < 3 || r.length > 1000) throw new BadRequestException("REASON_REQUIRED");
  return r;
}

/** The list row shared by GET and the search: the applicant's name, email and senior flag are added to the application. */
async function withApplicants<A extends { id: string; userId: string; status: string; submittedAt: Date | null; createdAt: Date }>(apps: A[]) {
  const users = await prisma.user.findMany({ where: { id: { in: apps.map((a) => a.userId) } },
    select: { id: true, name: true, email: true, isSenior: true } });
  return apps.map((a) => ({ id: a.id, status: a.status, submittedAt: a.submittedAt, createdAt: a.createdAt,
    user: users.find((u) => u.id === a.userId) }));
}

@Controller("admin")
@AdminOnly()
export class AdminApplicationsController {
  @Get("applications")
  async list(@Query("status") status?: string) {
    if (status && !STATUSES.includes(status as ApplicationStatus)) throw new BadRequestException("UNKNOWN_STATUS");
    const apps = await prisma.technicianApplication.findMany({
      where: status ? { status: status as ApplicationStatus } : {},
      orderBy: [{ submittedAt: "asc" }, { createdAt: "asc" }],
    });
    return withApplicants(apps);
  }

  /** S-2 (spec Part S): same rows as `list` (every application, joined to its user); the query travels in the body and is never logged. */
  @Post("applications/search")
  @HttpCode(200)
  async search(@Body() body: unknown) {
    const t0 = performance.now();
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const metric = { list: "applications" as const, mode: "none" as "exact" | "typo" | "all" | "none", words: 0, queryLength: 0, digitsOnly: false,
      results: 0, page: b.cursor == null ? 1 : 2, latencyMs: 0, status: 200 };
    try {
      const { q, status, cursor } = b;
      if (q != null && typeof q !== "string") throw new BadRequestException("BAD_QUERY");
      if (cursor != null && (typeof cursor !== "string" || !cursor)) throw new BadRequestException("BAD_CURSOR");
      if (status && !STATUSES.includes(status as ApplicationStatus)) throw new BadRequestException("UNKNOWN_STATUS");
      if (typeof q === "string") metric.queryLength = codePointLength(q);
      const words = typeof q === "string" ? validateQuery(q) : null;
      if (words) Object.assign(metric, { words: words.length, digitsOnly: /^[0-9]+$/.test(words.join("")) });
      const page = await searchPage(
        { from: Prisma.sql`technician_application a JOIN "user" u ON u.id = a."userId"`, text: Prisma.sql`u."searchText"`,
          createdAt: Prisma.sql`a."createdAt"`, id: Prisma.sql`a.id`,
          where: status ? [Prisma.sql`a.status = ${status}::"ApplicationStatus"`] : [] },
        words, (cursor as string | undefined) ?? null, (b.limit ?? 50) as number, { status: status ? String(status) : undefined });
      const rows = await prisma.technicianApplication.findMany({ where: { id: { in: page.ids } } });
      const byId = new Map(rows.map((r) => [r.id, r]));
      // A row deleted between the two queries is simply left out.
      const items = await withApplicants(page.ids.flatMap((id) => byId.get(id) ?? []));
      Object.assign(metric, { mode: page.mode, results: items.length });
      return { items, nextCursor: page.nextCursor, total: page.total, mode: page.mode };
    } catch (e) {
      metric.status = e instanceof BadRequestException ? 400 : 500;
      throw e;
    } finally {
      recordSearch({ ...metric, latencyMs: performance.now() - t0 });
    }
  }

  @Get("applications/:id")
  async detail(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    const app = await prisma.technicianApplication.findUnique({ where: { id }, include: { notes: { orderBy: { createdAt: "asc" } } } });
    if (!app) throw new NotFoundException();
    const [user, profile, documents, declarations, missing] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { id: app.userId }, select: { id: true, name: true, email: true, emailVerified: true,
        phoneNumber: true, phoneNumberVerified: true, isSenior: true, banned: true, createdAt: true } }),
      prisma.technicianProfile.findUnique({ where: { userId: app.userId } }),
      prisma.technicianDocument.findMany({ where: { userId: app.userId }, orderBy: { createdAt: "asc" },
        select: { id: true, type: true, originalName: true, mimeType: true, size: true, createdAt: true, deletedAt: true } }),
      prisma.declarationAcceptance.findMany({ where: { userId: app.userId }, orderBy: { acceptedAt: "asc" } }),
      missingForSubmit(app.userId),
    ]);
    await writeAudit({ action: "application.viewed", actorId: req.session.user.id, target: app.userId, ip: req.ip ?? null });
    return { application: app, user, profile, documents, declarations, missing, requestableItems: REQUESTABLE_ITEMS };
  }

  /** Streams a document through this authorised route only; every view is audited. */
  @Get("documents/:id")
  async document(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq, @Res({ passthrough: true }) res: Response) {
    const doc = await prisma.technicianDocument.findUnique({ where: { id } });
    if (!doc || doc.deletedAt) throw new NotFoundException();
    await writeAudit({ action: "document.viewed", actorId: req.session.user.id, target: doc.id,
      details: { type: doc.type, owner: doc.userId }, ip: req.ip ?? null });
    return streamStoredFile(res, doc);
  }

  @Post("applications/:id/open")
  @HttpCode(200)
  open(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    return moveApplication(id, "under_review", { kind: "admin", id: req.session.user.id });
  }

  @Post("applications/:id/approve")
  @HttpCode(200)
  approve(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    return moveApplication(id, "approved", { kind: "admin", id: req.session.user.id }, { onlyFrom: "under_review" });
  }

  @Post("applications/:id/reject")
  @HttpCode(200)
  reject(@Param("id", ParseUUIDPipe) id: string, @Body() body: { reason?: unknown }, @Req() req: AdminReq) {
    return moveApplication(id, "rejected", { kind: "admin", id: req.session.user.id }, { reason: reasonOf(body) });
  }

  @Post("applications/:id/request-info")
  @HttpCode(200)
  requestInfo(@Param("id", ParseUUIDPipe) id: string, @Body() body: { items?: unknown; message?: unknown }, @Req() req: AdminReq) {
    const items = Array.isArray(body.items) ? [...new Set(body.items)] : [];
    if (items.length === 0 || items.some((i) => !REQUESTABLE_ITEMS.includes(i as string))) throw new BadRequestException("INVALID_ITEMS");
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (message.length < 3 || message.length > 1000) throw new BadRequestException("MESSAGE_REQUIRED");
    return moveApplication(id, "info_requested", { kind: "admin", id: req.session.user.id },
      { requestedItems: items as string[], requestMessage: message });
  }

  @Post("applications/:id/suspend")
  @HttpCode(200)
  suspend(@Param("id", ParseUUIDPipe) id: string, @Body() body: { reason?: unknown }, @Req() req: AdminReq) {
    return moveApplication(id, "suspended", { kind: "admin", id: req.session.user.id }, { reason: reasonOf(body) });
  }

  @Post("applications/:id/reinstate")
  @HttpCode(200)
  reinstate(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    return moveApplication(id, "approved", { kind: "admin", id: req.session.user.id }, { onlyFrom: "suspended" });
  }

  @Post("applications/:id/revoke")
  @HttpCode(200)
  revoke(@Param("id", ParseUUIDPipe) id: string, @Body() body: { reason?: unknown }, @Req() req: AdminReq) {
    return moveApplication(id, "revoked", { kind: "admin", id: req.session.user.id }, { reason: reasonOf(body) });
  }

  /** Interview record (L1+): what the admin observed; it does not verify identity against official records. */
  @Put("applications/:id/interview")
  @HttpCode(204)
  async interview(@Param("id", ParseUUIDPipe) id: string, @Body() body: { heldAt?: unknown; outcome?: unknown; notes?: unknown }, @Req() req: AdminReq) {
    const outcome = body.outcome;
    if (!["passed", "failed", "not_held"].includes(outcome as string)) throw new BadRequestException("INVALID_OUTCOME");
    const heldAt = typeof body.heldAt === "string" ? new Date(body.heldAt) : null;
    if (outcome !== "not_held" && (!heldAt || isNaN(heldAt.getTime()))) throw new BadRequestException("INVALID_DATE");
    const notes = typeof body.notes === "string" ? body.notes.slice(0, 2000) : null;
    const app = await prisma.technicianApplication.update({ where: { id },
      data: { interviewOutcome: outcome as string, interviewAt: outcome === "not_held" ? null : heldAt, interviewNotes: notes } })
      .catch(() => { throw new NotFoundException(); });
    await writeAudit({ action: "application.interview_recorded", actorId: req.session.user.id, target: app.userId, details: { outcome } });
  }

  @Post("applications/:id/notes")
  @HttpCode(201)
  async note(@Param("id", ParseUUIDPipe) id: string, @Body() body: { body?: unknown }, @Req() req: AdminReq) {
    const text = typeof body.body === "string" ? body.body.trim() : "";
    if (text.length < 1 || text.length > 2000) throw new BadRequestException("INVALID_NOTE");
    if (!(await prisma.technicianApplication.findUnique({ where: { id } }))) throw new NotFoundException();
    const note = await prisma.applicationNote.create({ data: { applicationId: id, authorId: req.session.user.id, body: text } });
    await writeAudit({ action: "application.note_added", actorId: req.session.user.id, target: id });
    return note;
  }
}
