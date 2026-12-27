import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { InferenceSession } from "onnxruntime-node";
import { BIAS, PIECES } from "./finglish.js";

/** Our own model (trained in ml/): reads one question and names the guide card for it. The folder comes from ml/export_cpu.py. */
/** "rules": the model has nothing to add, so the page keeps its own answer. */
export type Found = { route: "answer" | "clarify" | "unknown" | "rules"; card: string | null; candidates: string[] };

const LONGEST = 512; // word pieces, as in ml/export_cpu.py
const floats = (b64: string) => { const b = Buffer.from(b64, "base64"); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };

/** The same as normalize() in ml/data_tools.py; the model only knows text cleaned this way. */
export function normalize(text: string): string {
  const from = "يىكأإۀ۰۱۲۳۴۵۶۷۸۹", to = "ییکااه0123456789";
  return text.toLowerCase().replace(/[يىكأإۀ۰-۹]/g, (c) => to[from.indexOf(c)]!)
    .replace(/[\u064b-\u065f\u0670\u0640]/g, "").replace(/[^\p{L}\p{N}_\s]/gu, " ").split(/\s+/).filter(Boolean).join(" ");
}

/** Pieces of 2 to 5 letters inside each word, as scikit-learn's "char_wb" cuts them. */
export function letterPieces(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const word of normalize(text).split(" ").filter(Boolean)) {
    const w = [...` ${word} `];
    for (let n = 2; n <= 5; n++) {
      for (let i = 0; i === 0 || i + n <= w.length; i++) { const p = w.slice(i, i + n).join(""); out.set(p, (out.get(p) ?? 0) + 1); }
      if (w.length <= n) break; // a word shorter than the piece counts once
    }
  }
  return out;
}

/** Persian written in Latin letters? */
export function isFinglish(text: string): boolean {
  if (/[\u0600-\u06ff]/.test(text)) return false;
  let score = BIAS;
  for (const piece of letterPieces(text).keys()) score += Object.hasOwn(PIECES, piece) ? PIECES[piece]! : 0;
  return score > 0;
}

/** Turns the chances into an answer, as decide() in ml/small_model.py: enough danger in total warns, whatever else it looks like. */
export function decide(chances: number[], cards: string[], danger: number, gap: number): Found {
  const ranked = cards.map((card, i) => ({ card, p: chances[i]! })).sort((a, b) => b.p - a.p);
  const safety = ranked.filter((r) => r.card.startsWith("safety."));
  if (safety.reduce((s, r) => s + r.p, 0) >= danger) return { route: "answer", card: safety[0]!.card, candidates: [] };
  if (ranked[0]!.card === "none") return { route: "unknown", card: null, candidates: [] };
  const [first, second] = ranked.filter((r) => r.card !== "none");
  if (first!.p - second!.p < gap) return { route: "clarify", card: null, candidates: [first!.card, second!.card] };
  return { route: "answer", card: first!.card, candidates: [] };
}

function chancesOf(weights: Float32Array, bias: Float32Array, input: Iterable<[number, number]>): number[] {
  const width = weights.length / bias.length;
  const at = [...input];
  const s = Array.from(bias, (b, c) => at.reduce((sum, [i, x]) => sum + weights[c * width + i]! * x, b));
  const top = Math.max(...s), e = s.map((x) => Math.exp(x - top)), total = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / total);
}

export async function loadGuideSearch(folder: string) {
  // loaded only when the switch is on: the packages take memory the site does not need otherwise
  const [{ InferenceSession, Tensor }, { Tokenizer }] = await Promise.all([import("onnxruntime-node"), import("@huggingface/tokenizers")]);
  const json = (name: string) => JSON.parse(readFileSync(join(folder, name), "utf8"));
  const c = json("classifier.json");
  const cards: string[] = c.cards;
  const place = new Map<string, number>(c.letters.pieces.map((p: string, i: number) => [p, i]));
  const rarity = floats(c.letters.rarity), lw = floats(c.letters.weights), lb = floats(c.letters.bias), mw = floats(c.meaning.weights), mb = floats(c.meaning.bias);
  const tokenizer = new Tokenizer(json("tokenizer.json"), {});
  const session: InferenceSession = await InferenceSession.create(join(folder, "model.onnx"), { intraOpNumThreads: 2, enableCpuMemArena: false });

  function letters(text: string) {
    const v: [number, number][] = [];
    for (const [piece, n] of letterPieces(text)) { const i = place.get(piece); if (i !== undefined) v.push([i, (1 + Math.log(n)) * rarity[i]!]); }
    const length = Math.hypot(...v.map(([, x]) => x)) || 1;
    return chancesOf(lw, lb, v.map(([i, x]) => [i, x / length]));
  }
  async function meaning(text: string) {
    let { ids } = tokenizer.encode(text);
    if (ids.length > LONGEST) ids = [...ids.slice(0, LONGEST - 1), ids.at(-1)!];
    const row = (f: (id: number) => number) => new Tensor("int64", BigInt64Array.from(ids, (id) => BigInt(f(id))), [1, ids.length]);
    const { vector } = await session.run({ input_ids: row((id) => id), attention_mask: row(() => 1) });
    return chancesOf(mw, mb, (vector!.data as Float32Array).entries());
  }
  async function chances(text: string) {
    const m = await meaning(text);
    return letters(text).map((p, i) => (p + m[i]!) / 2);
  }
  // the sample's chances were written when the model was trained: a different cutting of words, or a damaged file, shows here
  let off = 0;
  for (const s of c.sample as { text: string; chances: number[] }[]) off += (await chances(s.text)).reduce((sum, p, i) => sum + Math.abs(p - s.chances[i]!), 0) / 2 / c.sample.length;
  if (!(off < 0.05)) throw new Error(`answers differ from the trained model by ${(off * 100).toFixed(1)}%`);
  return { off, search: async (text: string): Promise<Found> => {
    if (!isFinglish(text)) return decide(await chances(text), cards, c.danger, c.gap);
    // the meaning model reads Finglish badly, and on 186 real messages the page's rules chose cards better: the letters only add danger warnings
    const found = decide(letters(text), cards, c.danger, c.gap);
    return found.card?.startsWith("safety.") ? found : { route: "rules", card: null, candidates: [] };
  } };
}
