import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { auth } from "../src/auth/auth.js";
import { adminWithTotp, type Agent, createAdmin, makeApp, ORIGIN, PASSWORD, request, resetUsers, signIn } from "./helpers.js";

type Persona = "anonymous" | "technician" | "adminNoTotp" | "admin";
const PERSONAS: Persona[] = ["anonymous", "technician", "adminNoTotp", "admin"];

/** Every Nest route must be listed here; a new route without a row fails the coverage test. */
const MATRIX: Record<string, Record<Persona, number>> = {
  "GET /health":      { anonymous: 200, technician: 200, adminNoTotp: 200, admin: 200 },
  "GET /me":          { anonymous: 401, technician: 200, adminNoTotp: 200, admin: 200 },
  "GET /admin/audit": { anonymous: 401, technician: 403, adminNoTotp: 403, admin: 200 },
  "GET /dev/outbox":  { anonymous: 401, technician: 403, adminNoTotp: 403, admin: 200 },
};

/** Better Auth's own admin endpoints (outside Nest guards) follow the same rules. */
const AUTH_ADMIN: Record<string, Record<Persona, number>> = {
  "GET /api/auth/admin/list-users":        { anonymous: 401, technician: 403, adminNoTotp: 403, admin: 200 },
  "POST /api/auth/admin/impersonate-user": { anonymous: 403, technician: 403, adminNoTotp: 403, admin: 403 },
};

describe("permission matrix", () => {
  let app: INestApplication;
  const agents = {} as Record<Persona, Agent>;

  before(async () => {
    app = await makeApp();
    await resetUsers();
    agents.anonymous = request.agent(app.getHttpServer());
    await auth.api.createUser({ body: { email: "tech@example.test", name: "Tech", password: PASSWORD } }); // default role = technician
    agents.technician = (await signIn(app, "tech@example.test")).agent;
    await createAdmin("nototp@example.test", "No TOTP", PASSWORD);
    agents.adminNoTotp = (await signIn(app, "nototp@example.test")).agent;
    agents.admin = (await adminWithTotp(app, "admin@example.test")).agent;
  });
  after(async () => { await app.close(); });

  it("covers every route registered in the app", () => {
    const stack = app.getHttpAdapter().getInstance().router.stack as Array<{ route?: { path: string; methods: Record<string, boolean> } }>;
    const routes = stack.filter((l) => l.route).flatMap((l) =>
      Object.keys(l.route!.methods).filter((m) => m !== "_all").map((m) => `${m.toUpperCase()} ${l.route!.path}`));
    assert.deepEqual(routes.sort(), Object.keys(MATRIX).sort());
  });

  for (const [route, expected] of Object.entries({ ...MATRIX, ...AUTH_ADMIN })) {
    for (const persona of PERSONAS) {
      it(`${route} as ${persona} → ${expected[persona]}`, async () => {
        const [method, path] = route.split(" ");
        const agent = agents[persona];
        const req = method === "GET" ? agent.get(path) : agent.post(path).send({ userId: "x" });
        const res = await req.set("Origin", ORIGIN);
        assert.equal(res.status, expected[persona], JSON.stringify(res.body));
      });
    }
  }

  it("the TOTP refusal says why", async () => {
    const res = await agents.adminNoTotp.get("/admin/audit");
    assert.match(JSON.stringify(res.body), /TOTP_REQUIRED/);
  });
});
