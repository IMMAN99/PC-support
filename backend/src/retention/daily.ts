import { expireDue } from "../credits/ledger.js";
import { sweepPending } from "../payments/settle.js";
import { sendPlanReminders } from "../plans/reminders.js";
import { prisma } from "../prisma.js";
import { eraseAbandonedApplications, eraseInactiveCustomers, eraseOldAuditDetails, eraseOldAuditIps, eraseOldRequests, eraseStaleApplicants, pruneExpiredAuth, runRetention, sweepOrphanFiles } from "./retention.js";

const MAX_GAP_DAYS = 30;

/**
 * The whole daily clean-up, for the API and for `npm run retention:run`. Its deletions can't be undone, so it doesn't run when the
 * server's clock is more than 30 days past the last audit row: that is a wrong clock (or a long-stopped server; the first sign-in ends it).
 */
export async function runDaily(now = new Date()): Promise<string> {
  const last = await prisma.auditLog.findFirst({ orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (last && now.getTime() - last.createdAt.getTime() > MAX_GAP_DAYS * 86_400_000) {
    throw new Error(`the clock is more than ${MAX_GAP_DAYS} days past the last recorded activity; nothing was deleted. Check the server's date`);
  }
  // money first: expired credit and stale payments are settled before retention decides who still holds money
  await expireDue(now);
  await sweepPending(now);
  await sendPlanReminders(now);
  const [docs, requests, customers, ips, abandoned, auth, orphans, auditDetails, applicants] = await Promise.all([runRetention(now), eraseOldRequests(now),
    eraseInactiveCustomers(now), eraseOldAuditIps(now), eraseAbandonedApplications(now), pruneExpiredAuth(now), sweepOrphanFiles(now), eraseOldAuditDetails(now), eraseStaleApplicants(now)]);
  return `${docs} document(s) deleted, ${requests} request(s) anonymised, ${customers} customer account(s) deleted, ${ips} audit IP(s) cleared, ${abandoned} abandoned-application document(s) deleted, ${auth.sessions} session(s) and ${auth.verifications} code(s) removed, ${orphans} orphan file(s) removed, ${auditDetails} audit detail(s) emptied, ${applicants} stale applicant(s) erased.`;
}
