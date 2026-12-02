import { useSyncExternalStore } from "react";

type Puzzle = { algorithm: string; challenge: string; salt: string; maxNumber: number; signature: string };

let solving = 0;
const listeners = new Set<() => void>();
const bump = (d: number) => { solving += d; listeners.forEach((l) => l()); };
/** True while a puzzle is being solved; drives the «در حال بررسی…» status line. */
export const useHumanChecking = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => solving > 0);

const hex = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))).map((b) => b.toString(16).padStart(2, "0")).join("");

/** Find n in [0, maxNumber] with sha256hex(salt + n) === challenge. Shared by the worker and the main-thread fallback. */
export async function solvePuzzle(p: Pick<Puzzle, "salt" | "challenge" | "maxNumber">): Promise<number> {
  for (let n = 0; n <= p.maxNumber; n++) if (await hex(p.salt + n) === p.challenge) return n;
  throw new Error("HUMAN_CHECK_UNSOLVED");
}

function solveInWorker(p: Puzzle): Promise<number> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./humanCheckWorker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<number>) => { w.terminate(); resolve(e.data); };
    w.onerror = () => { w.terminate(); reject(new Error("HUMAN_CHECK_WORKER")); };
    w.postMessage(p);
  });
}

/** Header value for x-human-check: fetch a puzzle, solve it (worker, else main thread), base64 of the puzzle plus the answer. */
export async function solveHumanCheck(): Promise<string> {
  bump(1);
  try {
    const res = await fetch("/api/human-check", { credentials: "include" });
    if (!res.ok) throw new Error("HUMAN_CHECK_FETCH");
    const puzzle = await res.json() as Puzzle;
    let number: number;
    try { number = typeof Worker === "function" ? await solveInWorker(puzzle) : await solvePuzzle(puzzle); }
    catch { number = await solvePuzzle(puzzle); }   // worker blocked or failed: same work on the main thread
    const bytes = new TextEncoder().encode(JSON.stringify({ ...puzzle, number }));
    return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
  } finally { bump(-1); }
}

export function HumanCheckStatus() {
  return <div role="status" aria-live="polite">{useHumanChecking() && <p className="muted small">در حال بررسی…</p>}</div>;
}
