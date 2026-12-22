import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { config, mustPassLaunchChecks, productionProblems } from "./config.js";
import { prisma } from "./prisma.js";
import { setupApp } from "./setup-app.js";
import { tableOwnerProblem } from "./db-owner.js";
import { trigramLocaleProblem } from "./search/locale.js";
import { expireDue } from "./credits/ledger.js";
import { sweepJobs } from "./jobs/sweep.js";
import { sweepUrgent } from "./jobs/urgent.js";
import { sendPlanReminders } from "./plans/reminders.js";
import { sweepPending } from "./payments/settle.js";
import { eraseAbandonedApplications, eraseInactiveCustomers, eraseOldAuditDetails, eraseOldAuditIps, eraseStaleApplicants, eraseOldRequests, pruneExpiredAuth, runRetention, sweepOrphanFiles } from "./retention/retention.js";

async function bootstrap() {
  // Anything but local development is treated as online, so a missing NODE_ENV can't skip the launch checks.
  if (mustPassLaunchChecks(config)) {
    const problems = productionProblems(config);
    if (problems.length) {
      console.error("Refusing to start in production:\n- " + problems.join("\n- "));
      process.exit(1);
    }
  }
  const owner = config.isDev ? null : await tableOwnerProblem(); // local development uses one database user
  if (owner) {
    console.error("Refusing to start in production:\n- " + owner);
    process.exit(1);
  }
  // Part S §5: Persian search needs a database locale that makes trigrams from Persian letters.
  const trgm = await trigramLocaleProblem();
  if (trgm) {
    if (!config.isDev) {
      console.error("Refusing to start in production:\n- " + trgm);
      process.exit(1);
    } else console.warn(trgm);
  }
  // bodyParser off: Better Auth reads the raw body; the auth module re-adds parsers for other routes.
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  setupApp(app);
  // C-20: on SIGTERM Nest stops accepting requests and lets running ones finish; the database closes after the server has.
  app.enableShutdownHooks();
  app.getHttpServer().on("close", () => void prisma.$disconnect());
  await app.listen(config.port, "127.0.0.1"); // local only
  console.log(`API on http://127.0.0.1:${config.port}`);
  // A-18 retention: once at start, then daily while the API runs (also: npm run retention:run).
  // money first: expired credit and stale payments are settled before retention decides who still holds money
  const retention = () => expireDue(new Date()).then(() => sweepPending(new Date())).then(() => sendPlanReminders(new Date())).then(() => Promise.all([runRetention(), eraseOldRequests(), eraseInactiveCustomers(), eraseOldAuditIps(), eraseAbandonedApplications(), pruneExpiredAuth(), sweepOrphanFiles(), eraseOldAuditDetails(), eraseStaleApplicants()])).catch((e) => console.error("Retention failed:", e));
  void retention();
  setInterval(retention, 86_400_000).unref();
  // Job money (design §9): hourly, so a 48-hour confirm wait never becomes 72.
  const jobs = () => sweepJobs(new Date()).catch((e) => console.error("Job sweep failed:", e));
  void jobs();
  setInterval(jobs, 3_600_000).unref();
  // Urgent option: every minute, so a missed promise gives the fee back at once.
  const urgent = () => sweepUrgent(new Date()).catch((e) => console.error("Urgent sweep failed:", e));
  void urgent();
  setInterval(urgent, 60_000).unref();
}
bootstrap();
