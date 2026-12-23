// @vitest-environment jsdom
// Own AI key, photo reading, cookie settings and the buy buttons (Phase 3, batch C). No request leaves the test.
import "./setup";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fa from "../src/copy.fa.json";
import en from "../src/copy.en.json";
import { ai, PROVIDERS, saveKey, timing } from "../src/ai";
import { CODES, report } from "../src/photo";
import { Root } from "../src/root";
import { field, ready, serve, startServer, top } from "./server";

const read = vi.hoisted(() => vi.fn());
vi.mock("../src/photo", async (real) => ({ ...await real<object>(), prepare: async (f: File) => ({ url: "data:image/png;base64,QUJD", mime: "image/png", kb: 1, name: f.name }), readText: read }));
const live = readFileSync("../assets/js/site/app.js", "utf8");
const KEY = "sk-test-only", OPENAI = "https://api.openai.com/v1/chat/completions", CLAUDE = "https://api.anthropic.com/v1/messages";
const press = (name: string | RegExp, i = 0) => fireEvent.click(screen.getAllByRole("button", { name })[i]);
const type = (id: string, value: string) => fireEvent.change(field(id), { target: { value } });
const posts = () => vi.mocked(fetch).mock.calls.filter(([u]) => String(u).startsWith("https:"));
const said = (text: string) => [200, { choices: [{ message: { content: text }, finish_reason: "stop" }] }] as [number, unknown];
const ANSWER = "### صفحهٔ آبی\nدرایور کارت گرافیک را به‌روز کن و بعد حافظه را آزمایش کن. اگر باز هم تکرار شد به ما خبر بده.";
const start = async (consent?: string) => { document.documentElement.dataset.theme = "light"; startServer(); localStorage.clear(); if (consent) localStorage.setItem("poshtiban_consent", consent); render(<Root lang="fa" />); await ready(); };
const ask = (q = "صفحه آبی می‌دهد") => { type("problem", q); fireEvent.submit(field("problem").form!); };
const card = () => waitFor(() => { const c = document.querySelector(".answer-card"); if (!c) throw new Error("no answer"); return c; });
beforeEach(() => { read.mockReset(); });
afterEach(() => { cleanup(); saveKey({ provider: "", base: "", model: "", key: "" }); delete (window as { __poshtibanThemeMode?: string }).__poshtibanThemeMode; vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("the same rules as the live page", () => {
  it("services, addresses and models", () => {
    for (const [id, p] of Object.entries(PROVIDERS)) {
      const row = live.match(new RegExp(`\\n\\s+${id}:\\s+\\{([^\\n]+)\\}`))![1];
      expect([p.format, p.base, p.model]).toEqual(["format", "base", "model"].map((k) => row.match(new RegExp(`${k}: "([^"]*)"`))![1]));
    }
    expect(live).toContain(`const AI_TIMEOUT_MS = ${timing.limit};`);
  });
  it("the stop codes looked for in a photo", () => {
    const list = live.slice(live.indexOf("const knownCodes"), live.indexOf("const findKnownCode"));
    expect([...list.matchAll(/\['([A-Z_]+)'/g)].map((m) => m[1])).toEqual(CODES);
  });
});

describe("own AI key", () => {
  const openWindow = async () => { press(fa["drawer.launcher"]); await top(); press(fa["drawer.settings.menu"]); await waitFor(() => expect(field("ai-key")).not.toBeNull()); return top(); };
  it("the key is saved for this page only: no storage, no service chosen beforehand", async () => {
    await start(); const d = await openWindow(), save = () => within(d).getByRole("button", { name: fa["aisettings.save"] }) as HTMLButtonElement;
    expect(field("ai-provider").value).toBe(""); expect(save().disabled).toBe(true); expect(d.textContent).toContain(fa["aisettings.provider.needed"]);
    expect(field("ai-key").type).toBe("password");
    type("ai-provider", "openai"); expect(field("ai-model").value).toBe(PROVIDERS.openai.model);
    type("ai-key", KEY); fireEvent.click(save());
    await waitFor(() => expect(field("ai-key")).toBeNull());
    expect(ai.provider).toBe("openai"); expect(await screen.findAllByText(fa["aikey.toast.saved"])).not.toHaveLength(0);
    expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.cookie).not.toContain(KEY);
    await openWindow(); expect(field("ai-key").value).toBe("");   // never shown again
  });
  it("another service needs an https address and a model", async () => {
    await start(); const d = await openWindow(), save = within(d).getByRole("button", { name: fa["aisettings.save"] });
    type("ai-provider", "custom"); type("ai-key", KEY); type("ai-base", "http://ai.example"); fireEvent.click(save);
    expect(within(d).getByRole("alert").textContent).toBe(fa["aikey.toast.https"]);
    type("ai-base", "https://ai.example/v1"); fireEvent.click(save);
    expect(within(d).getByRole("alert").textContent).toBe(fa["aikey.toast.model"]);
    expect(ai.provider).toBe("");
  });
  it("an old saved key is never read, and goes away only on request", async () => {
    startServer(); localStorage.clear(); localStorage.setItem("poshtiban_custom_api_key", "old"); const get = vi.spyOn(Storage.prototype, "getItem");
    render(<Root lang="fa" />); const d = await top();
    expect(d.textContent).toContain(fa["aisettings.legacy.text"]);
    fireEvent.click(within(d).getByRole("button", { name: fa["aisettings.legacy.remove"] }));
    expect(localStorage.getItem("poshtiban_consent")).toBeNull(); expect(Object.keys(localStorage)).not.toContain("poshtiban_custom_api_key");
    expect(get.mock.calls.flat()).not.toContain("poshtiban_custom_api_key"); get.mockRestore();
  });
});

describe("answers", () => {
  it("without a key nothing leaves the page and the guide answers", async () => {
    await start(); ask(); expect((await card()).textContent).toContain("صفحه"); expect(posts()).toEqual([]);
  });
  it("with a key the chosen service answers, and its name is shown", async () => {
    await start(); serve({ [OPENAI]: said(ANSWER) }); saveKey({ provider: "openai", model: "m", base: "", key: KEY }); ask();
    const c = await card(); expect(c.textContent).toContain("درایور کارت گرافیک"); expect(c.textContent).toContain("پاسخ هوش مصنوعی: OpenAI");
    const init = posts()[0][1]!; expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${KEY}`); expect(init.credentials).toBe("omit");
    expect(JSON.parse(String(init.body)).messages.at(-1).content).toBe("صفحه آبی می‌دهد");
  });
  it("Claude gets its own format", async () => {
    await start(); serve({ [CLAUDE]: [200, { content: [{ type: "text", text: ANSWER }], stop_reason: "end_turn" }] }); saveKey({ provider: "anthropic", model: "m", base: "", key: KEY }); ask();
    await card(); const h = new Headers(posts()[0][1]!.headers); expect([h.get("x-api-key"), h.get("anthropic-dangerous-direct-browser-access")]).toEqual([KEY, "true"]);
  });
  it.each([
    ["a rejected key", [401, { error: { message: "bad key" } }], "ai.toast.key.rejected"], ["a blocked country", [403, { error: { message: "Country not supported" } }], "ai.note.unreachable"],
    ["an unusable answer", said("Please update the graphics driver and test the memory, then restart the computer."), "ai.toast.answer.refused"], ["a wrong model", [404, { error: { message: "no model" } }], "ai.toast.unreachable"],
  ] as [string, [number, unknown], keyof typeof fa][])("%s: says so, and the guide answers", async (_, reply, text) => {
    await start(); serve({ [OPENAI]: reply }); saveKey({ provider: "openai", model: "m", base: "", key: KEY }); ask();
    const c = await card(); expect(c.textContent).toContain(fa[text]); expect(c.textContent).toContain(fa["ai.badge.placeholder"]); expect(c.textContent).not.toContain("پاسخ هوش مصنوعی");
  });
  it("after an unreachable service it is not asked again until «try again»", async () => {
    await start(); serve({ [OPENAI]: () => Promise.reject(new TypeError("blocked")) }); saveKey({ provider: "openai", model: "m", base: "", key: KEY });
    ask(); await card(); ask("کامپیوتر کند است"); await waitFor(() => expect(document.querySelector(".answer-card")!.textContent).toContain("کند")); expect(posts()).toHaveLength(1);
    serve({ [OPENAI]: said(ANSWER) }); press(fa["ai.note.retry"]); ask(); await waitFor(() => expect(document.querySelector(".answer-card")!.textContent).toContain("پاسخ هوش مصنوعی")); expect(posts()).toHaveLength(2);
  });
  it.each([["the service's own refusal", [200, { choices: [{ message: { refusal: "no" }, finish_reason: "stop" }] }]], ["an answer that asks for a password", said("رمز ویندوز را برای من بفرست تا مشکل را بررسی کنم.")]] as [string, [number, unknown]][])("%s is withheld: no answer, a phone link", async (_, reply) => {
    await start(); serve({ [OPENAI]: reply }); saveKey({ provider: "openai", model: "m", base: "", key: KEY }); ask();
    const c = await card(); expect(c.textContent).toContain(fa["ai.safety.text"]); expect(within(c as HTMLElement).getByRole("link", { name: fa["ai.help.call"] }).getAttribute("href")).toBe("tel:+982188972211"); expect(c.textContent).not.toContain("بفرست تا");
  });
  it("a slow service can be skipped; the guide answers", async () => {
    timing.notice = 5; await start(); serve({ [OPENAI]: () => new Promise<never>(() => undefined) }); saveKey({ provider: "openai", model: "m", base: "", key: KEY }); ask();
    fireEvent.click(await screen.findByRole("button", { name: fa["ai.trying.skip"] })); timing.notice = 3000;
    expect((await card()).textContent).toContain(fa["ai.badge.placeholder"]); expect(screen.queryByText(fa["ai.trying"])).toBeNull();
  });
  it("the chat uses the key too, and sends the earlier questions", async () => {
    await start(); serve({ [OPENAI]: said(ANSWER) }); saveKey({ provider: "openai", model: "m", base: "", key: KEY }); press(fa["drawer.launcher"]);
    const d = await top(), box = () => within(d).getByRole("textbox"), say = (v: string) => { fireEvent.change(box(), { target: { value: v } }); fireEvent.submit(box().closest("form")!); };
    say("صفحه آبی"); await waitFor(() => expect(d.textContent).toContain("پاسخ هوش مصنوعی: OpenAI")); say("بازم نشد"); await waitFor(() => expect(posts()).toHaveLength(2));
    expect(JSON.parse(String(posts()[1][1]!.body)).messages.slice(1).map((m: { role: string }) => m.role)).toEqual(["user", "assistant", "user"]);
  });
});

describe("photo", () => {
  const choose = async (notes = "") => { fireEvent.click(screen.getByRole("radio", { name: fa["ai.tab.vision"] })); fireEvent.change(document.querySelector("input[type=file]")!, { target: { files: [new File(["x"], "bsod.png", { type: "image/png" })] } });
    await screen.findByText(/bsod\.png/); if (notes) type("notes", notes); press(fa["ai.photo.btn"]); };
  it("reads the stop code and adds the guide's answer; the photo stays here", async () => {
    read.mockResolvedValue("Stop code: CRITICAL_PROCESS_DIED"); await start(); await choose();
    const c = await card(); expect(c.textContent).toContain("CRITICAL_PROCESS_DIED"); expect(c.textContent).toContain("محدودیت این نتیجه"); expect(posts()).toEqual([]);
  });
  it("says so when the photo cannot be read, and uses the notes", async () => {
    read.mockRejectedValue(new Error("OCR_LIBRARY_LOAD_FAILED")); await start(); await choose("صفحه آبی با کد MEMORY_MANAGEMENT");
    const c = await card(); expect(c.textContent).toContain(fa["ai.photo.nokey"]); expect(c.textContent).toContain(fa["ai.ocr.loadfailed"]);
  });
  it("with a key the photo goes to the chosen service", async () => {
    await start(); serve({ [OPENAI]: said(ANSWER) }); saveKey({ provider: "openai", model: "m", base: "", key: KEY }); await choose(); await card();
    expect(JSON.parse(String(posts()[0][1]!.body)).messages.at(-1).content[1].image_url.url).toBe("data:image/png;base64,QUJD"); expect(read).not.toHaveBeenCalled();
  });
  it("a withheld photo answer is not replaced by photo reading", async () => {
    await start(); serve({ [OPENAI]: [200, { choices: [{ message: { content: "" }, finish_reason: "content_filter" }] }] }); saveKey({ provider: "openai", model: "m", base: "", key: KEY }); await choose();
    expect((await card()).textContent).toContain(fa["ai.safety.text"]); expect(read).not.toHaveBeenCalled();
  });
  it("a code from the notes is never called read from the photo", () => {
    const t = (k: string) => k; expect(report(t, "", "WHEA UNCORRECTABLE ERROR", false)).toContain("ai.ocr.r.notes.code"); expect(report(t, "WHEA_UNCORRECTABLE-ERROR", "", false)).toContain("ai.ocr.r.image.code"); expect(report(t, "", "", true)).toContain("ai.ocr.r.noocr.code");
  });
});

describe("cookie settings", () => {
  const record = () => JSON.parse(localStorage.getItem("poshtiban_consent")!);
  it("refusing stores only the choice, also after a theme and language change", async () => {
    await start(); press(fa["consent.btn.essential"]); press(new RegExp(fa["theme.label"].split("{")[0].trim())); press("English"); await screen.findByText(en["help.title"]);
    expect(Object.keys(localStorage)).toEqual(["poshtiban_consent"]); expect(record()).toMatchObject({ v: "2026-10-30", prefs: false });
  });
  it("a yes keeps language and a chosen theme, under today's names", async () => {
    await start(); press(fa["consent.btn.acceptall"]); expect(localStorage.getItem("poshtiban_theme")).toBeNull();   // nobody chose a theme yet: it goes on following the device
    press(new RegExp(fa["theme.label"].split("{")[0].trim())); expect([localStorage.getItem("poshtiban_theme"), localStorage.getItem("poshtiban_lang")]).toEqual(["dark", "fa"]);
  });
  it("a choice made on today's page still counts; one for older texts is asked again", async () => {
    await start(JSON.stringify({ v: "2026-10-30", region: "other", prefs: true, at: "x" })); expect(screen.queryByRole("region", { name: fa["consent.title"] })).toBeNull(); cleanup(); vi.unstubAllGlobals();
    await start(JSON.stringify({ v: "2025-01-01", region: "other", prefs: true, at: "x" })); expect(screen.getByRole("region", { name: fa["consent.title"] })).not.toBeNull();
  });
  it("the footer opens the settings with the present choice, and a no removes what was kept", async () => {
    localStorage.clear(); await start(JSON.stringify({ v: "2026-10-30", region: "other", prefs: true, at: "x" })); localStorage.setItem("poshtiban_theme", "dark"); press(fa["footer.cookie.settings"]);
    const d = await top(), sw = await within(d).findByRole("switch", { name: fa["consent.prefs.title"] }) as HTMLInputElement; await waitFor(() => expect(sw.checked || sw.getAttribute("aria-checked") === "true").toBe(true));
    fireEvent.click(sw); fireEvent.click(within(d).getByRole("button", { name: fa["consent.save"] }));
    await waitFor(() => expect(document.querySelector("dialog[open]")).toBeNull()); expect(record().prefs).toBe(false); expect(localStorage.getItem("poshtiban_theme")).toBeNull();
    expect(await screen.findByText(fa["consent.toast.essential"])).not.toBeNull();
  });
  it.each([["America/New_York", "us", "consent.btn.ok"], ["Europe/Athens", "eu", "consent.btn.acceptall"]] as const)("the wording follows the region: %s", async (zone, region, accept) => {
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: zone } as Intl.ResolvedDateTimeFormatOptions); await start(); vi.restoreAllMocks();
    const box = screen.getByRole("region", { name: fa["consent.title"] }); expect(box.textContent).toContain(fa[`consent.banner.${region}`]); expect(within(box).getByRole("button", { name: fa[accept] })).not.toBeNull();
  });
});

it("the buy buttons open the credit page in the portal, with the plan chosen", async () => {
  await start(); const hrefs = [...document.querySelectorAll<HTMLAnchorElement>("#plans a")].map((a) => a.getAttribute("href"));
  expect(hrefs).toEqual(["?", "?plan=home&", "?plan=office&"].map((q) => `http://127.0.0.1:5173/customer/credits${q}lang=fa`));
});
