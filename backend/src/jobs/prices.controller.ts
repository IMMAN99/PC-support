import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { writeAudit } from "../audit/audit.js";
import type { JobKind } from "../generated/prisma/client.js";
import { Can } from "../policy/can.decorator.js";
import { prisma } from "../prisma.js";
import { TechWorkGuard } from "../technicians/tech-work.js";

type AdminReq = Request & { session: { user: { id: string } } };
const KINDS: JobKind[] = ["remote", "onsite"];
const bad = () => new BadRequestException("INVALID_PRICE");
const name = (v: unknown) => { if (typeof v !== "string" || v.trim().length < 2 || v.trim().length > 80) throw bad(); return v.trim(); };
const credits = (v: unknown) => { if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 3000) throw bad(); return v as number; };

/** What technicians quote from (design §6.1). */
@Controller("price-items")
@UseGuards(TechWorkGuard)
export class PriceItemsController {
  @Get()
  list() {
    return prisma.priceItem.findMany({ where: { active: true }, orderBy: [{ kind: "asc" }, { credits: "asc" }], select: { id: true, name: true, kind: true, credits: true } });
  }
}

@Controller("admin/prices")
@AdminOnly()
export class AdminPricesController {
  @Get()
  @Can("jobs.view")
  list() { return prisma.priceItem.findMany({ orderBy: [{ active: "desc" }, { kind: "asc" }, { credits: "asc" }] }); }

  @Post()
  @Can("prices.edit")
  async create(@Body() b: { name?: unknown; kind?: unknown; credits?: unknown }, @Req() req: AdminReq) {
    if (!KINDS.includes(b?.kind as JobKind)) throw bad();
    const p = await prisma.priceItem.create({ data: { name: name(b.name), kind: b.kind as JobKind, credits: credits(b.credits) } });
    await writeAudit({ action: "price.created", actorId: req.session.user.id, target: p.id, details: { name: p.name, kind: p.kind, credits: p.credits } });
    return p;
  }

  @Patch(":id")
  @Can("prices.edit")
  async update(@Param("id", ParseUUIDPipe) id: string, @Body() b: { name?: unknown; credits?: unknown; active?: unknown }, @Req() req: AdminReq) {
    const old = await prisma.priceItem.findUnique({ where: { id } });
    if (!old) throw new NotFoundException("PRICE_NOT_FOUND");
    const data: { name?: string; credits?: number; active?: boolean } = {};
    if (b?.name !== undefined) data.name = name(b.name);
    if (b?.credits !== undefined) data.credits = credits(b.credits);
    if (b?.active !== undefined) { if (typeof b.active !== "boolean") throw bad(); data.active = b.active; }
    const p = await prisma.priceItem.update({ where: { id }, data });
    await writeAudit({ action: "price.updated", actorId: req.session.user.id, target: id, details: { before: { credits: old.credits, active: old.active, name: old.name }, after: data } });
    return p;
  }
}
