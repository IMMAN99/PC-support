import { BadRequestException, Controller, Get, Query } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { config } from "../config.js";
import { addressOf, mapReady, searchPlaces } from "./neshan.js";
import { tehranPoint } from "./tehran.js";

const num = (v: unknown) => (typeof v === "string" && v.trim() ? Number(v) : NaN);

/** The booking form's map (claude/Poshtiban_PC_Request_Windows_Map_Design.md). The service key stays here; the page gets only the web key. */
@Controller("map")
@AllowAnonymous()
@Throttle({ default: { limit: 30, ttl: 60_000 } }) // every lookup is a paid call at Neshan
export class MapController {
  @Get()
  @Throttle({ default: { limit: 120, ttl: 60_000 } }) // costs nothing, and phones share addresses
  settings() { return { key: mapReady() ? config.neshan.webKey : null }; }

  @Get("address")
  async address(@Query("lat") lat: unknown, @Query("lng") lng: unknown) {
    const p = tehranPoint(num(lat), num(lng));
    return { address: await addressOf(p.lat, p.lng) };
  }

  @Get("search")
  async search(@Query("q") q: unknown, @Query("lat") lat: unknown, @Query("lng") lng: unknown) {
    const term = typeof q === "string" ? q.trim() : "";
    if (term.length < 2 || term.length > 80) throw new BadRequestException("INVALID_SEARCH");
    const p = tehranPoint(num(lat), num(lng));
    return { items: await searchPlaces(term, p.lat, p.lng) };
  }
}
