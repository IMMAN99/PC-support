import "./env.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ArgumentsHost } from "@nestjs/common";
import { QuietErrors } from "../src/setup-app.js";

describe("unexpected errors (audit S-13)", () => {
  it("the log keeps the error's type, code and stack frames, never its message; the answer is a plain 500", () => {
    const e = Object.assign(new Error("Invalid `prisma.user.create()` invocation:\n{ name: \"Sara Ahmadi\", phoneNumber: \"09121234567\" }"),
      { name: "PrismaClientKnownRequestError", code: "P2002" });
    let status = 0, body: unknown = null;
    const res = { headersSent: false, status(n: number) { status = n; return this; }, json(b: unknown) { body = b; } };
    const host = { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost;
    const logged: string[] = [];
    const was = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
    try { new QuietErrors().catch(e, host); } finally { console.error = was; }
    const log = logged.join("\n");
    assert.match(log, /PrismaClientKnownRequestError P2002/);
    assert.match(log, /\n\s+at /);
    assert.doesNotMatch(log, /Sara|0912|invocation/);
    assert.equal(status, 500);
    assert.deepEqual(body, { statusCode: 500, message: "Internal server error" });
  });
});
