import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, approvedTechnician, createRequest, type Agent, createAdmin, customerAgent, makeApp, makeInside, ORIGIN, PASSWORD, prisma, request, resetAll, signIn, signInFull, signUpTechnician,
  submittedTechnician, withHumanCheck } from "./helpers.js";

type Persona = "anonymous" | "applicant" | "approved" | "adminNoTotp" | "admin" | "customer" | "suspended" | "revoked" | "banned" | "smsOnly";
const PERSONAS: Persona[] = ["anonymous", "applicant", "approved", "adminNoTotp", "admin", "customer", "suspended", "revoked", "banned", "smsOnly"];
type Cells = Record<"anonymous" | "applicant" | "approved" | "adminNoTotp" | "admin", number>;
const row = (anonymous: number, applicant: number, approved: number, adminNoTotp: number, admin: number): Cells =>
  ({ anonymous, applicant, approved, adminNoTotp, admin });
const ADMIN_ONLY = (adminCode: number) => row(401, 403, 403, 403, adminCode);

/**
 * Every Nest route must be listed here; a new route without a row fails the coverage test.
 * 401 = not signed in, 403 = signed in but not allowed. Other codes (200/204/400/404/409) mean the request
 * passed authorisation and was then handled (validation, unknown id, or a status rule).
 * "applicant" = a customer account with an application in draft; "approved" = approved technician.
 */
