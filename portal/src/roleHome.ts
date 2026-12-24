/** Where a staff member lands after sign-in: the first page of their own job that their permissions open. */
const LANDING: [action: string, path: string][] = [
  ["requests.view_all", "/admin/requests"], ["applications.view", "/admin/applications"], ["audit.read", "/admin/audit"],
  ["change_requests.view", "/admin/change-requests"], ["leave.view", "/admin/leave"], ["onsite.view", "/admin/onsite"], ["reservations.handle", "/admin/reservations"], ["stats.view", "/admin/stats"],
  ["disputes.decide", "/admin/disputes"], ["adjustments.approve", "/admin/adjustments"], ["cashouts.view", "/admin/cashouts"], ["payments.view", "/admin/payments"],
  ["requests.work", "/admin/work"],
];
export function landingFor(roles: readonly string[], can: (action: string) => boolean): string {
  if (roles.includes("md")) return "/admin";
  return LANDING.find(([a]) => can(a))?.[1] ?? "/admin";
}
