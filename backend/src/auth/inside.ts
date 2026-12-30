import type { BetterAuthPlugin, GenericEndpointContext as Ctx } from "better-auth";
import { APIError, createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { deleteSessionCookie, expireCookie, setSessionCookie } from "better-auth/cookies";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";
import { useAppCode } from "./app-code.js";
import { ipOf } from "./codes.js";
import { lockedNow, lockKey, recordFailure, recordSuccess, SECOND_STEP } from "./lockout.js";
import { err } from "./sign-in-try.js";

/** An owner goes into another person's account and comes back (claude/Poshtiban_PC_Enter_Account_Design.md). Inside is a sign-in of its own for that person;
 *  its `impersonatedBy` holds the id of the owner's sign-in (not of the owner), so it ends with that one. auth.ts ends it and closes the rest of the sign-in routes. */
export const INSIDE_MS = 30 * 60_000;
/** Admin and technician sessions: an absolute maximum after sign-in, so a stolen staff cookie stops working within a day. */
export const STAFF_SESSION_MAX_MS = 24 * 3600_000;

type Ends = { createdAt: Date | string; expiresAt: Date | string };
type Blockable = { banned?: boolean | null; banExpires?: Date | string | null };
const ageOf = (s: { createdAt: Date | string }) => Date.now() - new Date(s.createdAt).getTime();
export const isBlocked = (u: Blockable) => !!u.banned && (!u.banExpires || new Date(u.banExpires).getTime() > Date.now());
/** The owner's own sign-in still counts. */
const stillGood = (s: Ends, u: Blockable) => new Date(s.expiresAt).getTime() > Date.now() && ageOf(s) <= STAFF_SESSION_MAX_MS && !isBlocked(u);

/** The owner behind a sign-in inside another account; null when it is over. Counted from createdAt: the library moves expiresAt on when the browser drops a cookie. */
export async function ownerOf(session: { impersonatedBy?: string | null; createdAt: Date | string; userId?: string }): Promise<{ id: string; name: string } | null> {
  if (!session.impersonatedBy || ageOf(session) > INSIDE_MS) return null;
  const own = await prisma.session.findUnique({ where: { id: session.impersonatedBy }, include: { user: true } });
  if (!own || !stillGood(own, own.user) || !own.user.isOwner || own.user.role !== "admin") return null;
  if (session.userId && await prisma.user.count({ where: { id: session.userId, isOwner: true } })) return null; // became an owner meanwhile
  return { id: own.user.id, name: own.user.name };
}

/** Holds the way back while the browser is inside: the owner's session token and whose account it is. */
const wayBack = (ctx: Ctx, maxAge?: number) => ctx.context.createAuthCookie("owner_session", maxAge === undefined ? {} : { maxAge });
/** Somebody signed in or out in this browser: the way back must not wait there for the next person. */
export function forgetOwner(ctx: Ctx): void {
  const cookie = wayBack(ctx);
  if (ctx.getCookie(cookie.name)) expireCookie(ctx, cookie);
}

const text = (v: unknown) => (typeof v === "string" && !v.includes("\u0000") ? v.trim() : ""); // PostgreSQL text cannot hold a NUL

export const inside = () => ({
  id: "inside",
  endpoints: {
    /** { userId, reason, code }: everything is checked before the app code is spent. */
    insideEnter: createAuthEndpoint("/inside/enter", { method: "POST" }, async (ctx) => {
      const s = await getSessionFromCtx(ctx, { disableRefresh: true }), ip = ipOf(ctx.headers);
      if (!s) throw err("UNAUTHORIZED", "UNAUTHORIZED");
      const me = await prisma.user.findUnique({ where: { id: s.user.id }, select: { id: true, role: true, isOwner: true } });
      if (!me?.isOwner || me.role !== "admin") throw err("FORBIDDEN", "OWNER_ONLY");
      const body = (ctx.body ?? {}) as { userId?: unknown; reason?: unknown; code?: unknown };
      const userId = text(body.userId), reason = text(body.reason), code = text(body.code);
      const holder = userId ? await prisma.user.findUnique({ where: { id: userId }, select: { id: true, isOwner: true, banned: true, banExpires: true } }) : null;
      if (holder && (holder.isOwner || holder.id === me.id)) throw err("FORBIDDEN", "OWNER_CLOSED");
      if (!holder || isBlocked(holder)) throw new APIError("NOT_FOUND", { code: "USER_NOT_FOUND", message: "USER_NOT_FOUND" });
      if (reason.length < 3 || reason.length > 500) throw err("BAD_REQUEST", "REASON_REQUIRED");
      const key = lockKey("second", me.id);
      if (await lockedNow(SECOND_STEP, key, ip)) throw err("TOO_MANY_REQUESTS", "ACCOUNT_LOCKED");
      if (!/^\d{6}$/.test(code)) throw err("FORBIDDEN", "OWNER_SKIP_CODE_WRONG");
      if (!await useAppCode(me.id, code, ctx.context.secretConfig)) {
        await recordFailure(SECOND_STEP, key, ip);
        throw err("FORBIDDEN", "OWNER_SKIP_CODE_WRONG");
      }
      await recordSuccess(SECOND_STEP, key, ip);
      const session = await ctx.context.internalAdapter.createSession(holder.id, true, { impersonatedBy: s.session.id, expiresAt: new Date(Date.now() + INSIDE_MS) }, true);
      await prisma.session.deleteMany({ where: { impersonatedBy: s.session.id, id: { not: session.id } } }); // one account at a time; after creating, so two at once never leave two
      await writeAudit({ action: "owner.entered", actorId: me.id, target: holder.id, details: { reason }, ip });
      const left = Math.min(new Date(s.session.expiresAt).getTime() - Date.now(), STAFF_SESSION_MAX_MS - ageOf(s.session)), back = wayBack(ctx, Math.max(1, Math.floor(left / 1000)));
      await ctx.setSignedCookie(back.name, `${s.session.token}:${holder.id}`, ctx.context.secret, back.attributes);
      await setSessionCookie(ctx, { session, user: (await ctx.context.internalAdapter.findUserById(holder.id))! }, true);
      return ctx.json({ entered: true });
    }),

    /** Works without any sign-in too: after 30 minutes the one inside is gone, and only the cookie knows the way back. */
    insideLeave: createAuthEndpoint("/inside/leave", { method: "POST" }, async (ctx) => {
      const { sessionToken, dontRememberToken } = ctx.context.authCookies, token = await ctx.getSignedCookie(sessionToken.name, ctx.context.secret);
      const now = token ? await prisma.session.findFirst({ where: { token, expiresAt: { gt: new Date() } } }) : null;
      if (now && !now.impersonatedBy) throw err("BAD_REQUEST", "NOT_INSIDE"); // somebody else signed in here since
      const [ownToken, holderId] = (await ctx.getSignedCookie(wayBack(ctx).name, ctx.context.secret) || "").split(":");
      const own = ownToken && holderId ? await ctx.context.internalAdapter.findSession(ownToken) : null; // both parts: a signed cookie of another kind has only one
      await prisma.session.deleteMany({ where: { impersonatedBy: { not: null }, OR: [{ id: now?.id ?? "" }, { impersonatedBy: own?.session.id ?? "" }] } });
      expireCookie(ctx, wayBack(ctx));
      if (!own || !stillGood(own.session, own.user as Blockable)) {
        deleteSessionCookie(ctx);
        return ctx.json({ back: false });
      }
      await setSessionCookie(ctx, own, false);
      expireCookie(ctx, dontRememberToken);
      await writeAudit({ action: "owner.left", actorId: own.user.id, target: holderId, ip: ipOf(ctx.headers) });
      return ctx.json({ back: true });
    }),
  },
}) satisfies BetterAuthPlugin;
