import { OFFICE } from "./menu";

/** Where a staff member lands after sign-in: the usual first page of their jobs, else the first page of their menu. */
const LANDING: [action: string, path: string][] = [
  ["requests.view_all", "/dashboard/office/requests"], ["applications.view", "/dashboard/office/applications"], ["audit.read", "/dashboard/office/audit"],
  ["change_requests.view", "/dashboard/office/change-requests"], ["leave.view", "/dashboard/office/leave"], ["onsite.view", "/dashboard/office/onsite"], ["reservations.handle", "/dashboard/office/reservations"], ["stats.view", "/dashboard/office/stats"],
  ["disputes.decide", "/dashboard/office/disputes"], ["adjustments.approve", "/dashboard/office/adjustments"], ["cashouts.view", "/dashboard/office/cashouts"], ["payments.view", "/dashboard/office/payments"],
  ["requests.work", "/dashboard/office/work"],
];
export function landingFor(admin: boolean, can: (action: string) => boolean): string {
  if (admin) return "/dashboard/office";
  const first = OFFICE.flatMap(([, pages]) => pages).find(([page, , needs]) => page && needs.some(can));
  return LANDING.find(([a]) => can(a))?.[1] ?? (first ? `/dashboard/office/${first[0]}` : "/dashboard/office");
}
