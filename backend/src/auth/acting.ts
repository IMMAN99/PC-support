import { AsyncLocalStorage } from "node:async_hooks";

/** Who is really acting in this request, when an owner is inside another account (inside.ts). setup-app.ts opens one store per request; reading the session fills it. */
export type Acting = { inside?: { ownerId: string; holderId: string }; /** An audit row was written. */ recorded?: boolean };
export const acting = new AsyncLocalStorage<Acting>();
export const insideNow = () => acting.getStore()?.inside;
