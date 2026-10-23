import { eraseInactiveCustomers, eraseOldRequests, runRetention } from "../retention/retention.js";
import { prisma } from "../prisma.js";

Promise.all([runRetention(), eraseOldRequests(), eraseInactiveCustomers()])
  .then(([docs, requests, customers]) => console.log(`Retention: ${docs} document(s) deleted, ${requests} request(s) anonymised, ${customers} customer account(s) deleted.`))
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
