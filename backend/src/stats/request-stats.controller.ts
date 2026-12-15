import { BadRequestException, Controller, Get, Query } from "@nestjs/common";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { Can } from "../policy/can.decorator.js";
import { prisma } from "../prisma.js";
import { ONSITE_TOPICS, REMOTE_TOPICS } from "../requests/topics.js";
import { buckets, bucketOf, PERIODS, periodRange, type Period } from "./request-stats.js";

const TOPICS = [...REMOTE_TOPICS, ...ONSITE_TOPICS];

/** Growth statistics: counts and topic labels only, never a name, phone, address, text, code or id. Sample requests never count. */
@Controller("admin")
@AdminOnly()
export class RequestStatsController {
  @Get("stats")
  @Can("stats.view")
  async stats(@Query("period") p?: string) {
    const period = (p ?? "30d") as Period;
    if (!PERIODS.includes(period)) throw new BadRequestException("UNKNOWN_PERIOD");
    const to = new Date();
    const { from, unit } = periodRange(period, to);
    const rows = await prisma.serviceRequest.findMany({ where: { isSample: false, createdAt: { gte: from } },
      select: { createdAt: true, status: true, type: true, category: true } });
    const series = new Map(buckets(from, to, unit).map((b) => [b, 0]));
    for (const r of rows) { const b = bucketOf(r.createdAt, unit); series.set(b, (series.get(b) ?? 0) + 1); }
    const count = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).length;
    const resolved = count((r) => r.status === "resolved"), cancelled = count((r) => r.status === "cancelled");
    return {
      period, from: from.toISOString(), to: to.toISOString(), total: rows.length,
      outcome: { resolved, cancelled, open: rows.length - resolved - cancelled },
      byType: { remote: count((r) => r.type === "remote"), onsite: count((r) => r.type === "onsite") },
      unit, series: [...series].map(([start, n]) => ({ start, count: n })),
      // in-person bookings join several services into one category, so a request counts once per topic it contains
      topCategories: TOPICS.map((topic) => ({ topic, count: count((r) => r.category.includes(topic)) }))
        .filter((c) => c.count > 0).sort((a, b) => b.count - a.count).slice(0, 8),
    };
  }
}
