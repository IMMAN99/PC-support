import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { verifyHumanCheck } from "./human-check.js";

/** Public routes that cost us (sign-up, new request, tracking): needs a solved, unused puzzle in `x-human-check`. */
@Injectable()
export class RequireHumanCheckGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    const h = req.headers["x-human-check"];
    verifyHumanCheck(typeof h === "string" ? h : undefined, String(req.headers["x-forwarded-for"] ?? ""));
    return true;
  }
}
