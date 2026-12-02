import { useSyncExternalStore } from "react";
import { send } from "./api";
import { HUMAN_CHECK_STATUS } from "./fa";
import { solvePuzzle } from "./humanCheckSolve";

export { solvePuzzle };
const FETCH_TIMEOUT_MS = 15_000, WORKER_TIMEOUT_MS = 30_000;

type Puzzle = { algorithm: string; challenge: string; salt: string; maxNumber: number; signature: string };

let solving = 0;
const listeners = new Set<() => void>();
const bump = (d: number) => { solving += d; listeners.forEach((l) => l()); };
/** True while a puzzle is being solved; drives the «در حال بررسی…» status line. */
export const useHumanChecking = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => solving > 0);

function solveInWorker(p: Puzzle): Promise<number> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./humanCheckWorker.ts", import.meta.url), { type: "module" });
    const done = (f: () => void) => { clearTimeout(t); w.terminate(); f(); };
    const t = setTimeout(() => done(() => reject(new Error("HUMAN_CHECK_WORKER_TIMEOUT"))), WORKER_TIMEOUT_MS);
    w.onmessage = (e: MessageEvent<number | { error: string }>) =>
      done(() => typeof e.data === "number" ? resolve(e.data) : reject(new Error("HUMAN_CHECK_WORKER")));
    w.onerror = () => done(() => reject(new Error("HUMAN_CHECK_WORKER")));
    w.postMessage(p);
  });
}

/** Header value for x-human-check: fetch a puzzle, solve it (worker, else main thread), base64 of the puzzle plus the answer. */
export async function solveHumanCheck(): Promise<string> {
  bump(1);
  try {
    // Same path as every api() call, so offline, 4xx/5xx and codes are classified alike; a hung request is cut after 15 s.
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    const puzzle = await send<Puzzle>("/api/human-check", { signal: ac.signal }, null).finally(() => clearTimeout(timer));
    let number: number;
    try { number = typeof Worker === "function" ? await solveInWorker(puzzle) : await solvePuzzle(puzzle); }
    catch { number = await solvePuzzle(puzzle); }   // worker blocked or failed: same work on the main thread
    const bytes = new TextEncoder().encode(JSON.stringify({ ...puzzle, number }));
    return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
  } finally { bump(-1); }
}

export function HumanCheckStatus() {
  return <div className="hc-status" role="status" aria-live="polite">{useHumanChecking() && HUMAN_CHECK_STATUS}</div>;
}
