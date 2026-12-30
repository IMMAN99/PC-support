import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, prisma } from "./helpers.js";
import { setAccess } from "./old-roles.js";
import { addLot } from "../src/credits/ledger.js";

/** A staff account with exactly this access (old-roles.ts). */
export async function staff(app: INestApplication, email: string, roles: string[]) {
  const s = await adminWithTotp(app, email);
  const id = (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
  await setAccess(id, roles);
  return { agent: s.agent, id };
}
export const giveLot = (userId: string, source: "purchase" | "refund" | "goodwill", credits: number, tomanPerCredit: number) =>
  prisma.$transaction((tx) => addLot(tx, { userId, source, credits, tomanPerCredit, reason: source === "purchase" ? "purchase" : "adjustment" }));
export const VALID_SHEBA = "IR820540102680020817909002"; // passes mod-97
