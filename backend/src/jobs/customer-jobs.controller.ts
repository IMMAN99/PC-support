import { Body, Controller, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { writeAudit } from "../audit/audit.js";
import { CustomerGuard } from "../customers/customer.guard.js";
import { prisma } from "../prisma.js";
import { acceptLines, badRequest, chargeQuote, conflict, fitsPlace, isHome, linesOff, MAX_COUNT, MAX_SERVICES, QUOTE_OPEN_STATUSES, type Tx, welcomeLeft } from "./jobs.js";
import { readSettings } from "../policy/load.js";
import { Prisma } from "../generated/prisma/client.js";
import { holders, notify } from "../staff-messages/notify.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";

/** One to MAX_LINES different ids. */
const MAX_LINES = 50;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function idsOf(v: unknown): string[] {
  if (!Array.isArray(v) || !v.length || v.length > MAX_LINES || !v.every((x) => typeof x === "string" && UUID.test(x)) || new Set(v).size !== v.length) throw badRequest("INVALID_SERVICES");
  return v as string[];
}

/** The customer's answer to the services of a job, some or all of them (services design §4–5; §6.4 direct pay). */
@Controller("customer/requests/:code/services")
@OpenInside()
@UseGuards(CustomerGuard)
export class CustomerServicesController {
  /** These lines of this customer's request, or 404 if one of them is not. */
  private async mine(code: string, ids: string[], userId: string) {
    const r = await prisma.serviceRequest.findFirst({ where: { code, customerId: userId }, select: { id: true, code: true, type: true } });
    if (!r || await prisma.quote.count({ where: { id: { in: ids }, requestId: r.id, kind: "job" } }) !== ids.length) throw new NotFoundException();
    return r;
  }
  /** Locks the lines in id order (the one lock order) and returns them in the order they were sent; one with another status refuses them all. */
  private async lock(tx: Tx, ids: string[], status: "asked" | "sent" | "done") {
    await tx.$queryRaw`SELECT id FROM quote WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE`;
    const lines = await tx.quote.findMany({ where: { id: { in: ids }, status }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    if (lines.length !== ids.length) throw conflict("QUOTE_CHANGED");
    return lines;
  }
  private technicians = (lines: { technicianId: string | null }[]) => [...new Set(lines.map((q) => q.technicianId).filter((x): x is string => !!x))];

  /** One more service while the job runs. The customer has seen its price and said yes: it is held when the technician takes it on, not now. */
  @Post()
  @HttpCode(201)
  async add(@Param("code") code: string, @Body() b: { id?: unknown; count?: unknown; credits?: unknown }, @Session() s: UserSession, @Req() req: Request) {
    const count = b?.count ?? 1;
    if (typeof b?.id !== "string" || !Number.isInteger(count) || (count as number) < 1 || (count as number) > MAX_COUNT) throw badRequest("INVALID_SERVICES");
    if (!Number.isInteger(b.credits)) throw badRequest("INVALID_TOTAL");
    const p = await prisma.priceItem.findFirst({ where: { id: b.id, active: true } }), r = await this.mine(code, [], s.user.id);
    const listCredits = (p?.credits ?? 0) * (count as number);
    if (!p || listCredits > 3000) throw badRequest("INVALID_SERVICES");
    const id = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM service_request WHERE id = ${r.id} FOR UPDATE`;
      const now = await tx.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
      if (!(QUOTE_OPEN_STATUSES as readonly string[]).includes(now.status)) throw conflict("REQUEST_CHANGED");
      if (!fitsPlace(now.type, isHome(now), p.place)) throw badRequest("INVALID_SERVICES");
      const open = await tx.quote.findMany({ where: { requestId: r.id, kind: "job", status: { in: ["asked", "sent", "accepted"] } }, select: { priceItemId: true } });
      if (open.some((q) => q.priceItemId === p.id)) throw conflict("SERVICE_ALREADY_OPEN"); // looked at here: waiting on the unique index while holding the request could lock up with an accept
      if (open.length >= MAX_SERVICES) throw conflict("TOO_MANY_SERVICES");
      const w = await welcomeLeft(tx, r.id, s.user.id), credits = listCredits - linesOff([listCredits], w.percent, w.left)[0];
      if (credits !== b.credits) throw conflict(`TOTAL_CHANGED:${credits}`);
      // without a fixed price there is nothing to say yes to yet
      const q = await tx.quote.create({ data: { requestId: r.id, kind: "job", customerId: s.user.id, priceItemId: p.id, quantity: count as number, byCustomer: true, agreed: listCredits > 0, listCredits, credits, status: "asked" } });
      if (now.assigneeId) await notify(tx, "service_added", r.id, [now.assigneeId], { code: r.code });
      return q.id;
    }).catch((e) => { if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw conflict("SERVICE_ALREADY_OPEN"); throw e; });
    await writeAudit({ action: "job.service_added", actorId: s.user.id, target: r.id, ip: req.ip ?? null, details: { quoteId: id, credits: b.credits as number } });
    return { id, status: "asked" };
  }

  /** Takes back services the technician hasn't answered yet. */
  @Post("remove")
  @HttpCode(200)
  async remove(@Param("code") code: string, @Body() b: { ids?: unknown }, @Session() s: UserSession, @Req() req: Request) {
    const ids = idsOf(b?.ids), r = await this.mine(code, ids, s.user.id);
    await prisma.$transaction(async (tx) => {
      await this.lock(tx, ids, "asked");
      await tx.quote.updateMany({ where: { id: { in: ids } }, data: { status: "cancelled" } });
    });
    await writeAudit({ action: "job.service_removed", actorId: s.user.id, target: r.id, ip: req.ip ?? null, details: { quoteIds: ids } });
    return { ids, status: "cancelled" };
  }

  @Post("accept")
  @HttpCode(200)
  async accept(@Param("code") code: string, @Body() b: { ids?: unknown; pay?: unknown; credits?: unknown; amountToman?: unknown }, @Session() s: UserSession, @Req() req: Request) {
    const ids = idsOf(b?.ids), pay = b?.pay === undefined ? "credits" : b.pay;
    if (pay !== "credits" && pay !== "direct") throw badRequest("INVALID_PAY");
    if (!Number.isInteger(b.credits)) throw badRequest("INVALID_TOTAL");
    const r = await this.mine(code, ids, s.user.id);
    if (pay === "direct" && r.type !== "onsite") throw badRequest("DIRECT_ONSITE_ONLY");
    await prisma.$transaction(async (tx) => {
      const lines = await this.lock(tx, ids, "sent");
      // same lock order as a hand-over (price rows, then request row): the request must still be open and with the technician who sent them
      const [now] = await tx.$queryRaw<{ status: string; assigneeId: string | null }[]>`SELECT status, "assigneeId" FROM service_request WHERE id = ${r.id} FOR UPDATE`;
      if (!now || !(QUOTE_OPEN_STATUSES as readonly string[]).includes(now.status) || lines.some((q) => q.technicianId !== now.assigneeId)) throw conflict("REQUEST_CHANGED");
      await acceptLines(tx, { id: r.id, customerId: s.user.id }, lines, pay, b.credits as number, b.amountToman);
      await notify(tx, "price_accepted", r.id, this.technicians(lines), { code: r.code });
    });
    await writeAudit({ action: "job.accepted", actorId: s.user.id, target: r.id, ip: req.ip ?? null, details: { quoteIds: ids, credits: b.credits as number, pay } });
    return { ids, status: "accepted" };
  }

  @Post("refuse")
  @HttpCode(200)
  async refuse(@Param("code") code: string, @Body() b: { ids?: unknown }, @Session() s: UserSession, @Req() req: Request) {
    const ids = idsOf(b?.ids), r = await this.mine(code, ids, s.user.id);
    await prisma.$transaction(async (tx) => {
      const lines = await this.lock(tx, ids, "sent");
      await tx.quote.updateMany({ where: { id: { in: ids } }, data: { status: "declined" } });
      await notify(tx, "price_refused", r.id, this.technicians(lines), { code: r.code });
    });
    await writeAudit({ action: "job.declined", actorId: s.user.id, target: r.id, ip: req.ip ?? null, details: { quoteIds: ids } });
    return { ids, status: "declined" };
  }

  @Post("confirm")
  @OpenInside(false) // it pays the technician
  @HttpCode(200)
  async confirm(@Param("code") code: string, @Body() b: { ids?: unknown }, @Session() s: UserSession, @Req() req: Request) {
    const ids = idsOf(b?.ids), r = await this.mine(code, ids, s.user.id);
    await prisma.$transaction(async (tx) => {
      const lines = await this.lock(tx, ids, "done");
      if (await tx.dispute.count({ where: { quoteId: { in: ids }, status: "open" } })) throw conflict("QUOTE_CHANGED");
      for (const q of lines) await chargeQuote(tx, q.id, "customer");
    });
    await writeAudit({ action: "job.confirmed", actorId: s.user.id, target: r.id, ip: req.ip ?? null, details: { quoteIds: ids } });
    return { ids, status: "charged" };
  }
}

/** Objecting to one price line: a service, or the visit cost (design §6.3). */
@Controller("customer/requests/:code/quotes/:id")
@OpenInside()
@UseGuards(CustomerGuard)
export class CustomerJobsController {
  private async mine(code: string, id: string, userId: string) {
    const q = await prisma.quote.findFirst({ where: { id, request: { code, customerId: userId } }, include: { request: { select: { type: true, code: true } } } });
    if (!q) throw new NotFoundException();
    return q;
  }

  /** Within jobs.dispute_hours of being told (or of the charge, for a visit fee); one per quote (design §6.3). */
  @Post("dispute")
  @HttpCode(201)
  async dispute(@Param("code") code: string, @Param("id", ParseUUIDPipe) id: string, @Body() b: { reason?: unknown }, @Session() s: UserSession, @Req() req: Request) {
    const reason = typeof b?.reason === "string" ? b.reason.trim() : "";
    if (reason.length < 3 || reason.length > 1000) throw badRequest("REASON_REQUIRED");
    const q = await this.mine(code, id, s.user.id);
    // a price paid directly to the technician stays disputable when it ended "not fixed" or cancelled (owner, 2026-12-17)
    const directEnded = q.payMethod === "direct" && (q.status === "not_fixed" || q.status === "cancelled");
    const since = directEnded ? q.updatedAt : q.status === "done" && !q.toldAt ? new Date() : q.toldAt ?? q.doneAt ?? q.chargedAt; // finished but not told yet: the time hasn't started
    if (q.kind === "urgent_fee") throw conflict("NOT_DISPUTABLE"); // charged only when the promise was kept (urgent design §9 rule 8)
    if (!(q.status === "done" || q.status === "charged" || directEnded) || q.refundedAt || !since) throw conflict("NOT_DISPUTABLE");
    const hours = (await readSettings())["jobs.dispute_hours"] as number;
    // the technician's share becomes withdrawable at availableAt (fixed at charge); a later, longer window must not reopen it
    const earned = await prisma.techWalletEntry.findFirst({ where: { quoteId: id, reason: "job_earning" }, select: { availableAt: true } });
    const closesAt = Math.min(since.getTime() + hours * 3_600_000, earned?.availableAt?.getTime() ?? Infinity);
    if (Date.now() > closesAt) throw conflict("DISPUTE_CLOSED");
    try {
      const d = await prisma.$transaction(async (tx) => {
        const d = await tx.dispute.create({ data: { quoteId: id, customerId: s.user.id, reason } });
        if (q.technicianId) await notify(tx, "disputed", q.requestId, [q.technicianId], { code: q.request.code });
        await notify(tx, "dispute_decide", d.id, await holders(tx, "disputes.decide", { customerId: s.user.id, technicianId: q.technicianId }), { code: q.request.code });
        return d;
      });
      await writeAudit({ action: "job.disputed", actorId: s.user.id, target: q.requestId, ip: req.ip ?? null, details: { quoteId: id, disputeId: d.id } });
      return { id: d.id, status: d.status };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw conflict("DISPUTE_EXISTS");
      throw e;
    }
  }
}
