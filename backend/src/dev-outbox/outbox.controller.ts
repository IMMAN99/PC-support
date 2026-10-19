import { Controller, Get } from "@nestjs/common";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { prisma } from "../prisma.js";

/** Registered only when NODE_ENV=development (see app.module.ts). */
@Controller("dev/outbox")
export class DevOutboxController {
  @Get()
  @AdminOnly()
  list() {
    return prisma.devOutbox.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
  }
}
