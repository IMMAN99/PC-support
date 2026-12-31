import { randomUUID } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { promoteWhenContactVerified } from "../applications/transitions.js";
import { checkCodeLimit, recordCodeSent } from "../customers/code-limit.js";
import type { SignInTry } from "../generated/prisma/client.js";
import { prisma } from "../prisma.js";
import { useAppCode } from "./app-code.js";
import { leftOffice } from "./reset-way.js";
import { humanCheck, ipOf, mailCode, MOBILE_RE, textCode, useCode } from "./codes.js";
import { lockedNow, lockKey, recordFailure, recordSuccess, SECOND_STEP } from "./lockout.js";
import { realEmail, tellPasswordChanged } from "./number-change.js";
import { hashPassword } from "./password.js";
import { type Account, accountOf, next, setupOnly } from "./proofs.js";
import { useRecoveryCode } from "./recovery-code.js";
import { begin, byName, clean, current, err, forget, over } from "./sign-in-try.js";

/** Forgotten password (claude/Poshtiban_PC_One_Account_Login_Design.md §5): a name, a code, a new password.
 *  Every name is offered the same ways and gets the same answers; only a right code tells that there is an account. */
const OFFERED = ["sms", "email", "app"] as const, WAYS = [...OFFERED, "person"] as const;
type Way = (typeof WAYS)[number];
const split = (proofs: string) => proofs.split(",").filter((p): p is Way => (WAYS as readonly string[]).includes(p));

/** A blocked account can't sign in, so it has nothing to reset: like an unknown name. */
const person = async (row: SignInTry) => {
  const u = await prisma.user.findFirst({ where: row.userId ? { id: row.userId } : byName(row.name), select: { id: true, isOwner: true, email: true, phoneNumber: true, phoneNumberVerified: true, banned: true } });
  return u && !u.banned ? { id: u.id, email: realEmail(u.email), phone: u.phoneNumberVerified && !u.isOwner ? u.phoneNumber : null } : null; // an owner's way is never SMS
};
/** An owner gives the app and the email code; everybody else one proof. A code given in person is enough for all. */
const missing = (a: Account, given: Way[]): Way[] => (given.includes("person") || (!a.owner && given.length > 0) ? [] : a.owner ? (["app", "email"] as const).filter((w) => !given.includes(w)) : [...OFFERED]);
/** After this reset the same way is no second proof (proofs.ts): is there another one for the next sign-in? */
function waysAfter(a: Account, way: Way): boolean {
  const b = { ...a, resetWay: way === "person" || a.owner ? null : way }, n = next(b, ["password"]);
  return n.done || n.ways.length > 0 || setupOnly(b, "password");
}

