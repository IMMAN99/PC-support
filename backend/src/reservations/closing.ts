import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "../generated/prisma/client.js";
import { readSettings, setSetting, SETTING_KEYS } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { holders, notify } from "../staff-messages/notify.js";
import { dayLabel, isClosedAt, OFFICE, openDays, SLOTS, tehranIso } from "./office-days.js";

type Tx = Prisma.TransactionClient;
const KEY = "office.closed_days";

/** Closing days and setting office times wait for each other, so no time slips into a day that is just being closed. */
export const lockOfficeDays = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('office-days'))`;
export const closedDays = async (db: Pick<typeof prisma, "setting"> = prisma) => (await readSettings(db))[KEY] as string[];

const booked = (db: Tx | typeof prisma, now: Date) => db.serviceRequest.findMany({ where: { ...OFFICE, appointmentAt: { gt: now } }, select: { id: true, appointmentAt: true, closureAt: true } });

/** How many reservations one closing ("1405-10-05" or "1405-10-05T14:00") would touch. */
export async function bookedIn(closing: string, now = new Date()): Promise<number> {
  if (!SETTING_KEYS[KEY].valid([closing])) throw new BadRequestException("INVALID_VALUE");
  return (await booked(prisma, now)).filter((r) => isClosedAt(r.appointmentAt!, [closing])).length;
}

/**
 * Marks the reservations that are in a closed time and have no mark yet, and tells customer service about each day that got one, with how many wait on it.
 * A day whose marks all went away again: those who had noticed hear that it is open; for the others the first message just disappears.
 */
async function markClosed(tx: Tx, closed: string[], now: Date, freed: Date[], actorId: string | null): Promise<void> {
  const all = (await booked(tx, now)).filter((r) => isClosedAt(r.appointmentAt!, closed)), mark = all.filter((r) => !r.closureAt);
  await tx.serviceRequest.updateMany({ where: { id: { in: mark.map((r) => r.id) } }, data: { closureAt: now } });
  const support = mark.length ? await holders(tx, "reservations.handle", undefined, "support") : [];
  const waits = (day: string) => all.filter((r) => tehranIso(r.appointmentAt!) === day).length, o = { by: actorId, rush: "office" } as const;
  for (const day of new Set(mark.map((r) => tehranIso(r.appointmentAt!)))) {
    await tx.staffMessage.deleteMany({ where: { kind: "office_opened", target: day } }); // no longer true
    await notify(tx, "office_closed", day, support, { ...o, count: waits(day) });
  }
  for (const day of new Set(freed.map(tehranIso))) {
    if (waits(day)) continue;
    await tx.staffMessage.deleteMany({ where: { kind: "office_closed", target: day, readAt: null, smsAt: null } });
    const told = await tx.staffMessage.findMany({ where: { kind: "office_closed", target: day }, select: { userId: true } });
    await notify(tx, "office_opened", day, told.map((m) => m.userId), o);
  }
}

/** Saves the closed days, marks the reservations that are now in a closed time and frees the ones that no longer are; customer service gets a message. */
export async function setClosedDays(value: unknown, actorId: string, now = new Date()): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockOfficeDays(tx);
    await setSetting(KEY, value, actorId, tx);
    const closed = value as string[], free = (await booked(tx, now)).filter((r) => r.closureAt && !isClosedAt(r.appointmentAt!, closed));
    await tx.serviceRequest.updateMany({ where: { id: { in: free.map((r) => r.id) } }, data: { closureAt: null } });
    await markClosed(tx, closed, now, free.map((r) => r.appointmentAt!), actorId);
  });
}

/** Reservations in a closed time that nothing marked (the day was closed before reservations were watched). */
export async function markMissed(now: Date): Promise<void> {
  const closed = await closedDays();
  if (!closed.length || !(await booked(prisma, now)).some((r) => !r.closureAt && isClosedAt(r.appointmentAt!, closed))) return; // the usual round
  await prisma.$transaction(async (tx) => { await lockOfficeDays(tx); await markClosed(tx, await closedDays(tx), now, [], null); });
}

/** What a customer chose, checked against the days on offer: the fields to store. */
export async function chosenDay(day: unknown, slot: unknown): Promise<{ preferredDay: Date; preferredDate: string; preferredSlot: string }> {
  if (typeof day !== "string" || !/^\d{4}-\d\d-\d\d$/.test(day) || (slot !== 0 && slot !== 1)) throw new BadRequestException("INVALID_DAY");
  if (!openDays(await closedDays(), new Date()).find((d) => d.day === day)?.slots.includes(slot)) throw new ConflictException("DAY_CLOSED");
  return { preferredDay: new Date(day), preferredDate: dayLabel(day), preferredSlot: SLOTS[slot].text };
}
