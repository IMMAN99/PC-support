import { activeMonth } from "../plans/plans.js";
import { lockUser } from "../credits/ledger.js";
import { readSettings } from "../policy/load.js";
import { BadRequestException, Body, Controller, ForbiddenException, HttpCode, HttpException, HttpStatus, NotFoundException, Post, Req, UnauthorizedException, UseGuards } from "@nestjs/common";
import { holdVisitFee } from "../jobs/jobs.js";
import { startUrgent } from "../jobs/urgent.js";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous, OptionalAuth, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { Prisma } from "../generated/prisma/client.js";
import { writeAudit } from "../audit/audit.js";
import { config } from "../config.js";
import { chosenDay } from "../reservations/closing.js";
import { isOfficeVisit } from "./moves.js";
import { SLOTS } from "../reservations/office-days.js";
import { tellMoved } from "../staff-messages/notify.js";
import { prisma } from "../prisma.js";
import { RequireHumanCheckGuard } from "../human-check/require-human-check.guard.js";
import { CONTACT_METHODS, latinDigits, newCode, OPEN, TOOLS } from "./rules.js";
import { tehranPoint } from "../map/tehran.js";

type Body = Record<string, unknown>;
const str = (b: Body, k: string, min: number, max: number, required = true): string | null => {
  const v = typeof b[k] === "string" ? (b[k] as string).trim() : "";
  if (!v) { if (required) throw new BadRequestException(`FIELD_REQUIRED:${k}`); return null; }
  if (v.length < min || v.length > max) throw new BadRequestException(`FIELD_LENGTH:${k}`);
  return v;
};

