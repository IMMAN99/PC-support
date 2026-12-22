import type { PlanKind, Prisma, Subscription } from "../generated/prisma/client.js";
import { prisma } from "../prisma.js";
import { addLot, lockUser } from "../credits/ledger.js";
import { PLANS } from "../credits/pricing.js";

type Tx = Prisma.TransactionClient;
export const MONTH_MS = 30 * 86_400_000;

/** The paid plan month running at `at` (design §9 "active month"), or null. */
export function activeMonth(db: Tx | typeof prisma, userId: string, at = new Date()): Promise<Subscription | null> {
  return db.subscription.findFirst({ where: { userId, startsAt: { lte: at }, endsAt: { gt: at } } });
}

/** The customer's latest paid month (the one that ends last), or null. */
export function latestMonth(db: Tx | typeof prisma, userId: string): Promise<Subscription | null> {
  return db.subscription.findFirst({ where: { userId }, orderBy: { endsAt: "desc" } });
}

/** True when an Office payment would upgrade a running Home month now (design §10 rule 2). */
const isUpgrade = (plan: PlanKind, active: Subscription | null, latest: Subscription | null) =>
  plan === "office" && active?.plan === "home" && latest?.id === active.id;

/** Is an Office payment refused because a month is already paid ahead of a running Home month? */
export async function upgradeQueued(db: Tx | typeof prisma, userId: string, now = new Date()): Promise<boolean> {
  const [active, latest] = await Promise.all([activeMonth(db, userId, now), latestMonth(db, userId)]);
  return active?.plan === "home" && latest?.id !== active.id;
}

/** Adds one paid plan month: its plan lot and its subscription row (design §10 rule 2). Called inside settlePayment's transaction. */
export async function startPlanMonth(tx: Tx, p: { userId: string; plan: PlanKind; paymentId: string; amountToman: number }, now = new Date()): Promise<Subscription> {
  await lockUser(tx, p.userId);
  const [active, latest] = await Promise.all([activeMonth(tx, p.userId, now), latestMonth(tx, p.userId)]);
  const upgrade = isUpgrade(p.plan, active, latest);
  const startsAt = !active || upgrade ? now : latest!.endsAt;
  if (upgrade) await tx.subscription.update({ where: { id: active!.id }, data: { endsAt: now } });
  const { credits, devices } = PLANS[p.plan];
  const lot = await addLot(tx, { userId: p.userId, source: "plan", credits, tomanPerCredit: Math.floor(p.amountToman / credits),
    paymentId: p.paymentId, reason: "purchase", expiresAt: new Date(startsAt.getTime() + 2 * MONTH_MS) });
  return tx.subscription.create({ data: { userId: p.userId, plan: p.plan, startsAt, endsAt: new Date(startsAt.getTime() + MONTH_MS),
    paymentId: p.paymentId, lotId: lot.id, devices: (latest?.devices ?? []).slice(0, devices),
    // a smaller plan cut the list: the customer's next pick (which computers to keep) is free
    devicesChangedAt: (latest?.devices.length ?? 0) > devices ? null : latest?.devicesChangedAt ?? null,
    priorityUsed: upgrade ? active!.priorityUsed : 0 } });
}
