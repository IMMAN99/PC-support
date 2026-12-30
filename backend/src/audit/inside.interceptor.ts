import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from "@nestjs/common";
import type { Request } from "express";
import { concatMap, type Observable } from "rxjs";
import { acting } from "../auth/acting.js";
import { writeAudit } from "./audit.js";

/** An owner inside another account changed something that leaves no record of its own: it gets one. src/prisma.ts adds who and whose account. */
@Injectable()
export class InsideInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const store = acting.getStore(), { method, route, params } = context.switchToHttp().getRequest<Request>();
    // the lists are read by POST, so that what was searched for stays out of the address
    if (!store?.inside || ["GET", "HEAD"].includes(method) || String(route.path).endsWith("/search")) return next.handle();
    return next.handle().pipe(concatMap(async (answer: unknown) => {
      if (!store.recorded) await writeAudit({ action: "owner.inside_action", target: String(params.id ?? params.code ?? "") || null, details: { method, route: route.path } });
      return answer;
    }));
  }
}
