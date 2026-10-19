import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { config } from "./config.js";
import { setupApp } from "./setup-app.js";

async function bootstrap() {
  // bodyParser off: Better Auth reads the raw body; the auth module re-adds parsers for other routes.
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  setupApp(app);
  await app.listen(config.port, "127.0.0.1"); // local only
  console.log(`API on http://127.0.0.1:${config.port}`);
}
bootstrap();
