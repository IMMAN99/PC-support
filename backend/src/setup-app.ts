import { type ArgumentsHost, type ArgumentMetadata, BadRequestException, HttpException, type INestApplication } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import type { NextFunction, Request, Response } from "express";
import { acting } from "./auth/acting.js";
import { config } from "./config.js";
import { assertPolicyCoverage } from "./policy/can.decorator.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** An unexpected error's message can hold query arguments (names, mobiles), so only its type, code and stack frames are
 *  logged; the answer is Nest's usual 500 (audit S-13). HTTP errors keep Nest's handling. */
export class QuietErrors extends BaseExceptionFilter {
  catch(e: unknown, host: ArgumentsHost) {
    if (e instanceof HttpException) return super.catch(e, host);
    const err = (e ?? {}) as { name?: string; code?: unknown; stack?: string };
    const frames = String(err.stack ?? "").split("\n").filter((l) => l.trimStart().startsWith("at ")).join("\n");
    console.error(`unhandled ${err.name ?? typeof e}${typeof err.code === "string" ? ` ${err.code}` : ""}\n${frames}`);
    const res = host.switchToHttp().getResponse<Response>();
    if (!res.headersSent) res.status(500).json({ statusCode: 500, message: "Internal server error" });
  }
}

const hasNul = (v: unknown, depth = 0): boolean =>
  typeof v === "string" ? v.includes("\u0000") : depth < 8 && v !== null && typeof v === "object" && Object.values(v).some((x) => hasNul(x, depth + 1));

/** Shared by main.ts and the tests. */
export function setupApp(app: INestApplication) {
  assertPolicyCoverage(app); // a staff route without @Can stops startup (policy design §6)
  app.setGlobalPrefix("api"); // Nest routes under /api, like Better Auth (/api/auth)
  app.useGlobalFilters(new QuietErrors(app.getHttpAdapter()));
  // A missing, `null` or array body reaches the handlers as an empty object, so `body.x` reads fail validation (400) instead of crashing (audit F-15).
  app.useGlobalPipes({ transform: (v: unknown, m: ArgumentMetadata) => {
    if (m.type !== "custom" && hasNul(v)) throw new BadRequestException("NUL_CHARACTER"); // PostgreSQL text cannot hold it: it would be a 500
    // `?q=a&q=b` arrives as an array: every named query value here is one string
    if (m.type === "query" && m.data && v !== undefined && typeof v !== "string") throw new BadRequestException("INVALID_QUERY");
    return m.type === "body" && m.data === undefined && (v === null || typeof v !== "object" || Array.isArray(v)) ? {} : v;
  } });
  app.getHttpAdapter().getInstance().disable("x-powered-by");
  app.use((_req: Request, _res: Response, next: NextFunction) => acting.run({}, next)); // first, so that everything below runs inside it
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Answers hold personal data: never cached by the browser or a proxy (routes that are safe to cache set their own header).
    // Set first, so the 403 below carries it too.
    res.setHeader("Cache-Control", "no-store");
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
    next();
  });
}
