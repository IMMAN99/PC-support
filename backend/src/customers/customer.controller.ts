import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { RECHECK_MS } from "../payments/settle.js";
import { isHome, jobMoneyOpen, lockLiveQuotes, quotesOf, releaseLiveQuotes, visitFeeDue, welcomeLeft } from "../jobs/jobs.js";
import { workMoneyOpen } from "../wallet/wallet.js";
import { insideNow } from "../auth/acting.js";
import { readSettings } from "../policy/load.js";
import { Throttle } from "@nestjs/throttler";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";
import { blankCashoutDetails, cancelOpenRequestsOf, erasePersonalData } from "../retention/retention.js";
import { balanceOf, writeOffAll } from "../credits/ledger.js";
import { CONTACT_METHODS, latinDigits, OPEN, TOOLS } from "../requests/rules.js";
import { officeOnly, WAITING_CHOICE } from "../requests/handover.js";
import { AnySignIn, OpenInside } from "../auth/full-sign-in.guard.js";
import { homeOffered, STAFF_ONLY } from "../requests/visit-changes.js";
import { isOfficeVisit } from "../requests/moves.js";
import { chosenDay } from "../reservations/closing.js";
import { holders, notify, tellMoved } from "../staff-messages/notify.js";
import { TIME_LOST } from "../reservations/lost.js";
import { tehranIso } from "../reservations/office-days.js";
import { activeMonth } from "../plans/plans.js";
import { eraseApplication, PENDING } from "../applications/account.js";
import { removeStoredFile } from "../applications/applicant.service.js";
import { CustomerGuard } from "./customer.guard.js";

type Body = Record<string, unknown>;
const MAX_DEVICES = 20;

/** Trimmed string within [min, max]; undefined when absent (and not required). Empty string counts as present-but-empty when min is 0. */
function str(b: Body, k: string, min: number, max: number, required = false): string | undefined {
  const raw = b[k];
  if (raw === undefined || raw === null) { if (required) throw new BadRequestException(`FIELD_REQUIRED:${k}`); return undefined; }
  if (typeof raw !== "string") throw new BadRequestException(`FIELD_INVALID:${k}`);
  const v = raw.trim();
  if (v.length < min || v.length > max) throw new BadRequestException(`FIELD_LENGTH:${k}`);
  return v;
}

function deviceData(b: Body) {
  const label = str(b, "label", 1, 60, true)!;
  const os = str(b, "os", 0, 60);
  const remoteId = str(b, "remoteId", 0, 40);
  if (!TOOLS.includes(b.tool as string)) throw new BadRequestException("INVALID_TOOL");
  const rid = remoteId === undefined ? undefined : latinDigits(remoteId);
  if (rid !== undefined && !/^[0-9A-Za-z -]*$/.test(rid)) throw new BadRequestException("FIELD_INVALID:remoteId");
  return { label, os: os || null, tool: b.tool as string, remoteId: rid || null };
}

async function myDevice(userId: string, id: string) {
  const d = await prisma.customerDevice.findFirst({ where: { id, userId } });
  if (!d) throw new NotFoundException();
  return d;
}

async function myRequest(userId: string, code: string) {
  const r = await prisma.serviceRequest.findFirst({ where: { code, customerId: userId } });
  if (!r) throw new NotFoundException();
  return r;
}

/** Changes of the day a customer makes themselves on one request; choosing again after the office cancelled isn't counted. */
const MAX_DAY_CHANGES = 3;
type Row = Awaited<ReturnType<typeof myRequest>>;
/** The day itself is too late: somebody may already be waiting. */
const beforeTheDay = (r: Row) => !r.appointmentAt || tehranIso(r.appointmentAt) > tehranIso(new Date());
const dayRefusal = (r: Row) => !isOfficeVisit(r) ? "NOT_OFFICE_RESERVATION" : !beforeTheDay(r) ? "TOO_LATE" : !r.lostDay && r.customerMoves >= MAX_DAY_CHANGES ? "TOO_MANY_CHANGES" : null;
const officeCancellable = (r: Row) => r.status === "appointment_scheduled" && isOfficeVisit(r) && beforeTheDay(r);

