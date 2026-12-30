import { BadRequestException, Body, ConflictException, Controller, Get, Put, UseGuards } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { prisma } from "../prisma.js";
import { CustomerGuard } from "../customers/customer.guard.js";
import { readSettings } from "../policy/load.js";
import { planPrice, PLANS } from "../credits/pricing.js";
import { activeMonth, MONTH_MS } from "./plans.js";
import { normDevice } from "../jobs/jobs.js";
import { lockUser } from "../credits/ledger.js";
import { writeAudit } from "../audit/audit.js";
import type { Subscription } from "../generated/prisma/client.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";

/** One registered-computer change per (30 days / limit) since the last counted change. shortcut: spacing, not a true count; fine for the default 1. */
export function canChangeDevices(m: Subscription, limit: number, now = new Date()): boolean {
  if (m.devices.length === 0) return true;
  return limit > 0 && (!m.devicesChangedAt || now.getTime() - m.devicesChangedAt.getTime() >= MONTH_MS / limit);
}

/** The customer's plan (design §10, §12). */
@Controller("customer/plan")
@OpenInside()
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
    const plans = Object.fromEntries(Object.entries(PLANS).map(([k, p]) => [k, { ...p, priceToman: planPrice(k as keyof typeof PLANS, settings["credits.toman"] as number) }]));
    return {
      active: m && { plan: m.plan, startsAt: m.startsAt, endsAt: m.endsAt, devices: m.devices,
        devicesChangeLeft: canChangeDevices(m, settings["plans.device_changes_per_month"] as number, now) ? 1 : 0,
        priorityUsed: m.priorityUsed, priorityLimit: settings["plans.priority_per_month"] as number, planCreditsLeft: left._sum.change ?? 0 },
      paidAhead: ahead, plans,
    };
  }

  /** Sets the active month's registered computers (design §10 rule 7). */
  @Put("devices")
  async devices(@Session() s: UserSession, @Body() b: { devices?: unknown }) {
    const userId = s.user.id;
    if (!Array.isArray(b?.devices)) throw new BadRequestException("UNKNOWN_DEVICE");
    const wanted = [...new Set(b.devices.map(normDevice))];
    const limit = (await readSettings())["plans.device_changes_per_month"] as number;
    const m = await prisma.$transaction(async (tx) => {
      await lockUser(tx, userId);
      const m = await activeMonth(tx, userId);
      if (!m) throw new ConflictException("NO_PLAN");
      const saved = new Set((await tx.customerDevice.findMany({ where: { userId }, select: { remoteId: true } })).map((d) => normDevice(d.remoteId)).filter(Boolean));
      if (wanted.some((d) => !d || !saved.has(d))) throw new BadRequestException("UNKNOWN_DEVICE");
      if (wanted.length > PLANS[m.plan].devices) throw new BadRequestException("TOO_MANY_PLAN_DEVICES");
      const counted = m.devices.length > 0;
      if (counted && !canChangeDevices(m, limit)) throw new ConflictException("DEVICE_CHANGE_LIMIT");
      return tx.subscription.update({ where: { id: m.id }, data: { devices: wanted as string[], ...(counted ? { devicesChangedAt: new Date() } : {}) } });
    });
    await writeAudit({ action: "plan.devices_changed", actorId: userId, target: m.id, details: { count: m.devices.length } });
    return { devices: m.devices };
  }
}
