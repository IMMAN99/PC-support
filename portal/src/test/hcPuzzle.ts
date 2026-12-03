import { createHash } from "node:crypto";

/** The GET /api/human-check answer for portal tests: a puzzle with a low maxNumber, solved for real by the client. */
export function puzzleResponse(): Response {
  const salt = `expires=9999999999&${Math.random()}`;
  const challenge = createHash("sha256").update(`${salt}${7}`).digest("hex");
  return new Response(JSON.stringify({ algorithm: "SHA-256", challenge, salt, maxNumber: 50, signature: "sig" }), { status: 200 });
}
