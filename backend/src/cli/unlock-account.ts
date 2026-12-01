import { pathToFileURL } from "node:url";
import { unlockAccount } from "../auth/lockout.js";
import { normalizeUsername } from "../auth/username.js";
import { prisma } from "../prisma.js";

/** Ends a sign-in lock early (npm run unlock-account -- <email|username>): writes an audit row the lock check respects. */
export async function unlockByName(who: string): Promise<string> {
  const name = who.trim();
  const user = await prisma.user.findFirst({ where: { OR: [{ email: name.toLowerCase() }, { username: normalizeUsername(name) }] }, select: { id: true } });
  if (!user) throw new Error("No account with this email or username");
  await unlockAccount(user.id);
  return user.id;
}

async function main() {
  const who = process.argv[2];
  if (!who) throw new Error("Usage: npm run unlock-account -- <email|username>");
  const id = await unlockByName(who);
  console.log(`Account ${id} unlocked: earlier wrong tries no longer count.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(() => prisma.$disconnect()).catch(async (err) => {
    console.error(`Failed: ${err instanceof Error ? err.message : err}`);
    await prisma.$disconnect();
    process.exit(1);
  });
}
