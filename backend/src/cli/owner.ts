import { pathToFileURL } from "node:url";
import { normalizeUsername } from "../auth/username.js";
import { prisma } from "../prisma.js";

/** Owner accounts are set only here, never from the portal: npm run owner -- add|remove <email|username>, or list. There can be any number. */
export async function setOwner(who: string, on: boolean): Promise<string> {
  const name = who.trim();
  const u = await prisma.user.findFirst({ where: { OR: [{ email: name.toLowerCase() }, { username: normalizeUsername(name) }] } });
  if (!u) throw new Error("No account with this email or username");
  if (on) {
    if (u.role !== "admin") throw new Error("Only a staff account can be an owner");
    if (u.banned) throw new Error("This account is blocked");
    if (!u.twoFactorEnabled) throw new Error("Switch on the authenticator app for this account first");
    if (!u.phoneNumber || !u.phoneNumberVerified) throw new Error("Confirm a mobile number for this account first");
  }
  if (u.isOwner === on) return u.id;
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: u.id }, data: { isOwner: on } });
    // an owner may do everything an admin may
    if (on && !await tx.staffRoleGrant.count({ where: { userId: u.id, role: "md" } }))
      await tx.staffRoleGrant.create({ data: { userId: u.id, role: "md", grantedBy: "cli", reason: "owner" } });
    await tx.auditLog.create({ data: { action: on ? "owner.added" : "owner.removed", target: u.id, details: { via: "cli" } } });
  });
  return u.id;
}

export const listOwners = () => prisma.user.findMany({ where: { isOwner: true }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, email: true } });

async function main() {
  const [what, who] = process.argv.slice(2);
  if (what === "list") {
    for (const o of await listOwners()) console.log(`${o.name} <${o.email}>`);
  } else if ((what === "add" || what === "remove") && who) {
    await setOwner(who, what === "add");
    console.log(what === "add" ? "Owner added." : "Owner removed; the account stays a «مدیر کل» and keeps its jobs.");
  } else throw new Error("Usage: npm run owner -- add|remove <email|username>, or: npm run owner -- list");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(() => prisma.$disconnect()).catch(async (err) => {
    console.error(`Failed: ${err instanceof Error ? err.message : err}`);
    await prisma.$disconnect();
    process.exit(1);
  });
}
