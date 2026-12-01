import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, type Agent, createAdmin, makeApp, ORIGIN, PASSWORD, request, resetAll, signIn, signUpTechnician,
  submittedTechnician } from "./helpers.js";

type Persona = "anonymous" | "applicant" | "approved" | "adminNoTotp" | "admin";
const PERSONAS: Persona[] = ["anonymous", "applicant", "approved", "adminNoTotp", "admin"];
const row = (anonymous: number, applicant: number, approved: number, adminNoTotp: number, admin: number) =>
  ({ anonymous, applicant, approved, adminNoTotp, admin });
const ADMIN_ONLY = (adminCode: number) => row(401, 403, 403, 403, adminCode);

/**
 * Every Nest route must be listed here; a new route without a row fails the coverage test.
 * 401 = not signed in, 403 = signed in but not allowed. Other codes (200/204/400/404/409) mean the request
 * passed authorisation and was then handled (validation, unknown id, or a status rule).
 * "applicant" = technician account still at contact_unverified; "approved" = approved technician.
 */
const MATRIX: Record<string, Record<Persona, number>> = {
  "GET /api/health":                                     row(200, 200, 200, 200, 200),
  "GET /api/me":                                         row(401, 200, 200, 200, 200),
  "GET /api/policies":                                   row(200, 200, 200, 200, 200),
  "GET /api/policies/:key":                              row(200, 200, 200, 200, 200),
  "POST /api/technicians/sign-up":                       row(400, 400, 400, 400, 400),
  "GET /api/applications/me":                            row(401, 200, 200, 403, 403),
  "PUT /api/applications/me/profile":                    row(401, 403, 403, 403, 403),
  "POST /api/applications/me/documents":                 row(401, 400, 400, 403, 403),
  "DELETE /api/applications/me/documents/:id":           row(401, 404, 404, 403, 403),
  "POST /api/applications/me/declarations":              row(401, 400, 403, 403, 403),
  "POST /api/applications/me/submit":                    row(401, 409, 409, 403, 403),
  "POST /api/applications/me/withdraw":                  row(401, 409, 409, 403, 403),
  "POST /api/applications/me/reapply":                   row(401, 409, 409, 403, 403),
  "GET /api/technician/dashboard":                       row(401, 403, 200, 403, 403),
  "GET /api/technician/account":                         row(401, 403, 200, 403, 403),
  "PUT /api/technician/profile":                         row(401, 403, 400, 403, 403),
  "GET /api/technician/change-requests":                 row(401, 200, 200, 403, 403), // name requests are open to applicants
  "POST /api/technician/change-requests":                row(401, 400, 400, 403, 403),
  "POST /api/technician/change-requests/:id/withdraw":   row(401, 404, 404, 403, 403),
  "GET /api/admin/audit":                                ADMIN_ONLY(200),
  "GET /api/admin/search-stats":                         ADMIN_ONLY(200),
  "GET /api/dev/outbox":                                 ADMIN_ONLY(200),
  "GET /api/dev/outbox/mine":                            row(401, 200, 200, 200, 200),
  "GET /api/admin/applications":                         ADMIN_ONLY(200),
  "GET /api/admin/applications/:id":                     ADMIN_ONLY(404),
  "POST /api/admin/applications/search":                 ADMIN_ONLY(200),
  "POST /api/admin/people/search":                       ADMIN_ONLY(200),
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
  "POST /api/requests":                                  row(401, 403, 403, 403, 403),
  "POST /api/requests/track":                            row(404, 404, 404, 404, 404),
  "GET /api/queue":                                      row(401, 403, 200, 403, 200),
  "POST /api/queue/:id/claim":                           row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/release":                      row(401, 403, 404, 403, 404),
  "GET /api/requests/:id":                               row(401, 403, 404, 403, 404),
  "POST /api/requests/:id/move":                         row(401, 403, 404, 403, 404),
  "GET /api/presence":                                   row(200, 200, 200, 200, 200),
  "GET /api/presence/me":                                row(401, 403, 200, 403, 200),
  "POST /api/presence/heartbeat":                        row(401, 403, 400, 403, 400),
  // Customer panel: customers only (signed-in customers are exercised in customers.test.ts).
  "GET /api/customer/me":                                  row(401, 403, 403, 403, 403),
  "PATCH /api/customer/me":                                row(401, 403, 403, 403, 403),
  "DELETE /api/customer/me":                               row(401, 403, 403, 403, 403),
  "POST /api/customer/devices":                            row(401, 403, 403, 403, 403),
  "PATCH /api/customer/devices/:id":                       row(401, 403, 403, 403, 403),
  "DELETE /api/customer/devices/:id":                      row(401, 403, 403, 403, 403),
  "GET /api/customer/requests":                            row(401, 403, 403, 403, 403),
  "GET /api/customer/requests/:code":                      row(401, 403, 403, 403, 403),
  "POST /api/customer/requests/:code/notes":               row(401, 403, 403, 403, 403),
  "POST /api/customer/requests/:code/cancel":              row(401, 403, 403, 403, 403),
  "GET /api/admin/requests":                             ADMIN_ONLY(200),
  "POST /api/admin/requests/search":                     ADMIN_ONLY(200),
  "GET /api/admin/technicians":                          ADMIN_ONLY(200),
  "POST /api/admin/requests/:id/assign":                 ADMIN_ONLY(400),
  "POST /api/admin/requests/:id/unassign":               ADMIN_ONLY(404),
  "POST /api/admin/requests/:id/cancel":                 ADMIN_ONLY(404),
};

