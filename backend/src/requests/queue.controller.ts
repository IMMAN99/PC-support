import { Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import type { Prisma } from "../generated/prisma/client.js";
import type { RequestStatus } from "../generated/prisma/enums.js";
import { writeAudit } from "../audit/audit.js";
import { insideNow } from "../auth/acting.js";
import { prisma } from "../prisma.js";
import { assertNotOwnRequest, canDoTechWork, TechWorkGuard, techActor } from "../technicians/tech-work.js";
import { claim, move, release, type MoveInput, type RequestActor } from "./moves.js";
import { ACTIVE, summarize } from "./rules.js";
import { assertCan } from "../policy/can.decorator.js";
import { readSkip, type Skip } from "../policy/skip.js";
import { overDebtLimit } from "../wallet/wallet.js";
import { staffMoneyView } from "../jobs/jobs.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";

const SUMMARY = { id: true, code: true, type: true, category: true, os: true, tool: true, description: true, createdAt: true, isSample: true,
  escalationNote: true, priority: true, urgent: true, urgentUntil: true,
  handoverText: true, handoverNote: true, neighbourhood: true, visitChoice: true, preferredDate: true, preferredSlot: true,
  quotes: { where: { kind: "job", status: "asked" }, orderBy: { createdAt: "asc" }, select: { priceItemId: true, quantity: true } } } as const;

type Row = Prisma.ServiceRequestGetPayload<{ select: typeof SUMMARY }>;
/** Customer contact, the address and the customer's note on a handover are never part of these summaries; they are shown only to the assignee (GET /api/requests/:id, the number by POST /api/requests/:id/phone). */
function toSummary(names: Map<string, string>) {
  const short = (v: string | null) => (v ? summarize(v) : null);
  return ({ quotes, ...r }: Row) => ({ ...r, description: summarize(r.description), escalationNote: short(r.escalationNote), handoverText: short(r.handoverText), handoverNote: short(r.handoverNote), neighbourhood: short(r.neighbourhood), preferredDate: short(r.preferredDate), preferredSlot: short(r.preferredSlot),
    services: quotes.flatMap((q) => { const name = q.priceItemId && names.get(q.priceItemId); return name ? [q.quantity > 1 ? `${name} × ${q.quantity.toLocaleString("fa-IR")}` : name] : []; }) });
}

@Controller()
@OpenInside()
@UseGuards(TechWorkGuard)
export class QueueController {
  @Get("queue")
  async queue(@Session() s: UserSession) {
    const me = await techActor(s.user.id, await canDoTechWork(s.user as never));
    const [waiting, escalated, mine, appointments] = await Promise.all([
      prisma.serviceRequest.findMany({ where: { status: "new", ...(me.onSite === false ? { type: "remote" as const } : {}) }, orderBy: [{ priority: "desc" }, { createdAt: "asc" }], take: 200, select: SUMMARY }), // C-18: the 200 oldest, so nothing waits behind the cap
      me.isSenior ? prisma.serviceRequest.findMany({ where: { status: "escalated", ...(me.onSite === false ? { type: "remote" as const } : {}) }, orderBy: { updatedAt: "asc" }, take: 200, select: SUMMARY }) : [],
      prisma.serviceRequest.findFirst({ where: { assigneeId: me.id, status: { in: ACTIVE } }, select: { id: true, code: true, status: true } }),
      prisma.serviceRequest.findMany({ where: { assigneeId: me.id, status: "appointment_scheduled" }, orderBy: { appointmentAt: "asc" },
        select: { id: true, code: true, appointmentKind: true, appointmentAt: true } }),
    ]);
    const ids = [...waiting, ...escalated].flatMap((r) => r.quotes.flatMap((q) => q.priceItemId ?? []));
    const short = toSummary(new Map((await prisma.priceItem.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((p) => [p.id, p.name])));
    return { isSenior: me.isSenior, waiting: waiting.map(short), escalated: escalated.map(short), mine, appointments,
      debtLimitReached: await overDebtLimit(prisma, me.id) };
  }

  @Post("queue/:id/claim")
  @HttpCode(200)
  async claim(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession, @Req() req: Request) {
    await assertNotOwnRequest(id, s.user as never, req);
    const r = await claim(id, await techActor(s.user.id, await canDoTechWork(s.user as never)));
    return { id: r.id, status: r.status };
  }

  @Post("requests/:id/release")
  @HttpCode(200)
  async release(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession) {
    const r = await release(id, await techActor(s.user.id, await canDoTechWork(s.user as never)));
    return { id: r.id, status: r.status };
  }
}

/** An admin acts as a (senior) technician only on a request assigned to them; otherwise as admin. */
export async function requestActor(user: { id: string; role?: string | null }, requestId: string,
    action: "requests.view_all" | "requests.cancel", skip: Skip | null = null): Promise<RequestActor> {
    if (user.role === "admin") {
      const r = await prisma.serviceRequest.findUnique({ where: { id: requestId }, select: { assigneeId: true, customerId: true } });
      // Own request: re-check the ban in the database, not in the session copy.
      if (r?.assigneeId === user.id) return techActor(user.id, await canDoTechWork(user));
      await assertCan(user.id, action, { customerId: r?.customerId }, skip, requestId); // acting as staff on someone else's request: the policy engine decides
      return { kind: "admin", id: user.id };
    }
    return techActor(user.id, await canDoTechWork(user));
}

/** Assignee (approved technician) or admin. Contact details are returned here only, and each view is audited. */
@Controller("requests")
@OpenInside()
export class RequestDetailController {
  /** The request, if this person may see it; `closed`: the job is over for its technician, so contact details are for staff only. */
  private async visible(id: string, s: UserSession) {
    const actor = await requestActor(s.user as never, id, "requests.view_all");
    const r = await prisma.serviceRequest.findUnique({ where: { id }, include: { events: { orderBy: { createdAt: "asc" } } } });
    if (!r) throw new NotFoundException();
    if (actor.kind === "technician" && r.assigneeId !== actor.id) throw new ForbiddenException("NOT_YOUR_REQUEST");
    return { actor, r, closed: actor.kind === "technician" && (r.status === "resolved" || r.status === "cancelled") };
  }

  @Get(":id")
  async detail(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession, @Req() req: Request) {
    const { actor, r, closed } = await this.visible(id, s);
    await writeAudit({ action: "request.viewed", actorId: actor.id, target: r.id, ip: req.ip ?? null });
    if (!insideNow()) await prisma.staffMessage.updateMany({ where: { userId: actor.id, target: r.id, readAt: null }, data: { readAt: new Date() } }); // whoever has the request open has seen its messages, but not an owner in their account
    const assignee = r.assigneeId ? await prisma.user.findUnique({ where: { id: r.assigneeId }, select: { id: true, name: true } }) : null;
    const customerDevices = r.customerId && !closed ? await prisma.customerDevice.findMany({ where: { userId: r.customerId }, orderBy: { createdAt: "asc" } }) : undefined;
    const customerUsername = actor.kind === "admin" && r.customerId
      ? (await prisma.user.findUnique({ where: { id: r.customerId }, select: { displayUsername: true } }))?.displayUsername ?? null : undefined;
    // internal ids, the customer's retry key, when they last looked and which SMS went are not for the screen (audit SA-15); searchText is omitted by the client (src/prisma.ts)
    const { clientKey: _k, customerId: _c, assigneeId: _a, handedOverById: _h, customerSeenAt: _s, priceSmsAt: _p, priceRemindedAt: _r, takenSmsAt: _t, smsFailedAt: _f, customerPhone, ...shown } = r;
    return { ...shown, hasPhone: !closed && !!customerPhone, ...(closed ? { address: null, neighbourhood: null, choiceNote: null, locationLat: null, locationLng: null } : {}), assignee, money: await staffMoneyView(r.id), ...(customerDevices ? { customerDevices } : {}), ...(customerUsername !== undefined ? { customerUsername } : {}) };
  }

  /** The customer's number, only when asked for; each view is recorded. */
  @Post(":id/phone")
  @HttpCode(200)
  async phone(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession, @Req() req: Request) {
    const { actor, r, closed } = await this.visible(id, s);
    if (closed || !r.customerPhone) throw new NotFoundException();
    await writeAudit({ action: "request.viewed", actorId: actor.id, target: r.id, details: { phone: true }, ip: req.ip ?? null });
    return { customerPhone: r.customerPhone };
  }

  @Post(":id/move")
  @HttpCode(200)
  async move(@Param("id", ParseUUIDPipe) id: string, @Body() body: MoveInput & { to?: string }, @Session() s: UserSession, @Req() req: Request) {
    // An admin moves someone else's request only to close it (resolve/cancel): the same power as cancelling.
    const actor = await requestActor(s.user as never, id, "requests.cancel", await readSkip(req));
    const r = await move(id, body.to as RequestStatus, actor, body);
    return { id: r.id, status: r.status };
  }
}
