import { applyDecorators, type CanActivate, type ExecutionContext, type INestApplication, Injectable, SetMetadata,
  UseGuards } from "@nestjs/common";
import { GUARDS_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import { MetadataScanner, ModulesContainer, Reflector } from "@nestjs/core";
import { TotpRequiredGuard } from "../auth/admin-only.decorator.js";
import { decide } from "./engine.js";
import { loadEnv, loadPerson } from "./load.js";
import { prisma } from "../prisma.js";
import { RULES, type Action } from "./rules.js";
import { readSkip, settle, type Skip } from "./skip.js";

const ACTION_KEY = "policy:action";

/** Asks the policy engine before the handler runs. TOTP is checked first, so a missing TOTP is never shown as a policy refusal. */
@Injectable()
export class CanGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    new TotpRequiredGuard().canActivate(context);
    const action = this.reflector.get<Action>(ACTION_KEY, context.getHandler());
    const req = context.switchToHttp().getRequest();
    await assertCan(req.session.user.id, action);
    req.ownerSkip = await readSkip(req); // for the handler's own checks, which know the record
    return true;
  }
}

/** The same question as a yes or no, for a route that shows less instead of refusing. */
export const may = async (userId: string, action: Action): Promise<boolean> => decide(RULES, { person: await loadPerson(userId), action, env: await loadEnv() }).allowed;

/** Throws 403 POLICY_DENIED:<rule> unless the policy engine allows this person the action; an owner gets OWNER_SKIP:<rules> and may send it again with a skip (skip.ts). */
export async function assertCan(userId: string, action: Action, record?: Record<string, unknown>, skip: Skip | null = null, target: string | null = null): Promise<void> {
  await settle(prisma, { person: await loadPerson(userId), env: await loadEnv(), action, records: [record], skip, target });
}

/** Gates one staff route by a policy action (rules.ts). */
export const Can = (action: Action) => applyDecorators(SetMetadata(ACTION_KEY, action), UseGuards(CanGuard));

/** Staff-only by guard or by role: AdminOnly's TOTP guard, or Better Auth's @Roles(["admin"]). */
const isStaffMarked = (target: object): boolean =>
  (Reflect.getMetadata(GUARDS_METADATA, target) ?? []).includes(TotpRequiredGuard) ||
  ((Reflect.getMetadata("ROLES", target) as string[] | undefined) ?? []).includes("admin");

/** Every staff route needs @Can (design §6): a route under /admin, or one guarded by AdminOnly, without it stops startup. */
export function assertPolicyCoverage(app: INestApplication): void {
  const scanner = new MetadataScanner();
  const missing: string[] = [];
  for (const mod of app.get(ModulesContainer).values()) {
    for (const { metatype } of mod.controllers.values()) {
      if (!metatype) continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, metatype) ?? "");
      const classStaff = isStaffMarked(metatype);
      for (const name of scanner.getAllMethodNames(metatype.prototype)) {
        const handler = metatype.prototype[name];
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue; // not a route
        const path = `${base}/${String(Reflect.getMetadata(PATH_METADATA, handler))}`.replace(/^\/+/, "");
        const staff = classStaff || path.startsWith("admin") || isStaffMarked(handler);
        if (staff && !Reflect.getMetadata(ACTION_KEY, handler)) missing.push(`${metatype.name}.${name}`);
      }
    }
  }
  if (missing.length) throw new Error(`Staff routes without @Can: ${missing.join(", ")}`);
}
