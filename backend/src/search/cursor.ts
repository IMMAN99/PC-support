// Keyset cursor (spec Part S §8, §8b): base64url JSON { m, c, i, s?, h } + "." + HMAC-SHA256 of it with the server secret.
import { BadRequestException } from "@nestjs/common";
import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";

/** m: e = exact or list order, t = typo order; c: createdAt as database text; i: id; s: rounded score text (typo only). */
export interface CursorPayload { m: "e" | "t"; c: string; i: string; s?: string }

const mac = (purpose: string, data: string) => createHmac("sha256", config.authSecret).update(`${purpose}\0${data}`).digest();

/** Short hash of the cleaned words and the filters. Keyed, so a cursor reveals nothing about the query it belongs to. */
export function contextHash(words: string[] | null, filters: Record<string, string | undefined>): string {
  const set = Object.keys(filters).filter((k) => filters[k] !== undefined).sort().map((k) => [k, filters[k]]);
  return mac("search-context", JSON.stringify([words, set])).subarray(0, 12).toString("base64url");
}

export function encodeCursor(p: CursorPayload, hash: string): string {
  const body = Buffer.from(JSON.stringify({ ...p, h: hash })).toString("base64url");
  return `${body}.${mac("search-cursor", body).toString("base64url")}`;
}

export function decodeCursor(token: string, hash: string): CursorPayload {
  const bad = () => new BadRequestException("BAD_CURSOR");
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0]) throw bad();
  const got = Buffer.from(parts[1], "base64url");
  const want = mac("search-cursor", parts[0]);
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw bad();
  let p: Record<string, unknown>;
  try { p = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")); } catch { throw bad(); }
  if ((p?.m !== "e" && p?.m !== "t") || typeof p.c !== "string" || typeof p.i !== "string" || (p.m === "t") !== (typeof p.s === "string")) throw bad();
  if (p.h !== hash) throw new BadRequestException("CURSOR_MISMATCH");
  return p.m === "t" ? { m: "t", c: p.c, i: p.i, s: p.s as string } : { m: "e", c: p.c, i: p.i };
}
