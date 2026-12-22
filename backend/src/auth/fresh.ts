import { ForbiddenException } from "@nestjs/common";

/** Changes that take over an account or send money elsewhere need a sign-in from the last 10 minutes (audit F-02). */
const FRESH_MS = 10 * 60_000;
export const isFresh = (session: { createdAt: Date | string }) => Date.now() - new Date(session.createdAt).getTime() <= FRESH_MS;

export function assertFreshSignIn(s: { session: { createdAt: Date | string } }): void {
  if (!isFresh(s.session)) throw new ForbiddenException("FRESH_SIGN_IN_REQUIRED");
}