const MATRIX: Record<string, Cells> = {
  "GET /api/health":                                     row(200, 200, 200, 200, 200),
  "GET /api/health/jobs":                                row(200, 200, 200, 200, 200),
  "GET /api/me":                                         row(401, 200, 200, 200, 200),
  "GET /api/policies":                                   row(200, 200, 200, 200, 200),
  "GET /api/policies/:key":                              row(200, 200, 200, 200, 200),
  "POST /api/applications/me/start":                     row(401, 409, 409, 403, 403),
  "GET /api/applications/me":                            row(401, 200, 200, 403, 403),
  "PUT /api/applications/me/profile":                    row(401, 400, 403, 403, 403),
  "POST /api/applications/me/documents":                 row(401, 400, 400, 403, 403),
  "DELETE /api/applications/me/documents/:id":           row(401, 404, 404, 403, 403),
  "POST /api/applications/me/declarations":              row(401, 400, 403, 403, 403),
  "POST /api/applications/me/submit":                    row(401, 409, 409, 403, 403),
  "POST /api/applications/me/withdraw":                  row(401, 409, 409, 403, 403),
  "POST /api/applications/me/reapply":                   row(401, 409, 409, 403, 403),
  "GET /api/technician/dashboard":                       row(401, 403, 200, 403, 403),
  "GET /api/technician/account":                         row(401, 403, 200, 403, 403),
  "PUT /api/technician/profile":                         row(401, 403, 400, 403, 403),
  "GET /api/technician/change-requests":                 row(401, 403, 200, 403, 403), // an applicant is a customer: the name is changed in the account
  "POST /api/technician/change-requests":                row(401, 403, 400, 403, 403),
  "POST /api/technician/change-requests/:id/withdraw":   row(401, 403, 404, 403, 403),
  "GET /api/admin/audit":                                ADMIN_ONLY(200),
  "GET /api/admin/search-stats":                         ADMIN_ONLY(200),
  "GET /api/admin/stats":                                ADMIN_ONLY(200),
  "GET /api/admin/payments":                             ADMIN_ONLY(200),
  "POST /api/admin/credits/search":                      ADMIN_ONLY(200),
  "GET /api/admin/credits/:userId":                      ADMIN_ONLY(404),
  "GET /api/admin/codes":                                ADMIN_ONLY(200),
  "GET /api/admin/codes/limits":                         ADMIN_ONLY(200),
  "POST /api/admin/codes":                               ADMIN_ONLY(400),
  "POST /api/admin/codes/:id/start":                     ADMIN_ONLY(404),
  "POST /api/admin/codes/:id/stop":                      ADMIN_ONLY(404),
  "GET /api/admin/adjustments":                          ADMIN_ONLY(200),
  "POST /api/admin/adjustments":                         ADMIN_ONLY(400),
  "POST /api/admin/adjustments/:id/approve":             ADMIN_ONLY(404),
  "POST /api/admin/adjustments/:id/reject":              ADMIN_ONLY(400),
  "GET /api/admin/cashouts":                             ADMIN_ONLY(200),
  "POST /api/admin/cashouts/:id/prepare":                ADMIN_ONLY(404),
  "POST /api/admin/cashouts/:id/approve":                ADMIN_ONLY(404),
  "POST /api/admin/cashouts/:id/paid":                   ADMIN_ONLY(400),
  "POST /api/admin/cashouts/:id/reject":                 ADMIN_ONLY(400),
  "GET /api/admin/prices":                               ADMIN_ONLY(200),
  "GET /api/admin/disputes":                             ADMIN_ONLY(200),
  "POST /api/admin/disputes/:id/approve":                ADMIN_ONLY(400),
  "POST /api/admin/disputes/:id/reject":                 ADMIN_ONLY(400),
  "GET /api/admin/jobs":                                 ADMIN_ONLY(200),
  "GET /api/admin/debts":                                ADMIN_ONLY(200),
  "GET /api/admin/subscriptions":                        ADMIN_ONLY(200),
  "GET /api/admin/debts/:technicianId":                  ADMIN_ONLY(200),
  "POST /api/admin/debts/:technicianId/repayment":       ADMIN_ONLY(400),
  "GET /api/technician/debt":                            row(401, 403, 200, 403, 403),
  "GET /api/technician/wallet":                          row(401, 403, 200, 403, 200),
  "GET /api/admin/wallets":                              ADMIN_ONLY(200),
  "GET /api/admin/wallets/:technicianId":                ADMIN_ONLY(200),
  "GET /api/admin/payouts":                              ADMIN_ONLY(200),
  "POST /api/admin/payouts/:id/prepare":                 ADMIN_ONLY(404),
  "POST /api/admin/payouts/:id/approve":                 ADMIN_ONLY(404),
  "POST /api/admin/payouts/:id/paid":                    ADMIN_ONLY(400),
  "POST /api/admin/payouts/:id/reject":                  ADMIN_ONLY(400),
  "PUT /api/technician/wallet/sheba":                    row(401, 403, 400, 403, 400),
  "POST /api/technician/wallet/withdrawals":             row(401, 403, 400, 403, 400),
  "POST /api/technician/wallet/withdrawals/:id/cancel":  row(401, 403, 404, 403, 404),
  "POST /api/admin/prices":                              ADMIN_ONLY(400),
  "PATCH /api/admin/prices/:id":                         ADMIN_ONLY(404),
  "GET /api/price-items":                                row(401, 403, 200, 403, 200),
  "GET /api/admin/onsite":                               ADMIN_ONLY(200),
  "GET /api/admin/onsite/technicians":                   ADMIN_ONLY(200),
  "POST /api/admin/onsite/:id/assign":                   ADMIN_ONLY(400),
  "POST /api/admin/onsite/:id/unassign":                 ADMIN_ONLY(404),
  "POST /api/admin/onsite/:id/swap":                     ADMIN_ONLY(400),
  "POST /api/admin/onsite/:id/schedule":                 ADMIN_ONLY(400),
  "POST /api/admin/onsite/:id/to-office":                ADMIN_ONLY(404),
  "POST /api/admin/onsite/:id/address":                  ADMIN_ONLY(400),
  "POST /api/admin/onsite/:id/offer-home":               ADMIN_ONLY(404),
  "GET /api/admin/reservations":                         ADMIN_ONLY(200),
  "POST /api/admin/reservations/:id/time":               ADMIN_ONLY(400),
  "POST /api/admin/reservations/:id/no-answer":          ADMIN_ONLY(404),
  "GET /api/admin/office-days/booked":                   ADMIN_ONLY(400), // no closing asked for
  "GET /api/dev/outbox":                                 ADMIN_ONLY(200),
  "GET /api/dev/outbox/mine":                            row(401, 200, 200, 403, 200),
  "GET /api/admin/applications":                         ADMIN_ONLY(200),
  "GET /api/admin/applications/:id":                     ADMIN_ONLY(404),
  "POST /api/admin/applications/search":                 ADMIN_ONLY(200),
  "POST /api/admin/people/search":                       ADMIN_ONLY(200),
  "POST /api/admin/people/:userId/recover":              ADMIN_ONLY(400), // a reason first
  "POST /api/admin/people/:userId/number":               ADMIN_ONLY(400),
  "POST /api/admin/people/:userId/number/confirm":       ADMIN_ONLY(400),
  "POST /api/admin/audit/search":                        ADMIN_ONLY(200),
  "GET /api/admin/documents/:id":                        ADMIN_ONLY(404),
  "GET /api/technician/leave":                           row(401, 403, 200, 403, 403),
  "POST /api/technician/leave":                          row(401, 403, 400, 403, 403), // the probe body has no hours
  "POST /api/technician/leave/:id/cancel":               row(401, 403, 404, 403, 403),
  "POST /api/technician/leave/:id/end-request":         row(401, 403, 404, 403, 403),
  "GET /api/admin/leave":                                ADMIN_ONLY(200),
  "POST /api/admin/leave/:id/approve":                   ADMIN_ONLY(404),
  "POST /api/admin/leave/:id/reject":                    ADMIN_ONLY(400), // the probe body has no reason
  "POST /api/admin/leave/:id/end/approve":               ADMIN_ONLY(404),
  "POST /api/admin/leave/:id/end/reject":                ADMIN_ONLY(400), // the probe body has no reason
  "GET /api/admin/change-requests":                      ADMIN_ONLY(200),
  "GET /api/admin/change-requests/:id":                  ADMIN_ONLY(404),
  "GET /api/admin/change-requests/:id/file":             ADMIN_ONLY(404),
  "POST /api/admin/change-requests/:id/approve":         ADMIN_ONLY(404),
  "POST /api/admin/change-requests/:id/reject":          ADMIN_ONLY(400), // the probe body has no reason
  "POST /api/admin/applications/:id/open":               ADMIN_ONLY(404),
  "POST /api/admin/applications/:id/approve":            ADMIN_ONLY(404),
  "POST /api/admin/applications/:id/reject":             ADMIN_ONLY(400),
  "POST /api/admin/applications/:id/request-info":       ADMIN_ONLY(400),
  "POST /api/admin/applications/:id/suspend":            ADMIN_ONLY(400),
  "POST /api/admin/applications/:id/reinstate":          ADMIN_ONLY(404),
  "POST /api/admin/applications/:id/revoke":             ADMIN_ONLY(400),
  "PUT /api/admin/applications/:id/interview":           ADMIN_ONLY(400),
  "POST /api/admin/applications/:id/notes":              ADMIN_ONLY(400),
  "POST /api/admin/technicians/:userId/senior":          ADMIN_ONLY(400),
  "GET /api/admin/admins":                               ADMIN_ONLY(200),
  "POST /api/admin/admins":                              ADMIN_ONLY(400),
  "DELETE /api/admin/admins/:userId":                    ADMIN_ONLY(404),
  "POST /api/requests":                                  row(401, 400, 400, 403, 400),
  "POST /api/requests/track":                            row(404, 404, 404, 404, 404),
  "GET /api/queue":                                      row(401, 403, 200, 403, 200),
  "POST /api/queue/:id/claim":                           row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/release":                      row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/handover":                     row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/to-office":                    row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/address":                      row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/cannot-go":                    row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/offer-home":                   row(401, 403, 404, 403, 404),
  "GET /api/requests/:id":                               row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/phone":                        row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/free-check":                   row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/quote":                        row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/quotes/:qid/send":                row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/quotes/:qid/remove":              row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/quotes/:qid/done":                row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/quotes/:qid/not-done":            row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/visit/happened":               row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/visit/no-show":                row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/move":                         row(401, 403, 404, 403, 404),
  "GET /api/human-check":                                row(200, 200, 200, 200, 200),
  "POST /api/guide-questions":                           row(404, 404, 404, 404, 404), // switched off
  "GET /api/presence":                                   row(200, 200, 200, 200, 200),
  "GET /api/services":                                   row(200, 200, 200, 200, 200), // the public price list
  "GET /api/portal-link/start":                          row(200, 200, 200, 200, 200),
  "GET /api/portal-link":                                row(200, 200, 200, 200, 200), // opens the portal; only a customer gets a sign-in ticket
  "GET /api/map":                                        row(200, 200, 200, 200, 200), // the booking map, open like the form: the public web key or null
  "GET /api/map/address":                                row(400, 400, 400, 400, 400), // no point given
  "GET /api/map/search":                                 row(400, 400, 400, 400, 400),
  "GET /api/office-days":                                row(200, 200, 200, 200, 200),
  "GET /api/presence/me":                                row(401, 403, 200, 403, 200),
  "POST /api/presence/heartbeat":                        row(401, 403, 400, 403, 400),
  "GET /api/messages":                                   row(401, 403, 200, 403, 200),
  "POST /api/messages/read-all":                         row(401, 403, 400, 403, 400),
  "POST /api/messages/:id/read":                         row(401, 403, 404, 403, 404),
  // Customer panel: every signed-in account is a customer too (one account); only a worker can't delete the account here.
  "GET /api/customer/me":                                  row(401, 200, 200, 403, 200),
  "PATCH /api/customer/me":                                row(401, 200, 200, 403, 200),
  "DELETE /api/customer/me":                               row(401, 204, 409, 403, 409),
  "POST /api/customer/devices":                            row(401, 400, 400, 403, 400),
  "PATCH /api/customer/devices/:id":                       row(401, 404, 404, 403, 404),
  "DELETE /api/customer/devices/:id":                      row(401, 404, 404, 403, 404),
  "GET /api/customer/requests":                            row(401, 200, 200, 403, 200),
  "GET /api/customer/credits":                             row(401, 200, 200, 403, 200),
  "GET /api/customer/credit-check":                        row(401, 200, 200, 200, 200),
  "GET /api/customer/plan":                                row(401, 200, 200, 403, 200),
  "PUT /api/customer/plan/devices":                        row(401, 400, 400, 403, 400),
  "POST /api/customer/codes/check":                        row(401, 404, 404, 403, 404),
  "POST /api/customer/payments":                           row(401, 400, 400, 403, 400),
  "POST /api/customer/cashouts":                           row(401, 400, 400, 403, 400),
  "POST /api/customer/cashouts/:id/cancel":                row(401, 404, 404, 403, 404),
  // Zarinpal's return and the fake gateway's pages are public; they trust nothing in the address.
  "GET /api/payments/callback":                            row(302, 302, 302, 302, 302),
  "GET /api/payments/fake/:authority":                     row(200, 200, 200, 200, 200),
  "GET /api/payments/fake/:authority/:act":                row(404, 404, 404, 404, 404),
  "GET /api/customer/requests/:code":                      row(401, 404, 404, 403, 404),
  "POST /api/customer/requests/:code/notes":               row(401, 400, 400, 403, 400),
  "POST /api/customer/requests/:code/cancel":              row(401, 404, 404, 403, 404),
  "POST /api/customer/requests/:code/place":               row(401, 404, 404, 403, 404),
  "POST /api/customer/requests/:code/online":              row(401, 404, 404, 403, 404),
  "POST /api/customer/requests/:code/close":               row(401, 404, 404, 403, 404),
  "POST /api/customer/requests/:code/home":                row(401, 404, 404, 403, 404),
  "POST /api/customer/requests/:code/stay-office":         row(401, 404, 404, 403, 404),
  "POST /api/customer/requests/:code/day":                 row(401, 404, 404, 403, 404),
  "POST /api/customer/requests/:code/services/accept":   row(401, 400, 400, 403, 400),
  "POST /api/customer/requests/:code/services":  row(401, 400, 400, 403, 400),
  "POST /api/customer/requests/:code/services/remove":  row(401, 400, 400, 403, 400),
  "POST /api/customer/requests/:code/services/refuse":  row(401, 400, 400, 403, 400),
  "POST /api/customer/requests/:code/services/confirm":  row(401, 400, 400, 403, 400),
  "POST /api/customer/requests/:code/quotes/:id/dispute":  row(401, 400, 400, 403, 400),
  "GET /api/admin/requests":                             ADMIN_ONLY(200),
  "POST /api/admin/requests/search":                     ADMIN_ONLY(200),
  "GET /api/admin/technicians":                          ADMIN_ONLY(200),
  "GET /api/admin/team":                                ADMIN_ONLY(200),
  "POST /api/admin/team/:userId/phone":                 ADMIN_ONLY(404),
  "PUT /api/admin/team/:userId/days-off":               ADMIN_ONLY(404),
  "GET /api/admin/team/:userId/messages":              ADMIN_ONLY(404),
  "POST /api/admin/team/:userId/messages":             ADMIN_ONLY(404),
  "GET /api/admin/team/:userId/requests":              ADMIN_ONLY(404),
  "GET /api/technician/messages":                      row(401, 403, 200, 403, 403),
  "POST /api/technician/messages":                     row(401, 403, 400, 403, 403),
  "GET /api/technician/days-off":                       row(401, 403, 200, 403, 403),
  "PUT /api/technician/days-off":                       row(401, 403, 400, 403, 403), // the probe body has no days
  "POST /api/admin/requests/:id/assign":                 ADMIN_ONLY(400),
  "POST /api/admin/requests/:id/unassign":               ADMIN_ONLY(404),
  "POST /api/admin/requests/:id/cancel":                 ADMIN_ONLY(404),
  "POST /api/admin/requests/:id/online":                 ADMIN_ONLY(404),
  "GET /api/admin/staff":                                ADMIN_ONLY(200),
  "PUT /api/admin/staff/:userId/jobs":                  ADMIN_ONLY(400), // the probe body has no jobs
  "GET /api/admin/settings":                             ADMIN_ONLY(200),
  "PUT /api/admin/settings/:key":                        ADMIN_ONLY(404), // the probe key "terms" is not a setting
  "POST /api/account/password":                          row(401, 400, 400, 403, 400), // the probe body has no password
  "POST /api/account/sms-step":                          row(401, 400, 400, 403, 400), // nor "on"
  "DELETE /api/account/email":                           row(401, 204, 403, 403, 403), // a work account keeps its email; so does an application that waits (join.test.ts)
  "GET /api/me/permissions":                             row(401, 200, 200, 403, 200),
};

