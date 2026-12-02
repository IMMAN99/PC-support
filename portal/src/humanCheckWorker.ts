import { solvePuzzle } from "./humanCheck";

self.onmessage = async (e: MessageEvent) => { self.postMessage(await solvePuzzle(e.data)); };
