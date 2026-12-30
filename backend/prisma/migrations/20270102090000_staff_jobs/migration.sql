-- Jobs by department in place of fixed roles (claude/Poshtiban_PC_Departments_Jobs_Plan.md). Only adds: the old rows of staff_role_grant stay, unread except `md`.
CREATE TABLE "staff_job" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "job" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT NOT NULL,

    CONSTRAINT "staff_job_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "staff_job_userId_job_key" ON "staff_job"("userId", "job");

ALTER TABLE "staff_job" ADD CONSTRAINT "staff_job_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- backfill: everyone keeps exactly what their roles opened; a job that two roles share comes from the older grant
INSERT INTO "staff_job" ("id", "userId", "job", "grantedBy", "grantedAt", "reason")
SELECT DISTINCT ON (g."userId", j.job) gen_random_uuid()::text, g."userId", j.job, g."grantedBy", g."grantedAt", g."reason"
FROM "staff_role_grant" g JOIN (VALUES
  ('head_of_ops', 'requests.view_all'), ('head_of_ops', 'requests.assign'), ('head_of_ops', 'requests.cancel'), ('head_of_ops', 'leave.view'), ('head_of_ops', 'leave.decide'), ('head_of_ops', 'technicians.senior_set'), ('head_of_ops', 'applications.view'), ('head_of_ops', 'reservations.handle'),
  ('dispatcher', 'requests.view_all'), ('dispatcher', 'requests.assign'),
  ('support', 'requests.view_all'), ('support', 'reservations.handle'), ('support', 'balances.view'), ('support', 'disputes.view'), ('support', 'wallets.view'),
  ('quality_trust', 'applications.view'), ('quality_trust', 'applications.decide'), ('quality_trust', 'documents.view'), ('quality_trust', 'audit.read'), ('quality_trust', 'people.search'),
  ('recruiter_training', 'applications.view'), ('recruiter_training', 'documents.view'), ('recruiter_training', 'change_requests.view'),
  ('product_tech', 'search.stats'), ('product_tech', 'outbox.read'), ('product_tech', 'audit.read'),
  ('growth', 'stats.view'),
  ('city_lead', 'onsite.view'), ('city_lead', 'onsite.assign'),
  ('technician_work', 'requests.work'),
  ('billing', 'payments.view'), ('billing', 'balances.view'), ('billing', 'adjustments.prepare'), ('billing', 'cashouts.view'), ('billing', 'cashouts.prepare'), ('billing', 'cashouts.mark_paid'), ('billing', 'disputes.view'), ('billing', 'jobs.view'), ('billing', 'wallets.view'), ('billing', 'payouts.view'), ('billing', 'payouts.prepare'), ('billing', 'payouts.mark_paid'),
  ('finance_manager', 'payments.view'), ('finance_manager', 'balances.view'), ('finance_manager', 'adjustments.approve'), ('finance_manager', 'cashouts.view'), ('finance_manager', 'cashouts.approve'), ('finance_manager', 'prices.edit'), ('finance_manager', 'disputes.view'), ('finance_manager', 'disputes.decide'), ('finance_manager', 'jobs.view'), ('finance_manager', 'debts.record'), ('finance_manager', 'wallets.view'), ('finance_manager', 'payouts.view'), ('finance_manager', 'payouts.approve')
) AS j (role, job) ON j.role = g."role"
ORDER BY g."userId", j.job, g."grantedAt"
ON CONFLICT DO NOTHING;
