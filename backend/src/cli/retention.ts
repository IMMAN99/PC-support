import { eraseOldRequests, runRetention } from "../retention/retention.js";
import { prisma } from "../prisma.js";

Promise.all([runRetention(), eraseOldRequests()])
  .then(([docs, requests]) => console.log(`Retention: ${docs} document(s) deleted, ${requests} request(s) anonymised.`))
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
