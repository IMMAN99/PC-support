import { randomBytes } from "node:crypto";
import type { BetterAuthPlugin, GenericEndpointContext as Ctx } from "better-auth";
import { createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { maskPhone } from "../credits/sheba.js";
import type { SignInTry } from "../generated/prisma/client.js";
import { prisma } from "../prisma.js";
import { useAppCode, useBackupCode } from "./app-code.js";
import { customerEmail, humanCheck, ipOf, mailCode, MOBILE_RE, textCode, useCode } from "./codes.js";
import { failureCount, lockedNow, lockKey, LOGIN, recordFailure, recordSuccess, SECOND_STEP } from "./lockout.js";
import { hashPassword, verifyPassword } from "./password.js";
import { type Account, accountOf, add, next, parse, type Proof, setupOnly } from "./proofs.js";
import { rootOf } from "./linked.js";
import { begin, byName, clean, current, err, forget, over } from "./sign-in-try.js";

/** One login for everybody (claude/Poshtiban_PC_One_Account_Login_Design.md §4): a name, then one proof after the other until proofs.ts says it is enough.
 *  Until the first right proof the answers depend only on how the name is written, never on whether somebody has it. */
const nobody = hashPassword(randomBytes(24).toString("hex")); // an unknown name costs the same hash as a known one

const WHO = { id: true, role: true, phoneNumber: true, email: true, emailVerified: true } as const;
const named = (name: string) => prisma.user.findFirst({ where: byName(name), select: WHO });
async function waysOf(row: SignInTry): Promise<Proof[]> {
  if (!row.userId) return MOBILE_RE.test(row.name) ? ["sms", "password"] : ["password"];
  const a = await accountOf(row.userId);
  if (!a) throw over("login");
  const n = next(a, parse(row.proofs));
  return n.done ? [] : n.ways;
}
/** What the page asks next. The masked number only once the person has proven something. */
const asked = async (ways: Proof[], userId: string, a: Account) => ({ done: false as const, ways,
  ...(ways.includes("email") ? { reset: a.resetWay } : {}), // why an email code is asked for, only after a reset
  ...(ways.includes("sms") ? { phone: maskPhone((await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { phoneNumber: true } })).phoneNumber!) } : {}) });

async function right(ctx: Ctx, row: SignInTry, way: Proof, value: string, user: Awaited<ReturnType<typeof named>>): Promise<boolean> {
  if (way === "password") {
    const kept = user ? (await prisma.account.findFirst({ where: { userId: user.id, providerId: "credential" }, select: { password: true } }))?.password : null;
    const ok = await verifyPassword({ hash: kept ?? await nobody, password: value });
    // before its emailed link is opened, a new technician's account answers every password like a wrong one: signing up and in must not tell whether the email was free
    return ok && !!kept && !(user!.role === "technician" && !user!.emailVerified);
  }
  if (way === "sms") return useCode(row.id, user?.phoneNumber ?? row.name, value);
  if (!user) return false;
  if (way === "email") return useCode(row.id, user.email, value);
  return way === "app" ? useAppCode(user.id, value, ctx.context.secretConfig) : way === "backup" ? useBackupCode(user.id, value, ctx.context.secretConfig) : false;
}