/** Customer notes allowed on one request (audit C-02). */
const MAX_NOTES = 50;

const isWorker = (s: UserSession) => (s.user as { role?: string | null }).role !== "customer";

async function profile(userId: string) {
  const [u, p, devices] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, phoneNumber: true } }),
    prisma.customerProfile.findUnique({ where: { userId } }),
    prisma.customerDevice.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
  ]);
  return { name: u.name, phone: u.phoneNumber, contactMethod: p?.contactMethod ?? null, address: p?.address ?? null, devices };
}

/** The signed-in customer's own panel. Everything is scoped by the session's user id; someone else's row is a 404. */
@Controller("customer")
@OpenInside()
@UseGuards(CustomerGuard)
export class CustomerController {
  @Get("me")
  me(@Session() s: UserSession) { return profile(s.user.id); }

  @Patch("me")
  async update(@Body() b: Body, @Session() s: UserSession, @Req() req: Request) {
    const name = str(b, "name", 2, 100);
    if (name && isWorker(s)) throw new ForbiddenException("NAME_BY_CHANGE_REQUEST"); // a worker's name is checked by the office (T-2)
    if (name && !/\p{L}/u.test(name)) throw new BadRequestException("FIELD_INVALID:name"); // the number stands in for a missing name (GET /api/me nameNeeded)
    const address = str(b, "address", 0, 300);
    if (b.contactMethod !== undefined && !CONTACT_METHODS.includes(b.contactMethod as string)) throw new BadRequestException("INVALID_CONTACT_METHOD");
    const contactMethod = b.contactMethod as string | undefined;
    // the admin compares the name with the ID card: it stays while an application waits for an answer. One statement, so a form sent at this moment is seen
    if (name && !await prisma.$executeRaw`UPDATE "user" SET name = ${name}, "updatedAt" = now() WHERE id = ${s.user.id}
      AND (name = ${name} OR NOT EXISTS (SELECT 1 FROM technician_application WHERE "userId" = ${s.user.id} AND status::text = ANY(${PENDING})))`) throw new ConflictException("NAME_LOCKED");
    const fill = { ...(contactMethod ? { contactMethod } : {}), ...(address !== undefined ? { address: address || null } : {}) };
    await prisma.customerProfile.upsert({ where: { userId: s.user.id }, create: { userId: s.user.id, ...fill }, update: fill });
    await writeAudit({ action: "customer.profile_updated", actorId: s.user.id, details: { fields: Object.keys(b).filter((k) => ["name", "contactMethod", "address"].includes(k)) }, ip: req.ip ?? null });
    return profile(s.user.id);
  }

