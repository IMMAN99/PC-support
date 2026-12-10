// React-free on purpose: the worker bundle imports only this file.
const hex = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))).map((b) => b.toString(16).padStart(2, "0")).join("");

/** Find n in [0, maxNumber] with sha256hex(salt + n) === challenge. Shared by the worker and the main-thread fallback. */
export async function solvePuzzle(p: { salt: string; challenge: string; maxNumber: number }): Promise<number> {
  for (let n = 0; n <= p.maxNumber; n++) if (await hex(p.salt + n) === p.challenge) return n;
  throw new Error("HUMAN_CHECK_UNSOLVED");
}
