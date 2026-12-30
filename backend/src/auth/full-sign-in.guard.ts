import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { accountOf, isFull } from "./proofs.js";

const ANY_SIGN_IN = "sign-in:any", INSIDE = "inside:open";
/** Open to a sign-in by SMS code alone, also a worker's: the few things the public website does for a person's own request. */
export const AnySignIn = () => SetMetadata(ANY_SIGN_IN, true);

/** For an owner inside another account (inside.ts): a route that changes something is closed unless it says so; one that only reads is open unless it says OpenInside(false). */
export const OpenInside = (open = true) => SetMetadata(INSIDE, open);

/** Closed by default: a signed-in route needs everything proofs.ts asks of this person. Runs after the library's guard, which reads the session and lets public routes through. */
@Injectable()
export class FullSignInGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const marked = (key: string) => this.reflector.getAllAndOverride<boolean>(key, [context.getHandler(), context.getClass()]);
    const { session, method } = context.switchToHttp().getRequest();
    if (session?.session.impersonatedBy) { // reading the session has checked the owner (auth.ts)
      if (!(this.reflector.getAllAndOverride<boolean>(INSIDE, [context.getHandler(), context.getClass()]) ?? ["GET", "HEAD"].includes(method))) throw new ForbiddenException("INSIDE_CLOSED");
      return true;
    }
    if (marked("PUBLIC") || marked(ANY_SIGN_IN)) return true;
    if (session === undefined) throw new Error("FullSignInGuard must run after the session is read"); // app.module.ts keeps the order
    if (!session) return true; // an optional sign-in; the library refused the others
    const a = await accountOf(session.user.id);
    if (!a || !isFull(a, session.session.proofs)) throw new ForbiddenException("MORE_PROOF");
    return true;
  }
}