  @Delete("me")
  @OpenInside(false)
  @HttpCode(204)
  async remove(@Session() s: UserSession, @Req() req: Request, @Body() b?: { forfeit?: unknown }) {
    if (isWorker(s)) throw new ConflictException("WORK_ACCESS");
    // money design (owner option a): no deletion while a cash-out is open; credit left is lost only once the customer confirms
    if (await prisma.cashout.count({ where: { userId: s.user.id, status: { in: ["requested", "prepared", "approved"] } } })) throw new ConflictException("OPEN_CASHOUT");
    if (await jobMoneyOpen(prisma, s.user.id)) throw new ConflictException("JOB_MONEY_OPEN");
    if (await workMoneyOpen(prisma, s.user.id)) throw new ConflictException("WORK_MONEY_OPEN"); // somebody who worked here before
    // money may already be taken for a payment still being checked; deleting now would lose the credit it buys
    if (await prisma.payment.count({ where: { userId: s.user.id, OR: [{ status: "pending" },
      { status: "failed", createdAt: { gt: new Date(Date.now() - RECHECK_MS) } }] } })) throw new ConflictException("PAYMENT_PENDING");
    const bal = await balanceOf(s.user.id);
    if (b?.forfeit !== true && bal.cashable > 0) throw new ConflictException("CASHABLE_CREDIT");
    if (b?.forfeit !== true && bal.available > 0) throw new ConflictException("CREDIT_LEFT");
    // profile, devices, sessions cascade; open requests are cancelled first; requests keep code/type/status/dates with customerId null
    const files = await prisma.$transaction(async (tx) => {
      const now = new Date();
      await writeOffAll(tx, s.user.id, "حذف حساب");
      await blankCashoutDetails(tx, s.user.id);
      await cancelOpenRequestsOf(tx, s.user.id, "customer", now);
      // their name, phone and address leave every request at once, not after 12 months (audit F-13)
      for (const { id } of await tx.serviceRequest.findMany({ where: { customerId: s.user.id, personalDataErasedAt: null }, select: { id: true } })) await erasePersonalData(tx, id, now, "customer");
      const names = await eraseApplication(tx, s.user.id);
      if (!(await tx.user.deleteMany({ where: { id: s.user.id, role: "customer" } })).count) throw new ConflictException("WORK_ACCESS"); // became a worker meanwhile: all of this is undone
      await tx.auditLog.create({ data: { action: "customer.deleted", actorId: s.user.id, target: s.user.id, details: { by: "customer" }, ip: req.ip ?? null } });
      return names;
    });
    for (const f of files) await removeStoredFile(f).catch(() => undefined); // a leftover is swept by sweepOrphanFiles
  }

  @Post("devices")
  @HttpCode(201)
  async addDevice(@Body() b: Body, @Session() s: UserSession, @Req() req: Request) {
    const data = deviceData(b);
    const d = await prisma.$transaction(async (tx) => {
      if (await tx.customerDevice.count({ where: { userId: s.user.id } }) >= MAX_DEVICES) throw new ConflictException("TOO_MANY_DEVICES");
      return tx.customerDevice.create({ data: { ...data, userId: s.user.id } });
    });
    await writeAudit({ action: "customer.device_added", actorId: s.user.id, target: d.id, ip: req.ip ?? null });
    return d;
  }

  @Patch("devices/:id")
  async editDevice(@Param("id") id: string, @Body() b: Body, @Session() s: UserSession, @Req() req: Request) {
    await myDevice(s.user.id, id);
    const d = await prisma.customerDevice.update({ where: { id }, data: deviceData(b) });
    await writeAudit({ action: "customer.device_updated", actorId: s.user.id, target: id, ip: req.ip ?? null });
    return d;
  }

  @Delete("devices/:id")
  @HttpCode(204)
  async removeDevice(@Param("id") id: string, @Session() s: UserSession, @Req() req: Request) {
    await myDevice(s.user.id, id);
    await prisma.customerDevice.delete({ where: { id } });
    await writeAudit({ action: "customer.device_removed", actorId: s.user.id, target: id, ip: req.ip ?? null });
  }

  /** What the forms ask before a choice that needs credit (claude/Poshtiban_PC_Credit_Check_Design.md). Only an early answer: the server checks again when the request is sent. */
  @Get("credit-check")
  @AnySignIn()
  async creditCheck(@Session() s: UserSession) {
    const userId = s.user.id;
    const [bal, m, settings, pending] = await Promise.all([balanceOf(userId), activeMonth(prisma, userId), readSettings(), prisma.payment.count({ where: { userId, status: "pending" } })]);
    return { available: bal.available, freeUrgent: !!m && m.priorityUsed < (settings["plans.priority_per_month"] as number), paying: pending > 0 };
  }

  @Get("requests")
  async list(@Session() s: UserSession) {
    const rows = await prisma.serviceRequest.findMany({
      where: { customerId: s.user.id }, orderBy: { createdAt: "desc" },
      select: { code: true, type: true, status: true, category: true, createdAt: true, updatedAt: true, appointmentAt: true,
        _count: { select: { quotes: { where: { kind: "job", status: "sent" } } } } },
    });
    return rows.map(({ appointmentAt, _count, ...r }) => ({ ...r, hasTime: appointmentAt !== null, priceWaiting: _count.quotes > 0 }));
  }

