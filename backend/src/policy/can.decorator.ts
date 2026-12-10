import { applyDecorators, type CanActivate, type ExecutionContext, ForbiddenException, type INestApplication, Injectable, SetMetadata,
  UseGuards } from "@nestjs/common";
import { GUARDS_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import { MetadataScanner, ModulesContainer, Reflector } from "@nestjs/core";
import { TotpRequiredGuard } from "../auth/admin-only.decorator.js";
import { decide } from "./engine.js";
import { loadEnv, loadPerson } from "./load.js";
import { RULES, type Action } from "./rules.js";

const ACTION_KEY = "policy:action";

/** Asks the policy engine before the handler runs. TOTP is checked first, so a missing TOTP is never shown as a policy refusal. */
@Injectable()
export class CanGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    new TotpRequiredGuard().canActivate(context);
    const action = this.reflector.get<Action>(ACTION_KEY, context.getHandler());
    const userId: string = context.switchToHttp().getRequest().session.user.id;
    const d = decide(RULES, { person: await loadPerson(userId), action, env: await loadEnv() });
    if (!d.allowed) throw new ForbiddenException(`POLICY_DENIED:${d.rule ?? d.reason}`);
    return true;
  }
}

/** Gates one staff route by a policy action (rules.ts). */
export const Can = (action: Action) => applyDecorators(SetMetadata(ACTION_KEY, action), UseGuards(CanGuard));

/** Every staff route needs @Can (design §6): a route under /admin, or one guarded by AdminOnly, without it stops startup. */
export function assertPolicyCoverage(app: INestApplication): void {
  const scanner = new MetadataScanner();
  const missing: string[] = [];
  for (const mod of app.get(ModulesContainer).values()) {
    for (const { metatype } of mod.controllers.values()) {
      if (!metatype) continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, metatype) ?? "");
      const classStaff = base.startsWith("admin") || (Reflect.getMetadata(GUARDS_METADATA, metatype) ?? []).includes(TotpRequiredGuard);
      for (const name of scanner.getAllMethodNames(metatype.prototype)) {
        const handler = metatype.prototype[name];
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue; // not a route
        const staff = classStaff || (Reflect.getMetadata(GUARDS_METADATA, handler) ?? []).includes(TotpRequiredGuard);
        if (staff && !Reflect.getMetadata(ACTION_KEY, handler)) missing.push(`${metatype.name}.${name}`);
      }
    }
  }
  if (missing.length) throw new Error(`Staff routes without @Can: ${missing.join(", ")}`);
}
