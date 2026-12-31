import { prisma } from "../prisma.js";
import { workMoneyOpen } from "../wallet/wallet.js";

/** What a sign-in can prove (claude/Poshtiban_PC_One_Account_Login_Design.md §4). "link": the mail that confirms a new technician's address.
 *  "recovered": the email code was the second step of the first sign-in after a reset; only login.ts writes it. */
export const PROOFS = ["password", "app", "backup", "sms", "email", "link", "recovered"] as const;
export type Proof = (typeof PROOFS)[number];
export type Account = {
  /** Has, or had, access to work pages: staff, technicians from approval on, and former staff while money from the work is open. An applicant isn't one yet. */
  worker: boolean; owner: boolean; app: boolean; phone: boolean; email: boolean;
  /** A customer switched the SMS second step on. */
  smsOn: boolean;
  resetWay: "sms" | "email" | "app" | null;
};
export type Next = { done: true } | { done: false; ways: Proof[] };

/** Is this enough to sign in, and if not, what may come next? */
export function next(a: Account, given: readonly Proof[]): Next {
  // after a reset the same way is no second proof; an email code is one instead. An owner's reset already took two proofs.
  const reset = !a.owner && (a.worker || a.app) ? a.resetWay : null;
  // a way that was switched off since no longer counts
  const has = {
    password: given.includes("password"),
    app: a.app && reset !== "app" && (given.includes("app") || given.includes("backup")),
    sms: a.phone && reset !== "sms" && given.includes("sms"),
    email: !a.owner && (given.includes("recovered") || (!!reset && reset !== "email" && given.includes("email"))),
  };
  const app: Proof[] = a.app && reset !== "app" ? ["app", "backup"] : [], sms: Proof[] = a.phone && reset !== "sms" ? ["sms"] : [];
  const email: Proof[] = a.email && reset && reset !== "email" ? ["email"] : [];
  if (a.worker) {
    if (!has.password) return { done: false, ways: ["password"] };
    if (has.app || (!a.owner && (has.sms || has.email))) return { done: true };
    // an owner whose app was switched off on the server: the SMS code comes before the setup of a new one, it never opens more
    return { done: false, ways: a.owner ? (a.app || has.sms ? app : sms) : [...app, ...sms, ...email] };
  }
  const proofs = Object.values(has).filter(Boolean).length;
  if (!a.app && !a.smsOn) return proofs > 0 || given.includes("link") ? { done: true } : { done: false, ways: ["password", ...sms] };
  if (proofs > 1) return { done: true };
  return { done: false, ways: [...(has.password ? [] : ["password" as const]), ...(has.app ? [] : app), ...(has.sms || !a.smsOn ? [] : sms), ...email] };
}

export const parse = (proofs: string | null | undefined) => (proofs ?? "").split(",").filter((p): p is Proof => (PROOFS as readonly string[]).includes(p));
export const add = (proofs: string | null | undefined, ...more: Proof[]) => [...new Set([...parse(proofs), ...more])].join();
export const isFull = (a: Account, proofs: string | null | undefined) => next(a, parse(proofs)).done;
/** A worker who has no second way yet: the password opens only what sets one up. For an owner that way is the app, and a confirmed number is asked first. */
export const setupOnly = (a: Account, proofs: string | null | undefined) =>
  a.worker && !a.app && (!a.phone || (a.owner && parse(proofs).includes("sms"))) && parse(proofs).includes("password") && !isFull(a, proofs);

const WORKED = ["approved", "suspended", "revoked"]; // stopped technicians still take out what they earned
/** Read fresh from the database, never from the session. Null: no such account. */
export async function accountOf(userId: string): Promise<Account | null> {
  const [u, application] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { role: true, isOwner: true, twoFactorEnabled: true, phoneNumber: true, phoneNumberVerified: true, email: true, emailVerified: true, smsSecondStep: true, lastResetWay: true } }),
    prisma.technicianApplication.findUnique({ where: { userId }, select: { status: true } }),
  ]);
  if (!u) return null;
  const staff = u.role === "admin";
  return {
    worker: staff || (u.role === "technician" ? WORKED.includes(application?.status ?? "") : await workMoneyOpen(prisma, userId)), owner: staff && u.isOwner, app: !!u.twoFactorEnabled,
    phone: !!u.phoneNumber && !!u.phoneNumberVerified, email: u.emailVerified && !u.email.endsWith("@customer.invalid"), smsOn: u.smsSecondStep, resetWay: u.lastResetWay as Account["resetWay"],
  };
}