export const passwordReset = () => ({
  id: "password-reset",
  endpoints: {
    resetStart: createAuthEndpoint("/reset/start", { method: "POST" }, async (ctx) => {
      const name = clean((ctx.body as { name?: unknown } | undefined)?.name);
      if (!name) throw err("BAD_REQUEST", "NAME_REQUIRED");
      await begin(ctx, "reset", { name });
      return ctx.json({ ways: OFFERED });
    }),

    /** { way: "sms" | "email" }. Always the same answer; the work goes on after it, so its time tells nothing either. */
    resetSend: createAuthEndpoint("/reset/send", { method: "POST" }, async (ctx) => {
      const row = await current(ctx, "reset"), way = (ctx.body as { way?: unknown } | undefined)?.way, ip = ipOf(ctx.headers);
      if (way !== "sms" && way !== "email") throw err("BAD_REQUEST", "WAY_NOT_OFFERED");
      humanCheck(ctx.headers);
      const byNumber = way === "sms" && MOBILE_RE.test(row.name);
      if (byNumber) { // the limits of a written number are the same, and counted at the same moment, whether somebody has it or not
        await checkCodeLimit(row.name, ip);
        await recordCodeSent(row.name, ip);
      }
      void (async () => {
        const u = await person(row);
        if (way === "email") { if (u?.email) await mailCode(row.id, u.id, "کد رمز تازهٔ پشتیبان پی‌سی", ip, false); }
        else if (u?.phone) await textCode(row.id, u.phone, ip, false, byNumber);
      })().catch((e: unknown) => console.error("reset code not sent:", (e as { body?: { message?: string } })?.body?.message ?? "error")); // never the name, number or code
      return ctx.json({ sent: true });
    }),

    resetProve: createAuthEndpoint("/reset/prove", { method: "POST" }, async (ctx) => {
      const row = await current(ctx, "reset"), ip = ipOf(ctx.headers);
      const { way, value: typed } = (ctx.body ?? {}) as { way?: Way; value?: unknown };
      if (!way || !WAYS.includes(way) || typeof typed !== "string" || !typed || typed.length > 64) throw err("BAD_REQUEST", "WAY_NOT_OFFERED");
      const u = await person(row), value = typed.trim();
      // Its own count: a stranger's wrong tries here must lock neither the person's sign-in nor the code given in person. An SMS or email code has its own 5 tries and belongs to this browser.
      const key = lockKey(way === "person" ? "person" : "reset", u?.id ?? row.name), counted = way === "app" || way === "person";
      if (counted && await lockedNow(SECOND_STEP, key, ip)) throw err("TOO_MANY_REQUESTS", "ACCOUNT_LOCKED");
      const right = !!u && (way === "sms" ? !!u.phone && await useCode(row.id, u.phone, value) : way === "email" ? !!u.email && await useCode(row.id, u.email, value)
        : way === "app" ? await useAppCode(u.id, value, ctx.context.secretConfig) : await useRecoveryCode(u.id, value));
      if (!right) {
        if (counted) await recordFailure(SECOND_STEP, key, ip);
        throw err("UNAUTHORIZED", "WRONG_CODE");
      }
      if (counted) await recordSuccess(SECOND_STEP, key, ip);
      const a = await accountOf(u.id);
      if (!a) throw over("reset");
      if (!waysAfter(a, way)) throw err("FORBIDDEN", "NO_SECOND_WAY");
      const given = [...new Set([...split(row.proofs), way])], left = missing(a, given);
      if ((await prisma.signInTry.updateMany({ where: { id: row.id, proofs: row.proofs }, data: { userId: u.id, proofs: given.join() } })).count !== 1) throw over("reset");
      const now = await person({ ...row, userId: u.id }); // the number or email left the account while its code was checked
      if (now?.phone !== u.phone || now?.email !== u.email) { await prisma.signInTry.deleteMany({ where: { id: row.id } }); throw over("reset"); }
      return ctx.json(left.length ? { done: false, ways: left } : { done: true });
    }),

    resetFinish: createAuthEndpoint("/reset/finish", { method: "POST" }, async (ctx) => {
      const row = await current(ctx, "reset"), password = (ctx.body as { password?: unknown } | undefined)?.password, given = split(row.proofs);
      const a = row.userId ? await accountOf(row.userId) : null;
      if (!a || missing(a, given).length) throw over("reset");
      if (typeof password !== "string" || password.length < 12 || password.length > 128) throw err("BAD_REQUEST", "PASSWORD_LENGTH");
      const userId = row.userId!, way = given.includes("person") ? "person" : given.join(), hash = await hashPassword(password);
      const now = new Date(), promote = await prisma.$transaction(async (tx) => {
        const [there] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
        // a second reset, a new number or a new email has taken this one's row away (number-change.ts)
        if (!there || (await tx.signInTry.deleteMany({ where: { id: row.id, proofs: row.proofs } })).count !== 1) throw over("reset");
        await tx.signInTry.deleteMany({ where: { userId } }); // also a sign-in that had proven the old password
        await tx.verification.deleteMany({ where: { identifier: { startsWith: "reset-password:" }, value: userId } });
        await tx.accountRecovery.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } });
        const kept = await tx.account.findFirst({ where: { userId, providerId: "credential" }, select: { id: true } });
        if (kept) await tx.account.update({ where: { id: kept.id }, data: { password: hash } });
        else await tx.account.create({ data: { id: randomUUID(), accountId: userId, providerId: "credential", userId, password: hash } });
        await tx.session.deleteMany({ where: { userId } });
        const u = await tx.user.update({ where: { id: userId }, data: { lastResetWay: a.owner || way === "person" || !(a.worker || a.app || await leftOffice(tx, userId)) ? null : way, // only where proofs.ts asks for it
          ...(given.includes("email") ? { emailVerified: true } : {}) }, select: { emailVerified: true, phoneNumberVerified: true } });
        await tx.auditLog.create({ data: { action: "account.password_reset", actorId: userId, target: userId, details: { way }, ip: ipOf(ctx.headers) } });
        return u.emailVerified && !!u.phoneNumberVerified;
      });
      if (promote) await promoteWhenContactVerified(userId);
      void tellPasswordChanged(userId).catch(() => console.error("account notice not sent"));
      forget(ctx, "reset");
      return ctx.json({ done: true });
    }),
  },
}) satisfies BetterAuthPlugin;
