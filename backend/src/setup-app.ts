import type { INestApplication } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { config } from "./config.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Shared by main.ts and the tests. */
export function setupApp(app: INestApplication) {
  app.setGlobalPrefix("api"); // Nest routes under /api, like Better Auth (/api/auth)
  app.getHttpAdapter().getInstance().disable("x-powered-by");
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    // CSRF defence in depth (besides SameSite=Lax cookies): a browser sends Origin on cross-site writes;
    // refuse writes from any origin we don't serve. Better Auth checks its own /api/auth routes itself.
    const origin = req.headers.origin;
    if (!SAFE_METHODS.has(req.method) && origin && !config.trustedOrigins.includes(origin)) {
      res.status(403).json({ message: "ORIGIN_NOT_ALLOWED", statusCode: 403 });
      return;
    }
    next();
  });
  // Better Auth's rate limiter reads the client IP from a header. We overwrite it on every request, so a client
  // cannot choose its own value: the socket address, or behind a trusted proxy (TRUST_PROXY) the address the proxy
  // passed on, as Express resolves it into req.ip. Nest's throttler and the audit log use req.ip too.
  if (config.trustProxy) app.getHttpAdapter().getInstance().set("trust proxy", config.trustProxy);
  app.use((req: Request, res: Response, next: NextFunction) => {
    req.headers["x-forwarded-for"] = (config.trustProxy ? req.ip : req.socket.remoteAddress) ?? "";
    // Answers hold personal data: never cached by the browser or a proxy (routes that are safe to cache set their own header).
    res.setHeader("Cache-Control", "no-store");
    next();
  });
}
