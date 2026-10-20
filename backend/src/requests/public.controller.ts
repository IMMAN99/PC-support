import { BadRequestException, Body, Controller, HttpCode, NotFoundException, Post, Req, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { Prisma } from "../generated/prisma/client.js";
import { MOBILE_RE } from "../auth/auth.js";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";
import { CONTACT_METHODS, latinDigits, newCode, TOOLS } from "./rules.js";

type Body = Record<string, unknown>;
const str = (b: Body, k: string, min: number, max: number, required = true): string | null => {
  const v = typeof b[k] === "string" ? (b[k] as string).trim() : "";
  if (!v) { if (required) throw new BadRequestException(`FIELD_REQUIRED:${k}`); return null; }
  if (v.length < min || v.length > max) throw new BadRequestException(`FIELD_LENGTH:${k}`);
  return v;
};

@Controller("requests")
@AllowAnonymous()
@UseGuards(ThrottlerGuard)
export class PublicRequestsController {
  /** Customer request from the public site (wired in S5). Queued even when nobody is online (A-10). */
  @Post()
  @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async create(@Body() b: Body, @Req() req: Request) {
    const type = b.type;
    if (type !== "remote" && type !== "onsite") throw new BadRequestException("INVALID_TYPE");
    const phone = latinDigits(typeof b.phone === "string" ? b.phone.trim() : "");
    if (!MOBILE_RE.test(phone)) throw new BadRequestException("INVALID_MOBILE");
    const data: Prisma.ServiceRequestCreateInput = {
      code: newCode(), type, customerName: str(b, "name", 2, 100), customerPhone: phone,
      category: str(b, "category", 2, 200)!, description: str(b, "description", 0, 1000, type === "remote") ?? "",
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
      Object.assign(data, { preferredDate: str(b, "preferredDate", 4, 40, false), preferredSlot: str(b, "preferredSlot", 2, 40, false),
        visitChoice: visit, address: visit === "visit" ? str(b, "address", 5, 300) : null });
    }
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await prisma.serviceRequest.create({ data });
        await prisma.requestEvent.create({ data: { requestId: r.id, toStatus: "new" } });
        await writeAudit({ action: "request.created", target: r.id, details: { type }, ip: req.ip ?? null });
        return { code: r.code };
      } catch (e) {
        // tracking code collision (very unlikely): try a new code
        if (attempt < 3 && e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") { data.code = newCode(); continue; }
        throw e;
      }
    }
  }

  /** A-24: code + last 4 mobile digits. Wrong code and wrong digits give the same answer. */
  @Post("track")
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async track(@Body() b: Body) {
    const code = typeof b.code === "string" ? latinDigits(b.code).trim().toUpperCase() : "";
    const last4 = typeof b.last4 === "string" ? latinDigits(b.last4).trim() : "";
    const r = /^PC-[A-Z0-9]{6}$/.test(code) && /^\d{4}$/.test(last4)
      ? await prisma.serviceRequest.findUnique({ where: { code } }) : null;
    if (!r || !r.customerPhone || !r.customerPhone.endsWith(last4)) throw new NotFoundException("NOT_FOUND");
    return {
      code: r.code, type: r.type, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt,
      publicNote: r.publicNote, appointment: r.status === "appointment_scheduled" ? { kind: r.appointmentKind, at: r.appointmentAt } : null,
    };
  }
}
