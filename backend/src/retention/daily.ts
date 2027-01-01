import { writeAudit } from "../audit/audit.js";
import { expireDue } from "../credits/ledger.js";
import { sweepPending } from "../payments/settle.js";
import { sendPlanReminders } from "../plans/reminders.js";
import { prisma } from "../prisma.js";
import { eraseAbandonedApplications, eraseInactiveCustomers, eraseOldAuditDetails, eraseOldAuditIps, eraseOldGuideQuestions, eraseOldRequests, eraseOldStaffMessages, eraseOldTeamMessages, eraseStaleApplicants, pruneExpiredAuth, runRetention, sweepOrphanFiles } from "./retention.js";

const MAX_GAP_DAYS = 30;

/**
 * The whole daily clean-up, for the API and for `npm run retention:run`. Its deletions can't be undone, so it refuses when more than 30 days
 * lie between now and its last run (before the first run: the last audit row): the server's clock is probably wrong. After a real long stop,
 * `npm run retention:run -- --clock-is-right` runs it once by hand.
 */
export async function runDaily(now = new Date(), clockIsRight = false): Promise<string> {
  const newest = (where: object) => prisma.auditLog.findFirst({ where, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  const last = await newest({ action: "retention.ran" }) ?? await newest({});
  if (!clockIsRight && last && now.getTime() - last.createdAt.getTime() > MAX_GAP_DAYS * 86_400_000) {
    throw new Error(`more than ${MAX_GAP_DAYS} days since the last clean-up; nothing was deleted. Check the server's date; if it is right: npm run retention:run -- --clock-is-right`);
  }
  // money first: expired credit and stale payments are settled before retention decides who still holds money
  await expireDue(now);
  await sweepPending(now);
  await sendPlanReminders(now);
  const [docs, requests, customers, ips, abandoned, auth, orphans, auditDetails, applicants, messages, questions, chats] = await Promise.all([runRetention(now), eraseOldRequests(now),
    eraseInactiveCustomers(now), eraseOldAuditIps(now), eraseAbandonedApplications(now), pruneExpiredAuth(now), sweepOrphanFiles(now), eraseOldAuditDetails(now), eraseStaleApplicants(now), eraseOldStaffMessages(now), eraseOldGuideQuestions(now), eraseOldTeamMessages(now)]);
  await writeAudit({ action: "retention.ran" });
  return `${docs} document(s) deleted, ${requests} request(s) anonymised, ${customers} customer account(s) deleted, ${ips} audit IP(s) cleared, ${abandoned} abandoned-application document(s) deleted, ${auth.sessions} session(s) and ${auth.verifications} code(s) removed, ${orphans} orphan file(s) removed, ${auditDetails} audit detail(s) emptied, ${applicants} stale applicant(s) erased, ${messages} old message(s) to workers deleted, ${questions} guide question(s) deleted, ${chats} chat message(s) deleted.`;
}
