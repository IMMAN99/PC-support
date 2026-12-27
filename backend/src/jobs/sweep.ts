import { readSettings } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { isNight } from "../wallet/earnings.js";
import { chargeQuote } from "./jobs.js";
import { tellDone } from "./tell-done.js";

/** Hourly: tells customers about finished services: a day later while others still run, now when the last one ended without a result (a hand-back, a cancel). Then it charges those nobody confirmed within jobs.confirm_hours of being told and nobody disputed (design §6.2 step 5, §9). */
export async function sweepJobs(now: Date): Promise<number> {
  const hours = (await readSettings())["jobs.confirm_hours"] as number;
  if (!isNight(now, 21, 9)) { // 9:00 to 21:00 in Tehran
    const late = await prisma.quote.findMany({ where: { kind: "job", status: "done", toldAt: null,
      OR: [{ doneAt: { lt: new Date(now.getTime() - 24 * 3_600_000) } }, { request: { quotes: { none: { kind: "job", status: "accepted" } } } }] }, select: { requestId: true }, distinct: ["requestId"] });
    for (const { requestId } of late) await tellDone(requestId, true).catch((e) => console.error(`Job sweep: request ${requestId} not told:`, (e as { code?: string })?.code ?? "error"));
  }
  const due = await prisma.quote.findMany({ where: { status: "done", toldAt: { lt: new Date(now.getTime() - hours * 3_600_000) } }, select: { id: true } });
  let n = 0;
  for (const { id } of due) {
    const won = await prisma.$transaction(async (tx) => {
      if (await tx.dispute.count({ where: { quoteId: id, status: "open" } })) return false;
      return chargeQuote(tx, id, "auto");
    }).catch((e) => { console.error(`Job sweep: quote ${id} not charged:`, (e as { code?: string })?.code ?? "error"); return false; }); // the rest still go; tried again next hour
    if (won) n++;
  }
  return n;
}
