import { readSettings } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { chargeQuote } from "./jobs.js";

/** Hourly: charges done jobs nobody confirmed within jobs.confirm_hours and nobody disputed (design §6.2 step 5, §9). */
export async function sweepJobs(now: Date): Promise<number> {
  const hours = (await readSettings())["jobs.confirm_hours"] as number;
  const due = await prisma.quote.findMany({ where: { status: "done", doneAt: { lt: new Date(now.getTime() - hours * 3_600_000) } }, select: { id: true } });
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
