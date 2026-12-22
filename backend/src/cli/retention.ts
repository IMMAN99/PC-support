import { runDaily } from "../retention/daily.js";
import { prisma } from "../prisma.js";

runDaily(new Date(), process.argv.includes("--clock-is-right"))
  .then((done) => console.log(`Retention: ${done}`))
  .catch((e) => { console.error("Retention failed:", e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
