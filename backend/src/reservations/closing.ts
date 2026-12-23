import { BadRequestException } from "@nestjs/common";
import { Prisma } from "../generated/prisma/client.js";
import { sendClosureNotice } from "../messaging/messaging.js";
import { readSettings, setSetting, SETTING_KEYS } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { isClosedAt, smsDate, tehranIso } from "./office-days.js";

type Tx = Prisma.TransactionClient;
const KEY = "office.closed_days";
/** A confirmed office time, whatever the request began as: a remote job can end with an office appointment. */
export const OFFICE = { status: "appointment_scheduled", appointmentKind: "office", isSample: false } as const;

/** Closing days and setting office times wait for each other, so no time slips into a day that is just being closed. */
export const lockOfficeDays = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('office-days'))`;
export const closedDays = async (db: Pick<typeof prisma, "setting"> = prisma) => (await readSettings(db))[KEY] as string[];

const booked = (db: Tx | typeof prisma, now: Date) => db.serviceRequest.findMany({ where: { ...OFFICE, appointmentAt: { gt: now } }, select: { id: true, appointmentAt: true, closureAt: true } });

/** How many reservations one closing ("1405-10-05" or "1405-10-05T14:00") would touch. */
export async function bookedIn(closing: string, now = new Date()): Promise<number> {
  if (!SETTING_KEYS[KEY].valid([closing])) throw new BadRequestException("INVALID_VALUE");
  return (await booked(prisma, now)).filter((r) => isClosedAt(r.appointmentAt!, [closing])).length;
}

/** Saves the closed days, marks the reservations that are now in a closed time and frees the ones that no longer are; then tells customer service. */
export async function setClosedDays(value: unknown, actorId: string, now = new Date()): Promise<void> {
  const added = await prisma.$transaction(async (tx) => {
    await lockOfficeDays(tx);
    await setSetting(KEY, value, actorId, tx);
    const closed = value as string[], all = await booked(tx, now);
    const mark = all.filter((r) => !r.closureAt && isClosedAt(r.appointmentAt!, closed)), free = all.filter((r) => r.closureAt && !isClosedAt(r.appointmentAt!, closed));
    await tx.serviceRequest.updateMany({ where: { id: { in: mark.map((r) => r.id) } }, data: { closureAt: now } });
    await tx.serviceRequest.updateMany({ where: { id: { in: free.map((r) => r.id) } }, data: { closureAt: null } });
    return mark.map((r) => r.appointmentAt!);
  });
  if (!added.length) return;
  const people = await prisma.user.findMany({ where: { role: "admin", staffRoles: { some: { role: "support" } }, phoneNumberVerified: true, phoneNumber: { not: null }, OR: [{ banned: false }, { banned: null }] }, select: { phoneNumber: true } });
  for (const day of new Set(added.map(tehranIso))) {
    const at = added.filter((a) => tehranIso(a) === day);
    // the page shows them anyway; a failed message never undoes the closing
    for (const p of people) await sendClosureNotice(p.phoneNumber!, smsDate(at[0]), at.length.toLocaleString("fa-IR")).catch(() => {});
  }
}
