import { config } from "../config.js";
import { inTehran } from "./tehran.js";

export type Place = { title: string; address: string; lat: number; lng: number };
export const mapReady = () => !!config.neshan.webKey && !!config.neshan.serviceKey;

// shortcut: counted in memory, so a restart starts again and two servers count apart; move to the database if either happens often
let day = "", calls = 0;
/** True once today's calls are used up: these routes are open to anyone and every call can cost money. */
function usedUp(): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; calls = 0; }
  calls += 1;
  if (calls === config.neshan.callsPerDay + 1) console.error(`ALERT: Neshan daily cap (${config.neshan.callsPerDay}) reached; the map answers nothing until tomorrow`);
  return calls > config.neshan.callsPerDay;
}

/** One call to Neshan (platform.neshan.org docs, checked 2026-12-24). It learns only the point and the search words. Any failure is null: the map only helps, the form works without it. */
async function ask(path: string, query: Record<string, string>): Promise<Record<string, unknown> | null> {
  if (!mapReady() || usedUp()) return null;
  let status: number | string = "no answer";
  try {
    const q = new URLSearchParams(query);
    const res = await fetch(`${config.neshan.base || "https://api.neshan.org"}${path}?${q}`, { headers: { "Api-Key": config.neshan.serviceKey }, signal: AbortSignal.timeout(config.neshan.timeoutMs) });
    status = res.status;
    if (res.ok) {
      const body: unknown = await res.json();
      if (body && typeof body === "object") return body as Record<string, unknown>;
      status = "unreadable answer";
    }
  } catch { if (status === 200) status = "unreadable answer"; }
  console.error(`Neshan ${path} failed (${status})`); // never the key, the point or the words
  return null;
}

/** The address and the neighbourhood of a point; each null when Neshan doesn't know it. */
export async function addressOf(lat: number, lng: number): Promise<{ address: string | null; neighbourhood: string | null }> {
  const r = await ask("/v5/reverse", { lat: `${lat}`, lng: `${lng}` });
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim().length > 1 ? v.trim().slice(0, max) : null);
  return { address: text(r?.formatted_address, 240), neighbourhood: text(r?.neighbourhood, 60) };
}

export async function searchPlaces(term: string, lat: number, lng: number): Promise<Place[]> {
  const items = (await ask("/v1/search", { term, lat: `${lat}`, lng: `${lng}` }))?.items;
  if (!Array.isArray(items)) return [];
  return (items as ({ title?: unknown; address?: unknown; location?: { x?: unknown; y?: unknown } } | null)[]).flatMap((i) => {
    const y = i?.location?.y, x = i?.location?.x;
    if (typeof i?.title !== "string" || typeof y !== "number" || typeof x !== "number" || !inTehran(y, x)) return [];
    return [{ title: i.title.slice(0, 120), address: typeof i.address === "string" ? i.address.slice(0, 200) : "", lat: y, lng: x }];
  }).slice(0, 6);
}
