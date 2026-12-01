import { eraseAbandonedApplications, eraseInactiveCustomers, eraseOldAuditDetails, eraseOldAuditIps, eraseOldRequests, pruneExpiredAuth, runRetention, sweepOrphanFiles } from "../retention/retention.js";
import { prisma } from "../prisma.js";

Promise.all([runRetention(), eraseOldRequests(), eraseInactiveCustomers(), eraseOldAuditIps(), eraseAbandonedApplications(), pruneExpiredAuth(), sweepOrphanFiles(), eraseOldAuditDetails()])
  .then(([docs, requests, customers, ips, abandoned, auth, orphans, auditDetails]) => console.log(`Retention: ${docs} document(s) deleted, ${requests} request(s) anonymised, ${customers} customer account(s) deleted, ${ips} audit IP(s) cleared, ${abandoned} abandoned-application document(s) deleted, ${auth.sessions} session(s) and ${auth.verifications} code(s) removed, ${orphans} orphan file(s) removed, ${auditDetails} audit detail(s) emptied.`))
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
