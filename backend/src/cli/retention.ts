import { runRetention } from "../retention/retention.js";
import { prisma } from "../prisma.js";

runRetention()
  .then((n) => console.log(`Retention: ${n} document(s) deleted.`))
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