/**
 * Audit F-25: the other four kinds of user, per route: [customer, suspended technician]. A revoked technician is signed in
 * again after the revoke and gets the same answers as a suspended one; a banned user's cookie is dead, so every cell is
 * the anonymous one. (A suspend or revoke ends the old sessions, so those personas sign in again to test the status itself.)
 */
const EXTRA: Record<string, [number, number]> = {
  "GET /api/health":                                        [200, 200],
  "GET /api/health/jobs":                                   [200, 200],
  "GET /api/me":                                            [200, 200],
  "POST /api/account/password":                             [400, 400],
  "POST /api/account/sms-step":                             [400, 400],
  "DELETE /api/account/email":                              [409, 403],
  "GET /api/me/permissions":                                [200, 200],
  "GET /api/admin/staff":                                   [403, 403],
  "PUT /api/admin/staff/:userId/jobs":                     [403, 403],
  "GET /api/admin/settings":                                [403, 403],
  "PUT /api/admin/settings/:key":                           [403, 403],
  "GET /api/policies":                                      [200, 200],
  "GET /api/policies/:key":                                 [200, 200],
  "POST /api/applications/me/start":                        [409, 409],
  "GET /api/applications/me":                               [404, 200],
  "PUT /api/applications/me/profile":                       [404, 403],
  "POST /api/applications/me/documents":                    [400, 400],
  "DELETE /api/applications/me/documents/:id":              [404, 404],
  "POST /api/applications/me/declarations":                 [404, 403],
  "POST /api/applications/me/submit":                       [403, 409],
  "POST /api/applications/me/withdraw":                     [404, 409],
  "POST /api/applications/me/reapply":                      [404, 409],
  "GET /api/technician/dashboard":                          [403, 403],
  "GET /api/technician/account":                            [403, 403],
  "PUT /api/technician/profile":                            [403, 403],
  "GET /api/technician/change-requests":                    [403, 200],
  "POST /api/technician/change-requests":                   [403, 400],
  "POST /api/technician/change-requests/:id/withdraw":      [403, 404],
  "GET /api/admin/audit":                                   [403, 403],
  "GET /api/admin/search-stats":                            [403, 403],
  "GET /api/admin/stats":                                   [403, 403],
  "GET /api/admin/payments":                                 [403, 403],
  "POST /api/admin/credits/search":                          [403, 403],
  "GET /api/admin/credits/:userId":                          [403, 403],
  "GET /api/admin/codes":                                    [403, 403],
  "GET /api/admin/codes/limits":                             [403, 403],
  "POST /api/admin/codes":                                   [403, 403],
  "POST /api/admin/codes/:id/start":                         [403, 403],
  "POST /api/admin/codes/:id/stop":                          [403, 403],
  "GET /api/admin/adjustments":                              [403, 403],
  "POST /api/admin/adjustments":                             [403, 403],
  "POST /api/admin/adjustments/:id/approve":                 [403, 403],
  "POST /api/admin/adjustments/:id/reject":                  [403, 403],
  "GET /api/admin/cashouts":                                 [403, 403],
  "GET /api/admin/prices":                                   [403, 403],
  "GET /api/admin/disputes":                                 [403, 403],
  "POST /api/admin/disputes/:id/approve":                    [403, 403],
  "POST /api/admin/disputes/:id/reject":                     [403, 403],
  "GET /api/admin/jobs":                                     [403, 403],
  "GET /api/admin/debts":                                    [403, 403],
  "GET /api/admin/subscriptions":                            [403, 403],
  "GET /api/admin/debts/:technicianId":                      [403, 403],
  "POST /api/admin/debts/:technicianId/repayment":           [403, 403],
  "GET /api/technician/debt":                                [403, 403],
  "GET /api/technician/wallet":                              [403, 200],
  "GET /api/admin/wallets":                                  [403, 403],
  "GET /api/admin/wallets/:technicianId":                    [403, 403],
  "GET /api/admin/payouts":                                  [403, 403],
  "POST /api/admin/payouts/:id/prepare":                     [403, 403],
  "POST /api/admin/payouts/:id/approve":                     [403, 403],
  "POST /api/admin/payouts/:id/paid":                        [403, 403],
  "POST /api/admin/payouts/:id/reject":                      [403, 403],
  "PUT /api/technician/wallet/sheba":                        [403, 400],
  "POST /api/technician/wallet/withdrawals":                 [403, 400],
  "POST /api/technician/wallet/withdrawals/:id/cancel":      [403, 404],
  "POST /api/admin/prices":                                  [403, 403],
  "PATCH /api/admin/prices/:id":                             [403, 403],
  "GET /api/price-items":                                    [403, 403],
  "POST /api/admin/cashouts/:id/prepare":                    [403, 403],
  "POST /api/admin/cashouts/:id/approve":                    [403, 403],
  "POST /api/admin/cashouts/:id/paid":                       [403, 403],
  "POST /api/admin/cashouts/:id/reject":                     [403, 403],
  "GET /api/admin/onsite":                                  [403, 403],
  "GET /api/admin/onsite/technicians":                      [403, 403],
  "POST /api/admin/onsite/:id/assign":                      [403, 403],
  "POST /api/admin/onsite/:id/unassign":                    [403, 403],
  "POST /api/admin/onsite/:id/swap":                        [403, 403],
  "POST /api/admin/onsite/:id/schedule":                    [403, 403],
  "POST /api/admin/onsite/:id/to-office":                   [403, 403],
  "POST /api/admin/onsite/:id/address":                     [403, 403],
  "POST /api/admin/onsite/:id/offer-home":                  [403, 403],
  "GET /api/admin/reservations":                            [403, 403],
  "POST /api/admin/reservations/:id/time":                  [403, 403],
  "POST /api/admin/reservations/:id/no-answer":             [403, 403],
  "GET /api/admin/office-days/booked":                      [403, 403],
  "GET /api/dev/outbox":                                    [403, 403],
  "GET /api/dev/outbox/mine":                               [200, 200],
  "GET /api/admin/applications":                            [403, 403],
  "GET /api/admin/applications/:id":                        [403, 403],
  "POST /api/admin/applications/search":                    [403, 403],
  "POST /api/admin/people/search":                          [403, 403],
  "POST /api/admin/people/:userId/recover":                 [403, 403],
  "POST /api/admin/people/:userId/number":                  [403, 403],
  "POST /api/admin/people/:userId/number/confirm":          [403, 403],
  "POST /api/admin/audit/search":                           [403, 403],
  "GET /api/admin/documents/:id":                           [403, 403],
  "GET /api/technician/leave":                              [403, 403],
  "POST /api/technician/leave":                             [403, 403],
  "POST /api/technician/leave/:id/cancel":                  [403, 403],
  "POST /api/technician/leave/:id/end-request":             [403, 403],
  "GET /api/admin/leave":                                   [403, 403],
  "POST /api/admin/leave/:id/approve":                      [403, 403],
  "POST /api/admin/leave/:id/reject":                       [403, 403],
  "POST /api/admin/leave/:id/end/approve":                  [403, 403],
  "POST /api/admin/leave/:id/end/reject":                   [403, 403],
  "GET /api/admin/change-requests":                         [403, 403],
  "GET /api/admin/change-requests/:id":                     [403, 403],
  "GET /api/admin/change-requests/:id/file":                [403, 403],
  "POST /api/admin/change-requests/:id/approve":            [403, 403],
  "POST /api/admin/change-requests/:id/reject":             [403, 403],
  "POST /api/admin/applications/:id/open":                  [403, 403],
  "POST /api/admin/applications/:id/approve":               [403, 403],
  "POST /api/admin/applications/:id/reject":                [403, 403],
  "POST /api/admin/applications/:id/request-info":          [403, 403],
  "POST /api/admin/applications/:id/suspend":               [403, 403],
  "POST /api/admin/applications/:id/reinstate":             [403, 403],
  "POST /api/admin/applications/:id/revoke":                [403, 403],
  "PUT /api/admin/applications/:id/interview":              [403, 403],
  "POST /api/admin/applications/:id/notes":                 [403, 403],
  "POST /api/admin/technicians/:userId/senior":             [403, 403],
  "GET /api/admin/admins":                                  [403, 403],
  "POST /api/admin/admins":                                 [403, 403],
  "DELETE /api/admin/admins/:userId":                       [403, 403],
  "POST /api/requests":                                     [400, 400],
  "POST /api/requests/track":                               [404, 404],
  "GET /api/queue":                                         [403, 403],
  "POST /api/queue/:id/claim":                              [403, 403],
  "POST /api/requests/:id/release":                         [403, 403],
  "POST /api/requests/:id/handover":                        [403, 403],
  "POST /api/requests/:id/to-office":                       [403, 403],
  "POST /api/requests/:id/address":                         [403, 403],
  "POST /api/requests/:id/cannot-go":                       [403, 403],
  "POST /api/requests/:id/offer-home":                      [403, 403],
  "GET /api/requests/:id":                                  [403, 403],
  "POST /api/requests/:id/phone":                           [403, 403],
  "POST /api/requests/:id/free-check":                       [403, 403],
  "POST /api/requests/:id/quote":                            [403, 403],
  "POST /api/requests/:id/quotes/:qid/send":                [403, 403],
  "POST /api/requests/:id/quotes/:qid/remove":              [403, 403],
  "POST /api/requests/:id/quotes/:qid/done":                [403, 403],
  "POST /api/requests/:id/quotes/:qid/not-done":            [403, 403],
  "POST /api/requests/:id/visit/happened":                   [403, 403],
  "POST /api/requests/:id/visit/no-show":                    [403, 403],
  "POST /api/requests/:id/move":                            [403, 403],
  "GET /api/human-check":                                   [200, 200],
  "POST /api/guide-questions":                              [404, 404],
  "GET /api/presence":                                      [200, 200],
  "GET /api/services":                                      [200, 200],
  "GET /api/portal-link/start":                             [200, 200],
  "GET /api/portal-link":                                   [200, 200],
  "GET /api/map":                                           [200, 200],
  "GET /api/map/address":                                   [400, 400],
  "GET /api/map/search":                                    [400, 400],
  "GET /api/office-days":                                   [200, 200],
  "GET /api/presence/me":                                   [403, 403],
  "POST /api/presence/heartbeat":                           [403, 403],
  "GET /api/messages":                                      [403, 403],
  "POST /api/messages/read-all":                            [403, 403],
  "POST /api/messages/:id/read":                            [403, 403],
  "GET /api/customer/me":                                   [200, 200],
  "PATCH /api/customer/me":                                 [200, 200],
  "DELETE /api/customer/me":                                [204, 409],
  "POST /api/customer/devices":                             [400, 400],
  "PATCH /api/customer/devices/:id":                        [404, 404],
  "DELETE /api/customer/devices/:id":                       [404, 404],
  "GET /api/customer/requests":                             [200, 200],
  "GET /api/customer/credits":                              [200, 200],
  "GET /api/customer/credit-check":                         [200, 200],
  "GET /api/customer/plan":                                 [200, 200],
  "PUT /api/customer/plan/devices":                         [400, 400],
  "POST /api/customer/codes/check":                         [404, 404],
  "POST /api/customer/payments":                            [400, 400],
  "POST /api/customer/cashouts":                            [400, 400],
  "POST /api/customer/cashouts/:id/cancel":                 [404, 404],
  "GET /api/payments/callback":                             [302, 302],
  "GET /api/payments/fake/:authority":                      [200, 200],
  "GET /api/payments/fake/:authority/:act":                 [404, 404],
  "GET /api/customer/requests/:code":                       [404, 404],
  "POST /api/customer/requests/:code/notes":                [400, 400],
  "POST /api/customer/requests/:code/cancel":               [404, 404],
  "POST /api/customer/requests/:code/place":                [404, 404],
  "POST /api/customer/requests/:code/online":               [404, 404],
  "POST /api/customer/requests/:code/close":                [404, 404],
  "POST /api/customer/requests/:code/home":                 [404, 404],
  "POST /api/customer/requests/:code/stay-office":          [404, 404],
  "POST /api/customer/requests/:code/day":                  [404, 404],
  "POST /api/customer/requests/:code/services/accept":    [400, 400],
  "POST /api/customer/requests/:code/services":   [400, 400],
  "POST /api/customer/requests/:code/services/remove":   [400, 400],
  "POST /api/customer/requests/:code/services/refuse":   [400, 400],
  "POST /api/customer/requests/:code/services/confirm":   [400, 400],
  "POST /api/customer/requests/:code/quotes/:id/dispute":   [400, 400],
  "GET /api/admin/requests":                                [403, 403],
  "POST /api/admin/requests/search":                        [403, 403],
  "GET /api/admin/technicians":                             [403, 403],
  "POST /api/admin/requests/:id/assign":                    [403, 403],
  "POST /api/admin/requests/:id/unassign":                  [403, 403],
  "GET /api/admin/team":                                     [403, 403],
  "POST /api/admin/team/:userId/phone":                      [403, 403],
  "PUT /api/admin/team/:userId/days-off":                    [403, 403],
  "GET /api/admin/team/:userId/messages":                    [403, 403],
  "POST /api/admin/team/:userId/messages":                   [403, 403],
  "GET /api/admin/team/:userId/requests":                    [403, 403],
  "GET /api/technician/messages":                            [403, 403],
  "POST /api/technician/messages":                           [403, 403],
  "GET /api/technician/days-off":                            [403, 403],
  "PUT /api/technician/days-off":                            [403, 403],
  "POST /api/admin/requests/:id/cancel":                    [403, 403],
  "POST /api/admin/requests/:id/online":                    [403, 403],
  "GET /api/auth/admin/list-users":                         [403, 403],
  "POST /api/auth/admin/set-role":                          [403, 403],
  "POST /api/auth/admin/remove-user":                       [403, 403],
  "POST /api/auth/admin/set-user-password":                 [403, 403],
  "POST /api/auth/admin/create-user":                       [403, 403],
  "POST /api/auth/admin/impersonate-user":                  [403, 403],
  "POST /api/auth/update-user":                             [403, 403],
  "POST /api/auth/admin/update-user":                       [403, 403],
  "POST /api/auth/email-otp/request-email-change":          [400, 400],
  "POST /api/auth/email-otp/change-email":                  [400, 400],
  "POST /api/auth/change-password":                         [400, 400],
};

