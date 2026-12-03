import { BadRequestException } from "@nestjs/common";
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";

const LIFE_MS = 5 * 60_000;
export type HumanCheck = { algorithm: "SHA-256"; challenge: string; salt: string; maxNumber: number; signature: string };

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
// The signature binds the puzzle to the address that asked for it, so solved puzzles cannot be collected on one address and spent on others.
const sign = (challenge: string, ip: string) => createHmac("sha256", config.authSecret).update(`${challenge}\n${ip}`).digest("hex");
const fail = () => new BadRequestException("HUMAN_CHECK_FAILED");

// shortcut: single API process; move to a DB table or Redis if the API runs more than one process
const used = new Map<string, number>();

/** `ip`: the requester address (setup-app.ts puts it in x-forwarded-for). */
export function createHumanCheck(ip = ""): HumanCheck {
  const salt = `expires=${Math.floor((Date.now() + LIFE_MS) / 1000)}&${randomBytes(16).toString("hex")}`;
  const challenge = sha(salt + randomInt(config.humanCheckMaxNumber + 1));
  return { algorithm: "SHA-256", challenge, salt, maxNumber: config.humanCheckMaxNumber, signature: sign(challenge, ip) };
}

/** Total: any bad input throws HUMAN_CHECK_FAILED, never another error. Synchronous, so the used-check and mark cannot interleave. */
export function verifyHumanCheck(header: string | undefined, ip = ""): void {
  const now = Date.now();
  for (const [k, exp] of used) if (exp <= now) used.delete(k);
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(Buffer.from(String(header ?? ""), "base64").toString("utf8"));
  } catch { throw fail(); }
  if (!p || typeof p !== "object" || Array.isArray(p)) throw fail();
  const { challenge, salt, signature, number } = p;
  if (typeof challenge !== "string" || typeof salt !== "string" || typeof signature !== "string" || !Number.isInteger(number)) throw fail();
  const want = Buffer.from(sign(challenge, ip));
  const got = Buffer.from(signature);
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw fail();
  const m = /^expires=(\d+)&/.exec(salt);
  const expiresMs = m ? Number(m[1]) * 1000 : 0;
  if (expiresMs <= now) throw fail();
  if (sha(salt + number) !== challenge) throw fail();
  if (used.has(signature)) throw fail();
  used.set(signature, expiresMs);
}

/** Tests only: brute-force the number and build the header value. */
export function solveForTest(p: HumanCheck): string {
  let n = 0;
  while (n <= p.maxNumber && sha(p.salt + n) !== p.challenge) n++;
  return Buffer.from(JSON.stringify({ ...p, number: n })).toString("base64");
}
