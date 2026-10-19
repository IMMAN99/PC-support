import "./prod-env.js";
import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, makeApp, resetAll as resetUsers } from "./helpers.js";

describe("dev outbox outside development", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetUsers(); });
  after(async () => { await app.close(); });

  it("does not exist, even for an admin with TOTP", async () => {
    const { agent } = await adminWithTotp(app, "prod-admin@example.test");
    assert.equal((await agent.get("/api/dev/outbox")).status, 404);
    assert.equal((await agent.get("/api/dev/outbox/mine")).status, 404);
  });
});
