import { createHash, randomBytes } from "node:crypto";
import type { BetterAuthPlugin, GenericEndpointContext as Ctx } from "better-auth";
import { APIError, createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { maskPhone } from "../credits/sheba.js";
import type { SignInTry } from "../generated/prisma/client.js";
import { prisma } from "../prisma.js";
import { useAppCode, useBackupCode } from "./app-code.js";
import { customerEmail, humanCheck, ipOf, MOBILE_RE, textCode, useCode } from "./codes.js";
import { failureCount, lockedNow, lockKey, LOGIN, recordFailure, recordSuccess, SECOND_STEP } from "./lockout.js";
import { hashPassword, verifyPassword } from "./password.js";
import { accountOf, add, next, parse, type Proof, setupOnly } from "./proofs.js";
import { normalizeUsername } from "./username.js";

/** One login for everybody (claude/Poshtiban_PC_One_Account_Login_Design.md §4): a name, then one proof after the other until proofs.ts says it is enough.
 *  Until the first right proof the answers depend only on how the name is written, never on whether somebody has it. */
const TRY_MS = 10 * 60_000, COOKIE = "login_try";
const err = (status: "BAD_REQUEST" | "UNAUTHORIZED" | "TOO_MANY_REQUESTS", code: string) => new APIError(status, { code, message: code });
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
const nobody = hashPassword(randomBytes(24).toString("hex")); // an unknown name costs the same hash as a known one

/** Mobile number, username or email, as they are kept. */
const clean = (v: unknown) => { const s = typeof v === "string" ? v.trim().slice(0, 254) : ""; return s.includes("@") ? s.toLowerCase() : normalizeUsername(s); };
const named = (name: string) => prisma.user.findFirst({ where: MOBILE_RE.test(name) ? { phoneNumber: name } : name.includes("@") ? { email: name } : { username: name },
  select: { id: true, role: true, phoneNumber: true, emailVerified: true } });

const cookieOf = (ctx: Ctx) => ctx.context.createAuthCookie(COOKIE, { maxAge: TRY_MS / 1000 });
async function begin(ctx: Ctx, data: { name: string; userId?: string; proofs?: string }): Promise<void> {
  const secret = randomBytes(32).toString("base64url"), cookie = cookieOf(ctx), now = Date.now();
  await prisma.signInTry.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
  await prisma.signInTry.create({ data: { ...data, id: hash(secret), kind: "login", expiresAt: new Date(now + TRY_MS) } });
  await ctx.setSignedCookie(cookie.name, secret, ctx.context.secret, cookie.attributes);
}
async function current(ctx: Ctx): Promise<SignInTry> {
  const secret = await ctx.getSignedCookie(cookieOf(ctx).name, ctx.context.secret);
  const row = secret ? await prisma.signInTry.findUnique({ where: { id: hash(secret) } }) : null;
  if (!row || row.kind !== "login" || row.expiresAt < new Date()) throw err("UNAUTHORIZED", "SIGN_IN_OVER");
  return row;
}
async function waysOf(row: SignInTry): Promise<Proof[]> {
  if (!row.userId) return MOBILE_RE.test(row.name) ? ["sms", "password"] : ["password"];
  const a = await accountOf(row.userId);
  if (!a) throw err("UNAUTHORIZED", "SIGN_IN_OVER");
  const n = next(a, parse(row.proofs));
  return n.done ? [] : n.ways;
}
/** What the page asks next. The masked number only once the person has proven something. */
const asked = async (ways: Proof[], userId: string) => ({ done: false as const, ways,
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
  return way === "app" ? useAppCode(user.id, value, ctx.context.secretConfig) : way === "backup" ? useBackupCode(user.id, value, ctx.context.secretConfig) : false;
}

export const login = () => ({
  id: "login",
  endpoints: {
    /** { name }, or nothing with a sign-in that isn't enough yet (the website's SMS code): it goes on with what that one proved. */
    loginStart: createAuthEndpoint("/login/start", { method: "POST" }, async (ctx) => {
      const body = ctx.body as { name?: unknown } | undefined;
      if (body?.name === undefined) {
        const s = await getSessionFromCtx(ctx), a = s ? await accountOf(s.user.id) : null;
        if (!s || !a) throw err("UNAUTHORIZED", "SIGN_IN_OVER");
        const proofs = (s.session as { proofs?: string }).proofs ?? "", n = next(a, parse(proofs));
        if (n.done) return ctx.json({ done: true });
        await begin(ctx, { name: "", userId: s.user.id, proofs });
        return ctx.json(await asked(n.ways, s.user.id));
      }
      const name = clean(body.name);
      if (!name) throw err("BAD_REQUEST", "NAME_REQUIRED");
      await begin(ctx, { name });
      return ctx.json({ done: false, ways: MOBILE_RE.test(name) ? ["sms", "password"] : ["password"] });
    }),

    /** Sends the SMS code of this sign-in. */
    loginSend: createAuthEndpoint("/login/send", { method: "POST" }, async (ctx) => {
      const row = await current(ctx);
      if (!(await waysOf(row)).includes("sms")) throw err("BAD_REQUEST", "WAY_NOT_OFFERED");
      if (!row.userId) humanCheck(ctx.headers); // anybody can write a number here
      const to = row.userId ? (await prisma.user.findUniqueOrThrow({ where: { id: row.userId }, select: { phoneNumber: true } })).phoneNumber! : row.name;
      await textCode(row.id, to, ipOf(ctx.headers), parse(row.proofs).includes("password"));
      return ctx.json({ sent: true });
    }),

    /** { way, value }: one proof. Enough: the session. Not yet: what may come next. */
    loginProve: createAuthEndpoint("/login/prove", { method: "POST" }, async (ctx) => {
      const row = await current(ctx), ip = ipOf(ctx.headers);
      const { way, value } = (ctx.body ?? {}) as { way?: Proof; value?: unknown };
      if (!way || typeof value !== "string" || !value || value.length > 256 || !(await waysOf(row)).includes(way)) throw err("BAD_REQUEST", "WAY_NOT_OFFERED");
      const user = row.userId ? await prisma.user.findUnique({ where: { id: row.userId }, select: { id: true, role: true, phoneNumber: true, emailVerified: true } }) : await named(row.name);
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
      const a = (await accountOf(userId))!, n = next(a, parse(proofs));
      if (!n.done && !setupOnly(a, proofs)) {
        if ((await prisma.signInTry.updateMany({ where: { id: row.id, proofs: row.proofs }, data: { userId, proofs } })).count !== 1) throw err("UNAUTHORIZED", "SIGN_IN_OVER");
        return ctx.json(await asked(n.ways, userId));
      }
      if ((await prisma.signInTry.deleteMany({ where: { id: row.id, proofs: row.proofs } })).count !== 1) throw err("UNAUTHORIZED", "SIGN_IN_OVER"); // one try, one session
      const session = await ctx.context.internalAdapter.createSession(userId, false, { proofs }, true);
      const full = await ctx.context.internalAdapter.findUserById(userId);
      await setSessionCookie(ctx, { session, user: full! });
      // the smaller sign-in it went on from stays: on the website it is the same session (portal-link), and the person is still signed in there
      const cookie = cookieOf(ctx);
      ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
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
