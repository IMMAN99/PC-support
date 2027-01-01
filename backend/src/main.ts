import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { config, mustPassLaunchChecks, productionProblems } from "./config.js";
import { timed } from "./health/jobs-clock.js";
import { prisma } from "./prisma.js";
import { setupApp } from "./setup-app.js";
import { tableOwnerProblem } from "./db-owner.js";
import { trigramLocaleProblem } from "./search/locale.js";
import { sweepReservations } from "./reservations/sweep.js";
import { sweepHandovers } from "./requests/handover-sweep.js";
import { sweepCustomerSms } from "./jobs/customer-sms.js";
import { sweepJobs } from "./jobs/sweep.js";
import { sweepUrgent } from "./jobs/urgent.js";
import { sweepPending } from "./payments/settle.js";
import { sweepStaffSms, sweepStalled } from "./staff-messages/sms.js";
import { runDaily } from "./retention/daily.js";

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
  const retention = () => timed("daily", () => runDaily());
  void retention();
  setInterval(retention, 86_400_000).unref();
  // Job money (design §9): hourly, so a 48-hour confirm wait never becomes 72.
  const jobs = () => timed("jobs", () => sweepJobs(new Date()));
  void jobs();
  setInterval(jobs, 3_600_000).unref();
  // Urgent option: every minute, so a missed promise gives the fee back at once.
  const urgent = () => timed("urgent", () => sweepUrgent(new Date()));
  void urgent();
  setInterval(urgent, 60_000).unref();
  // Office reservations: the reminder the day before, and the message for a closed day nobody handled. In-person handovers the customer hasn't answered.
  const reservations = () => timed("reservations", async () => { const now = new Date(); try { await sweepReservations(now); } finally { await sweepHandovers(now); } });
  void reservations();
  setInterval(reservations, 300_000).unref();
  // Messages to workers: requests nobody takes, and an SMS to those who aren't in the panel.
  const messages = () => timed("messages", async () => { const now = new Date(); try { await sweepStalled(now); } finally { await sweepStaffSms(now); } });
  void messages();
  setInterval(messages, 60_000).unref();
  // Messages to customers: a price that waits, and a technician who took the request.
  const customerSms = () => timed("customerSms", () => sweepCustomerSms(new Date()));
  void customerSms();
  setInterval(customerSms, 60_000).unref();
  // Buying credit: a customer who paid and closed the tab gets the credit without waiting for the daily run.
  const payments = () => timed("payments", () => sweepPending(new Date(), false));
  void payments();
  setInterval(payments, 300_000).unref();
}
bootstrap();
