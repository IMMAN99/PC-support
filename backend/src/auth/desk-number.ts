import { BadRequestException, ConflictException, HttpException } from "@nestjs/common";
import { APIError } from "better-auth/api";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";
import { MOBILE_RE, textCode, useCode } from "./codes.js";
import { changeNumber, tellNumberChanged } from "./number-change.js";

/** A new number for a worker who lost the old one. The code is bound to the admin, the person and the number; it lives 5 minutes and 5 tries. */
const tryOf = (adminId: string, userId: string) => `desk-${adminId}-${userId}`;

const mobile = (phone: unknown): string => { if (typeof phone !== "string" || !MOBILE_RE.test(phone)) throw new BadRequestException("FIELD_INVALID:phone"); return phone; };

export async function textDeskCode(adminId: string, userId: string, phone: unknown, ip: string | null): Promise<void> {
  const to = mobile(phone);
  if (await prisma.user.count({ where: { id: userId, phoneNumber: to, phoneNumberVerified: true } })) throw new ConflictException("MOBILE_SAME");
  await writeAudit({ action: "account.desk_code_asked", actorId: adminId, target: userId, details: { to }, ip }); // who had whom texted, also when nothing comes of it
  await textCode(tryOf(adminId, userId), to, ip, false).catch((e: unknown) => { throw e instanceof APIError ? new HttpException(e.body?.message ?? "SMS_FAILED", e.statusCode) : e; });
}

export async function changeNumberAtDesk(adminId: string, userId: string, phone: unknown, code: unknown, reason: string, ip: string | null): Promise<void> {
  const to = mobile(phone);
  if (typeof code !== "string" || !await useCode(tryOf(adminId, userId), to, code.trim())) throw new BadRequestException("WRONG_CODE");
  let from: string | null;
  try { from = await changeNumber(userId, to, null); } catch (e) {
    if (!(e instanceof APIError)) throw e;
    const owner = await prisma.user.findFirst({ where: { phoneNumber: to }, select: { id: true } });
    await writeAudit({ action: "account.mobile_conflict", actorId: adminId, target: userId, details: { phoneNumber: to, ownerId: owner?.id ?? null }, ip });
    throw new ConflictException("MOBILE_TAKEN");
  }
  await writeAudit({ action: "account.mobile_changed_in_person", actorId: adminId, target: userId, details: { from, to, reason }, ip });
  void tellNumberChanged(userId, from).catch(() => console.error("account notice not sent"));
}