const hashOf = async (userId: string) => (await prisma.account.findFirst({ where: { userId, providerId: "credential" }, select: { password: true } }))?.password ?? null;
/** The password's hash once no reset is in the middle of its work: reset.ts holds the person's row until it is done. */
const settledHash = (userId: string) => prisma.$transaction(async (tx) => {
  await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR SHARE`;
  return (await tx.account.findFirst({ where: { userId, providerId: "credential" }, select: { password: true } }))?.password ?? null;
});

export const login = () => ({
  id: "login",
  endpoints: {
    /** { name }, or nothing with a sign-in that isn't enough yet (the website's SMS code): it goes on with what that one proved. */
    loginStart: createAuthEndpoint("/login/start", { method: "POST" }, async (ctx) => {
      const body = ctx.body as { name?: unknown } | undefined;
      if (body?.name === undefined) {
        const s = await getSessionFromCtx(ctx), a = s ? await accountOf(s.user.id) : null;
        if (!s || !a) throw over("login");
        const proofs = (s.session as { proofs?: string }).proofs ?? "", n = next(a, parse(proofs));
        if (n.done) return ctx.json({ done: true });
        await begin(ctx, "login", { name: "", userId: s.user.id, proofs });
        return ctx.json(await asked(n.ways, s.user.id, a));
      }
      const name = clean(body.name);
      if (!name) throw err("BAD_REQUEST", "NAME_REQUIRED");
      await begin(ctx, "login", { name });
      return ctx.json({ done: false, ways: MOBILE_RE.test(name) ? ["sms", "password"] : ["password"] });
    }),

    /** { way }: sends the SMS code of this sign-in, or after a reset the email code. */
    loginSend: createAuthEndpoint("/login/send", { method: "POST" }, async (ctx) => {
      const row = await current(ctx, "login"), way = (ctx.body as { way?: unknown } | undefined)?.way === "email" ? "email" as const : "sms" as const;
      if (!(await waysOf(row)).includes(way)) throw err("BAD_REQUEST", "WAY_NOT_OFFERED");
      if (way === "email") { // offered only after a reset, to somebody who has proven something already
        if (!await mailCode(row.id, row.userId!, "کد ورود پشتیبان پی‌سی", ipOf(ctx.headers), true)) throw err("TOO_MANY_REQUESTS", "TOO_MANY_CODES");
        return ctx.json({ sent: true });
      }
      if (!row.userId) humanCheck(ctx.headers); // anybody can write a number here
      const to = row.userId ? (await prisma.user.findUniqueOrThrow({ where: { id: row.userId }, select: { phoneNumber: true } })).phoneNumber! : row.name;
      await textCode(row.id, to, ipOf(ctx.headers), parse(row.proofs).includes("password"));
      return ctx.json({ sent: true });
    }),

    /** { way, value }: one proof. Enough: the session. Not yet: what may come next. */
    loginProve: createAuthEndpoint("/login/prove", { method: "POST" }, async (ctx) => {
      const row = await current(ctx, "login"), ip = ipOf(ctx.headers);
      const { way, value } = (ctx.body ?? {}) as { way?: Proof; value?: unknown };
      if (!way || typeof value !== "string" || !value || value.length > 256 || !(await waysOf(row)).includes(way)) throw err("BAD_REQUEST", "WAY_NOT_OFFERED");
      // no name: it goes on from a sign-in this browser has (loginStart); signed out meanwhile, there is nothing to go on from
      const from = row.name ? null : (await getSessionFromCtx(ctx))?.session;
      if (!row.name && from?.userId !== row.userId) throw over("login");
      const user = row.userId ? await prisma.user.findUnique({ where: { id: row.userId }, select: WHO }) : await named(row.name);
      const hash = user ? await hashOf(user.id) : null; // a reset while this runs must not leave a sign-in made with the old password
      const kind = way === "password" ? LOGIN : SECOND_STEP, key = lockKey(way === "password" ? "login" : "second", user?.id ?? row.name);
      // a first SMS code has its own 5 tries and belongs to this browser: counting it here would let a stranger lock somebody's number
      const counted = way !== "sms" || !!row.userId;
      if (counted && await lockedNow(kind, key, ip)) throw err("TOO_MANY_REQUESTS", "ACCOUNT_LOCKED");
      // after 3 wrong passwords from one address, the next try needs a solved check (the header is spent only then)
      if (way === "password" && await failureCount(key, ip ?? "") >= 3) humanCheck(ctx.headers, true);
      if (!await right(ctx, row, way, way === "password" ? value : value.trim(), user)) {
        if (counted) await recordFailure(kind, key, ip);
        throw err("UNAUTHORIZED", way === "password" ? "WRONG_PASSWORD" : "WRONG_CODE");
      }
      if (counted) await recordSuccess(kind, key, ip);
      const userId = user?.id ?? await newCustomer(ctx, row.name);
      if (way === "sms") await prisma.user.updateMany({ where: { id: userId, NOT: { phoneNumberVerified: true } }, data: { phoneNumberVerified: true } });
      const proofs = add(row.proofs, way);
      const a = (await accountOf(userId))!, n = next(a, parse(proofs)), stale = async () => parse(proofs).includes("password") && await settledHash(userId) !== hash;
      if (!n.done && !setupOnly(a, proofs)) {
        if ((await prisma.signInTry.updateMany({ where: { id: row.id, proofs: row.proofs }, data: { userId, proofs } })).count !== 1) throw over("login");
        if (await stale()) { await prisma.signInTry.deleteMany({ where: { id: row.id } }); throw over("login"); }
        return ctx.json(await asked(n.ways, userId, a));
      }
      if ((await prisma.signInTry.deleteMany({ where: { id: row.id, proofs: row.proofs } })).count !== 1) throw over("login"); // one try, one session
      // the first full sign-in ends the rule of a reset; what counted under it keeps counting for this sign-in
      const kept = n.done && a.resetWay && parse(proofs).includes("email") ? add(proofs, "recovered") : proofs;
      if (n.done && a.resetWay && (a.worker || a.app)) await prisma.user.updateMany({ where: { id: userId, lastResetWay: a.resetWay }, data: { lastResetWay: null } });
      const session = await ctx.context.internalAdapter.createSession(userId, false, { proofs: kept, fromSessionId: from ? rootOf(from) : null }, true);
      if (await stale() || (from && !await prisma.session.count({ where: { id: from.id } }))) { await prisma.session.deleteMany({ where: { id: session.id } }); throw over("login"); }
      const full = await ctx.context.internalAdapter.findUserById(userId);
      await setSessionCookie(ctx, { session, user: full! });
      // the smaller sign-in it went on from stays: on the website it is the same session (portal-link), and the person is still signed in there; signing out of one ends both (linked.ts)
      forget(ctx, "login");
      return ctx.json({ done: true });
    }),
  },
}) satisfies BetterAuthPlugin;

/** A right code for a number nobody has makes a customer account. Two at the same moment: the second finds the first one's. */
async function newCustomer(ctx: Ctx, phone: string): Promise<string> {
  try {
    return (await ctx.context.internalAdapter.createUser({ email: customerEmail(phone), name: phone, phoneNumber: phone, phoneNumberVerified: true }, ctx)).id;
  } catch (e) {
    const there = await prisma.user.findUnique({ where: { phoneNumber: phone }, select: { id: true } });
    if (there) return there.id;
    throw e;
  }
}