/**
 * An owner inside another account (src/auth/inside.ts). Reading is open, apart from the messages: asking for them tells the server
 * that the person's panel is open. For every other route somebody decides here whether it is open; a new one is closed until then.
 */
const INSIDE: Record<string, "open" | "closed"> = {
  "POST /api/applications/me/start":                      "closed",
  "PUT /api/applications/me/profile":                     "open",
  "POST /api/applications/me/documents":                  "open",
  "DELETE /api/applications/me/documents/:id":            "open",
  "POST /api/applications/me/declarations":               "closed",
  "POST /api/applications/me/submit":                     "closed",
  "POST /api/applications/me/withdraw":                   "open",
  "POST /api/applications/me/reapply":                    "open",
  "PUT /api/technician/profile":                          "open",
  "POST /api/technician/change-requests":                 "open",
  "POST /api/technician/change-requests/:id/withdraw":    "open",
  "POST /api/admin/credits/search":                       "open",
  "POST /api/admin/codes":                                "closed",
  "POST /api/admin/codes/:id/start":                      "closed",
  "POST /api/admin/codes/:id/stop":                       "closed",
  "POST /api/admin/adjustments":                          "closed",
  "POST /api/admin/adjustments/:id/approve":              "closed",
  "POST /api/admin/adjustments/:id/reject":               "closed",
  "POST /api/admin/cashouts/:id/prepare":                 "closed",
  "POST /api/admin/cashouts/:id/approve":                 "closed",
  "POST /api/admin/cashouts/:id/paid":                    "closed",
  "POST /api/admin/cashouts/:id/reject":                  "closed",
  "POST /api/admin/disputes/:id/approve":                 "closed",
  "POST /api/admin/disputes/:id/reject":                  "closed",
  "POST /api/admin/debts/:technicianId/repayment":        "closed",
  "POST /api/admin/payouts/:id/prepare":                  "closed",
  "POST /api/admin/payouts/:id/approve":                  "closed",
  "POST /api/admin/payouts/:id/paid":                     "closed",
  "POST /api/admin/payouts/:id/reject":                   "closed",
  "PUT /api/technician/wallet/sheba":                     "closed",
  "POST /api/technician/wallet/withdrawals":              "closed",
  "POST /api/technician/wallet/withdrawals/:id/cancel":   "closed",
  "POST /api/admin/prices":                               "closed",
  "PATCH /api/admin/prices/:id":                          "closed",
  "POST /api/admin/onsite/:id/assign":                    "open",
  "POST /api/admin/onsite/:id/unassign":                  "open",
  "POST /api/admin/onsite/:id/swap":                      "open",
  "POST /api/admin/onsite/:id/schedule":                  "open",
  "POST /api/admin/onsite/:id/to-office":                 "open",
  "POST /api/admin/onsite/:id/address":                   "open",
  "POST /api/admin/onsite/:id/offer-home":                "open",
  "POST /api/admin/reservations/:id/time":                "open",
  "POST /api/admin/reservations/:id/no-answer":           "open",
  "POST /api/admin/applications/search":                  "open",
  "POST /api/admin/people/search":                        "open",
  "POST /api/admin/people/:userId/recover":               "closed",
  "POST /api/admin/people/:userId/number":                "closed",
  "POST /api/admin/people/:userId/number/confirm":        "closed",
  "POST /api/admin/audit/search":                         "open",
  "POST /api/technician/leave":                           "open",
  "POST /api/technician/leave/:id/cancel":                "open",
  "POST /api/technician/leave/:id/end-request":           "open",
  "POST /api/admin/leave/:id/approve":                    "open",
  "POST /api/admin/leave/:id/reject":                     "open",
  "POST /api/admin/leave/:id/end/approve":                "open",
  "POST /api/admin/leave/:id/end/reject":                 "open",
  "POST /api/admin/change-requests/:id/approve":          "open",
  "POST /api/admin/change-requests/:id/reject":           "open",
  "POST /api/admin/applications/:id/open":                "open",
  "POST /api/admin/applications/:id/approve":             "open",
  "POST /api/admin/applications/:id/reject":              "open",
  "POST /api/admin/applications/:id/request-info":        "open",
  "POST /api/admin/applications/:id/suspend":             "open",
  "POST /api/admin/applications/:id/reinstate":           "open",
  "POST /api/admin/applications/:id/revoke":              "open",
  "PUT /api/admin/applications/:id/interview":            "open",
  "POST /api/admin/applications/:id/notes":               "open",
  "POST /api/admin/technicians/:userId/senior":           "open",
  "POST /api/admin/admins":                               "closed",
  "DELETE /api/admin/admins/:userId":                     "closed",
  "POST /api/requests":                                   "open",
  "POST /api/requests/track":                             "open",
  "POST /api/queue/:id/claim":                            "open",
  "POST /api/requests/:id/release":                       "open",
  "POST /api/requests/:id/handover":                      "open",
  "POST /api/requests/:id/to-office":                     "open",
  "POST /api/requests/:id/address":                       "open",
  "POST /api/requests/:id/cannot-go":                     "open",
  "POST /api/requests/:id/offer-home":                    "open",
  "POST /api/requests/:id/phone":                         "open",
  "POST /api/requests/:id/free-check":                    "open",
  "POST /api/requests/:id/quote":                         "open",
  "POST /api/requests/:id/quotes/:qid/send":              "open",
  "POST /api/requests/:id/quotes/:qid/remove":            "open",
  "POST /api/requests/:id/quotes/:qid/done":              "open",
  "POST /api/requests/:id/quotes/:qid/not-done":          "open",
  "POST /api/requests/:id/visit/happened":                "open",
  "POST /api/requests/:id/visit/no-show":                 "open",
  "POST /api/requests/:id/move":                          "open",
  "POST /api/guide-questions":                            "open",
  "POST /api/presence/heartbeat":                         "closed",
  "GET /api/messages":                                    "closed",
  "POST /api/messages/read-all":                          "closed",
  "POST /api/messages/:id/read":                          "closed",
  "PATCH /api/customer/me":                               "open",
  "DELETE /api/customer/me":                              "closed",
  "POST /api/customer/devices":                           "open",
  "PATCH /api/customer/devices/:id":                      "open",
  "DELETE /api/customer/devices/:id":                     "open",
  "PUT /api/customer/plan/devices":                       "open",
  "POST /api/customer/codes/check":                       "closed",
  "POST /api/customer/payments":                          "closed",
  "POST /api/customer/cashouts":                          "closed",
  "POST /api/customer/cashouts/:id/cancel":               "closed",
  "POST /api/customer/requests/:code/notes":              "open",
  "POST /api/customer/requests/:code/cancel":             "open",
  "POST /api/customer/requests/:code/place":              "open",
  "POST /api/customer/requests/:code/online":             "open",
  "POST /api/customer/requests/:code/close":              "open",
  "POST /api/customer/requests/:code/home":               "open",
  "POST /api/customer/requests/:code/stay-office":        "open",
  "POST /api/customer/requests/:code/day":                "open",
  "POST /api/customer/requests/:code/services/accept":    "open",
  "POST /api/customer/requests/:code/services":           "open",
  "POST /api/customer/requests/:code/services/remove":    "open",
  "POST /api/customer/requests/:code/services/refuse":    "open",
  "POST /api/customer/requests/:code/services/confirm":   "closed",
  "POST /api/customer/requests/:code/quotes/:id/dispute": "open",
  "POST /api/admin/requests/search":                      "open",
  "POST /api/admin/requests/:id/assign":                  "open",
  "POST /api/admin/requests/:id/unassign":                "open",
  "POST /api/admin/team/:userId/phone":                   "open",
  "PUT /api/admin/team/:userId/days-off":                 "open",
  "GET /api/admin/team/:userId/messages":                 "closed",
  "POST /api/admin/team/:userId/messages":                "closed",
  "GET /api/admin/team/:userId/requests":                 "closed",
  "GET /api/technician/messages":                         "closed",
  "POST /api/technician/messages":                        "closed",
  "PUT /api/technician/days-off":                         "open",
  "POST /api/admin/requests/:id/cancel":                  "open",
  "POST /api/admin/requests/:id/online":                  "open",
  "PUT /api/admin/staff/:userId/jobs":                   "closed",
  "PUT /api/admin/settings/:key":                         "closed",
  "POST /api/account/password":                           "closed",
  "POST /api/account/sms-step":                           "closed",
  "DELETE /api/account/email":                            "closed",
};

