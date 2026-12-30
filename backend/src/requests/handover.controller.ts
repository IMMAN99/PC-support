import { Body, ConflictException, Controller, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { CustomerGuard } from "../customers/customer.guard.js";
import { assigneeRequest, badRequest } from "../jobs/jobs.js";
import { tehranPoint } from "../map/tehran.js";
import { Can } from "../policy/can.decorator.js";
import { prisma } from "../prisma.js";
import { chosenDay } from "../reservations/closing.js";
import { assertNotOwnRequest } from "../technicians/tech-work.js";
import { backOnline, choosePlace, closeUnanswered, handOver, type Home, ownRequest } from "./handover.js";
import { chosenServices, str } from "./public.controller.js";
import { requestActor } from "./queue.controller.js";

type Body = Record<string, unknown>;

/** The home a customer wrote: address, neighbourhood, a point in Tehran if they used the map, and the cost they saw. */
export function homeOf(b: Body): Home {
  const at = b.location as Body | null | undefined, point = at ? tehranPoint(at.lat, at.lng) : null;
  return { address: str(b, "address", 5, 300)!, neighbourhood: str(b, "neighbourhood", 2, 60)!, lat: point?.lat ?? null, lng: point?.lng ?? null, cost: b.cost ?? null };
}
/** Their yes, the day and their own words. */
export async function placeOfBody(b: Body) {
  if (b.agreed !== true) throw badRequest("CONSENT_REQUIRED");
  return { note: str(b, "note", 1, 1000, false), day: await chosenDay(b.day, b.slot) };
}

/** «نیاز به خدمات حضوری»: the assigned technician of an online request. */
@Controller("requests")
@OpenInside()
export class HandoverController {
  @Post(":id/handover")
  @HttpCode(200)
  async handover(@Param("id", ParseUUIDPipe) id: string, @Body() b: Body, @Session() s: UserSession) {
    const r = await assigneeRequest(id, await requestActor(s.user as never, id, "requests.view_all"));
    if (r.type !== "remote") throw new ConflictException("NOT_REMOTE");
    const text = str(b, "text", 10, 1000)!, note = str(b, "note", 1, 1000, false);
    const services = b.services === undefined ? [] : await chosenServices(b.services, "onsite", false);
    await handOver(id, s.user.id, { text, note, services: services.map((x) => x.line) });
    return { id, status: "awaiting_choice" };
  }
}

/** The customer's answer to a handover. */
@Controller("customer/requests/:code")
@OpenInside()
@UseGuards(CustomerGuard)
export class CustomerHandoverController {
  @Post("place")
  @HttpCode(200)
  async place(@Param("code") code: string, @Body() b: Body, @Session() s: UserSession) {
    const r = await ownRequest(code, s.user.id);
    if (b.place !== "office" && b.place !== "visit") throw badRequest("INVALID_VISIT_CHOICE");
    const now = await choosePlace(r.id, s.user.id, { ...await placeOfBody(b), home: b.place === "visit" ? homeOf(b) : null });
    return { code, status: now.status };
  }

  /** «ادامهٔ کمک آنلاین» */
  @Post("online")
  @HttpCode(200)
  async online(@Param("code") code: string, @Session() s: UserSession) {
    const now = await backOnline((await ownRequest(code, s.user.id)).id, s.user.id, false);
    return { code, status: now.status };
  }

  /** «بستن درخواست» */
  @Post("close")
  @HttpCode(200)
  async close(@Param("code") code: string, @Session() s: UserSession) {
    if (!await closeUnanswered((await ownRequest(code, s.user.id)).id, s.user.id)) throw new ConflictException("STATUS_CHANGED");
    return { code };
  }
}

/** Customer service returns a handover that was sent by mistake. */
@Controller("admin/requests")
@OpenInside()
@AdminOnly()
export class AdminHandoverController {
  @Post(":id/online")
  @Can("reservations.handle")
  @HttpCode(200)
  async online(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession, @Req() req: Request) {
    if (!await prisma.serviceRequest.count({ where: { id } })) throw new NotFoundException("REQUEST_NOT_FOUND");
    await assertNotOwnRequest(id, s.user as never, req);
    const now = await backOnline(id, s.user.id, true);
    return { id, status: now.status };
  }
}
