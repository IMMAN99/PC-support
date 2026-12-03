import { solvePuzzle } from "./humanCheckSolve";

// Always answer: a number, or {error}, so the parent never waits on a rejection nobody sees.
self.onmessage = async (e: MessageEvent) => {
  try { self.postMessage(await solvePuzzle(e.data)); }
  catch (err) { self.postMessage({ error: String(err) }); }
};
