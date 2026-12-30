import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { insideNow } from "../auth/acting.js";
import { prisma } from "../prisma.js";

/** Customer panel gate: any signed-in account, a worker's too (one account per person). Every route behind it reads only the caller's own rows. */
@Injectable()
export class CustomerGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const user = context.switchToHttp().getRequest().session?.user;
    if (!user) throw new ForbiddenException("CUSTOMERS_ONLY");
    const now = new Date();
    // Sessions renew silently, so panel use must count as activity or retention erases a customer mid-use; at most one write a day. An owner inside the account is not the customer.
    // a worker gets the row on the first visit here; a customer's comes with the first sign-in
    if (user.role !== "customer") await prisma.customerProfile.createMany({ data: { userId: user.id }, skipDuplicates: true });
    if (!insideNow()) await prisma.customerProfile.updateMany({ where: { userId: user.id, lastActiveAt: { lt: new Date(now.getTime() - 86_400_000) } }, data: { lastActiveAt: now } });
    return true;
  }
}
