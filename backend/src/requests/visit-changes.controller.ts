import { Body, Controller, ForbiddenException, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { CustomerGuard } from "../customers/customer.guard.js";
import { assigneeRequest } from "../jobs/jobs.js";
import { Can } from "../policy/can.decorator.js";
import { ownRequest } from "./handover.js";
import { homeOf, placeOfBody } from "./handover.controller.js";
import { str } from "./public.controller.js";
import { requestActor } from "./queue.controller.js";
import { assertNotOwnRequest } from "../technicians/tech-work.js";
import { acceptHome, cannotGo, correctAddress, offerHome, stayOffice, toOffice } from "./visit-changes.js";

type Body = Record<string, unknown>;
const addressOf = (b: Body) => ({ address: str(b, "address", 5, 300)!, neighbourhood: str(b, "neighbourhood", 2, 60)! });

/** The technician of an in-person request. */
@Controller("requests/:id")
@OpenInside()
export class VisitChangesController {
  private async mine(id: string, s: UserSession): Promise<string> {
    const actor = await requestActor(s.user as never, id, "requests.view_all");
    await assigneeRequest(id, actor);
    if (actor.onSite === false) throw new ForbiddenException("ONSITE_NOT_ALLOWED"); // as for taking it
    return actor.id;
  }

  @Post("to-office")
  @HttpCode(200)
  async toOffice(@Param("id", ParseUUIDPipe) id: string, @Body() b: Body, @Session() s: UserSession) {
    await toOffice(id, b.at, await this.mine(id, s), true);
    return { id };
  }

  @Post("address")
  @HttpCode(200)
  async address(@Param("id", ParseUUIDPipe) id: string, @Body() b: Body, @Session() s: UserSession) {
    const me = await this.mine(id, s);
    await correctAddress(id, addressOf(b), me, true);
    return { id };
  }

  @Post("cannot-go")
  @HttpCode(200)
  async cannotGo(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession) {
    await cannotGo(id, await this.mine(id, s));
    return { id };
  }

  @Post("offer-home")
  @HttpCode(200)
  async offerHome(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession) {
    await offerHome(id, await this.mine(id, s), true);
    return { id };
  }
}

/** The city lead: the same for every in-person request. */
@Controller("admin/onsite/:id")
@OpenInside()
@AdminOnly()
export class AdminVisitChangesController {
  @Post("to-office")
  @Can("onsite.schedule")
  @HttpCode(200)
  async toOffice(@Param("id", ParseUUIDPipe) id: string, @Body() b: Body, @Session() s: UserSession, @Req() req: Request) {
    await assertNotOwnRequest(id, s.user as never, req);
    await toOffice(id, b.at, s.user.id, false);
    return { id };
  }

  @Post("address")
  @Can("onsite.schedule")
  @HttpCode(200)
  async address(@Param("id", ParseUUIDPipe) id: string, @Body() b: Body, @Session() s: UserSession, @Req() req: Request) {
    await assertNotOwnRequest(id, s.user as never, req);
    await correctAddress(id, addressOf(b), s.user.id, false);
    return { id };
  }

  @Post("offer-home")
  @Can("onsite.schedule")
  @HttpCode(200)
  async offerHome(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession, @Req() req: Request) {
    await assertNotOwnRequest(id, s.user as never, req);
    await offerHome(id, s.user.id, false);
    return { id };
  }
}

/** The customer's answer to a home visit instead of the office. */
@Controller("customer/requests/:code")
@OpenInside()
@UseGuards(CustomerGuard)
export class CustomerHomeOfferController {
  @Post("home")
  @HttpCode(200)
  async home(@Param("code") code: string, @Body() b: Body, @Session() s: UserSession) {
    const r = await ownRequest(code, s.user.id);
    await acceptHome(r.id, s.user.id, { ...await placeOfBody(b), home: homeOf(b) });
    return { code };
  }

  @Post("stay-office")
  @HttpCode(200)
  async stay(@Param("code") code: string, @Session() s: UserSession) {
    await stayOffice((await ownRequest(code, s.user.id)).id, s.user.id);
    return { code };
  }
}
