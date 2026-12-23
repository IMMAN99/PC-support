/* The visitor's own AI service (optional). Same services, limits and error rules as the live page (assets/js/site/app.js: callAiApi, noteAiFailure);
   test/extras.test.tsx compares the table. The key lives in this module's memory only: never stored, logged or shown again.
   Without a key nothing here makes a request, and the site's own guide answers. */
import type { Lang } from "./lib";

export type Provider = "openai" | "anthropic" | "openrouter" | "gemini" | "custom";
export const PROVIDERS: Record<Provider, { name: string; format: "openai" | "anthropic"; base: string; model: string }> = {
  openai: { name: "OpenAI", format: "openai", base: "https://api.openai.com/v1", model: "gpt-6-luna" },
  anthropic: { name: "Claude", format: "anthropic", base: "https://api.anthropic.com/v1", model: "claude-haiku-5-5" },
  openrouter: { name: "OpenRouter", format: "openai", base: "https://openrouter.ai/api/v1", model: "~openai/gpt-sol-latest" },
  gemini: { name: "Gemini", format: "openai", base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.8-flash" },
  custom: { name: "", format: "openai", base: "", model: "" },
};
/** ms: the whole question, one retry included; and when the page says the AI is being tried. */
export const timing = { limit: 20000, notice: 3000 };
export interface Settings { provider: Provider | ""; base: string; model: string }
export const ai: Settings = { provider: "", base: "", model: "" };
let key = "", rejected = false, unreachable = false, skip: "" | "unreachable" | "rejected" = "";

export const hasKey = () => key !== "";
export const isHttps = (v: string) => { try { const u = new URL(v); return !/\s/.test(v) && u.protocol === "https:" && !!u.hostname; } catch { return false; } };
export function saveKey(o: Settings & { key: string }) {
  Object.assign(ai, { provider: o.provider, base: o.base, model: o.model }); key = o.key; rejected = unreachable = false; skip = "";
}
export const clearKey = () => { key = ""; };
export const keyStatus = () => !key ? (oldKey() ? "aikey.status.legacy" : "aikey.status.guide") : rejected ? "aikey.status.rejected" : unreachable ? "aikey.status.unreachable" : "aikey.status.active";
export const serviceName = (t: (k: string) => string) => ai.provider === "custom" ? t("ai.provider.custom") : ai.provider && PROVIDERS[ai.provider].name;
/** «Try again» after an unreachable service. A rejected key is not sent again until it is saved anew. */
export const retryAi = () => { if (skip === "unreachable") skip = ""; };

const OLD = "poshtiban_custom_api_key";
/** An old version saved the key in the browser. Only its name is looked for; the value is never read. */
export const oldKey = () => { try { return Object.keys(localStorage).includes(OLD); } catch { return false; } };
export const removeOldKey = () => { try { localStorage.removeItem(OLD); } catch { /* storage unavailable */ } return !oldKey(); };

interface Prompt { system: string; messages: { role: string; text: string; image?: { mime: string; base64: string } }[] }
interface Case { pending?: unknown }
interface Guide {
  createCase(): Case; respond(k: Case, text: string, o: { lang: string }): { route: string; markdown: string };
  buildPrompt(k: Case, text: string, lang: string, kind: "chat" | "vision"): Prompt; checkLiveAnswer(text: string, lang: string): { ok: boolean; reason?: string }; noteLive(k: Case, q: string, answer: string): void;
}
interface Classifier { classify(provider: string, status: number, body: unknown, transport: object): { kind: "answer"; text: string } | { kind: "safety" | "technical" } }
/** The site's own built-in guide, unchanged: rule-based, runs in the page, no network, no storage, no AI model. Downloaded at the first question, not with the page. */
export const guide = async () => {
  await import("../../assets/js/ai/guide-knowledge.js");
  await import("../../assets/js/ai/local-guide.js");
  return (window as unknown as { PoshtibanGuide: Guide }).PoshtibanGuide;
};

class AiError extends Error { constructor(readonly code: "KEY_REJECTED" | "REFUSED" | "UNREACHABLE" | "WITHHELD" | "UNUSABLE" | "SKIPPED" | "REMEMBERED", readonly offline = false) { super(code); } }

async function ask({ system, messages }: Prompt, signal: AbortSignal): Promise<string> {
  await import("../../assets/js/ai/provider-response.js");   // tells a refusal from a failure; without it nothing is sent
  const { classify } = (window as unknown as { PoshtibanProviderResponse: Classifier }).PoshtibanProviderResponse;
  const p = PROVIDERS[ai.provider as Provider], claude = p.format === "anthropic", base = (ai.provider === "custom" ? ai.base : p.base).replace(/\/+$/, "");
  const content = (m: Prompt["messages"][0]) => !m.image ? m.text : claude
    ? [{ type: "image", source: { type: "base64", media_type: m.image.mime, data: m.image.base64 } }, { type: "text", text: m.text }]
    : [{ type: "text", text: m.text }, { type: "image_url", image_url: { url: `data:${m.image.mime};base64,${m.image.base64}` } }];
  const list = messages.map((m) => ({ role: m.role, content: content(m) }));
  const stop = new AbortController(), quit = () => stop.abort(), timer = setTimeout(quit, timing.limit);
  // the race ends the wait even where the request itself does not hear the signal
  const ended = new Promise<never>((_, no) => stop.signal.addEventListener("abort", () => no(new Error("aborted")), { once: true }));
  ended.catch(() => undefined);
  signal.addEventListener("abort", quit, { once: true });
  if (signal.aborted) quit();
  try {
    for (let again = true; ; again = false) {
      let r: Response, data: unknown = null;
      try {
        r = await Promise.race([ended, fetch(base + (claude ? "/messages" : "/chat/completions"), { method: "POST", credentials: "omit", referrerPolicy: "no-referrer", signal: stop.signal,
          headers: { "Content-Type": "application/json", ...(claude ? { "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" } : { Authorization: `Bearer ${key}` }) },
          body: JSON.stringify(claude ? { model: ai.model, max_tokens: 1500, system, messages: list } : { model: ai.model, messages: [{ role: "system", content: system }, ...list] }) })]);
        data = await Promise.race([ended, r.json()]).catch(() => { if (stop.signal.aborted) throw new Error("aborted"); return null; });
      } catch { throw signal.aborted ? new AiError("SKIPPED") : new AiError("UNREACHABLE", navigator.onLine === false); }   // blocked, offline or stalled: no second try
      const out = classify(ai.provider, r.status, data, {});
      if (out.kind === "safety") throw new AiError("WITHHELD");
      if (r.ok) { if (out.kind !== "answer") throw new AiError("UNREACHABLE"); unreachable = false; return out.text; }
      const said = data !== null && typeof data === "object" ? JSON.stringify(data) : "";
      // a block page (not JSON) or "not available in your country" is about reaching the service, not the key
      if (!said || /country|region|territory|location/i.test(said)) throw new AiError("UNREACHABLE");
      if (r.status === 401 || r.status === 403 || (r.status === 400 && said.includes("API_KEY_INVALID"))) throw new AiError("KEY_REJECTED");
      if ((r.status === 429 || r.status >= 500) && again) { await Promise.race([ended.catch(() => undefined), new Promise((go) => setTimeout(go, 1000))]); if (signal.aborted) throw new AiError("SKIPPED"); continue; }
      throw new AiError(r.status < 500 && r.status !== 429 ? "REFUSED" : "UNREACHABLE");
    }
  } finally { clearTimeout(timer); signal.removeEventListener("abort", quit); }
}

/** Remembers what a failure means for the next question, and gives the text to show with the guide's answer. */
function noteFor(e: AiError, photo: boolean): string {
  if (e.code === "SKIPPED") return "";
  if (e.code === "REMEMBERED") return skip === "unreachable" ? "ai.note.unreachable" : "";
  if (e.code === "UNUSABLE") return "ai.toast.answer.refused";
  if (e.code === "KEY_REJECTED") { rejected = true; skip = "rejected"; return "ai.toast.key.rejected"; }
  if (e.code === "REFUSED" && photo) return "ai.toast.vision.refused";
  unreachable = true;
  if (e.code !== "UNREACHABLE") return "ai.toast.unreachable";
  if (!photo) skip = "unreachable";
  return e.offline ? "ai.toast.offline" : photo ? "ai.toast.unreachable" : "ai.note.unreachable";
}

export interface Answered { text: string; /** the AI service that answered */ by?: string; note?: string; retry?: boolean; /** no answer may be given: show the ways to reach us */ help?: boolean }
export interface Photo { url: string; mime: string; kb: number; name: string }
interface How { t: (k: string) => string; lang: Lang; signal: AbortSignal; /** the AI part is over */ local: () => void }

/** The AI's answer, or why there is none. */
async function live(g: Guide, k: Case, q: string, { t, lang, signal }: How, photo?: Photo): Promise<Answered & { failed?: boolean }> {
  try {
    if (skip === "rejected" || (skip && !photo)) throw new AiError(skip === "rejected" && photo ? "KEY_REJECTED" : "REMEMBERED");
    const prompt = g.buildPrompt(k, q.trim() || (lang === "en" ? "No notes." : "توضیحی ننوشتم."), lang, photo ? "vision" : "chat");
    if (photo) prompt.messages[0].image = { mime: photo.mime, base64: photo.url.split(",")[1] };
    const text = await ask(prompt, signal), check = g.checkLiveAnswer(text, lang);
    if (!check.ok) throw new AiError(check.reason === "secret" ? "WITHHELD" : "UNUSABLE");
    g.noteLive(k, q, text);
    k.pending = null;   // a live answer ends the guide's own question
    return { text, by: serviceName(t) };
  } catch (e) {
    const err = e instanceof AiError ? e : new AiError("UNREACHABLE");
    if (err.code === "WITHHELD") return { text: t("ai.safety.text"), help: true };
    const note = noteFor(err, !!photo);
    return { failed: true, text: "", note: note && t(note), retry: note !== "" && skip === "unreachable" };
  }
}
/** A reply to the guide's own numbered question goes to the guide, never to the AI as a bare «۱». */
const isPick = (k: Case, q: string) => !!k.pending && /^([1-9۱-۹]|بله|آره|اره|yes|ok)[.!؟?]*$/i.test(q.trim());

export async function answer(k: Case | null, q: string, how: How): Promise<Answered & { kase: Case | null }> {
  const g = await guide().catch(() => null);
  if (!g) return { kase: k, text: how.t("ai.guide.unavailable"), help: true };
  const kase = k ?? g.createCase(), r = key && !isPick(kase, q) ? await live(g, kase, q, how) : null;
  how.local();
  if (r && !r.failed) return { ...r, kase };
  return { kase, text: g.respond(kase, q, { lang: how.lang }).markdown, note: r?.note, retry: r?.retry };
}

/** A photo: the AI service if there is a key, else the English text in it is read on this device and the guide answers that. */
export async function answerPhoto(photo: Photo, notes: string, how: How & { progress: (percent: number) => void }): Promise<Answered & { kase: Case | null }> {
  const { t, lang } = how, g = await guide().catch(() => null);
  if (!g) return { kase: null, text: t("ai.guide.unavailable"), help: true };
  const kase = g.createCase(), r = key ? await live(g, kase, notes, how, photo) : null;
  how.local();
  if (r && !r.failed) return { ...r, kase };
  const { readText, report } = await import("./photo");
  let read = "", failed = "";
  try { read = await readText(photo.url, how.progress); } catch (e) { failed = { OCR_LIBRARY_LOAD_FAILED: "loadfailed", OCR_OFFLINE: "offline" }[(e as Error).message] ?? "failed"; }
  const q = `${read} ${notes}`.trim(), tip = q ? g.respond(kase, q, { lang }) : null, help = tip?.route === "answer" ? tip.markdown : "";
  const parts = failed ? [`### ${t("ai.ocr.title.fallback")}`, t(r ? "ai.photo.noservice" : "ai.photo.nokey"), help, t("ai.ocr.status").replace("{detail}", t(`ai.ocr.${failed}`))] : [report(t, read, notes, false), help];
  return { kase, text: parts.filter(Boolean).join("\n\n"), note: r?.note };
}
export type { Case };