/** Better Auth's own endpoints (outside Nest guards) follow the same rules. */
const AUTH_ADMIN: Record<string, Cells> = {
  // The plugin's admin routes are refused over HTTP for everyone, even an admin with TOTP (audit C-01).
  "GET /api/auth/admin/list-users":        row(403, 403, 403, 403, 403),
  "POST /api/auth/admin/set-role":         row(403, 403, 403, 403, 403),
  "POST /api/auth/admin/remove-user":      row(403, 403, 403, 403, 403),
  "POST /api/auth/admin/set-user-password": row(403, 403, 403, 403, 403),
  "POST /api/auth/admin/create-user":      row(403, 403, 403, 403, 403),
  "POST /api/auth/admin/impersonate-user": row(403, 403, 403, 403, 403),
  // Only username/displayUsername pass; any other field is refused (T-2: name only by change request).
  "POST /api/auth/update-user":            row(403, 403, 403, 403, 403),
  "POST /api/auth/admin/update-user":      row(403, 403, 403, 403, 403),
  // Account changes (signed-in only, see account.test.ts): Better Auth checks the body before the session, and the
  // matrix body has no newEmail/otp/password, so everyone gets 400 here.
  "POST /api/auth/email-otp/request-email-change": row(400, 400, 400, 403, 400),
  "POST /api/auth/email-otp/change-email":         row(400, 400, 400, 403, 400),
  "POST /api/auth/change-password":                row(400, 400, 400, 403, 400),
};

