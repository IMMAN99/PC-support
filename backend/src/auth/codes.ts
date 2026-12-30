import { createHmac, randomInt, randomUUID } from "node:crypto";
import { APIError } from "better-auth/api";
import { config } from "../config.js";
import { beginSend, checkCodeLimit, endSend, recordCodeSent } from "../customers/code-limit.js";
import { verifyHumanCheck } from "../human-check/human-check.js";
import { sendEmail, sendSmsCode } from "../messaging/messaging.js";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";

/** Iranian mobile numbers, Latin digits (the portal converts Persian digits before sending). */
export const MOBILE_RE = /^09\d{9}$/;
/** Customers have no email; Better Auth needs one, so they get a placeholder that can never receive mail. */
export const customerEmail = (phone: string) => `${phone}@customer.invalid`;

/** The requester address that setup-app.ts puts in x-forwarded-for (from the socket, never from the client). */
export const ipOf = (headers: Headers | undefined): string | null => headers?.get("x-forwarded-for")?.split(",")[0].trim() || null;

/** Codes are kept as a keyed hash, so nobody who reads the database can use one. The number is part of the key: a hash fits one number only. */
export const codeKey = (to: string, code: string) => createHmac("sha256", config.authSecret).update(`code:${to}:${code}`).digest("hex");

export function humanCheck(headers: Headers | undefined, signIn = false): void {
  const header = headers?.get("x-human-check") ?? undefined;
  const code = signIn && !header ? "HUMAN_CHECK_REQUIRED" : "HUMAN_CHECK_FAILED";
  try { if (code === "HUMAN_CHECK_FAILED") return verifyHumanCheck(header, ipOf(headers) ?? ""); } catch { /* fall through to the error below */ }
  throw new APIError("BAD_REQUEST", { code, message: code });
}

const LIFE_MS = 300_000, TRIES = 5;
/** A new 6-digit code for one sign-in try; it replaces the one before. Bound to the try: only the browser that asked can use it, and a stranger can't use up its tries. */
export async function newCode(tryId: string, to: string): Promise<string> {
  const code = String(randomInt(1_000_000)).padStart(6, "0"), identifier = `login-code-${tryId}`;
  await prisma.$transaction([prisma.verification.deleteMany({ where: { identifier } }),
    prisma.verification.create({ data: { id: randomUUID(), identifier, value: `${codeKey(to, code)}:0:${codeKey("to", to)}`, expiresAt: new Date(Date.now() + LIFE_MS) } })]);
  return code;
}
/** True once for the right code within its 5 minutes and 5 tries. The row is locked, so tries at the same moment are counted one by one. */
export const useCode = (tryId: string, to: string, code: string) => prisma.$transaction(async (tx) => {
  const [row] = await tx.$queryRaw<{ id: string; value: string; expiresAt: Date }[]>`SELECT id, value, "expiresAt" FROM verification WHERE identifier = ${`login-code-${tryId}`} FOR UPDATE`;
  if (!row || row.expiresAt < new Date()) return false;
  const [hash, tries, dest] = row.value.split(":");
  if (Number(tries) >= TRIES) return false;
  if (hash === codeKey(to, code)) { await tx.verification.delete({ where: { id: row.id } }); return true; }
  await tx.verification.update({ where: { id: row.id }, data: { value: `${hash}:${Number(tries) + 1}:${dest}` } });
  return false;
});

/** True while the last code of this try went to this address, is fresh and still usable: number, then password, then SMS needs no second message. */
async function onItsWay(tryId: string, to: string): Promise<boolean> {
  const row = await prisma.verification.findFirst({ where: { identifier: `login-code-${tryId}`, expiresAt: { gt: new Date() }, createdAt: { gt: new Date(Date.now() - config.customerCodeGapSeconds * 1000) } } });
  const [, tries, dest] = row?.value.split(":") ?? [];
  return !!row && dest === codeKey("to", to) && Number(tries) < TRIES;
}

/** A sign-in code by SMS, within the limits per number, per address and per day. `proven`: after the right password. Only a delivered one counts against the number (audit C-13), unless the caller has `counted` it. */
export async function textCode(tryId: string, to: string, ip: string | null, proven: boolean, counted = false): Promise<void> {
  if (await onItsWay(tryId, to)) return;
  if (!counted) await checkCodeLimit(to, ip, proven);
  beginSend(to, proven);
  try {
    await sendSmsCode(to, await newCode(tryId, to));
    if (!counted) await recordCodeSent(to, ip, proven);
  } catch (e) {
    await prisma.verification.deleteMany({ where: { identifier: `login-code-${tryId}` } });
    console.error("sign-in SMS not sent:", (e as { code?: string })?.code ?? "error"); // never the number or the code
    throw new APIError("SERVICE_UNAVAILABLE", { code: "SMS_FAILED", message: "SMS_FAILED" });
  } finally { endSend(to, proven); }
}

const MAILS_PER_DAY = 10, MAILS_PER_DAY_ANY_IP = 30;
/** A code to the person's own address, sent in the background (a slow mail server must not show that there is one). False when the account had its share of the day.
 *  `proven`: after the right password. Counted apart, or strangers could use up somebody's way in. */
export async function mailCode(tryId: string, userId: string, subject: string, ip: string | null, proven: boolean): Promise<boolean> {
  const { email } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  if (await onItsWay(tryId, email)) return true;
  const sent = { action: proven ? "account.sign_in_code_mailed" : "account.email_code_sent", target: userId }, today = { ...sent, createdAt: { gte: new Date(Date.now() - 86_400_000) } };
  if (await prisma.auditLog.count({ where: { ...today, ip } }) >= MAILS_PER_DAY || await prisma.auditLog.count({ where: today }) >= MAILS_PER_DAY_ANY_IP) return false;
  await writeAudit({ ...sent, ip });
  sendEmail(email, subject, `کد: ${await newCode(tryId, email)} (۵ دقیقه اعتبار دارد). اگر تو نخواستی، این پیام را نادیده بگیر.`).catch((e: unknown) => console.error("email send failed:", e instanceof Error ? e.name : "error"));
  return true;
}
