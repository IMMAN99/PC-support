import { createHash, randomBytes } from "node:crypto";
import type { GenericEndpointContext as Ctx } from "better-auth";
import { APIError } from "better-auth/api";
import type { SignInTry } from "../generated/prisma/client.js";
import { prisma } from "../prisma.js";
import { MOBILE_RE } from "./codes.js";
import { normalizeUsername } from "./username.js";

/** One unfinished sign-in (login.ts) or forgotten password (reset.ts): 10 minutes, bound to the browser by a signed cookie. */
type Kind = "login" | "reset";
const TRY_MS = 10 * 60_000, OVER = { login: "SIGN_IN_OVER", reset: "RESET_OVER" };
export const err = (status: "BAD_REQUEST" | "UNAUTHORIZED" | "FORBIDDEN" | "TOO_MANY_REQUESTS", code: string) => new APIError(status, { code, message: code });
export const over = (kind: Kind) => err("UNAUTHORIZED", OVER[kind]);
const hash = (v: string) => createHash("sha256").update(v).digest("hex");

/** Mobile number, username or email, as they are kept. */
export const clean = (v: unknown) => { const s = typeof v === "string" ? v.trim().slice(0, 254) : ""; return s.includes("@") ? s.toLowerCase() : normalizeUsername(s); };
/** A customer's placeholder address is made of the number: as a name it would tell who has an account, so it is nobody's. */
export const byName = (name: string) => (name.endsWith("@customer.invalid") ? { id: "" } : MOBILE_RE.test(name) ? { phoneNumber: name } : name.includes("@") ? { email: name } : { username: name });

const cookieOf = (ctx: Ctx, kind: Kind) => ctx.context.createAuthCookie(`${kind}_try`, { maxAge: TRY_MS / 1000 });
export async function begin(ctx: Ctx, kind: Kind, data: { name: string; userId?: string; proofs?: string }): Promise<void> {
  const secret = randomBytes(32).toString("base64url"), cookie = cookieOf(ctx, kind), now = Date.now();
  await prisma.signInTry.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
  await prisma.signInTry.create({ data: { ...data, id: hash(secret), kind, expiresAt: new Date(now + TRY_MS) } });
  await ctx.setSignedCookie(cookie.name, secret, ctx.context.secret, cookie.attributes);
}
export async function current(ctx: Ctx, kind: Kind): Promise<SignInTry> {
  const secret = await ctx.getSignedCookie(cookieOf(ctx, kind).name, ctx.context.secret);
  const row = secret ? await prisma.signInTry.findUnique({ where: { id: hash(secret) } }) : null;
  if (!row || row.kind !== kind || row.expiresAt < new Date()) throw over(kind);
  return row;
}
export function forget(ctx: Ctx, kind: Kind): void {
  const cookie = cookieOf(ctx, kind);
  ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
}
