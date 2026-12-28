import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { writeAudit } from "../audit/audit.js";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { Throttle } from "@nestjs/throttler";
import { creditToman } from "../credits/pricing.js";
import { ServiceGroup, ServicePlace } from "../generated/prisma/client.js";
import { Can } from "../policy/can.decorator.js";
import { prisma } from "../prisma.js";
import { TechWorkGuard } from "../technicians/tech-work.js";

type AdminReq = Request & { session: { user: { id: string } } };
const bad = () => new BadRequestException("INVALID_PRICE");
const ORDER = [{ group: "asc" }, { sort: "asc" }, { name: "asc" }] as const; // groups in the order of the enum
type ServiceBody = Record<"name" | "nameEn" | "about" | "aboutEn" | "group" | "place" | "credits" | "sort" | "active", unknown>;
const words = (v: unknown, min: number, max: number) => { if (typeof v !== "string" || v.trim().length < min || v.trim().length > max) throw bad(); return v.trim(); };
const maybe = (v: unknown, max: number) => v === null ? null : words(v, 0, max) || null;
const whole = (v: unknown, min: number, max: number) => { if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) throw bad(); return v as number; };

/** The fields that were sent, checked. credits null = no fixed price: the technician writes it after the check. */
function fields(b: Partial<ServiceBody>) {
  if (b.group !== undefined && !(Object.values(ServiceGroup) as unknown[]).includes(b.group)) throw bad();
  if (b.place !== undefined && !(Object.values(ServicePlace) as unknown[]).includes(b.place)) throw bad();
  if (b.active !== undefined && typeof b.active !== "boolean") throw bad();
  return {
    ...(b.name !== undefined && { name: words(b.name, 2, 80) }),
    ...(b.nameEn !== undefined && { nameEn: maybe(b.nameEn, 80) }),
    ...(b.about !== undefined && { about: maybe(b.about, 200) }),
    ...(b.aboutEn !== undefined && { aboutEn: maybe(b.aboutEn, 200) }),
    ...(b.group !== undefined && { group: b.group as ServiceGroup }),
    ...(b.place !== undefined && { place: b.place as ServicePlace, kind: b.place === "any" ? "remote" as const : "onsite" as const }),
    ...(b.credits !== undefined && { credits: b.credits === null ? null : whole(b.credits, 1, 3000) }),
    ...(b.sort !== undefined && { sort: whole(b.sort, 0, 10_000) }),
    ...(b.active !== undefined && { active: b.active as boolean }),
  };
}

/** What we do and what it costs, for everybody (the website's price table). */
@Controller("services")
export class ServicesController {
  @Get()
  @AllowAnonymous()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async list() {
    const [toman, services] = await Promise.all([creditToman(), prisma.priceItem.findMany({ where: { active: true }, orderBy: [...ORDER],
      select: { id: true, group: true, name: true, nameEn: true, about: true, aboutEn: true, credits: true, place: true } })]);
    return { creditToman: toman, services };
  }
}

/** What technicians quote from (design §6.1). */
@Controller("price-items")
@UseGuards(TechWorkGuard)
export class PriceItemsController {
  @Get()
  list() {
    return prisma.priceItem.findMany({ where: { active: true }, orderBy: [...ORDER], select: { id: true, name: true, kind: true, group: true, place: true, credits: true } });
  }
}

@Controller("admin/prices")
@AdminOnly()
export class AdminPricesController {
  @Get()
  @Can("jobs.view")
  list() { return prisma.priceItem.findMany({ orderBy: [{ active: "desc" }, ...ORDER] }); }

  @Post()
  @Can("prices.edit")
  async create(@Body() b: Partial<ServiceBody>, @Req() req: AdminReq) {
    const { name, group, place, credits, ...rest } = fields(b ?? {});
    if (!name || !group || !place || credits === undefined) throw bad();
    const p = await prisma.priceItem.create({ data: { ...rest, name, group, place, credits, kind: rest.kind! } });
    await writeAudit({ action: "price.created", actorId: req.session.user.id, target: p.id, details: { name: p.name, group: p.group, place: p.place, credits: p.credits } });
    return p;
  }

  @Patch(":id")
  @Can("prices.edit")
  async update(@Param("id", ParseUUIDPipe) id: string, @Body() b: Partial<ServiceBody>, @Req() req: AdminReq) {
    const old = await prisma.priceItem.findUnique({ where: { id } });
    if (!old) throw new NotFoundException("PRICE_NOT_FOUND");
    const data = fields(b ?? {});
    const p = await prisma.priceItem.update({ where: { id }, data });
    const before = Object.fromEntries(Object.keys(data).map((k) => [k, old[k as keyof typeof old]]));
    await writeAudit({ action: "price.updated", actorId: req.session.user.id, target: id, details: { name: old.name, before, after: data } });
    return p;
  }
}
