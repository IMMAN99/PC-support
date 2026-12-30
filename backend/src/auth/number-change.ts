import { APIError } from "better-auth/api";
import { Prisma } from "../generated/prisma/client.js";
import { moveOnceKeys, onceKey } from "../jobs/jobs.js";
import { sendEmail, sendNumberChanged, sendPasswordChanged } from "../messaging/messaging.js";
import { prisma } from "../prisma.js";
import { OPEN } from "../requests/rules.js";
import { smsDate } from "../reservations/office-days.js";
import { customerEmail } from "./codes.js";

const isPlaceholder = (email: string) => email.endsWith("@customer.invalid");
/** The person's own address, or null for a customer who gave none. */
export const realEmail = (email: string | null | undefined) => (email && !isPlaceholder(email) ? email : null);

/** Everything that hangs on a person's number changes with it, all or nothing. Called after the new number's code was right. `sessionId`: the sign-in that stays; null: changed at the desk, so none does.
 *  Returns the confirmed number it replaced. */
export async function changeNumber(userId: string, to: string, sessionId: string | null): Promise<string | null> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`number:${userId}`}))`; // two changes of one person: one after the other
      const from = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { phoneNumber: true, phoneNumberVerified: true, lastResetWay: true } });
      const replaced = from.phoneNumberVerified && from.phoneNumber !== to ? from.phoneNumber : null;
      if (replaced) { // an unconfirmed number may be somebody else's: nothing of it moves
        // price rows, then request rows, then the person: the order used everywhere else, so nobody waits in a circle
        await tx.$queryRaw`SELECT q.id FROM quote q JOIN service_request r ON r.id = q."requestId" WHERE r."customerId" = ${userId} OR q.phone = ${onceKey(replaced)} ORDER BY q.id FOR UPDATE OF q`;
        await tx.serviceRequest.updateMany({ where: { customerId: userId, status: { in: OPEN } }, data: { customerPhone: to } });
        await moveOnceKeys(tx, replaced, to);
      }
      if (replaced || !sessionId) {
        await tx.session.deleteMany({ where: { userId, ...(sessionId ? { id: { not: sessionId } } : {}) } }); // a lost phone may still be signed in
        await tx.signInTry.deleteMany({ where: { userId } }); // or be on its way in
      }
      await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
      const u = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, email: true } });
      await tx.user.update({ where: { id: userId }, data: { phoneNumber: to, phoneNumberVerified: true,
        ...(!sessionId && from.lastResetWay === "sms" ? { lastResetWay: null } : {}), // that rule was about the old number
        ...(isPlaceholder(u.email) ? { email: customerEmail(to) } : {}), // made of the number: left behind, it would keep the old number from making an account
        ...(u.name === from.phoneNumber ? { name: to } : {}) } }); // no name given yet
      return replaced;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new APIError("BAD_REQUEST", { code: "PHONE_NUMBER_EXIST", message: "PHONE_NUMBER_EXIST" });
    throw e;
  }
}

/** A reset link that was mailed to the old address must not open the account any more, nor a reset its code has begun, nor a code given in person. */
export const endResets = (userId: string) => prisma.$transaction([prisma.verification.deleteMany({ where: { identifier: { startsWith: "reset-password:" }, value: userId } }),
  prisma.signInTry.deleteMany({ where: { userId, kind: "reset" } }), prisma.accountRecovery.deleteMany({ where: { userId } })]);

/** The change is done: a message that can't be sent is only logged, without the address. */
async function tell(...messages: (Promise<unknown> | null)[]): Promise<void> {
  for (const r of await Promise.allSettled(messages)) if (r.status === "rejected") console.error("account notice not sent:", (r.reason as { code?: string })?.code ?? "error");
}
const CALL = "اگر کار تو نبود، با ۰۲۱-۸۸۹۷۲۲۱۱ تماس بگیر.";

export async function tellPasswordChanged(userId: string): Promise<void> {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { phoneNumber: true, phoneNumberVerified: true, email: true } }), mail = realEmail(u.email);
  await tell(u.phoneNumber && u.phoneNumberVerified ? sendPasswordChanged(u.phoneNumber, smsDate(new Date())) : null,
    mail ? sendEmail(mail, "رمز حسابت عوض شد", `رمز حسابت در پشتیبان پی‌سی عوض شد. ${CALL}`) : null);
}

/** To the old number, if there was one, and the email; neither learns the new number. */
export async function tellNumberChanged(userId: string, from: string | null): Promise<void> {
  const mail = realEmail((await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } })).email);
  await tell(from ? sendNumberChanged(from, smsDate(new Date())) : null, mail ? sendEmail(mail, "شمارهٔ حسابت عوض شد", `شمارهٔ حسابت در پشتیبان پی‌سی عوض شد. ${CALL}`) : null);
}
export const tellEmailRemoved = (from: string) => tell(sendEmail(from, "ایمیل حسابت حذف شد", `این ایمیل از حسابت در پشتیبان پی‌سی حذف شد. ${CALL}`));