/** Better Auth's own endpoints (outside Nest guards) follow the same rules. */
const AUTH_ADMIN: Record<string, Record<Persona, number>> = {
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
  "POST /api/auth/email-otp/request-email-change": row(400, 400, 400, 400, 400),
  "POST /api/auth/email-otp/change-email":         row(400, 400, 400, 400, 400),
  "POST /api/auth/change-password":                row(400, 400, 400, 400, 400),
};

describe("permission matrix", () => {
  let app: INestApplication;
  const agents = {} as Record<Persona, Agent>;

  before(async () => {
    app = await makeApp();
    await resetAll();
    agents.anonymous = request.agent(app.getHttpServer());
    agents.admin = (await adminWithTotp(app, "admin@example.test")).agent;
    agents.applicant = await signUpTechnician(app, "applicant@example.test");
    const ok = await submittedTechnician(app, "approved@example.test");
    await agents.admin.post(`/api/admin/applications/${ok.applicationId}/open`).set("Origin", ORIGIN);
    await agents.admin.post(`/api/admin/applications/${ok.applicationId}/approve`).set("Origin", ORIGIN);
    agents.approved = ok.agent;
    await createAdmin("nototp@example.test", "No TOTP", PASSWORD);
    agents.adminNoTotp = (await signIn(app, "nototp@example.test")).agent;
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
      it(`${route} as ${persona} → ${expected[persona]}`, async () => {
        const [method, template] = route.split(" ");
        const path = template.replace(":key", "terms").replace(/:(id|userId)/g, () => randomUUID());
        const agent = agents[persona];
        const req = method === "GET" ? agent.get(path) : method === "PUT" ? agent.put(path).send({ userId: "x" })
          : method === "PATCH" ? agent.patch(path).send({ userId: "x" })
          : method === "DELETE" ? agent.delete(path) : agent.post(path).send({ userId: "x" });
        const res = await req.set("Origin", ORIGIN);
        assert.equal(res.status, expected[persona], JSON.stringify(res.body));
      });
    }
  }

  it("the TOTP refusal says why", async () => {
    const res = await agents.adminNoTotp.get("/api/admin/audit");
    assert.match(JSON.stringify(res.body), /TOTP_REQUIRED/);
  });
});