  /** The open page asks every 15 seconds, which is also how the server knows it is open (jobs/customer-sms.ts); `hidden`: the tab isn't in view.
   *  A wide limit of its own: 300 open pages behind one address (an office, a mobile carrier). */
  @Get("requests/:code")
  @Throttle({ default: { limit: 1200, ttl: 60_000 } })
  async detail(@Param("code") code: string, @Session() s: UserSession, @Query("hidden") hidden?: string) {
    const r = await myRequest(s.user.id, code);
    // before the prices are read, so one that comes a moment later doesn't count as seen; updatedAt stays, nothing about the request changed
    if (!hidden && !insideNow() && OPEN.includes(r.status)) await prisma.$executeRaw`UPDATE service_request SET "customerSeenAt" = ${new Date()} WHERE id = ${r.id}`;
    const events = await prisma.requestEvent.findMany({ where: { requestId: r.id }, orderBy: { createdAt: "asc" } });
    const settings = await readSettings(), quotes = await quotesOf(r.id);
    return {
      code: r.code, type: r.type, status: r.status, priority: r.priority, urgent: r.urgent, urgentUntil: r.urgentUntil, category: r.category, description: r.description, os: r.os, tool: r.tool,
      contactMethod: r.contactMethod, preferredDate: r.preferredDate, preferredSlot: r.preferredSlot, visitChoice: r.visitChoice, address: r.address,
      publicNote: r.publicNote, appointment: r.status === "appointment_scheduled" && r.appointmentAt ? { kind: r.appointmentKind, at: r.appointmentAt } : null,
      lostDay: isOfficeVisit(r) ? r.lostDay?.toISOString().slice(0, 10) ?? null : null, canChangeDay: dayRefusal(r) === null, canCancel: r.status === "new" || (officeCancellable(r) && !quotes.some((q) => q.kind === "job" && q.status === "accepted")),
      // the note for the next technician stays internal
      handover: r.handoverText === null ? null : { text: r.handoverText, ...(r.status === WAITING_CHOICE ? { fee: await visitFeeDue(prisma, r.id), officeOnly: await officeOnly(prisma, r.id) } : {}) },
      homeOffer: homeOffered(r) ? { fee: await visitFeeDue(prisma, r.id) } : null, choiceNote: r.choiceNote, neighbourhood: r.neighbourhood, createdAt: r.createdAt, erased: r.personalDataErasedAt !== null,
      money: { quotes, home: isHome(r), confirmHours: settings["jobs.confirm_hours"], disputeHours: settings["jobs.dispute_hours"], creditToman: settings["credits.toman"], welcome: await welcomeLeft(prisma, r.id, s.user.id) },   // A-46: lets the panel say «پاک شده» instead of showing blanks
      // Staff notes stay internal: only the customer's own notes come back.
      events: events.filter((e) => e.byCustomer || !STAFF_ONLY.includes(e.note ?? "")).map((e) => ({ toStatus: e.toStatus, createdAt: e.createdAt, byCustomer: e.byCustomer, note: e.byCustomer ? e.note : null, timeLost: !e.byCustomer && e.note === TIME_LOST })),
    };
  }

  @Post("requests/:code/notes")
  @HttpCode(201)
  async addNote(@Param("code") code: string, @Body() b: Body, @Session() s: UserSession, @Req() req: Request) {
    const note = str(b, "body", 1, 1000, true)!;
    const r = await myRequest(s.user.id, code);
    if (!OPEN.includes(r.status)) throw new ConflictException("REQUEST_CLOSED");
    if (await prisma.requestEvent.count({ where: { requestId: r.id, byCustomer: true } }) >= MAX_NOTES) throw new ConflictException("TOO_MANY_NOTES");
    await prisma.$transaction(async (tx) => {
      await tx.requestEvent.create({ data: { requestId: r.id, fromStatus: r.status, toStatus: r.status, byCustomer: true, actorId: s.user.id, note } });
      if (r.assigneeId) await notify(tx, "customer_note", r.id, [r.assigneeId], { code: r.code });
    });
    await writeAudit({ action: "customer.note_added", actorId: s.user.id, target: r.id, ip: req.ip ?? null });
    return {};
  }

