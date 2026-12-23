import { prisma } from "./helpers.js";
import { tehranAt } from "../src/reservations/office-days.js";

/** Wednesday 23 December 2026, 11:30 in Tehran; the next working day is Saturday 26 December (1405-10-05). */
export const NOW = new Date("2026-12-23T08:00:00Z");
export const SAT = "2026-12-26", SAT_KEY = "1405-10-05", SUN = "2026-12-27", SUN_KEY = "1405-10-06";
export { tehranAt };
let seq = 0;
/** An office reservation at `hour` on `day`, written straight to the database; the defaults can be overridden. */
export const reservation = (day: string, hour: number, data: Record<string, unknown> = {}) => prisma.serviceRequest.create({ data: {
  code: `RV-${Date.now()}-${++seq}`, type: "onsite", category: "ارتقای رم", description: "x", customerName: "سارا", customerPhone: `0935${String(process.pid % 1000).padStart(3, "0")}${String(seq).padStart(4, "0")}`,
  visitChoice: "office", status: "appointment_scheduled", appointmentKind: "office", appointmentAt: tehranAt(day, hour), ...data } });
export const fresh = (id: string) => prisma.serviceRequest.findUniqueOrThrow({ where: { id } });
export const messages = (phone: string | null, subject: string) => prisma.devOutbox.findMany({ where: { recipient: phone ?? "-", subject } });
export const LOST = "Office reservation cancelled", REMIND = "Office reservation reminder", CLOSED = "Office closed, reservations to move";
