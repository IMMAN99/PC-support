import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { Can } from "../policy/can.decorator.js";
import { prisma } from "../prisma.js";
import { isOfficeVisit, setOfficeTime } from "../requests/moves.js";
import { closedDays } from "./closing.js";
import { loseTime } from "./lost.js";
import { isClosedAt, openDays, openSlots, SLOTS, tehranIso } from "./office-days.js";

type AdminReq = Request & { session: { user: { id: string } } };
// No customerPhone: it is shown by POST /api/requests/:id/phone, which records each view.
const ROW = { id: true, code: true, status: true, category: true, customerName: true, customerPhone: true, assigneeId: true, appointmentAt: true, appointmentKind: true,
  closureAt: true, preferredDay: true, preferredDate: true, preferredSlot: true, lostDay: true, lostSmsFailed: true } as const;
const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

/** The days and slots a customer can choose; the booking forms of the portal ask for it. */
@Controller("office-days")
export class OfficeDaysController {
  @Get()
  @AllowAnonymous()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async days() { return { days: openDays(await closedDays(), new Date()) }; }
}

/** Customer service's reservations page (claude/Poshtiban_PC_Reservations_Design.md): who to call when the office closes, and whose day isn't confirmed yet. */
@Controller("admin/reservations")
@OpenInside()
@AdminOnly()
export class ReservationsController {
  @Get()
  @Can("reservations.handle")
  async list() {
    const now = new Date(), closed = await closedDays();
    const next = openDays(closed, now).find((d) => d.day > tehranIso(now))?.day ?? tehranIso(now);
    const rows = await prisma.serviceRequest.findMany({ select: ROW, orderBy: { createdAt: "asc" }, where: { isSample: false, status: { notIn: ["resolved", "cancelled"] },
      OR: [{ status: "appointment_scheduled", appointmentAt: { gt: now } }, { status: "appointment_scheduled", appointmentKind: "office", appointmentAt: null },
        { visitChoice: "office", appointmentAt: null, preferredDay: { not: null } }, { lostDay: { not: null } }] } });
    const people = await prisma.user.findMany({ where: { id: { in: rows.flatMap((r) => r.assigneeId ?? []) } }, select: { id: true, name: true } });
    const wishOver = (r: (typeof rows)[number]) => {
      const day = iso(r.preferredDay)!, slot = SLOTS.findIndex((s) => s.text === r.preferredSlot);
      return day <= next || (slot < 0 ? !openSlots(day, closed).length : !openSlots(day, closed).includes(slot as 0 | 1));
    };
    const show = (list: typeof rows, key: (r: (typeof rows)[number]) => string) => list.sort((a, b) => key(a).localeCompare(key(b)))
      .map(({ assigneeId, customerPhone, closureAt: _c, appointmentKind: _k, ...r }) => ({ ...r, preferredDay: iso(r.preferredDay), lostDay: iso(r.lostDay), hasPhone: !!customerPhone,
        assignee: people.find((p) => p.id === assigneeId) ?? null, byCustomer: r.status === "appointment_scheduled" && !r.appointmentAt && !r.lostDay })); // had a time and chose another day
    const at = (r: (typeof rows)[number]) => r.appointmentAt!.toISOString();
    return {
      closed: show(rows.filter((r) => r.appointmentKind === "office" && r.appointmentAt && r.closureAt), at),
      waiting: show(rows.filter((r) => !r.appointmentAt && (r.status === "appointment_scheduled" || r.lostDay || wishOver(r))), (r) => iso(r.lostDay ?? r.preferredDay) ?? ""),
      home: show(rows.filter((r) => r.appointmentKind === "onsite" && r.appointmentAt && isClosedAt(r.appointmentAt, closed)), at), // for information: a closed office doesn't stop a home visit
    };
  }

  @Post(":id/time")
  @Can("reservations.handle")
  @HttpCode(200)
  async time(@Param("id", ParseUUIDPipe) id: string, @Body() body: { at?: unknown }, @Req() req: AdminReq) {
    if (typeof body?.at !== "string" || !body.at) throw new BadRequestException("AT_REQUIRED");
    const r = await setOfficeTime(id, body.at, req.session.user.id);
    return { id: r.id, status: r.status };
  }

  /** Couldn't reach the customer: the time is cancelled and they get the SMS. */
  @Post(":id/no-answer")
  @Can("reservations.handle")
  @HttpCode(200)
  async noAnswer(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    const r = await prisma.serviceRequest.findUnique({ where: { id } });
    if (!r) throw new NotFoundException("REQUEST_NOT_FOUND");
    if (!isOfficeVisit(r)) throw new ConflictException("NOT_OFFICE_RESERVATION");
    if (!await loseTime(id, "staff", req.session.user.id)) throw new ConflictException("STATUS_CHANGED");
    return { id };
  }
}
