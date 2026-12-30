import { BadRequestException, ConflictException, HttpException } from "@nestjs/common";
import { APIError } from "better-auth/api";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";
import { MOBILE_RE, textCode, useCode } from "./codes.js";
import { changeNumber, tellNumberChanged } from "./number-change.js";

/** A new number for a worker who lost the old one. The code is bound to the admin, the person and the number; it lives 5 minutes and 5 tries. */
const tryOf = (adminId: string, userId: string) => `desk-${adminId}-${userId}`;

async function newNumber(userId: string, phone: unknown): Promise<string> {
  if (typeof phone !== "string" || !MOBILE_RE.test(phone)) throw new BadRequestException("FIELD_INVALID:phone");
  if (await prisma.user.count({ where: { id: userId, phoneNumber: phone, phoneNumberVerified: true } })) throw new ConflictException("MOBILE_SAME");
  return phone;
}

export async function textDeskCode(adminId: string, userId: string, phone: unknown, ip: string | null): Promise<void> {
  const to = await newNumber(userId, phone);
  await textCode(tryOf(adminId, userId), to, ip, false).catch((e: unknown) => { throw e instanceof APIError ? new HttpException(e.body?.message ?? "SMS_FAILED", e.statusCode) : e; });
}

export async function changeNumberAtDesk(adminId: string, userId: string, phone: unknown, code: unknown, reason: string, ip: string | null): Promise<void> {
  if (typeof phone !== "string" || !MOBILE_RE.test(phone)) throw new BadRequestException("FIELD_INVALID:phone");
  if (typeof code !== "string" || !await useCode(tryOf(adminId, userId), phone, code.trim())) throw new BadRequestException("WRONG_CODE");
  const had = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { phoneNumber: true, phoneNumberVerified: true } });
  await changeNumber(userId, phone, null).catch((e: unknown) => { throw e instanceof APIError ? new ConflictException("MOBILE_TAKEN") : e; });
  await writeAudit({ action: "account.mobile_changed_in_person", actorId: adminId, target: userId, details: { from: had.phoneNumber, to: phone, reason }, ip });
  if (had.phoneNumber && had.phoneNumberVerified && had.phoneNumber !== phone) void tellNumberChanged(userId, had.phoneNumber).catch(() => console.error("account notice not sent"));
}
