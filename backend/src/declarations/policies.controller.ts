import { Controller, Get, NotFoundException, Param } from "@nestjs/common";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { POLICIES, POLICY_KEYS, readPolicy, type PolicyKey } from "./policies.js";

@Controller("policies")
@AllowAnonymous()
export class PoliciesController {
  @Get()
  list() { return POLICY_KEYS.map((k) => ({ key: k, title: POLICIES[k].title, version: POLICIES[k].version })); }

  @Get(":key")
  async get(@Param("key") key: string) {
    if (!POLICY_KEYS.includes(key as PolicyKey)) throw new NotFoundException();
    const k = key as PolicyKey;
    return { key: k, title: POLICIES[k].title, version: POLICIES[k].version, text: await readPolicy(k) };
  }
}