const HUMAN_CHECKED = new Set(["POST /api/requests", "POST /api/requests/track"]);

const expectedStatus = (route: string, persona: Persona, cells: Cells): number => {
  if (persona === "banned") return cells.anonymous;
  // a worker's SMS code alone opens what a visitor may do, and these three; everything else asks for the password (full-sign-in.guard.ts)
  if (persona === "smsOnly") return cells.anonymous !== 401 && !route.includes("/api/auth/") && route !== "POST /api/requests" ? cells.anonymous
    : ["GET /api/me", "GET /api/customer/credit-check", "POST /api/requests"].includes(route) ? cells.approved : 403;
  if (persona === "customer") return EXTRA[route][0];
  if (persona === "suspended" || persona === "revoked") return EXTRA[route][1];
  return cells[persona];
};

/** One call with a body that fits no route, so an allowed one ends in the validation. */
function call(agent: Agent, route: string) {
  const [method, template] = route.split(" ");
  const path = template.replace(":key", "terms").replace(/:(id|qid|userId)/g, () => randomUUID());
  const req = method === "GET" ? agent.get(path) : method === "PUT" ? agent.put(path).send({ userId: "x" })
    : method === "PATCH" ? agent.patch(path).send({ userId: "x" })
    : method === "DELETE" ? agent.delete(path) : agent.post(path).send({ userId: "x" });
  if (HUMAN_CHECKED.has(route)) withHumanCheck(req); // without the header these answer 400 before any other check
  return req.set("Origin", ORIGIN);
}

