import type { INestApplication } from "@nestjs/common";
import { approvedTechnician, type Agent, createRequest, customerAgent, ORIGIN, prisma } from "./helpers.js";
import { giveLot, staff } from "./money-helpers.js";
import { linesOff } from "../src/jobs/jobs.js";

export type Customer = Awaited<ReturnType<typeof customerAgent>>;
export type Tech = { agent: Agent; userId: string };

/** md, finance, billing and two approved technicians (both work on site). */
export async function jobCast(app: INestApplication, tag: string) {
  const md = await staff(app, `${tag}-md@example.test`, ["md"]);
  const finance = await staff(app, `${tag}-fin@example.test`, ["finance_manager"]);
  const billing = await staff(app, `${tag}-bill@example.test`, ["billing"]);
  const techs: Tech[] = [];
  for (const n of [1, 2]) {
    const t = await approvedTechnician(app, md.agent, `${tag}-t${n}@example.test`);
    await prisma.technicianProfile.update({ where: { userId: t.userId }, data: { onSite: true, serviceArea: "تهران" } });
    techs.push({ agent: t.agent, userId: t.userId });
  }
  return { md, finance, billing, t1: techs[0], t2: techs[1] };
}

/** A request of a fresh (or given) customer, claimed by `tech`. In-person requests here are office visits (no visit fee). */
export async function claimedRequest(app: INestApplication, tech: Tech, opts: { type?: "remote" | "onsite"; customer?: Customer; credits?: number } = {}) {
  const customer = opts.customer ?? await customerAgent(app);
  if (opts.credits) await giveLot(customer.userId, "purchase", opts.credits, 7000);
  const extra = opts.type === "onsite" ? { type: "onsite", category: "نصب ویندوز", description: "نصب ویندوز", visitChoice: "office" } : {};
  const r = await createRequest(app, extra, customer);
  // one active request per technician (A-25): park the previous one straight in the database
  await prisma.serviceRequest.updateMany({ where: { assigneeId: tech.userId, status: { in: ["assigned", "in_progress", "waiting_customer"] } }, data: { status: "appointment_scheduled" } });
  const c = await tech.agent.post(`/api/queue/${r.id}/claim`).set("Origin", ORIGIN);
  if (c.status !== 200) throw new Error(`claim ${c.status} ${JSON.stringify(c.body)}`);
  return { request: r, customer };
}

export const post = (a: Agent, path: string, body: Record<string, unknown> = {}) => a.post(path).set("Origin", ORIGIN).send(body);
export const priceId = async (name: string) => (await prisma.priceItem.findFirstOrThrow({ where: { name } })).id;
export const SOFTWARE = "نصب یا راه‌اندازی یک نرم‌افزار";   // remote, 30
export const WINDOWS = "نصب ویندوز و درایورها";             // onsite, 90

/** The customer accepts these services at the total their page shows (the server works out the discount; a wrong total is refused). */
export async function accept(c: { agent: Agent }, code: string, id: string | string[], body: Record<string, unknown> = {}) {
  const ids = [id].flat(), money = (await c.agent.get(`/api/customer/requests/${code}`)).body.money as { quotes: { id: string; listCredits: number }[]; welcome: { percent: number; left: number } } | undefined;
  const list = (money?.quotes ?? []).filter((q) => ids.includes(q.id)).map((q) => q.listCredits), off = money ? linesOff(list, money.welcome.percent, money.welcome.left) : [];
  return post(c.agent, `/api/customer/requests/${code}/services/accept`, { ids, credits: list.reduce((n, x, i) => n + x - off[i], 0), ...body });
}
export const refuse = (c: { agent: Agent }, code: string, id: string | string[]) => post(c.agent, `/api/customer/requests/${code}/services/refuse`, { ids: [id].flat() });
export const confirm = (c: { agent: Agent }, code: string, id: string | string[]) => post(c.agent, `/api/customer/requests/${code}/services/confirm`, { ids: [id].flat() });

/** The technician ends the one accepted service of a request; a finished job is closed too. Answers with the first refusal, or the service's own answer. */
export async function end(t: { agent: Agent }, requestId: string, how: "done" | "not-done" = "done") {
  const q = await prisma.quote.findFirstOrThrow({ where: { requestId, kind: "job", status: "accepted" } });
  const r = await post(t.agent, `/api/requests/${requestId}/quotes/${q.id}/${how}`);
  if (r.status !== 200 || how === "not-done") return r;
  const closed = await post(t.agent, `/api/requests/${requestId}/move`, { to: "resolved", note: "انجام شد" });
  return closed.status === 200 ? r : closed;
}

/** Runs `fn` without the first-job discount, for round numbers. */
export async function fullPrice<T>(fn: () => Promise<T>): Promise<T> {
  const where = { key: "jobs.welcome_off_percent" };
  await prisma.setting.upsert({ where, create: { ...where, value: 0, updatedBy: "test" }, update: { value: 0 } });
  try { return await fn(); } finally { await prisma.setting.deleteMany({ where }); }
}
