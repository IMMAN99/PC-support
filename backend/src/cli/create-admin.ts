import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { auth } from "../auth/auth.js";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";

/** Creates a staff account without any access. A confirmed number or the app must be set up at first sign-in before any staff route works. */
export async function createStaff(email: string, name: string, password: string, createdBy: string | null = null): Promise<string> {
  if (password.length < 12) throw new Error("Password must be at least 12 characters");
  const { user } = await auth.api.createUser({ body: { email, name, password, role: "admin" } });
  await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
  await writeAudit({ action: "admin.created", actorId: createdBy, target: user.id, details: { via: createdBy ? "admin" : "cli", email: user.email } });
  return user.id;
}

/** Server command only: a staff account that holds the admin level (md). */
export async function createAdmin(email: string, name: string, password: string): Promise<string> {
  const id = await createStaff(email, name, password);
  await prisma.staffRoleGrant.create({ data: { userId: id, role: "md", grantedBy: "cli", reason: "new admin" } });
  return id;
}

async function main() {
  // One readline for all questions; its async iterator buffers lines, so piped input isn't lost. Password echo is muted.
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const lines = rl[Symbol.asyncIterator]();
  let muted = false;
  const out = rl as unknown as { _writeToOutput: (s: string) => void };
  const write = out._writeToOutput.bind(rl);
  out._writeToOutput = (s) => { if (!muted) write(s); };
  const ask = async (q: string, hidden = false) => {
    muted = false;
    rl.setPrompt(q);
    rl.prompt();
    muted = hidden;
    const next = await lines.next();
    muted = false;
    if (hidden) process.stdout.write("\n");
    if (next.done) throw new Error("Input ended before all answers were given; no admin was created");
    return String(next.value).trim();
  };
  try {
    const email = await ask("Admin email: ");
    const name = await ask("Admin name: ");
    const password = await ask("Password (min 12 characters, not shown): ", true);
    const again = await ask("Repeat password: ", true);
    if (password !== again) throw new Error("Passwords do not match");
    const id = await createAdmin(email, name, password);
    console.log(`Admin created (${id}). Sign in, then confirm a mobile number or set up the app; admin pages open after that.`);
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
