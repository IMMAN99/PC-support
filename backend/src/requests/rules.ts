import { randomInt } from "node:crypto";
import type { RequestStatus } from "../generated/prisma/enums.js";

export const ACTIVE: RequestStatus[] = ["assigned", "in_progress", "waiting_customer"];
export const OPEN: RequestStatus[] = ["new", "assigned", "in_progress", "waiting_customer", "escalated", "appointment_scheduled", "awaiting_choice"];
/** Open requests that count toward the customer's limit: not one that waits for their in-person choice. */
export const COUNTED = OPEN.filter((s) => s !== "awaiting_choice");
export const TOOLS = ["anydesk", "dorsandesk", "unknown"];
export const CONTACT_METHODS = ["phone", "whatsapp", "telegram", "bale"];

const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // no 0/O/1/I
/** Random, non-sequential tracking code such as PC-7K3QX9. */
export function newCode(): string {
  let s = "";
  for (let i = 0; i < 6; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return `PC-${s}`;
}

/** Queue summary text: first 140 characters, runs of 7+ digits (Latin, Persian, Arabic) hidden until claimed. */
export function summarize(description: string): string {
  const masked = description.replace(/[0-9۰-۹٠-٩](?:[\s-]?[0-9۰-۹٠-٩]){6,}/g, "•••");
  return masked.length > 140 ? `${masked.slice(0, 140)}…` : masked;
}

export function latinDigits(s: string): string {
  return s.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}
