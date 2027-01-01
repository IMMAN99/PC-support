import { AdminSubscriptionsController } from "./plans/admin-subscriptions.controller.js";
import { CustomerPlanController } from "./plans/customer-plan.controller.js";
import { Module } from "@nestjs/common";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { AuthGuard, AuthModule } from "@thallesp/nestjs-better-auth";
import { auth } from "./auth/auth.js";
import { FullSignInGuard } from "./auth/full-sign-in.guard.js";
import { InsideInterceptor } from "./audit/inside.interceptor.js";
import { config } from "./config.js";
import { HealthController } from "./health/health.controller.js";
import { MeController } from "./admin/me.controller.js";
import { SecurityController } from "./auth/security.controller.js";
import { AuditController } from "./admin/audit.controller.js";
import { AdminApplicationsController } from "./admin/applications.controller.js";
import { AdminPeopleController } from "./admin/people.controller.js";
import { DevOutboxController } from "./dev-outbox/outbox.controller.js";
import { ApplicantController } from "./applications/applicant.controller.js";
import { PoliciesController } from "./declarations/policies.controller.js";
import { TechnicianDashboardController } from "./technicians/dashboard.controller.js";
import { TechnicianAccountController } from "./technicians/account.controller.js";
import { PublicRequestsController } from "./requests/public.controller.js";
import { QueueController, RequestDetailController } from "./requests/queue.controller.js";
import { AdminHandoverController, CustomerHandoverController, HandoverController } from "./requests/handover.controller.js";
import { AdminVisitChangesController, CustomerHomeOfferController, VisitChangesController } from "./requests/visit-changes.controller.js";
import { AdminRequestsController } from "./admin/requests.controller.js";
import { CustomerController } from "./customers/customer.controller.js";
import { AdminLeaveController, TechnicianLeaveController } from "./leave/leave.controller.js";
import { AdminChangeRequestsController, TechnicianChangeRequestsController } from "./change-requests/change-requests.controller.js";
import { PresenceController } from "./presence/presence.controller.js";
import { GuideQuestionsController } from "./guide-questions/guide-questions.controller.js";
import { HumanCheckController } from "./human-check/human-check.controller.js";
import { SearchStatsController } from "./search/stats.controller.js";
import { MePermissionsController, StaffController } from "./policy/staff.controller.js";

import { RequestStatsController } from "./stats/request-stats.controller.js";
import { OnsiteController } from "./onsite/onsite.controller.js";
import { OfficeDaysController, ReservationsController } from "./reservations/reservations.controller.js";
import { PortalLinkController } from "./portal-link/portal-link.controller.js";
import { CustomerPaymentsController, PaymentsCallbackController } from "./payments/payments.controller.js";
import { AdminCodesController } from "./codes/admin-codes.controller.js";
import { AdjustmentsController } from "./credits/adjustments.controller.js";
import { AdminCashoutsController, CustomerCashoutsController } from "./credits/cashouts.controller.js";
import { MoneyAdminController } from "./credits/money-admin.controller.js";
import { AdminPricesController, PriceItemsController, ServicesController } from "./jobs/prices.controller.js";
import { TechnicianJobsController } from "./jobs/technician-jobs.controller.js";
import { CustomerJobsController, CustomerServicesController } from "./jobs/customer-jobs.controller.js";
import { AdminJobsController } from "./jobs/disputes.controller.js";
import { AdminDebtsController, TechnicianDebtController } from "./jobs/debts.controller.js";
import { TechnicianWalletController } from "./wallet/technician-wallet.controller.js";
import { MapController } from "./map/map.controller.js";
import { MessagesController } from "./staff-messages/messages.controller.js";
import { TeamController, TechnicianDaysOffController } from "./team/team.controller.js";
import { OfficeChatController, TechnicianChatController } from "./team/chat.controller.js";
import { AdminPayoutsController, AdminWalletsController } from "./wallet/admin-wallet.controller.js";
@Module({
  imports: [
    AuthModule.forRoot({ auth, disableGlobalAuthGuard: true }), // registered below, so that the order is ours
    // Global default of 120 a minute per IP; @Throttle on a route overrides it (public endpoints), @SkipThrottle opts out.
    ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 120 }], skipIf: () => !config.authRateLimit }),
  ],
  // In this order: the request limit; a session, unless the route is @AllowAnonymous(); a full sign-in, unless it is @AnySignIn().
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }, { provide: APP_GUARD, useClass: AuthGuard }, { provide: APP_GUARD, useClass: FullSignInGuard }, { provide: APP_INTERCEPTOR, useClass: InsideInterceptor }],
  controllers: [
    HealthController, MeController, SecurityController, PoliciesController, ApplicantController, TechnicianDashboardController, TechnicianAccountController, TechnicianChangeRequestsController,
    PublicRequestsController, QueueController, RequestDetailController, PresenceController, CustomerController,
    AuditController, AdminApplicationsController, AdminPeopleController, AdminRequestsController, AdminChangeRequestsController, TechnicianLeaveController, AdminLeaveController,
    SearchStatsController, HumanCheckController, GuideQuestionsController, StaffController, MePermissionsController, RequestStatsController, OnsiteController, ReservationsController, OfficeDaysController, CustomerPaymentsController, CustomerPlanController, AdminSubscriptionsController, PaymentsCallbackController, AdminCodesController, AdjustmentsController, CustomerCashoutsController, AdminCashoutsController, MoneyAdminController, PriceItemsController, ServicesController, AdminPricesController, TechnicianJobsController, CustomerJobsController, CustomerServicesController, AdminJobsController, TechnicianDebtController, AdminDebtsController, TechnicianWalletController, AdminWalletsController, AdminPayoutsController, MessagesController, MapController, PortalLinkController, HandoverController, CustomerHandoverController, AdminHandoverController, VisitChangesController, AdminVisitChangesController, CustomerHomeOfferController, TeamController, TechnicianDaysOffController, OfficeChatController, TechnicianChatController,
    ...(config.isDev ? [DevOutboxController] : []),
  ],
})
export class AppModule {}
