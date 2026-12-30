import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, UseGuards } from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { prisma } from "../prisma.js";
import { TechWorkGuard } from "../technicians/tech-work.js";
import { linkOf, waitingFor } from "./kinds.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";

/** A worker's own messages: approved technicians and staff. Everyone reads only their own. */
@Controller("messages")
@UseGuards(TechWorkGuard)
export class MessagesController {
  /** Open panels ask every 20 seconds, which is also how the server knows the panel is open. Not counted against the shared address, like the availability signal. */
  @Get()
  @OpenInside(false)
  @SkipThrottle()
  async list(@Session() s: UserSession) {
    const userId = s.user.id, lastSeenAt = new Date();
    await prisma.staffPanel.upsert({ where: { userId }, create: { userId, lastSeenAt }, update: { lastSeenAt } });
    const [unreadRows, newest] = await Promise.all([
      prisma.staffMessage.findMany({ where: { userId, readAt: null } }),
      prisma.staffMessage.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 200 }), // some may be hidden below
    ]);
    const known = new Set(newest.map((m) => m.id));
    const { staff, mine, waiting } = await waitingFor(prisma, userId, [...newest, ...unreadRows.filter((m) => !known.has(m.id))]);
    const unread = (m: { id: string; readAt: Date | null }) => !m.readAt && waiting.has(m.id);
    return {
      unread: mine.filter(unread).length,
      items: mine.filter((m) => known.has(m.id)).slice(0, 50).map((m) => ({ id: m.id, kind: m.kind, code: m.code, count: m.count, rush: m.rush, link: linkOf(m, staff), createdAt: m.createdAt, unread: unread(m) })),
    };
  }

  /** Everything up to the newest one the page has shown; one that came a moment later stays unread. */
  @Post("read-all")
  @HttpCode(200)
  async readAll(@Body() b: { until?: unknown }, @Session() s: UserSession) {
    const until = typeof b?.until === "string" ? new Date(b.until) : null;
    if (!until || Number.isNaN(until.getTime())) throw new BadRequestException("INVALID_DATE");
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`staff-sms:${s.user.id}`}))`; // wait for an SMS round, which holds all rows for a moment (sms.ts)
      // a row that is just being renewed is left alone: waiting for it could block that change
      await tx.$executeRaw`UPDATE staff_message SET "readAt" = ${new Date()} WHERE id IN
        (SELECT id FROM staff_message WHERE "userId" = ${s.user.id} AND "readAt" IS NULL AND "createdAt" <= ${until} FOR UPDATE SKIP LOCKED)`;
    });
    return {};
  }

  @Post(":id/read")
  @HttpCode(200)
  async read(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession) {
    const { count } = await prisma.staffMessage.updateMany({ where: { id, userId: s.user.id }, data: { readAt: new Date() } });
    if (!count) throw new NotFoundException("MESSAGE_NOT_FOUND");
    return {};
  }
}
