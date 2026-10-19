import type { INestApplication } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

/** Shared by main.ts and the tests. */
export function setupApp(app: INestApplication) {
  app.setGlobalPrefix("api"); // Nest routes under /api, like Better Auth (/api/auth)
  // Better Auth's rate limiter reads the client IP from a header. We overwrite it with the real socket
  // address on every request, so a client cannot choose its own value (no reverse proxy in this setup).
  app.use((req: Request, _res: Response, next: NextFunction) => {
    req.headers["x-forwarded-for"] = req.socket.remoteAddress ?? "";
    next();
  });
}
