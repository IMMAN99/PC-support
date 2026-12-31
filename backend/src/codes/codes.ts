import { BadRequestException, ConflictException, HttpException, NotFoundException } from "@nestjs/common";
import type { GiftCode, Prisma } from "../generated/prisma/client.js";
import { readSettings } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { latinDigits } from "../requests/rules.js";
import { MAX_VOLUME_OFF } from "../credits/pricing.js";

/** Gift codes: extra credits for the same price (claude/Poshtiban_PC_Discount_Codes_Design.md). */
type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;
export const MAX_PERCENT = 25;
/** A payment holds one use of the code this long; after that it counts only when it is paid. */
const OPEN_MS = 30 * 60_000;
const TRIES_PER_HOUR = 10;

export const giftFor = (o: Pick<GiftCode, "percent" | "maxGift">, credits: number): number => Math.min(Math.floor(credits * o.percent / 100), o.maxGift);

/** As people type it: capital or small letters and Persian digits make no difference. Null: can't be one. */
export function codeOf(v: unknown): string | null {
  const c = typeof v === "string" ? latinDigits(v).trim().toUpperCase() : "";
  return /^[A-Z0-9]{4,20}$/.test(c) ? c : null;
}

/** The highest percent at which a technician and a friend still lose money on a job that never happened: they pay at least (100 − the biggest
 *  discount)% per credit, and the technician gets `share`% back, for the gift too. */
export const percentLimit = (share: number): number => Math.max(0, Math.min(MAX_PERCENT, Math.floor((100 - MAX_VOLUME_OFF) * (100 - share) / share)));
/** The most a technician can earn on a credit, in percent. */
export async function topShare(db?: Db): Promise<number> {
  const s = await readSettings(db);
  return (s["pay.share_percent"] as number) + (s["pay.senior_bonus_percent"] as number) + (s["pay.night_bonus_percent"] as number);
}
export async function assertPercent(percent: number, db?: Db): Promise<void> {
  const limit = percentLimit(await topShare(db));
  if (percent > limit) throw new ConflictException(`CODE_OVER_LIMIT:${limit}`);
}

/** Payments that took a use of a code: paid with their gift, or begun a moment ago. */
export const takes = (now = new Date()): Prisma.PaymentWhereInput => ({ giftCredits: { gt: 0 }, OR: [{ status: "paid" }, { status: { in: ["created", "pending"] }, createdAt: { gt: new Date(now.getTime() - OPEN_MS) } }] });

/** The running code somebody typed. Wrong ones are counted, one try at a time: a few letters must not be found by trying. */
export async function runningCode(typed: unknown, userId: string): Promise<GiftCode> {
  const code = codeOf(typed), now = new Date();
  const c = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`code-tries:${userId}`}))`;
    if (await tx.auditLog.count({ where: { action: "code.wrong", actorId: userId, createdAt: { gt: new Date(now.getTime() - 3_600_000) } } }) >= TRIES_PER_HOUR) throw new HttpException("TOO_MANY_TRIES", 429);
    const c = code ? await tx.giftCode.findUnique({ where: { code } }) : null;
    if (c?.startedAt) return c; // one that opens later is no guess: people press a link too early
    await tx.auditLog.create({ data: { action: "code.wrong", actorId: userId } });
    return null; // the refusal comes after the try is stored
  });
  if (!c || c.startsAt > now) throw new NotFoundException("CODE_UNKNOWN");
  if (c.stoppedAt || c.endsAt <= now) throw new ConflictException("CODE_OVER");
  return c;
}

/** May this number use the code now? With `tx` the code's row is held, so the last use goes to one person. */
export async function assertFree(db: Db, c: GiftCode, phoneKey: string): Promise<void> {
  const mine = await db.payment.findMany({ where: { giftCodeId: c.id, phoneKey, ...takes() }, select: { status: true } });
  if (mine.length) throw new ConflictException(mine.some((p) => p.status === "paid") ? "CODE_USED" : "CODE_OPEN");
  if (await db.payment.count({ where: { giftCodeId: c.id, ...takes() } }) >= c.maxUses) throw new ConflictException("CODE_OVER");
}

/** The gift of this purchase, checked and held for the payment that is being made. */
export async function takeCode(tx: Tx, c: GiftCode, phoneKey: string, credits: number, shown: unknown): Promise<number> {
  const [now] = await tx.$queryRaw<{ over: boolean }[]>`SELECT ("stoppedAt" IS NOT NULL OR "endsAt" <= ${new Date()}) AS over FROM gift_code WHERE id = ${c.id} FOR UPDATE`;
  if (now?.over !== false) throw new ConflictException("CODE_OVER"); // ended while this purchase waited for its turn
  await assertFree(tx, c, phoneKey);
  const gift = giftFor(c, credits), least = Math.max(c.minCredits, Math.ceil(100 / c.percent)); // below that the percent gives nothing
  if (credits < least) throw new ConflictException(`CODE_MIN:${least}`);
  if (shown !== undefined && shown !== gift) throw new ConflictException(`GIFT_CHANGED:${gift}`);
  return gift;
}

export const lockNumber = (tx: Tx, phoneKey: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`gift:${phoneKey}`}))`;

export const invalid = (field: string) => new BadRequestException(`CODE_INVALID:${field}`);
