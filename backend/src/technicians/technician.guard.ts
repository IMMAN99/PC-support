import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";

/** Role check only: any technician, whatever the application status (name change requests are open to applicants). */
@Injectable()
export class TechnicianGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (context.switchToHttp().getRequest().session?.user?.role !== "technician") throw new ForbiddenException("TECHNICIANS_ONLY");
    return true;
  }
}
