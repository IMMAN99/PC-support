import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";
import { createAdmin } from "../cli/create-admin.js";
import { Prisma } from "../generated/prisma/client.js";
import { searchPage } from "../search/engine.js";
import { recordSearch } from "../search/metrics.js";
import { codePointLength, validateQuery } from "../search/normalize.js";

type AdminReq = Request & { session: { user: { id: string } } };

@Controller("admin")
@AdminOnly()
export class AdminPeopleController {
  /** Senior level (A-26): only for approved technicians; every change is audited. */
  @Post("technicians/:userId/senior")
  @HttpCode(204)
  async senior(@Param("userId") userId: string, @Body() body: { isSenior?: unknown; reason?: unknown }, @Req() req: AdminReq) {
    if (typeof body.isSenior !== "boolean") throw new BadRequestException("INVALID_VALUE");
    const app = await prisma.technicianApplication.findUnique({ where: { userId } });
    if (!app) throw new NotFoundException();
    if (body.isSenior && app.status !== "approved") throw new ConflictException("NOT_APPROVED");
    await prisma.user.update({ where: { id: userId }, data: { isSenior: body.isSenior } });
    await writeAudit({ action: body.isSenior ? "technician.senior_set" : "technician.senior_removed", actorId: req.session.user.id,
      target: userId, details: typeof body.reason === "string" && body.reason ? { reason: body.reason.slice(0, 500) } : {} });
  }

  /**
   * S-3 person picker (spec Part S §13): any user may be looked up (technician, customer, admin). Only id, name, role and
   * username leave; never email or mobile. One page of 20, no cursor. No `q` is an empty list, not everybody.
   */
  @Post("people/search")
  @HttpCode(200)
  async search(@Body() body: unknown) {
    const t0 = performance.now();
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const metric = { list: "people" as const, mode: "none" as "exact" | "typo" | "all" | "none", words: 0, queryLength: 0, digitsOnly: false,
      results: 0, page: 1, latencyMs: 0, status: 200 };
    try {
      const { q } = b;
      if (q != null && typeof q !== "string") throw new BadRequestException("BAD_QUERY");
      if (typeof q !== "string") return [];
      metric.queryLength = codePointLength(q);
      const words = validateQuery(q);
      Object.assign(metric, { words: words.length, digitsOnly: /^[0-9]+$/.test(words.join("")) });
      const page = await searchPage(
        { from: Prisma.sql`"user" u`, text: Prisma.sql`u."searchText"`, createdAt: Prisma.sql`u."createdAt"`, id: Prisma.sql`u.id`, where: [] },
        words, null, 20, {});
      const rows = await prisma.user.findMany({ where: { id: { in: page.ids } }, select: { id: true, name: true, role: true, username: true } });
      const byId = new Map(rows.map((r) => [r.id, r]));
      const items = page.ids.flatMap((id) => byId.get(id) ?? []);
      Object.assign(metric, { mode: page.mode, results: items.length });
      return items;
    } catch (e) {
      metric.status = e instanceof BadRequestException ? 400 : 500;
      throw e;
    } finally {
      recordSearch({ ...metric, latencyMs: performance.now() - t0 });
    }
  }

  @Get("admins")
  admins() {
    return prisma.user.findMany({ where: { role: "admin" }, orderBy: { createdAt: "asc" },
      select: { id: true, name: true, email: true, twoFactorEnabled: true, banned: true, createdAt: true } });
  }

  /** A-15: an admin adds another admin; the new admin must switch on TOTP before admin pages open. */
  @Post("admins")
  @HttpCode(201)
  async addAdmin(@Body() body: { email?: unknown; name?: unknown; password?: unknown }, @Req() req: AdminReq) {
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || name.length < 3) throw new BadRequestException("INVALID_INPUT");
    if (password.length < 12) throw new BadRequestException("PASSWORD_LENGTH");
    if (await prisma.user.findUnique({ where: { email } })) throw new ConflictException("EMAIL_IN_USE");
    const id = await createAdmin(email, name, password, req.session.user.id);
    return { id };
  }

  /** Removing admin rights deactivates that account and ends its sessions. The last active admin can't be removed. */
  @Delete("admins/:userId")
  @HttpCode(204)
  async removeAdmin(@Param("userId") userId: string, @Req() req: AdminReq) {
    const target = await prisma.user.findUnique({ where: { id: userId } });
    if (!target || target.role !== "admin" || target.banned) throw new NotFoundException();
    const active = await prisma.user.count({ where: { role: "admin", OR: [{ banned: false }, { banned: null }] } });
    if (active <= 1) throw new ConflictException("LAST_ADMIN");
    await prisma.$transaction([
      prisma.user.update({ where: { id: userId }, data: { banned: true, banReason: "Admin rights removed" } }),
      prisma.session.deleteMany({ where: { userId } }),
    ]);
    await writeAudit({ action: "admin.removed", actorId: req.session.user.id, target: userId });
  }
}
