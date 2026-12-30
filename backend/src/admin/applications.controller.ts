import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from "@nestjs/common";
import { Can, may } from "../policy/can.decorator.js";
import type { Request, Response } from "express";
import type { ApplicationStatus } from "../generated/prisma/enums.js";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { writeAudit } from "../audit/audit.js";
import { streamStoredFile } from "../documents/serve.js";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { requireReason } from "../change-requests/change-requests.service.js";
import { moveApplication } from "../applications/transitions.js";
import { REQUESTABLE_ITEMS } from "../applications/rules.js";
import { missingForSubmit } from "../applications/applicant.service.js";
import { Prisma } from "../generated/prisma/client.js";
import { searchPage } from "../search/engine.js";
import { orderedByIds, runSearch } from "../search/run.js";

type AdminReq = Request & { session: { user: { id: string } } };
const STATUSES: ApplicationStatus[] = ["contact_unverified", "draft", "submitted", "under_review", "info_requested", "approved", "rejected", "suspended", "revoked", "withdrawn"];

/** DES-01: «needs action» is a filter value of its own: submitted plus under review. */
const NEEDS_ACTION = "needs_action";
const NEEDS_ACTION_STATUSES = ["submitted", "under_review"] as const;
const HISTORY_STATUSES: ApplicationStatus[] = ["approved", "rejected", "suspended", "revoked", "withdrawn"];
const knownStatus = (s: unknown) => s === NEEDS_ACTION || STATUSES.includes(s as ApplicationStatus);

/** The list row shared by GET and the search: the applicant's name, email and senior flag are added to the application. */
async function withApplicants<A extends { id: string; userId: string; status: string; submittedAt: Date | null; createdAt: Date }>(apps: A[]) {
  const users = await prisma.user.findMany({ where: { id: { in: apps.map((a) => a.userId) } },
    select: { id: true, name: true, email: true, isSenior: true } });
  const byId = new Map(users.map((u) => [u.id, u]));
  return apps.map((a) => ({ id: a.id, status: a.status, submittedAt: a.submittedAt, createdAt: a.createdAt, user: byId.get(a.userId) }));
}

@Controller("admin")
@OpenInside()
@AdminOnly()
export class AdminApplicationsController {
  @Get("applications")
  @Can("applications.view")
  async list(@Query("status") status?: string) {
    if (status && !knownStatus(status)) throw new BadRequestException("UNKNOWN_STATUS");
    const where = status === NEEDS_ACTION ? { status: { in: [...NEEDS_ACTION_STATUSES] } } : status ? { status: status as ApplicationStatus } : {};
    // C-18: the work queue (and the unfiltered list) keeps the OLDEST rows over the cap so nothing waits unseen; decided history keeps the newest.
    const history = !!status && (HISTORY_STATUSES as string[]).includes(status);
    const apps = await prisma.technicianApplication.findMany({
      where,
      orderBy: history ? [{ submittedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }] : [{ submittedAt: "asc" }, { createdAt: "asc" }],
      take: config.adminListLimit, // older history is reachable through the search
    });
    return withApplicants(history ? apps.reverse() : apps);
  }

  /** S-2 (spec Part S): same rows as `list` (every application, joined to its user); the query travels in the body and is never logged. */
  @Post("applications/search")
  @Can("applications.view")
  @HttpCode(200)
  search(@Body() body: unknown) {
    return runSearch("applications", body, async ({ b, words, cursor }) => {
      const { status } = b;
      const page = await searchPage(
        { from: Prisma.sql`technician_application a JOIN "user" u ON u.id = a."userId"`, text: Prisma.sql`u."searchText"`,
          createdAt: Prisma.sql`a."createdAt"`, id: Prisma.sql`a.id`,
          where: status === NEEDS_ACTION ? [Prisma.sql`a.status IN ('submitted', 'under_review')`]
            : status ? [Prisma.sql`a.status = ${status}::"ApplicationStatus"`] : [] },
        words, cursor, (b.limit ?? 50) as number, { status: status ? String(status) : undefined });
      const rows = await prisma.technicianApplication.findMany({ where: { id: { in: page.ids } } });
      const items = await withApplicants(orderedByIds(page.ids, rows));
      return { mode: page.mode, results: items.length, response: { items, nextCursor: page.nextCursor, total: page.total, mode: page.mode } };
    }, { validate: ({ status }) => {
      if (status && !knownStatus(status)) throw new BadRequestException("UNKNOWN_STATUS");
    } });
  }

  @Get("applications/:id")
  @Can("applications.view")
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
    return { application: app, user, profile, documents: await may(req.session.user.id, "documents.view") ? documents : [], declarations, missing, requestableItems: REQUESTABLE_ITEMS };
  }

  /** Streams a document through this authorised route only; every view is audited. */
  @Get("documents/:id")
  @Can("documents.view")
  async document(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq, @Res({ passthrough: true }) res: Response) {
    const doc = await prisma.technicianDocument.findUnique({ where: { id } });
    if (!doc || doc.deletedAt) throw new NotFoundException();
    await writeAudit({ action: "document.viewed", actorId: req.session.user.id, target: doc.id,
      details: { type: doc.type, owner: doc.userId }, ip: req.ip ?? null });
    return streamStoredFile(res, doc);
  }

  @Post("applications/:id/open")
  @Can("applications.decide")
  @HttpCode(200)
  open(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    return moveApplication(id, "under_review", { kind: "admin", id: req.session.user.id });
  }

  @Post("applications/:id/approve")
  @Can("applications.decide")
  @HttpCode(200)
  approve(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    return moveApplication(id, "approved", { kind: "admin", id: req.session.user.id }, { onlyFrom: "under_review" });
  }

  @Post("applications/:id/reject")
  @Can("applications.decide")
  @HttpCode(200)
  reject(@Param("id", ParseUUIDPipe) id: string, @Body() body: { reason?: unknown }, @Req() req: AdminReq) {
    return moveApplication(id, "rejected", { kind: "admin", id: req.session.user.id }, { reason: requireReason(body?.reason) });
  }

  @Post("applications/:id/request-info")
  @Can("applications.decide")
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
  @Can("applications.decide")
  @HttpCode(200)
  suspend(@Param("id", ParseUUIDPipe) id: string, @Body() body: { reason?: unknown }, @Req() req: AdminReq) {
    return moveApplication(id, "suspended", { kind: "admin", id: req.session.user.id }, { reason: requireReason(body?.reason) });
  }

  @Post("applications/:id/reinstate")
  @Can("applications.decide")
  @HttpCode(200)
  reinstate(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    return moveApplication(id, "approved", { kind: "admin", id: req.session.user.id }, { onlyFrom: "suspended" });
  }

  @Post("applications/:id/revoke")
  @Can("applications.decide")
  @HttpCode(200)
  revoke(@Param("id", ParseUUIDPipe) id: string, @Body() body: { reason?: unknown }, @Req() req: AdminReq) {
    return moveApplication(id, "revoked", { kind: "admin", id: req.session.user.id }, { reason: requireReason(body?.reason) });
  }

  /** Interview record (L1+): what the admin observed; it does not verify identity against official records. */
  @Put("applications/:id/interview")
  @Can("applications.decide")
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
  @Can("applications.decide")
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
