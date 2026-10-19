import { Module } from "@nestjs/common";
import { AuthModule } from "@thallesp/nestjs-better-auth";
import { auth } from "./auth/auth.js";
import { config } from "./config.js";
import { HealthController } from "./health/health.controller.js";
import { MeController } from "./admin/me.controller.js";
import { AuditController } from "./admin/audit.controller.js";
import { DevOutboxController } from "./dev-outbox/outbox.controller.js";

@Module({
  // AuthModule registers a global guard: every route needs a session unless marked @AllowAnonymous().
  imports: [AuthModule.forRoot({ auth })],
  controllers: [HealthController, MeController, AuditController, ...(config.isDev ? [DevOutboxController] : [])],
})
export class AppModule {}
