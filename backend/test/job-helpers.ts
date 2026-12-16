import type { INestApplication } from "@nestjs/common";
import { approvedTechnician, type Agent, createRequest, customerAgent, ORIGIN, prisma } from "./helpers.js";
import { giveLot, staff } from "./money-helpers.js";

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
