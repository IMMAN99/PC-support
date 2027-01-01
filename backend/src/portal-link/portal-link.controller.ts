import { type ArgumentsHost, Catch, Controller, type ExceptionFilter, Get, Header, Query, Req, UseFilters } from "@nestjs/common";
import { ThrottlerException } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { fromNodeHeaders } from "better-auth/node";
import type { Request, Response } from "express";
import { auth } from "../auth/auth.js";
import { config } from "../config.js";

/** `/customer` is the address from before the one dashboard; the portal leads it on (portal/src/paths.ts). */
const CUSTOMER_PAGE = /^\/(?:dashboard\/my|customer)(?:[/?]|$)/;
/** Only ever a customer page of our own portal: checked after ".." is worked out. */
function customerPage(to: unknown): URL {
  const url = new URL("/dashboard/my#signin=none", config.portalUrl);   // none: no ticket; the portal then doesn't go on silently as whoever is signed in there
  if (typeof to === "string" && to.length <= 300 && CUSTOMER_PAGE.test(to)) {
    const asked = new URL(to, config.portalUrl);
    if (CUSTOMER_PAGE.test(asked.pathname)) { url.pathname = asked.pathname; url.search = asked.search; }
  }
  return url;
}
const secret = (s: unknown) => (typeof s === "string" && /^[\w-]{20,64}$/.test(s) ? s : null);

/** A page and not a redirect: the web server's log keeps the Location header, and the ticket must be in no log. What stands after # is never sent to a server. */
function goTo(url: URL): string {
  const at = url.href.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${at}"><title>پشتیبان پی‌سی</title>`;
}

/** Too many calls: the person still gets to the portal, without a ticket, and not a page of code. */
@Catch(ThrottlerException)
class TooMany implements ExceptionFilter {
  catch(e: ThrottlerException, host: ArgumentsHost) {
    const http = host.switchToHttp();
    http.getResponse<Response>().status(e.getStatus()).set("Cache-Control", "no-store").type("html").send(goTo(customerPage(http.getRequest<Request>().query.to)));
  }
}

/** The website and the portal are two addresses and never share a cookie. Who is signed in on the website gets into the portal
 *  without a second SMS code, with only what the website proved (auth/proofs.ts): the portal page keeps a secret in its tab and calls `start` on its own address; that goes to the website's
 *  address, whose cookie names the person; and the portal gets a ticket (one use, one minute) with its secret back. The secret is what
 *  makes a ticket link that somebody else prepared worthless: it would sign the visitor in to that person's account. */
@Controller("portal-link")
@UseFilters(TooMany)
export class PortalLinkController {
  @Get("start")
  @AllowAnonymous()
  @Header("Content-Type", "text/html; charset=utf-8")
  @Header("Cache-Control", "no-store")
  start(@Query("to") to: unknown, @Query("state") state: unknown) {
    const page = customerPage(to), s = secret(state);
    if (!s) return goTo(page);
    const site = new URL("/api/portal-link", config.baseUrl);
    site.search = new URLSearchParams({ to: page.pathname + page.search, state: s }).toString();
    return goTo(site);
  }

  @Get()
  @AllowAnonymous()
  @Header("Content-Type", "text/html; charset=utf-8")
  @Header("Cache-Control", "no-store")
  async open(@Query("to") to: unknown, @Query("state") state: unknown, @Req() req: Request) {
    const page = customerPage(to), s = secret(state);
    try {
      const headers = fromNodeHeaders(req.headers);
      const session = s ? await auth.api.getSession({ headers }) : null;
      if (session && !(session.session as { impersonatedBy?: string | null }).impersonatedBy) page.hash = `signin=${(await auth.api.generateOneTimeToken({ headers })).token}.${s}`;
    } catch (e) { console.error("portal link failed:", e instanceof Error ? e.name : "error"); }   // no ticket: the portal asks for the normal sign-in
    return goTo(page);
  }
}
