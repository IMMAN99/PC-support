import { expireDue } from "../credits/ledger.js";
import { sendPlanReminders } from "../plans/reminders.js";
import { sweepPending } from "../payments/settle.js";
import { eraseAbandonedApplications, eraseInactiveCustomers, eraseOldAuditDetails, eraseOldAuditIps, eraseStaleApplicants, eraseOldRequests, pruneExpiredAuth, runRetention, sweepOrphanFiles } from "../retention/retention.js";
import { prisma } from "../prisma.js";

expireDue(new Date()).then(() => sweepPending(new Date())).then(() => sendPlanReminders(new Date())).then(() => Promise.all([runRetention(), eraseOldRequests(), eraseInactiveCustomers(), eraseOldAuditIps(), eraseAbandonedApplications(), pruneExpiredAuth(), sweepOrphanFiles(), eraseOldAuditDetails(), eraseStaleApplicants()]))
  .then(([docs, requests, customers, ips, abandoned, auth, orphans, auditDetails, applicants]) => console.log(`Retention: ${docs} document(s) deleted, ${requests} request(s) anonymised, ${customers} customer account(s) deleted, ${ips} audit IP(s) cleared, ${abandoned} abandoned-application document(s) deleted, ${auth.sessions} session(s) and ${auth.verifications} code(s) removed, ${orphans} orphan file(s) removed, ${auditDetails} audit detail(s) emptied, ${applicants} stale applicant(s) erased.`))
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
