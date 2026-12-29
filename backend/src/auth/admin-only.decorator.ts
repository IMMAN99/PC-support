import { Roles } from "@thallesp/nestjs-better-auth";

/** Admin role, checked on the server by the global guard; the second step comes from FullSignInGuard, for every worker route. */
export const AdminOnly = () => Roles(["admin"]);
