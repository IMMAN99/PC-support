import { pathToFileURL } from "node:url";
import { giveRecoveryCode } from "../auth/recovery-code.js";
import { normalizeUsername } from "../auth/username.js";
import { prisma } from "../prisma.js";

/** Prints a one-time code for the «کد حضوری» step of the portal's /recover page (npm run recover-account -- <email|username|mobile>). The only way back for an owner. */
export async function recoverByName(who: string): Promise<string> {
  const name = who.trim();
  const user = await prisma.user.findFirst({ where: { OR: [{ email: name.toLowerCase() }, { username: normalizeUsername(name) }, { phoneNumber: name }] }, select: { id: true } });
  if (!user) throw new Error("No account with this email, username or mobile number");
  return giveRecoveryCode(user.id, "cli", "server command");
}

async function main() {
  const who = process.argv[2];
  if (!who) throw new Error("Usage: npm run recover-account -- <email|username|mobile>");
  console.log(`Code: ${await recoverByName(who)} (15 minutes, once). Open /recover in the portal, write the name and choose the in-person code.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(() => prisma.$disconnect()).catch(async (err) => {
    console.error(`Failed: ${err instanceof Error ? err.message : err}`);
    await prisma.$disconnect();
    process.exit(1);
  });
}
