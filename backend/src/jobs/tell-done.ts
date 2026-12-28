import { sendWorkDone } from "../messaging/messaging.js";
import { prisma } from "../prisma.js";

/** «کار تمام شد»: one SMS for all finished services the customer wasn't told about, once no accepted one is left to do (`late`: even if others still run).
 *  The time to confirm and to object starts here. A failed SMS doesn't stop it: the portal says the same, and the technician must not wait for ever. */
export async function tellDone(requestId: string, late = false): Promise<boolean> {
  if (!late && await prisma.quote.count({ where: { requestId, kind: "job", status: "accepted" } })) return false;
  const { count } = await prisma.quote.updateMany({ where: { requestId, kind: "job", status: "done", toldAt: null }, data: { toldAt: new Date() } });
  if (!count) return false;
  const r = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: requestId }, select: { code: true, customerPhone: true, customer: { select: { phoneNumber: true } } } });
  const to = r.customer?.phoneNumber ?? r.customerPhone;
  if (to) await sendWorkDone(to, r.code).catch((e) => console.error(`Work-finished SMS for ${r.code} not sent:`, (e as { code?: string })?.code ?? "error"));
  return true;
}
