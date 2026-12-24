import { Controller, Get, Header, Query, Req } from "@nestjs/common";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { fromNodeHeaders } from "better-auth/node";
import type { Request } from "express";
import { auth } from "../auth/auth.js";
import { config } from "../config.js";

/** The website and the portal are two addresses and never share a cookie. A customer who is signed in on the website opens a customer
 *  page of the portal through here: one ticket, for one use within a minute, so there is no second SMS code. Staff never get one. */
@Controller()
export class PortalLinkController {
  @Get("portal-link")
  @AllowAnonymous()
  @Header("Content-Type", "text/html; charset=utf-8")
  @Header("Cache-Control", "no-store")
  @Header("Referrer-Policy", "no-referrer")
  async open(@Query("to") to: unknown, @Req() req: Request) {
    const url = new URL("/customer", config.portalUrl);
    if (typeof to === "string" && to.length <= 300 && /^\/customer(?:[/?]|$)/.test(to)) {
      const asked = new URL(to, config.portalUrl);
      if (/^\/customer(?:\/|$)/.test(asked.pathname)) { url.pathname = asked.pathname; url.search = asked.search; }   // after "..", so never another page
    }
    const headers = fromNodeHeaders(req.headers);
    const s = await auth.api.getSession({ headers });
    if (s?.user.role === "customer") url.hash = `signin=${(await auth.api.generateOneTimeToken({ headers })).token}`;
    // A page and not a redirect: the web server's log keeps the Location header, and the ticket must be in no log. The part after # is never sent to a server.
    const at = url.href.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
    return `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${at}"><title>پشتیبان پی‌سی</title>`;
  }
}
