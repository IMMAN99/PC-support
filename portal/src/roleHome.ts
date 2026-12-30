/** Where a staff member lands after sign-in: the first page of their own job that their permissions open. */
const LANDING: [action: string, path: string][] = [
  ["requests.view_all", "/dashboard/office/requests"], ["applications.view", "/dashboard/office/applications"], ["audit.read", "/dashboard/office/audit"],
  ["change_requests.view", "/dashboard/office/change-requests"], ["leave.view", "/dashboard/office/leave"], ["onsite.view", "/dashboard/office/onsite"], ["reservations.handle", "/dashboard/office/reservations"], ["stats.view", "/dashboard/office/stats"],
  ["disputes.decide", "/dashboard/office/disputes"], ["adjustments.approve", "/dashboard/office/adjustments"], ["cashouts.view", "/dashboard/office/cashouts"], ["payments.view", "/dashboard/office/payments"],
  ["requests.work", "/dashboard/office/work"],
];
export function landingFor(roles: readonly string[], can: (action: string) => boolean): string {
  if (roles.includes("md")) return "/dashboard/office";
  return LANDING.find(([a]) => can(a))?.[1] ?? "/dashboard/office";
}
