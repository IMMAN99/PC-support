import { Controller, Get, Req } from "@nestjs/common";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";

@Controller("admin/audit")
export class AuditController {
  @Get()
  @AdminOnly()
  async list(@Req() req: Request & { session?: { user: { id: string } } }) {
    await writeAudit({ action: "audit.viewed", actorId: req.session?.user.id, ip: req.ip ?? null });
    return prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  }
}
