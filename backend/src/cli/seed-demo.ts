import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import type { RequestStatus } from "../generated/prisma/enums.js";
import { auth } from "../auth/auth.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { newCode } from "../requests/rules.js";

/** A-23: labelled sample data for local demos. Never runs automatically; refuses in production. */
export const SAMPLE_DOMAIN = "sample.poshtiban.test";
export const LABEL = "نمونهٔ آزمایشی";

const TECHS = [
  { key: "tech1", name: `${LABEL} — کارشناس ۱`, senior: false },
  { key: "tech2", name: `${LABEL} — کارشناس ۲`, senior: false },
  { key: "senior", name: `${LABEL} — کارشناس ارشد`, senior: true },
];

export async function removeSamples() {
  const users = await prisma.user.findMany({ where: { email: { endsWith: `@${SAMPLE_DOMAIN}` } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  const reqs = await prisma.serviceRequest.deleteMany({ where: { isSample: true } });
  await prisma.technicianApplication.deleteMany({ where: { userId: { in: ids } } });
  await prisma.technicianProfile.deleteMany({ where: { userId: { in: ids } } });
  await prisma.declarationAcceptance.deleteMany({ where: { userId: { in: ids } } });
  const del = await prisma.user.deleteMany({ where: { id: { in: ids } } });
  return { requests: reqs.count, technicians: del.count };
}

export async function seedDemo() {
  if (process.env.NODE_ENV === "production") throw new Error("seed:demo refuses to run when NODE_ENV=production");
  await removeSamples();
  const password = `Sample-${randomBytes(6).toString("base64url")}`;
  const techIds: Record<string, string> = {};
  for (const t of TECHS) {
    const { user } = await auth.api.createUser({ body: { email: `${t.key}@${SAMPLE_DOMAIN}`, name: t.name, password } });
    await prisma.user.update({ where: { id: user.id }, data: { role: "technician", emailVerified: true, isSenior: t.senior } });
    await prisma.technicianApplication.create({ data: { userId: user.id, status: "approved", decidedAt: new Date(), decisionReason: LABEL } });
    await prisma.technicianProfile.create({ data: { userId: user.id, skills: ["windows_boot", "network_wifi"], tools: ["anydesk"], yearsExperience: 3 } });
    techIds[t.key] = user.id;
  }
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
  const samples: Array<{ status: RequestStatus; type: "remote" | "onsite"; category: string; description: string; assignee?: string; ago: number }> = [
    { status: "new", type: "remote", category: "خطاهای ویندوز و صفحهٔ آبی", description: "بعد از آپدیت، صفحهٔ آبی می‌دهد.", ago: 3 },
    { status: "new", type: "remote", category: "شبکه، اینترنت و وای‌فای", description: "پرینتر در شبکه دیده نمی‌شود.", ago: 25 },
    { status: "new", type: "onsite", category: "ارتقای SSD", description: "لپ‌تاپ ۱۵ اینچی", ago: 60 },
    { status: "escalated", type: "remote", category: "ویروس، بدافزار و امنیت", description: "پنجره‌های ناخواسته باز می‌شود.", ago: 90 },
    { status: "in_progress", type: "remote", category: "نرم‌افزار، آفیس و ایمیل", description: "اوتلوک ایمیل نمی‌فرستد.", assignee: "tech1", ago: 40 },
    { status: "waiting_customer", type: "remote", category: "درایور و سخت‌افزار", description: "صدای سیستم قطع شده.", assignee: "tech2", ago: 50 },
    { status: "appointment_scheduled", type: "onsite", category: "تعویض خمیر حرارتی و سرویس فن", description: "سیستم داغ می‌کند.", assignee: "senior", ago: 300 },
    { status: "resolved", type: "remote", category: "نسخهٔ پشتیبان و بازیابی فایل", description: "پشتیبان‌گیری خودکار تنظیم شد.", assignee: "tech1", ago: 1440 },
    { status: "cancelled", type: "onsite", category: "کار دیگر", description: "مشتری منصرف شد.", ago: 2880 },
  ];
  for (const [i, s] of samples.entries()) {
    const assigneeId = s.assignee ? techIds[s.assignee] : null;
    const r = await prisma.serviceRequest.create({ data: {
      code: newCode(), type: s.type, status: s.status, category: s.category, description: `${LABEL}: ${s.description}`,
      customerName: `مشتری ${LABEL} ${i + 1}`, customerPhone: `0900000${String(1000 + i)}`,
      os: s.type === "remote" ? "ویندوز ۱۰ / ۱۱" : null, tool: s.type === "remote" ? "anydesk" : null,
      contactMethod: s.type === "remote" ? "phone" : null, consentRemote: s.type === "remote",
      visitChoice: s.type === "onsite" ? "office" : null, assigneeId,
      claimedAt: assigneeId ? minutesAgo(s.ago - 1) : null,
      waitingSince: s.status === "waiting_customer" ? minutesAgo(20) : null,
      escalationNote: s.status === "escalated" ? `${LABEL}: نیاز به کارشناس ارشد` : null,
      appointmentKind: s.status === "appointment_scheduled" ? "office" : null,
      appointmentAt: s.status === "appointment_scheduled" ? new Date(Date.now() + 2 * 86_400_000) : null,
      closedAt: ["resolved", "cancelled"].includes(s.status) ? minutesAgo(s.ago - 30) : null,
      closingNote: ["resolved", "cancelled"].includes(s.status) ? LABEL : null,
      isSample: true, createdAt: minutesAgo(s.ago),
    } });
    await prisma.requestEvent.create({ data: { requestId: r.id, toStatus: s.status, note: LABEL } });
  }
  await writeAudit({ action: "seed.demo", details: { technicians: TECHS.length, requests: samples.length } });
  return { password, technicians: TECHS.map((t) => `${t.key}@${SAMPLE_DOMAIN}`), requests: samples.length };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const remove = process.argv.includes("--remove");
  (remove ? removeSamples().then((r) => console.log(`Removed ${r.requests} sample request(s) and ${r.technicians} sample technician(s).`))
    : seedDemo().then((r) => console.log(`Created ${r.requests} sample requests and sample technicians:\n  ${r.technicians.join("\n  ")}\n` +
        `Password for all sample technicians (shown once): ${r.password}\nEverything is labelled «${LABEL}». Remove with: npm run seed:demo -- --remove`)))
    .catch((e) => { console.error(`Failed: ${e instanceof Error ? e.message : e}`); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
}
