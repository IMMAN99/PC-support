import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, prisma } from "./helpers.js";
import { addLot } from "../src/credits/ledger.js";

/** A staff account holding exactly these roles. */
export async function staff(app: INestApplication, email: string, roles: string[]) {
  const s = await adminWithTotp(app, email);
  const id = (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
  await prisma.staffRoleGrant.deleteMany({ where: { userId: id } });
  for (const role of roles) await prisma.staffRoleGrant.create({ data: { userId: id, role, grantedBy: "test", reason: "test" } });
  return { agent: s.agent, id };
}
export const giveLot = (userId: string, source: "purchase" | "refund" | "goodwill", credits: number, tomanPerCredit: number) =>
  prisma.$transaction((tx) => addLot(tx, { userId, source, credits, tomanPerCredit, reason: source === "purchase" ? "purchase" : "adjustment" }));
export const VALID_SHEBA = "IR820540102680020817909002"; // passes mod-97