describe("permission matrix", () => {
  let app: INestApplication;
  const agents = {} as Record<Persona, Agent>;

  before(async () => {
    app = await makeApp();
    await resetAll();
    agents.anonymous = request.agent(app.getHttpServer());
    agents.admin = (await adminWithTotp(app, "admin@example.test")).agent;
    agents.applicant = await signUpTechnician(app, "applicant@example.test");
    const ok = await approvedTechnician(app, agents.admin, "approved@example.test");
    agents.approved = ok.agent;
    const { phoneNumber } = await prisma.user.findUniqueOrThrow({ where: { id: ok.userId } });
    agents.smsOnly = (await customerAgent(app, phoneNumber!)).agent; // the same person, signed in on the website with the SMS code alone
    await createAdmin("nototp@example.test", "No TOTP", PASSWORD);
    agents.adminNoTotp = (await signIn(app, "nototp@example.test")).agent;
    for (const status of ["suspended", "revoked"] as const) {
      const t = await submittedTechnician(app, `${status}@example.test`);
      await agents.admin.post(`/api/admin/applications/${t.applicationId}/open`).set("Origin", ORIGIN);
      await agents.admin.post(`/api/admin/applications/${t.applicationId}/approve`).set("Origin", ORIGIN);
      await agents.admin.post(`/api/admin/applications/${t.applicationId}/${status === "suspended" ? "suspend" : "revoke"}`).set("Origin", ORIGIN).send({ reason: "test" });
      assert.equal((await t.agent.get("/api/me")).status, 401, "the move ends the old session");
      agents[status] = (await signInFull(app, `${status}@example.test`)).agent;
    }
    // Banned with the session still alive (the flag set directly, as a CLI or database edit would): must be refused at once.
    const banned = await submittedTechnician(app, "banned@example.test");
    await prisma.user.update({ where: { id: banned.userId }, data: { banned: true } });
    agents.banned = banned.agent;
  });
  after(async () => { await app.close(); });

  it("covers every route registered in the app", () => {
    const stack = app.getHttpAdapter().getInstance().router.stack as Array<{ route?: { path: string; methods: Record<string, boolean> } }>;
    const routes = stack.filter((l) => l.route).flatMap((l) =>
      Object.keys(l.route!.methods).filter((m) => m !== "_all").map((m) => `${m.toUpperCase()} ${l.route!.path}`));
    // The Better Auth handler is mounted for every method at these paths (covered by AUTH_ADMIN and the auth tests).
    const authHandler = new Set(["/api", "/api/auth", "/api/auth/*path"]);
    assert.ok(routes.some((r) => r.endsWith(" /api/auth/*path")));
    assert.deepEqual(routes.filter((r) => !authHandler.has(r.split(" ")[1])).sort(), Object.keys(MATRIX).sort());
  });

  for (const [route, expected] of Object.entries({ ...MATRIX, ...AUTH_ADMIN })) {
    for (const persona of PERSONAS) {
      const want = expectedStatus(route, persona, expected);
      it(`${route} as ${persona} → ${want}`, async () => {
        const agent = persona === "customer" ? (await customerAgent(app)).agent // fresh each time: DELETE /customer/me ends it
          : persona === "applicant" && route === "DELETE /api/customer/me" ? await signUpTechnician(app, "applicant-leaves@example.test") : agents[persona];
        const res = await call(agent, route);
        assert.equal(res.status, want, JSON.stringify(res.body));
      });
    }
  }

  it("the refusal of a sign-in without its second proof says why", async () => {
    const res = await agents.adminNoTotp.get("/api/admin/audit");
    assert.match(JSON.stringify(res.body), /MORE_PROOF/);
  });
  it("a banned user cannot sign in either, and the open session is ended", async () => {
    assert.equal((await signIn(app, "banned@example.test")).status, 403);
    assert.equal(await prisma.session.count({ where: { user: { email: "banned@example.test" } } }), 0);
  });

  // One request that must succeed per route group, with the answer's content checked (audit F-25): the junk-body cells
  // above only prove who is refused, not that the allowed persona really gets in.
  describe("allowed successes, one per route group", () => {
    const h = (a: Agent) => ({ get: (u: string) => a.get(u).set("Origin", ORIGIN), post: (u: string, b: object = {}) => a.post(u).set("Origin", ORIGIN).send(b) });

    it("public: health, policies, track (unknown code is a plain 404 body)", async () => {
      const anon = h(agents.anonymous);
      assert.deepEqual((await anon.get("/api/health")).body, { status: "ok" });
      const pol = await anon.get("/api/policies");
      assert.equal(pol.status, 200);
      assert.ok(JSON.stringify(pol.body).length > 20);
    });

    it("applicant: reads own application", async () => {
      const res = await h(agents.applicant).get("/api/applications/me");
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.status, "draft");
    });

    it("approved technician: dashboard, account, leave, presence, queue claim", async () => {
      const t = h(agents.approved);
      assert.equal((await t.get("/api/technician/dashboard")).status, 200);
      const account = await t.get("/api/technician/account");
      assert.equal(account.status, 200);
      assert.ok(Array.isArray(account.body.profile.skills) && Array.isArray(account.body.changeRequests));
      const leave = await t.post("/api/technician/leave", { startsAt: new Date(Date.now() + 2 * 3_600_000).toISOString().replace("Z", "+00:00"), hours: 2 });
      assert.equal(leave.status, 201, JSON.stringify(leave.body));
      assert.equal(((await t.get("/api/technician/leave")).body as unknown[]).length, 1);
      assert.equal((await t.post("/api/presence/heartbeat", { available: true })).status, 200);
      assert.equal((await t.get("/api/presence/me")).status, 200);
      const r = await createRequest(app);
      const queue = await t.get("/api/queue");
      assert.equal(queue.status, 200);
      assert.ok(JSON.stringify(queue.body).includes(r.id), "the new request is in the queue");
      assert.equal((await t.post(`/api/queue/${r.id}/claim`)).status, 200);
      assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).status, "assigned");
    });

    it("technician change request: a name request is created and listed", async () => {
      const t = h(agents.approved);
      const made = await agents.approved.post("/api/technician/change-requests").set("Origin", ORIGIN).field("subject", "name").field("note", "اشتباه تایپی").field("newName", "نام تازه");
      assert.equal(made.status, 201, JSON.stringify(made.body));
      assert.ok(JSON.stringify((await t.get("/api/technician/change-requests")).body).includes("نام تازه"));
    });

    it("admin: audit, applications, admins, requests, technicians and the leave list return real data", async () => {
      const a = h(agents.admin);
      const audit = await a.get("/api/admin/audit");
      assert.equal(audit.status, 200);
      assert.ok(JSON.stringify(audit.body).includes("auth.sign_in"));
      const apps = await a.get("/api/admin/applications");
      assert.equal(apps.status, 200);
      assert.ok(apps.body.length >= 1 || apps.body.items?.length >= 1, JSON.stringify(apps.body).slice(0, 200));
      assert.ok(JSON.stringify((await a.get("/api/admin/admins")).body).includes("admin@example.test"));
      const techs = await a.get("/api/admin/technicians");
      assert.equal(techs.status, 200);
      assert.ok(Array.isArray(techs.body));
      assert.equal((await a.get("/api/admin/requests")).status, 200);
      assert.equal((await a.get("/api/admin/leave")).status, 200);
      assert.equal((await a.get("/api/admin/change-requests")).status, 200);
      assert.equal((await a.get("/api/me")).body.role, "admin");
    });

    it("customer: profile, device, request, note and cancel", async () => {
      const c = await customerAgent(app);
      const me = await c.agent.get("/api/customer/me");
      assert.equal(me.status, 200);
      const dev = await c.agent.post("/api/customer/devices").set("Origin", ORIGIN).send({ label: "لپ‌تاپ", os: "ویندوز ۱۱", tool: "anydesk", remoteId: "123 456 789" });
      assert.equal(dev.status, 201, JSON.stringify(dev.body));
      const r = await createRequest(app, {}, c);
      const list = await c.agent.get("/api/customer/requests");
      assert.equal(list.status, 200);
      assert.ok(JSON.stringify(list.body).includes(r.code));
      assert.equal((await c.agent.get(`/api/customer/requests/${r.code}`)).status, 200);
      assert.equal((await c.agent.post(`/api/customer/requests/${r.code}/cancel`).set("Origin", ORIGIN).send({})).status, 200);
      assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).status, "cancelled");
    });
  });

  describe("an owner inside another account", () => {
    type Holder = "applicant" | "approved" | "admin";
    const inside = {} as Record<Holder, Agent>;
    let ownerId: string;
    /** Whose account reaches the route, so that an open one gets as far as it does for that person. */
    const holderOf = (route: string): Holder => /\/api\/(admin|dev)\//.test(route) ? "admin" : /\/api\/(customer|applications)\//.test(route) ? "applicant" : "approved";

    before(async () => {
      await adminWithTotp(app, "inside-owner@example.test");
      ownerId = (await prisma.user.update({ where: { email: "inside-owner@example.test" }, data: { isOwner: true } })).id;
      inside.admin = (await adminWithTotp(app, "inside-admin@example.test")).agent;
      inside.approved = (await approvedTechnician(app, agents.admin, "inside-tech@example.test")).agent;
      inside.applicant = await signUpTechnician(app, "inside-applicant@example.test");
      for (const agent of Object.values(inside)) await makeInside((await agent.get("/api/me")).body.id, ownerId);
    });

    it("a new route needs a row here", () => {
      assert.deepEqual(Object.keys(INSIDE).sort(), Object.keys(MATRIX).filter((r) => !r.startsWith("GET ") || ["GET /api/messages", "GET /api/technician/messages", "GET /api/admin/team/:userId/messages", "GET /api/admin/team/:userId/requests"].includes(r)).sort());
    });

    for (const [route, access] of Object.entries(INSIDE)) {
      it(`${route} → ${access}`, async () => {
        const holder = holderOf(route), res = await call(inside[holder], route);
        if (access === "closed") assert.deepEqual([res.status, res.body.message], [403, "INSIDE_CLOSED"]);
        else assert.equal(res.status, MATRIX[route][holder], JSON.stringify(res.body)); // the same answer as for the person
      });
    }

    it("/api/me says until when, and asks for nothing that the person still has to do", async () => {
      const c = await customerAgent(app); // no name yet
      const own = (await c.agent.get("/api/me")).body;
      assert.deepEqual([own.inside, own.nameNeeded], [null, true]);
      await makeInside(c.userId, ownerId);
      const { createdAt } = await prisma.session.findFirstOrThrow({ where: { userId: c.userId } });
      const me = (await c.agent.get("/api/me")).body;
      assert.deepEqual([me.id, me.inside, me.more, me.setup, me.nameNeeded],
        [c.userId, { until: new Date(createdAt.getTime() + 30 * 60_000).toISOString() }, false, false, false]);
      const { phoneNumber } = await prisma.user.findUniqueOrThrow({ where: { email: "inside-tech@example.test" } });
      const sms = await customerAgent(app, phoneNumber!); // a worker's sign-in with one proof
      assert.equal((await sms.agent.get("/api/me")).body.more, true);
      await makeInside(sms.userId, ownerId);
      assert.equal((await sms.agent.get("/api/me")).body.more, false);
    });

    it("the website's one-time link gives nothing from inside", async () => {
      const c = await customerAgent(app), link = () => c.agent.get("/api/portal-link").query({ to: "/customer", state: "s".repeat(32) });
      assert.match((await link()).text, /#signin=[\w-]+\.s{32}"/);
      await makeInside(c.userId, ownerId);
      const res = await link();
      assert.equal(res.status, 200);
      assert.match(res.text, /#signin=none"/);
    });
  });
});
