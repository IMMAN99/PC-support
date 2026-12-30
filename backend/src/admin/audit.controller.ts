import { BadRequestException, Body, Controller, Get, HttpCode, Post, Req } from "@nestjs/common";
import { Can } from "../policy/can.decorator.js";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { writeAudit } from "../audit/audit.js";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../prisma.js";
import { searchPage } from "../search/engine.js";
import { likePrefix } from "../search/like.js";
import { orderedByIds, runSearch } from "../search/run.js";

type AdminReq = Request & { session?: { user: { id: string } } };
const TEHRAN_OFFSET_MS = 12_600_000; // UTC+03:30, no daylight saving
const DAY_MS = 86_400_000;
const set = (v: unknown) => v != null && v !== "";

/** Start of a Tehran day (+ `plusDays`) as UTC text for comparing with the `timestamp` column; BAD_DATE if not a real YYYY-MM-DD. */
function tehranDayStart(v: unknown, plusDays = 0): string {
  const ms = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.UTC(+v.slice(0, 4), +v.slice(5, 7) - 1, +v.slice(8, 10)) : NaN;
  if (!(ms >= Date.UTC(1900, 0, 1) && ms < Date.UTC(3000, 0, 1)) || new Date(ms).toISOString().slice(0, 10) !== v) throw new BadRequestException("BAD_DATE");
  return new Date(ms + plusDays * DAY_MS - TEHRAN_OFFSET_MS).toISOString().slice(0, 23);
}

@Controller("admin/audit")
@AdminOnly()
export class AuditController {
  @Get()
  @Can("audit.read")
  async list(@Req() req: AdminReq) {
    await writeAudit({ action: "audit.viewed", actorId: req.session?.user.id, ip: req.ip ?? null });
    return prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  }

  /** S-3 (spec Part S §10): filters travel in the body; their values reach no log, metric or audit row. */
  @Post("search")
  @OpenInside()
  @Can("audit.read")
  @HttpCode(200)
  search(@Body() body: unknown, @Req() req: AdminReq) {
    return runSearch("audit", body, async ({ b, cursor }) => {
      const { person, action, from, to } = b as Record<string, string | undefined>;
      const where: Prisma.Sql[] = [];
      if (set(person)) {
        const p = likePrefix(person!); // a full id is its own prefix; the audit log has no FK, so deleted accounts match too
        where.push(Prisma.sql`(l."actorId" LIKE ${p} ESCAPE '\\' OR l.target LIKE ${p} ESCAPE '\\' OR l.details->>'insideOf' LIKE ${p} ESCAPE '\\')`);
      }
      if (set(action)) where.push(Prisma.sql`l.action LIKE ${likePrefix(action!)} ESCAPE '\\'`);
      if (set(from)) where.push(Prisma.sql`l."createdAt" >= ${tehranDayStart(from)}::timestamp`);
      if (set(to)) where.push(Prisma.sql`l."createdAt" < ${tehranDayStart(to, 1)}::timestamp`);
      if (!cursor) await writeAudit({ action: "audit.viewed", actorId: req.session?.user.id, ip: req.ip ?? null }); // once per search (first page); no filter values
      // `text` is unused in list mode (words === null) but the spec type needs it. A `q` in the body is ignored.
      const page = await searchPage(
        { from: Prisma.sql`audit_log l`, text: Prisma.sql`''`, createdAt: Prisma.sql`l."createdAt"`, id: Prisma.sql`l.id`, where },
        null, cursor, (b.limit ?? 50) as number,
        { person: set(person) ? person : undefined, action: set(action) ? action : undefined,
          from: set(from) ? from : undefined, to: set(to) ? to : undefined });
      const rows = orderedByIds(page.ids, await prisma.auditLog.findMany({ where: { id: { in: page.ids } } }));
      const insideOf = (r: { details: unknown }) => (r.details as { insideOf?: string } | null)?.insideOf; // an owner acted from inside this person's account (src/prisma.ts)
      const people = await prisma.user.findMany({ where: { id: { in: rows.flatMap((r) => [r.actorId ?? [], insideOf(r) ?? []].flat()) } }, select: { id: true, name: true, role: true } });
      const items = rows.map((r) => {
        const u = people.find((p) => p.id === r.actorId);
        return { ...r, actorName: u?.name ?? null, actorRole: u?.role ?? null, insideOfName: people.find((p) => p.id === insideOf(r))?.name ?? null };
      });
      return { mode: page.mode, results: items.length, response: { items, nextCursor: page.nextCursor, total: page.total, mode: page.mode } };
    }, { validate: ({ person, action, from, to }) => {
      if (set(person) && (typeof person !== "string" || person.length < 8 || person.length > 64 || person.includes("\u0000"))) throw new BadRequestException("BAD_PERSON");
      if (set(action) && (typeof action !== "string" || action.length > 100 || action.includes("\u0000"))) throw new BadRequestException("BAD_ACTION");
      const f = set(from) ? tehranDayStart(from) : null;
      const t = set(to) ? tehranDayStart(to) : null;
      if (f && t && f > t) throw new BadRequestException("BAD_DATE");
    } });
  }
}
