import { Module } from "@nestjs/common";
import { ThrottlerModule } from "@nestjs/throttler";
import { AuthModule } from "@thallesp/nestjs-better-auth";
import { auth } from "./auth/auth.js";
import { config } from "./config.js";
import { HealthController } from "./health/health.controller.js";
import { MeController } from "./admin/me.controller.js";
import { AuditController } from "./admin/audit.controller.js";
import { AdminApplicationsController } from "./admin/applications.controller.js";
import { AdminPeopleController } from "./admin/people.controller.js";
import { DevOutboxController } from "./dev-outbox/outbox.controller.js";
import { SignUpController } from "./applications/signup.controller.js";
import { ApplicantController } from "./applications/applicant.controller.js";
import { PoliciesController } from "./declarations/policies.controller.js";
import { TechnicianDashboardController } from "./technicians/dashboard.controller.js";
import { TechnicianAccountController } from "./technicians/account.controller.js";
import { PublicRequestsController } from "./requests/public.controller.js";
import { QueueController, RequestDetailController } from "./requests/queue.controller.js";
import { AdminRequestsController } from "./admin/requests.controller.js";
import { CustomerController } from "./customers/customer.controller.js";
import { AdminLeaveController, TechnicianLeaveController } from "./leave/leave.controller.js";
import { AdminChangeRequestsController, TechnicianChangeRequestsController } from "./change-requests/change-requests.controller.js";
import { PresenceController } from "./presence/presence.controller.js";
import { SearchStatsController } from "./search/stats.controller.js";

@Module({
  imports: [
    // AuthModule registers a global guard: every route needs a session unless marked @AllowAnonymous().
    AuthModule.forRoot({ auth }),
    // Used per route (ThrottlerGuard on public endpoints such as technician sign-up).
    ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 60 }], skipIf: () => !config.authRateLimit }),
  ],
  controllers: [
    HealthController, MeController, PoliciesController, SignUpController, ApplicantController, TechnicianDashboardController, TechnicianAccountController, TechnicianChangeRequestsController,
    PublicRequestsController, QueueController, RequestDetailController, PresenceController, CustomerController,
    AuditController, AdminApplicationsController, AdminPeopleController, AdminRequestsController, AdminChangeRequestsController, TechnicianLeaveController, AdminLeaveController,
    SearchStatsController,
    ...(config.isDev ? [DevOutboxController] : []),
  ],
})
export class AppModule {}
