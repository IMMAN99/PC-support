import { BadRequestException, Controller, Get, Query } from "@nestjs/common";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { Can } from "../policy/can.decorator.js";
import { prisma } from "../prisma.js";
import { readSettings } from "../policy/load.js";
import { maskPhone, shownName } from "../credits/sheba.js";

const DAY_MS = 86_400_000;

/** «اشتراک‌ها»: who is subscribed and until when (plans design §11). Never the registered computer IDs. */
@Controller("admin/subscriptions")
@AdminOnly()
export class AdminSubscriptionsController {
  @Get()
  @Can("subscriptions.view")
  async list(@Query("state") state = "active") {
    if (!["active", "ending", "ended"].includes(state)) throw new BadRequestException("INVALID_STATE");
    const now = new Date(), s = await readSettings();
    const days = s["plans.reminder_days"] as number, limit = s["plans.priority_per_month"] as number;
    const rows = await prisma.subscription.findMany({ where: { userId: { not: null }, endsAt: { gt: new Date(now.getTime() - 90 * DAY_MS) } },
      include: { user: { select: { name: true, phoneNumber: true } } }, orderBy: { endsAt: "desc" } });
    const byUser = new Map<string, typeof rows>();
    for (const r of rows) byUser.set(r.userId!, [...(byUser.get(r.userId!) ?? []), r]);
    const out = [];
    for (const [userId, ms] of byUser) {
      const active = ms.find((m) => m.startsAt <= now && m.endsAt > now);
      const ahead = ms.filter((m) => m.startsAt > now).length;
      const latest = ms[0]; // rows are newest end first
      const shown = active ?? latest;
      const isEnding = !!active && ahead === 0 && active.endsAt.getTime() - now.getTime() <= days * DAY_MS;
      const keep = state === "active" ? !!active : state === "ending" ? isEnding : !active && ahead === 0 && latest.endsAt <= now;
      if (!keep) continue;
      out.push({ userId, name: shownName(shown.user), phone: maskPhone(shown.user?.phoneNumber), plan: shown.plan, endsAt: shown.endsAt,
        paidAheadMonths: ahead, priorityUsed: shown.priorityUsed, priorityLimit: limit, deviceCount: shown.devices.length });
    }
    return out.slice(0, 200);
  }
}
