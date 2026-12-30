// A reset (or verification) request for a known email must answer as fast as one for an unknown email:
// waiting for the mail server would tell an attacker which emails have an account.
import "./slow-smtp-env.js";
import "./env.js";
import assert from "node:assert/strict";
import net from "node:net";
import { after, before, describe, it } from "node:test";
import type { INestApplication } from "@nestjs/common";
import { createAdmin, makeApp, ORIGIN, PASSWORD, request, resetAll, withHumanCheck } from "./helpers.js";

describe("password reset timing with a slow mail server", () => {
  let app: INestApplication; let smtp: net.Server;
  before(async () => {
    smtp = net.createServer((sock) => {
      let inData = false, buf = "";
      const later = (s: string) => setTimeout(() => sock.writable && sock.write(s + "\r\n"), 300);
      sock.write("220 slow ESMTP\r\n");
      sock.on("error", () => {});
      sock.on("data", (d) => {
        buf += d.toString(); let i;
        while ((i = buf.indexOf("\r\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (inData) { if (line === ".") { inData = false; later("250 queued"); } continue; }
          const c = line.slice(0, 4).toUpperCase();
          if (c === "DATA") { inData = true; sock.write("354 go\r\n"); } else if (c === "QUIT") sock.end("221 bye\r\n"); else later(c === "EHLO" ? "250 slow" : "250 ok");
        }
      });
    });
    await new Promise<void>((r) => smtp.listen(2599, "127.0.0.1", r));
    app = await makeApp(); await resetAll();
    await createAdmin("known@example.test", "Known Person", PASSWORD);
  });
  after(async () => { await app.close(); smtp.close(); });

  it("a known email answers without waiting for the mail to be sent", async () => {
    const ask = async (name: string) => {
      const a = request.agent(app.getHttpServer());
      await a.post("/api/auth/reset/start").set("Origin", ORIGIN).send({ name });
      const t = performance.now();
      const r = await withHumanCheck(a.post("/api/auth/reset/send")).set("Origin", ORIGIN).send({ way: "email" });
      assert.equal(r.status, 200);
      return performance.now() - t;
    };
    await ask("ghost@example.test"); // warm up
    const unknown = await ask("ghost2@example.test"), known = await ask("known@example.test");
    assert.ok(known < unknown + 250, `known ${Math.round(known)} ms vs unknown ${Math.round(unknown)} ms`);
  });
});