  /** Another day for an office reservation: a wish, as in the booking form; staff confirm the time. */
  @Post("requests/:code/day")
  @HttpCode(200)
  async changeDay(@Param("code") code: string, @Body() b: Body, @Session() s: UserSession, @Req() req: Request) {
    const r = await myRequest(s.user.id, code), refused = dayRefusal(r);
    if (refused) throw new ConflictException(refused);
    const chosen = await chosenDay(b?.day, b?.slot);
    await prisma.$transaction(async (tx) => {
      // guarded on the time and the count: staff setting a time, the closed-day message or a second press at the same moment wins or loses as a whole
      const { count } = await tx.serviceRequest.updateMany({ where: { id: r.id, status: r.status, appointmentAt: r.appointmentAt, customerMoves: r.customerMoves, lostDay: r.lostDay },
        data: { ...chosen, appointmentAt: null, closureAt: null, lostDay: null, lostSmsFailed: false, ...(r.lostDay ? {} : { customerMoves: { increment: 1 } }) } });
      if (!count) throw new ConflictException("STATUS_CHANGED");
      await tx.requestEvent.create({ data: { requestId: r.id, fromStatus: r.status, toStatus: r.status, byCustomer: true, actorId: s.user.id, note: `روز تازه: ${chosen.preferredDate}، ${chosen.preferredSlot}` } });
      await tellMoved(tx, r, await tx.serviceRequest.findUniqueOrThrow({ where: { id: r.id } }), s.user.id);
      // it had a confirmed time: customer service confirms the new one; before that its technician sets it, as always
      if (r.status === "appointment_scheduled") await notify(tx, "day_chosen", r.id, await holders(tx, "reservations.handle"), { code: r.code });
    });
    await writeAudit({ action: "customer.day_changed", actorId: s.user.id, target: r.id, ip: req.ip ?? null });
    return { code: r.code };
  }

  @Post("requests/:code/cancel")
  @HttpCode(200)
  async cancel(@Param("code") code: string, @Session() s: UserSession, @Req() req: Request) {
    const r = await myRequest(s.user.id, code);
    await prisma.$transaction(async (tx) => {
      await lockLiveQuotes(tx, r.id); // price rows before the request row, as everywhere a price can be live
      // With an accepted price the work may be done already (the device was brought, a second time was set), so staff end it, not the customer alone.
      if (officeCancellable(r) && await tx.quote.count({ where: { requestId: r.id, kind: "job", status: "accepted" } })) throw new ConflictException("PRICE_HELD");
      // status check inside the update: a technician claiming at the same moment wins, the cancel then fails
      const { count } = await tx.serviceRequest.updateMany({ where: officeCancellable(r) ? { id: r.id, status: r.status, appointmentAt: r.appointmentAt } : { id: r.id, status: "new" },
        data: { status: "cancelled", closedAt: new Date(), urgentUntil: null } });
      if (!count) throw new ConflictException("NOT_CANCELLABLE");
      await releaseLiveQuotes(tx, r.id, ["job", "visit_fee", "urgent_fee"]);
      await tx.requestEvent.create({ data: { requestId: r.id, fromStatus: r.status, toStatus: "cancelled", byCustomer: true, actorId: s.user.id } });
      await tellMoved(tx, r, { ...r, status: "cancelled" }, s.user.id, true);
    });
    await writeAudit({ action: "customer.request_cancelled", actorId: s.user.id, target: r.id, ip: req.ip ?? null });
    return { code: r.code, status: "cancelled" };
  }
}