@Controller("requests")
export class PublicRequestsController {
  /** Customer request from the public site (wired in S5). Queued even when nobody is online (A-10). Needs a signed-in account with a confirmed number. */
  @Post()
  @UseGuards(RequireHumanCheckGuard)
  @OptionalAuth()
  @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async create(@Body() b: Body, @Req() req: Request, @Session() s: UserSession | null) {
    if (!s) throw new UnauthorizedException("PHONE_CODE_REQUIRED");
    const u = s.user as UserSession["user"] & { phoneNumber?: string | null };
    if (!u.phoneNumber) throw new ForbiddenException("PHONE_NEEDED"); // staff who haven't confirmed a number yet
    const clientKey = b.clientKey ?? null;
    if (clientKey !== null && (typeof clientKey !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(clientKey))) throw new BadRequestException("INVALID_CLIENT_KEY");
    const again = () => clientKey ? prisma.serviceRequest.findUnique({ where: { customerId_clientKey: { customerId: u.id, clientKey } } }) : null;
    const earlier = await again();
    if (earlier) return { code: earlier.code };   // the same form fill sent again (slow answer, retry): same request
    // SEC-04. shortcut: count-then-create can exceed a cap by a little under parallel submits (bounded by the 5/min throttle); use a DB-side guard if abused.
    if (await prisma.serviceRequest.count({ where: { customerId: u.id, status: { in: OPEN } } }) >= config.customerOpenRequestsMax) throw new HttpException("OPEN_REQUEST_LIMIT", HttpStatus.TOO_MANY_REQUESTS);
    if (await prisma.serviceRequest.count({ where: { customerId: u.id, createdAt: { gte: new Date(Date.now() - 86_400_000) } } }) >= config.customerRequestsPerDay) throw new HttpException("DAILY_REQUEST_LIMIT", HttpStatus.TOO_MANY_REQUESTS);
    const type = b.type;
    if (type !== "remote" && type !== "onsite") throw new BadRequestException("INVALID_TYPE");
    if (b.urgent !== undefined && typeof b.urgent !== "boolean") throw new BadRequestException("INVALID_URGENT");
    const urgent = b.urgent === true;
    if (urgent && type !== "remote") throw new BadRequestException("URGENT_REMOTE_ONLY");
    if (urgent && !((await readSettings())["urgent.fee_credits"] as number)) throw new BadRequestException("URGENT_OFF");
    const name = str(b, "name", 2, 100)!;
    const data: Prisma.ServiceRequestCreateInput = {
      code: newCode(), type, customerName: name, customerPhone: u.phoneNumber, customer: { connect: { id: u.id } }, clientKey,
      category: str(b, "category", 2, 200)!, description: str(b, "description", 0, 1000, false) ?? "",
    };
    if (type === "remote") {
      const tool = b.tool ?? "unknown";
      if (!TOOLS.includes(tool as string)) throw new BadRequestException("INVALID_TOOL");
      const contact = b.contactMethod ?? "phone";
      if (!CONTACT_METHODS.includes(contact as string)) throw new BadRequestException("INVALID_CONTACT_METHOD");
      if (b.consent !== true) throw new BadRequestException("CONSENT_REQUIRED");
      Object.assign(data, { os: str(b, "os", 2, 60), tool, contactMethod: contact, consentRemote: true });
    } else {
      const visit = b.visitChoice ?? "office";
      if (visit !== "office" && visit !== "visit") throw new BadRequestException("INVALID_VISIT_CHOICE");
      const place = visit === "visit" && b.location !== undefined ? tehranPoint((b.location as Body | null)?.lat, (b.location as Body | null)?.lng) : null;
      Object.assign(data, { preferredDate: str(b, "preferredDate", 4, 40, false), preferredSlot: str(b, "preferredSlot", 2, 40, false),
        visitChoice: visit, address: visit === "visit" ? str(b, "address", 5, 300) : null, locationLat: place?.lat ?? null, locationLng: place?.lng ?? null },
        // a page from before the real day existed sends only the text; it still books
        b.preferredDay === undefined ? {} : await chosenDay(b.preferredDay, SLOTS.findIndex((x) => x.text === b.preferredSlot)));
    }
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await prisma.$transaction(async (tx) => {
          await lockUser(tx, u.id); // customer lock first, same order as settling a plan payment (no deadlock with holdVisitFee)
          // plans design §10 rule 10: a subscriber's request jumps the queue while the month's priority uses last
          const m = await activeMonth(tx, u.id);
          const limit = m ? (await readSettings(tx))["plans.priority_per_month"] as number : 0;
          const priority = !!m && (await tx.subscription.updateMany({ where: { id: m.id, priorityUsed: { lt: limit } }, data: { priorityUsed: { increment: 1 } } })).count === 1;
          const created = await tx.serviceRequest.create({ data: { ...data, priority: priority || urgent, urgent } });
          await tx.requestEvent.create({ data: { requestId: created.id, toStatus: "new" } });
          if (created.visitChoice === "visit") await holdVisitFee(tx, created.id, u.id); // job money §6.4: no fee, no booking
          if (urgent) await startUrgent(tx, created.id, u.id, priority); // a subscriber's priority use covers the fee
          // First request: the form name replaces the temporary name (the number); the profile learns how to reach / where to visit.
          await tx.user.updateMany({ where: { id: u.id, name: u.phoneNumber! }, data: { name } });
          // The first request pre-fills; later ones never overwrite what the customer saved in the panel (only empty fields are filled).
          const saved = await tx.customerProfile.findUnique({ where: { userId: u.id } });
          const fill = { ...(created.contactMethod ? { contactMethod: created.contactMethod } : {}), ...(created.address ? { address: created.address } : {}) };
          const empty = { ...(saved?.contactMethod ? {} : fill.contactMethod ? { contactMethod: fill.contactMethod } : {}), ...(saved?.address ? {} : fill.address ? { address: fill.address } : {}) };
          await tx.customerProfile.upsert({ where: { userId: u.id }, create: { userId: u.id, lastActiveAt: new Date(), ...fill }, update: { lastActiveAt: new Date(), ...empty } });
          await tellMoved(tx, null, await tx.serviceRequest.findUniqueOrThrow({ where: { id: created.id } }), u.id);
          return created;
        });
        await writeAudit({ action: "request.created", actorId: u.id, target: r.id, details: { type }, ip: req.ip ?? null });
        return { code: r.code };
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
          const same = await again();   // two copies of one submit raced: the other one won
          if (same) return { code: same.code };
          // tracking code collision (very unlikely): try a new code
          if (attempt < 3) { data.code = newCode(); continue; }
        }
        throw e;
      }
    }
  }

  /** A-24: code + last 4 mobile digits. Wrong code and wrong digits give the same answer. */
  @Post("track")
  @UseGuards(RequireHumanCheckGuard)
  @AllowAnonymous()
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async track(@Body() b: Body) {
    const code = typeof b.code === "string" ? latinDigits(b.code).trim().toUpperCase() : "";
    const last4 = typeof b.last4 === "string" ? latinDigits(b.last4).trim() : "";
    const r = /^PC-[A-Z0-9]{6}$/.test(code) && /^\d{4}$/.test(last4)
      ? await prisma.serviceRequest.findUnique({ where: { code } }) : null;
    if (!r || !r.customerPhone || !r.customerPhone.endsWith(last4)) throw new NotFoundException("NOT_FOUND");
    const running = !!r.urgentUntil && r.urgentUntil > new Date();
    const fee = r.urgent && !running && r.status !== "cancelled"
      ? await prisma.quote.findFirst({ where: { requestId: r.id, kind: "urgent_fee" }, orderBy: { createdAt: "desc" }, select: { status: true } }) : null;
    return {
      urgentUntil: running ? r.urgentUntil : null,
      urgentMissed: fee?.status === "cancelled" || fee?.status === "accepted", // accepted: the sweep gives it back within a minute
      code: r.code, type: r.type, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt,
      publicNote: r.publicNote, appointment: r.status === "appointment_scheduled" && r.appointmentAt ? { kind: r.appointmentKind, at: r.appointmentAt } : null,
      lostDay: isOfficeVisit(r) ? r.lostDay?.toISOString().slice(0, 10) ?? null : null, // the office closed and cancelled the time
    };
  }
}
