import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { auth } from "../auth/auth.js";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";

/** Creates an admin account. TOTP must be switched on at first sign-in before any admin route works. */
export async function createAdmin(email: string, name: string, password: string, createdBy: string | null = null): Promise<string> {
  if (password.length < 12) throw new Error("Password must be at least 12 characters");
  const { user } = await auth.api.createUser({ body: { email, name, password, role: "admin" } });
  await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
  await writeAudit({ action: "admin.created", actorId: createdBy, target: user.id, details: { via: createdBy ? "admin" : "cli", email: user.email } });
  return user.id;
}

async function main() {
  // One readline for all questions (separate ones lose piped input); password echo is muted.
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  let muted = false;
  const out = rl as unknown as { _writeToOutput: (s: string) => void };
  const write = out._writeToOutput.bind(rl);
  out._writeToOutput = (s) => { if (!muted) write(s); };
  const ask = (q: string, hidden = false) => new Promise<string>((resolve) => {
    muted = false;
    rl.question(q, (a) => { muted = false; if (hidden) process.stdout.write("\n"); resolve(a.trim()); });
    muted = hidden;
  });
  try {
    const email = await ask("Admin email: ");
    const name = await ask("Admin name: ");
    const password = await ask("Password (min 12 characters, not shown): ", true);
    const again = await ask("Repeat password: ", true);
    if (password !== again) throw new Error("Passwords do not match");
    const id = await createAdmin(email, name, password);
    console.log(`Admin created (${id}). Sign in, then switch on TOTP before using admin pages.`);
  } finally {
    rl.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(() => prisma.$disconnect()).catch(async (err) => {
    console.error(`Failed: ${err instanceof Error ? err.message : err}`);
    await prisma.$disconnect();
    process.exit(1);
  });
}
