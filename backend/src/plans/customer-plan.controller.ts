import { Controller, Get, UseGuards } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { prisma } from "../prisma.js";
import { CustomerGuard } from "../customers/customer.guard.js";
import { readSettings } from "../policy/load.js";
import { planPrice, PLANS } from "../credits/pricing.js";
import { activeMonth, MONTH_MS } from "./plans.js";
import type { Subscription } from "../generated/prisma/client.js";

/** One registered-computer change per (30 days / limit) since the last counted change. shortcut: spacing, not a true count; fine for the default 1. */
export function canChangeDevices(m: Subscription, limit: number, now = new Date()): boolean {
  if (m.devices.length === 0) return true;
  return limit > 0 && (!m.devicesChangedAt || now.getTime() - m.devicesChangedAt.getTime() >= MONTH_MS / limit);
}

/** The customer's plan (design §10, §12). */
@Controller("customer/plan")
@UseGuards(CustomerGuard)
export class CustomerPlanController {
  @Get()
  async plan(@Session() s: UserSession) {
    const userId = s.user.id, now = new Date();
    const [m, ahead, settings, left] = await Promise.all([
      activeMonth(prisma, userId, now),
      prisma.subscription.findMany({ where: { userId, startsAt: { gt: now } }, orderBy: { startsAt: "asc" }, select: { plan: true, startsAt: true } }),
      readSettings(),
      prisma.ledgerEntry.aggregate({ _sum: { change: true }, where: { userId, lot: { source: "plan", expiresAt: { gt: now } } } }),
    ]);
    const plans = Object.fromEntries(Object.entries(PLANS).map(([k, p]) => [k, { ...p, priceToman: planPrice(k as keyof typeof PLANS) }]));
    return {
      active: m && { plan: m.plan, startsAt: m.startsAt, endsAt: m.endsAt, devices: m.devices,
        devicesChangeLeft: canChangeDevices(m, settings["plans.device_changes_per_month"] as number, now) ? 1 : 0,
        priorityUsed: m.priorityUsed, priorityLimit: settings["plans.priority_per_month"] as number, planCreditsLeft: left._sum.change ?? 0 },
      paidAhead: ahead, plans,
    };
  }
}
