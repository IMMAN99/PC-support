import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { config } from "./config.js";
import { setupApp } from "./setup-app.js";
import { eraseInactiveCustomers, eraseOldRequests, runRetention } from "./retention/retention.js";

async function bootstrap() {
  // bodyParser off: Better Auth reads the raw body; the auth module re-adds parsers for other routes.
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  setupApp(app);
  await app.listen(config.port, "127.0.0.1"); // local only
  console.log(`API on http://127.0.0.1:${config.port}`);
  // A-18 retention: once at start, then daily while the API runs (also: npm run retention:run).
  const retention = () => Promise.all([runRetention(), eraseOldRequests(), eraseInactiveCustomers()]).catch((e) => console.error("Retention failed:", e));
  void retention();
  setInterval(retention, 86_400_000).unref();
}
bootstrap();
