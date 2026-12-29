import { APIError } from "better-auth/api";
import { Prisma } from "../generated/prisma/client.js";
import { moveOnceKeys } from "../jobs/jobs.js";
import { sendEmail, sendNumberChanged, sendPasswordChanged } from "../messaging/messaging.js";
import { prisma } from "../prisma.js";
import { OPEN } from "../requests/rules.js";
import { smsDate } from "../reservations/office-days.js";
import { customerEmail } from "./codes.js";

const isPlaceholder = (email: string) => email.endsWith("@customer.invalid");
/** The person's own address, or null for a customer who gave none. */
export const realEmail = (email: string | null | undefined) => (email && !isPlaceholder(email) ? email : null);

/** Everything that hangs on a person's number changes with it, all or nothing. Called after the new number's code was right. */
export async function changeNumber(userId: string, to: string): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
      const u = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { phoneNumber: true, phoneNumberVerified: true, email: true, name: true } });
      // the placeholder is made of the number: left behind, it would keep the old number from making an account
      await tx.user.update({ where: { id: userId }, data: { phoneNumber: to, phoneNumberVerified: true, ...(isPlaceholder(u.email) ? { email: customerEmail(to) } : {}),
        ...(u.name === u.phoneNumber ? { name: to } : {}) } }); // no name given yet
      if (u.phoneNumber === to || !u.phoneNumber || !u.phoneNumberVerified) return; // an unconfirmed number may be somebody else's: nothing of it moves
      // before the keys: accepting a price holds the request row, so its keys are written before they move
      await tx.serviceRequest.updateMany({ where: { customerId: userId, status: { in: OPEN } }, data: { customerPhone: to } });
      await moveOnceKeys(tx, u.phoneNumber, to);
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new APIError("BAD_REQUEST", { code: "PHONE_NUMBER_EXIST", message: "PHONE_NUMBER_EXIST" });
    throw e;
  }
}

/** A reset link that was mailed to the old address must not open the account any more. */
export const endResetLinks = (userId: string) => prisma.verification.deleteMany({ where: { identifier: { startsWith: "reset-password:" }, value: userId } });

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

/** To the old number and the email; neither learns the new number. */
export async function tellNumberChanged(userId: string, from: string): Promise<void> {
  const mail = realEmail((await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } })).email);
  await tell(sendNumberChanged(from, smsDate(new Date())), mail ? sendEmail(mail, "شمارهٔ حسابت عوض شد", `شمارهٔ حسابت در پشتیبان پی‌سی عوض شد. ${CALL}`) : null);
}
export const tellEmailRemoved = (from: string) => tell(sendEmail(from, "ایمیل حسابت حذف شد", `این ایمیل از حسابت در پشتیبان پی‌سی حذف شد. ${CALL}`));
