import { randomUUID } from "node:crypto";
import { Prisma } from "../generated/prisma/client.js";
import type { Db, Kind } from "./kinds.js";

type Options = { by?: string | null; code?: string; count?: number; sms?: boolean; rush?: "urgent" | "office" | null };

/**
 * A message to each of these workers, inside the transaction of the change it is about, so a change that fails leaves none.
 * One row per person, kind and target: the same thing happening again renews it (unread, and its SMS may go again).
 */
export async function notify(tx: Db, kind: Kind, target: string, to: readonly string[], o: Options = {}): Promise<void> {
  const people = [...new Set(to)].filter((id) => id !== o.by).sort(); // sorted: two changes at once take the rows in the same order
  if (!people.length) return;
  const now = new Date();
  // the join leaves out an account that was deleted meanwhile
  await tx.$executeRaw`
    INSERT INTO staff_message (id, "userId", kind, target, code, count, rush, sms, "createdAt")
    SELECT v.id, v."userId", ${kind}, ${target}, ${o.code ?? null}, ${o.count ?? null}::int, ${o.rush ?? null}, ${o.sms ?? true}, ${now}
    FROM (VALUES ${Prisma.join(people.map((p) => Prisma.sql`(${randomUUID()}, ${p})`))}) AS v (id, "userId") JOIN "user" u ON u.id = v."userId" ORDER BY v."userId"
    ON CONFLICT ("userId", kind, target) DO UPDATE SET code = EXCLUDED.code, count = EXCLUDED.count, rush = EXCLUDED.rush, sms = EXCLUDED.sms, "createdAt" = EXCLUDED."createdAt",
      "readAt" = NULL, "smsAt" = NULL, "smsTries" = 0, "smsRetryAt" = NULL`;
}
