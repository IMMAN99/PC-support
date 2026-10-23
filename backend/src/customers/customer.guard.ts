import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { prisma } from "../prisma.js";

/** Customer panel gate: the session's role must be customer (staff and anonymous callers never reach customer data). */
@Injectable()
export class CustomerGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const user = context.switchToHttp().getRequest().session?.user;
    if (user?.role !== "customer") throw new ForbiddenException("CUSTOMERS_ONLY");
    const now = new Date();
    // Sessions renew silently, so panel use must count as activity or retention erases a customer mid-use; at most one write a day.
    await prisma.customerProfile.updateMany({ where: { userId: user.id, lastActiveAt: { lt: new Date(now.getTime() - 86_400_000) } }, data: { lastActiveAt: now } });
    return true;
  }
}
