import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { Prisma } from "../generated/prisma/client.js";
import { writeAudit } from "../audit/audit.js";
import { readSettings } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { requestActor } from "../requests/queue.controller.js";
import { ACTIVE } from "../requests/rules.js";
import { assigneeRequest, badRequest, chargeVisit, conflict, normDevice, QUOTE_OPEN_STATUSES, quoteView, welcomeOff } from "./jobs.js";

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** The assigned technician's money steps on a request (design §6.2). */
@Controller("requests")
export class TechnicianJobsController {
  private async mine(id: string, s: UserSession) {
    return assigneeRequest(id, await requestActor(s.user as never, id, "requests.view_all"));
  }

  @Post(":id/free-check")
  @HttpCode(201)
  async freeCheck(@Param("id", ParseUUIDPipe) id: string, @Body() b: { deviceId?: unknown }, @Session() s: UserSession) {
    const r = await this.mine(id, s);
    if (r.type !== "remote") throw conflict("NOT_REMOTE");
    if (!ACTIVE.includes(r.status)) throw conflict("REQUEST_NOT_ACTIVE");
    const deviceId = normDevice(b?.deviceId);
    if (!deviceId) throw badRequest("INVALID_DEVICE");
    const phone = r.customer?.phoneNumber ?? r.customerPhone;
    if (!phone) throw conflict("FREE_CHECK_USED");
    try {
      const fc = await prisma.freeCheck.create({ data: { requestId: id, technicianId: s.user.id, phone, deviceId } });
      await writeAudit({ action: "job.free_check", actorId: s.user.id, target: id, details: { deviceId } });
      return { startedAt: fc.startedAt, minutes: (await readSettings())["jobs.free_check_minutes"] };
    } catch (e) {
      if (isUnique(e)) throw conflict("FREE_CHECK_USED");
      throw e;
    }
  }

  @Post(":id/quote")
  @HttpCode(201)
  async quote(@Param("id", ParseUUIDPipe) id: string, @Body() b: { priceItemId?: unknown; credits?: unknown; reason?: unknown }, @Session() s: UserSession) {
    const r = await this.mine(id, s);
    if (!(QUOTE_OPEN_STATUSES as readonly string[]).includes(r.status)) throw conflict("REQUEST_NOT_ACTIVE");
    let listCredits: number, priceItemId: string | null = null, reason: string | null = null;
    if (typeof b?.priceItemId === "string") {
      const p = await prisma.priceItem.findFirst({ where: { id: b.priceItemId, active: true } });
      if (!p) throw badRequest("INVALID_QUOTE");
      if (p.kind !== r.type) throw badRequest("PRICE_KIND");
      listCredits = p.credits; priceItemId = p.id;
    } else {
      const t = typeof b?.reason === "string" ? b.reason.trim() : "";
      if (!Number.isInteger(b?.credits) || (b.credits as number) < 1 || (b.credits as number) > 3000 || t.length < 3 || t.length > 300) throw badRequest("INVALID_QUOTE");
      listCredits = b.credits as number; reason = t;
    }
    const phone = r.customer?.phoneNumber ?? r.customerPhone ?? null;
    const deviceId = (await prisma.freeCheck.findUnique({ where: { requestId: id } }))?.deviceId ?? null;
    const q = await prisma.$transaction(async (tx) => {
      if (await tx.quote.count({ where: { requestId: id, kind: "job", status: { in: ["accepted", "done"] } } })) throw conflict("QUOTE_ACCEPTED");
      await tx.quote.updateMany({ where: { requestId: id, kind: "job", status: "sent" }, data: { status: "cancelled" } });
      const offPercent = await welcomeOff(tx, phone, deviceId);
      const created = await tx.quote.create({ data: { requestId: id, kind: "job", technicianId: s.user.id, customerId: r.customerId, phone, deviceId,
        priceItemId, reason, listCredits, offPercent, credits: Math.ceil(listCredits * (100 - offPercent) / 100), status: "sent" } });
      if (r.type === "onsite") await chargeVisit(tx, id, "visit"); // sending an on-site price means the technician came
      return created;
    }).catch((e) => { if (isUnique(e)) throw conflict("QUOTE_CHANGED"); throw e; });
    await writeAudit({ action: "job.quoted", actorId: s.user.id, target: id, details: { quoteId: q.id, listCredits, credits: q.credits, offPercent: q.offPercent } });
    return quoteView(q, null);
  }
}
