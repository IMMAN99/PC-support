import { createHmac } from "node:crypto";
import { BadRequestException, ForbiddenException, HttpException, HttpStatus } from "@nestjs/common";
import { APIError } from "better-auth/api";
import { fromNodeHeaders } from "better-auth/node";
import type { Request } from "express";
import { auth } from "../auth/auth.js";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { type Db, staffPeople } from "../staff-messages/kinds.js";
import { notify } from "../staff-messages/notify.js";
import { decide, denials, type Env, type Person } from "./engine.js";
import { type Action, RULES } from "./rules.js";

/** An owner's «go on anyway» for one action: the reason they wrote, after their app code was checked. */
export type Skip = { reason: string };
type SignedIn = Request & { session: { user: { id: string } }; ownerSkip?: Skip | null };

/** Who this person is, and owner accounts, are never up for a skip. */
const NEVER_SKIPPED = ["number-not-confirmed", "owner-by-command-only"];

/**
 * Reads the two headers the portal's dialog sends (x-owner-skip-reason, URI-encoded, and x-owner-skip-code) and spends the code.
 * Null without them, or from anyone but an owner, who then gets the normal refusal. Call it before any transaction opens.
 */
export async function readSkip(req: Request): Promise<Skip | null> {
  const code = req.headers["x-owner-skip-code"];
  if (typeof code !== "string") return null;
  const id = (req as SignedIn).session.user.id;
  if (!await prisma.user.count({ where: { id, isOwner: true, role: "admin", OR: [{ banned: false }, { banned: null }] } })) return null;
  let reason = "";
  try { reason = decodeURIComponent(String(req.headers["x-owner-skip-reason"] ?? "")).trim(); } catch { /* a broken header is an empty reason */ }
  if (reason.length < 3 || reason.length > 500) throw new BadRequestException("REASON_REQUIRED");
  if (!/^\d{6}$/.test(code)) throw new ForbiddenException("OWNER_SKIP_CODE_WRONG");
  try {
    await auth.api.verifyTOTP({ body: { code }, headers: fromNodeHeaders(req.headers) }); // its hooks count wrong codes and lock (auth/lockout.ts)
  } catch (e) {
    if (!(e instanceof APIError)) throw e;
    if (e.statusCode === 429) throw new HttpException("ACCOUNT_LOCKED", HttpStatus.TOO_MANY_REQUESTS);
    throw new ForbiddenException("OWNER_SKIP_CODE_WRONG");
  }
  // The last five used codes: a code lives three 30-second steps, and no more than five different ones work in that time.
  const used = createHmac("sha256", config.authSecret).update(`skip:${id}:${code}`).digest("hex");
  const count = await prisma.$executeRaw`UPDATE "user" SET "ownerSkipCode" = left(concat_ws(' ', ${used}::text, "ownerSkipCode"), 324) WHERE id = ${id} AND position(${used}::text in coalesce("ownerSkipCode", '')) = 0`;
  if (count !== 1) throw new ForbiddenException("OWNER_SKIP_CODE_WRONG");
  return { reason };
}

/** What CanGuard read for this request. */
export const skipOf = (req: object): Skip | null => (req as SignedIn).ownerSkip ?? null;

type Ask = { person: Person; env: Env; action: Action; records?: (Record<string, unknown> | undefined)[]; reason?: string; skip?: Skip | null; target?: string | null };

/** Returns when the action is allowed, or refused only by rules an owner has just skipped (recorded, and told to the other owners). Else throws 403. */
export async function settle(db: Db, a: Ask): Promise<void> {
  const asked = (a.records ?? [undefined]).map((record) => ({ person: a.person, env: a.env, action: a.action, record, reason: a.reason }));
  const refused = asked.map((c) => decide(RULES, c)).find((d) => !d.allowed);
  if (!refused) return;
  const rules = [...new Set(asked.flatMap((c) => denials(RULES, c)))];
  const never = rules.find((r) => NEVER_SKIPPED.includes(r));
  const granted = asked.every((c) => decide(RULES.filter((r) => r.effect === "allow"), c).allowed); // a skip lifts a refusal, it never gives an action
  if (!a.person.owner || !rules.length || never || !granted) throw new ForbiddenException(`POLICY_DENIED:${never ?? refused.rule ?? refused.reason}`);
  if (!a.skip) throw new ForbiddenException(`OWNER_SKIP:${rules.join(",")}`);
  const row = await db.auditLog.create({ data: { action: "owner.rule_skipped", actorId: a.person.id, target: a.target ?? null, details: { rules, action: a.action, reason: a.skip.reason } } });
  await notify(db, "owner_skipped", row.id, (await staffPeople(db)).filter((p) => p.owner).map((p) => p.id), { by: a.person.id });
}
