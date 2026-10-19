import { applyDecorators, CanActivate, ExecutionContext, ForbiddenException, Injectable, UseGuards } from "@nestjs/common";
import { Roles } from "@thallesp/nestjs-better-auth";

/** Runs after the global AuthGuard (session + role already checked): admins must have TOTP switched on. */
@Injectable()
export class TotpRequiredGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const user = context.switchToHttp().getRequest().session?.user;
    if (!user?.twoFactorEnabled) throw new ForbiddenException("TOTP_REQUIRED");
    return true;
  }
}

/** Admin role (checked on the server by the global guard) + TOTP enabled. */
export const AdminOnly = () => applyDecorators(Roles(["admin"]), UseGuards(TotpRequiredGuard));
