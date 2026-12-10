import { Controller, Get, Query } from "@nestjs/common";
import { Can } from "../policy/can.decorator.js";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { prisma } from "../prisma.js";

/** Registered only when NODE_ENV=development (see app.module.ts). */
@Controller("dev/outbox")
export class DevOutboxController {
  @Get()
  @Can("outbox.read")
  @AdminOnly()
  list() {
    return prisma.devOutbox.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
  }

  /**
   * Development-only stand-in for SMS/email delivery: the signed-in person sees the messages addressed to
   * their own email, or to the mobile number they are verifying. Not registered outside development.
   */
  @Get("mine")
  mine(@Session() s: UserSession, @Query("phone") phone?: string) {
    const recipients = [s.user.email, ...(phone && /^09\d{9}$/.test(phone) ? [phone] : [])];
    return prisma.devOutbox.findMany({ where: { recipient: { in: recipients } }, orderBy: { createdAt: "desc" }, take: 5,
      select: { channel: true, recipient: true, subject: true, body: true, createdAt: true } });
  }
}
