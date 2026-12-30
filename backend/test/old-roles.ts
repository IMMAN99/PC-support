import { prisma } from "./helpers.js";
import { isGrant } from "../src/policy/jobs.js";

/** The fixed roles from before jobs by department (2026-12-30), with everything each one opened. Written out here so the change can be proven against it. */
export const OLD_ROLES: Record<string, string[]> = {
  head_of_ops: ["requests.view_all", "requests.assign", "requests.cancel", "leave.view", "leave.decide", "technicians.senior_set", "applications.view", "reservations.handle"],
  dispatcher: ["requests.view_all", "requests.assign"],
  support: ["requests.view_all", "reservations.handle", "balances.view", "disputes.view", "subscriptions.view", "wallets.view"],
  quality_trust: ["applications.view", "applications.decide", "documents.view", "audit.read", "people.search"],
  recruiter_training: ["applications.view", "documents.view", "change_requests.view"],
  product_tech: ["search.stats", "outbox.read", "audit.read"],
  growth: ["stats.view"],
  city_lead: ["onsite.view", "onsite.assign", "onsite.schedule"],
  technician_work: ["requests.work"],
  billing: ["payments.view", "balances.view", "adjustments.prepare", "cashouts.view", "cashouts.prepare", "cashouts.mark_paid", "disputes.view", "jobs.view", "debts.view", "subscriptions.view", "wallets.view", "payouts.view", "payouts.prepare", "payouts.mark_paid"],
  finance_manager: ["payments.view", "balances.view", "adjustments.approve", "cashouts.view", "cashouts.approve", "prices.edit", "disputes.view", "disputes.decide", "jobs.view", "debts.view", "debts.record", "subscriptions.view", "wallets.view", "payouts.view", "payouts.approve"],
};

/** The jobs that take the place of these roles. */
export const jobsOf = (roles: readonly string[]) => [...new Set(roles.flatMap((r) => OLD_ROLES[r] ?? []))].filter(isGrant);
/** Gives a staff account exactly this access: `md` is the admin level, an old role stands for its jobs, anything else is a job itself. */
export async function setAccess(userId: string, access: readonly string[]): Promise<void> {
  await prisma.staffRoleGrant.deleteMany({ where: { userId } });
  await prisma.staffJob.deleteMany({ where: { userId } });
  if (access.includes("md")) await prisma.staffRoleGrant.create({ data: { userId, role: "md", grantedBy: "test", reason: "test" } });
  const jobs = new Set([...jobsOf(access), ...access.filter((a) => a !== "md" && !OLD_ROLES[a])]);
  await prisma.staffJob.createMany({ data: [...jobs].map((job) => ({ userId, job, grantedBy: "test", reason: "test" })) });
}
