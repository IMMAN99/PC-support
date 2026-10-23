import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";

/** Customer panel gate: the session's role must be customer (staff and anonymous callers never reach customer data). */
@Injectable()
export class CustomerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (context.switchToHttp().getRequest().session?.user?.role !== "customer") throw new ForbiddenException("CUSTOMERS_ONLY");
    return true;
  }
}
