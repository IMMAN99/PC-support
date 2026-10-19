import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { prisma } from "../prisma.js";

/** Server-side gate for technician work: role technician AND application approved, read fresh from the database. */
@Injectable()
export class ApprovedTechnicianGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const user = context.switchToHttp().getRequest().session?.user;
    if (user?.role !== "technician") throw new ForbiddenException("TECHNICIANS_ONLY");
    const app = await prisma.technicianApplication.findUnique({ where: { userId: user.id }, select: { status: true } });
    if (app?.status !== "approved") throw new ForbiddenException("NOT_APPROVED");
    return true;
  }
}
