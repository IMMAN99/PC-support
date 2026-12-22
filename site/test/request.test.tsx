// @vitest-environment jsdom
// The remote request against a pretend server (server.ts).
import "./setup";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fa from "../src/copy.fa.json";
import { call, errorKey } from "../src/api";
import { Root } from "../src/root";
import { field, presence, ready, sent, serve, startServer, top, user, type Reply } from "./server";

beforeEach(startServer);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const form = () => document.querySelector<HTMLFormElement>("#remote-form")!;
const type = (id: string, value: string) => fireEvent.change(field(id), { target: { value } });
async function start(fill = true) {
  render(<Root lang="fa" />);
  await ready();
  fireEvent.click(screen.getAllByRole("button", { name: fa["header.remote.long"] })[0]);
  await top(); await waitFor(() => expect(form()).not.toBeNull());
  if (fill) { type("remote-name", "سارا محمدی"); type("remote-phone", "۰۹۱۲۱۲۳۴۵۶۷"); type("remote-problem", "صدا قطع شده"); fireEvent.click(field("remote-consent")); }
}
const submit = () => fireEvent.submit(form());
const codeForm = () => waitFor(() => { const f = document.querySelector<HTMLFormElement>("#code-form"); if (!f) throw new Error("no code window"); return f; });
const alertText = () => form().querySelector("[role=alert]")!.textContent;

it("a signed-in customer: the request goes out as the technician's page expects it, after the human check, and shows its code", async () => {
  serve({ "/api/auth/get-session": [200, { user }] });
  await start(false);
  await waitFor(() => expect(field("remote-phone").value).toBe("۰۹۱۲۱۲۳۴۵۶۷"));
  expect(field("remote-phone").readOnly).toBe(true); expect(field("remote-name").value).toBe("سارا محمدی");
  type("remote-problem", "صدا قطع شده"); fireEvent.click(field("remote-consent")); submit();
  await screen.findByText("PC-ABC234");
  const [{ body, human }] = sent("/api/requests"), { clientKey, ...rest } = body!;
  expect(rest).toEqual({ type: "remote", name: "سارا محمدی", phone: "09121234567", os: "ویندوز ۱۰ / ۱۱", category: "خطاهای ویندوز و صفحهٔ آبی", tool: "anydesk", contactMethod: "phone", consent: true, description: "صدا قطع شده" });
  expect(clientKey).toMatch(/^[A-Za-z0-9-]{8,64}$/); expect(human!.number).toBe(3);
  expect(screen.queryByText(fa["rform.done.panel"])).toBeNull();
});

it("a new customer: SMS code, then the same request again, then the new panel is announced", async () => {
  serve({ "/api/requests": [[401, { message: "PHONE_CODE_REQUIRED" }], [201, { code: "PC-ABC234" }]] });
  await start(); submit();
  const f = await codeForm();
  await waitFor(() => expect(sent("/api/auth/phone-number/send-otp")[0]).toMatchObject({ body: { phoneNumber: "09121234567" }, human: { number: 3 } }));
  type("code-input", "۱۲۳۴۵۶"); fireEvent.submit(f);
  await screen.findByText("PC-ABC234");
  expect(sent("/api/auth/phone-number/verify")[0].body).toEqual({ phoneNumber: "09121234567", code: "123456" });
  const [a, b] = sent("/api/requests"); expect(b.body).toEqual(a.body);
  expect(screen.getByText(fa["rform.done.panel"])).toBeTruthy();
});

describe("the code window", () => {
  const open = async () => { serve({ "/api/requests": [[401, { message: "PHONE_CODE_REQUIRED" }], [201, { code: "PC-ABC234" }]] }); await start(); submit(); return codeForm(); };
  const says = (f: HTMLElement, text: string) => waitFor(() => expect(f.querySelector("[role=alert]")!.textContent).toBe(text));
  it("a wrong code says so and keeps the window; a short one is not even sent", async () => {
    serve({ "/api/auth/phone-number/verify": [400, { message: "INVALID_OTP" }] });
    const f = await open();
    type("code-input", "123"); fireEvent.submit(f); await says(f, fa["phonecode.wrong"]); expect(sent("/api/auth/phone-number/verify")).toHaveLength(0);
    type("code-input", "123456"); fireEvent.submit(f); await says(f, fa["phonecode.wrong"]); expect(sent("/api/requests")).toHaveLength(1);
  });
  it("too many tries: says so and lets a new code be asked for at once", async () => {
    serve({ "/api/auth/phone-number/verify": [403, {}] });
    const f = await open(), again = () => within(f).getByRole("button", { name: /ارسال دوباره/ }) as HTMLButtonElement;
    await waitFor(() => expect(again().disabled).toBe(true));
    type("code-input", "123456"); fireEvent.submit(f); await says(f, fa["phonecode.toomany"]); await waitFor(() => expect(again().disabled).toBe(false));
  });
  it("already signed in elsewhere (403 and a session): the request goes on", async () => {
    serve({ "/api/auth/phone-number/verify": [403, {}] });
    const f = await open(); serve({ "/api/auth/get-session": [200, { user }] });
    type("code-input", "123456"); fireEvent.submit(f);
    await screen.findByText("PC-ABC234"); expect(screen.queryByText(fa["rform.done.panel"])).toBeNull();
  });
  it("the SMS limit and a server fault have their own words", async () => {
    serve({ "/api/auth/phone-number/send-otp": [429, {}] });
    const f = await open(); await says(f, fa["phonecode.toomany"]);
    serve({ "/api/auth/phone-number/verify": [500, {}] });
    type("code-input", "123456"); fireEvent.submit(f); await says(f, fa["api.error.unavailable"]);
  });
  it("closing it sends nothing and keeps the form", async () => {
    const f = await open(); fireEvent.click(within(f).getByRole("button", { name: fa["phonecode.edit"] }));
    await waitFor(() => expect(document.querySelector("#code-form")).toBeNull());
    expect(sent("/api/requests")).toHaveLength(1); expect(field("remote-problem").value).toBe("صدا قطع شده"); expect(alertText()).toBe("");
  });
});

describe("failures never look like success and keep the text", () => {
  it.each<[string, Reply, string]>([
    ["no connection", () => Promise.reject(new TypeError("Failed to fetch")), "api.error.connection"], ["a server fault", [500, {}], "api.error.unavailable"], ["too many requests", [429, {}], "api.error.busy"],
    ["a success without a code", [201, {}], "api.error.generic"], ["the human check refused twice", [400, { message: "HUMAN_CHECK_FAILED" }], "humancheck.failed"],
  ])("%s", async (_, reply, key) => {
    const shown = vi.spyOn(Element.prototype, "scrollIntoView");
    serve({ "/api/requests": reply });
    await start(); submit();
    await waitFor(() => expect(alertText()).toBe(fa[key as keyof typeof fa]));
    expect(field("remote-problem").value).toBe("صدا قطع شده"); expect(document.body.textContent).not.toContain(fa["rform.done.title"]);
    await waitFor(() => expect(shown.mock.contexts.at(-1)).toBe(form().querySelector("[role=alert]")));   // the button is always in view, the message may not be
  });
  it("the same form again keeps its key, so the server makes one request; a changed form gets a new one", async () => {
    serve({ "/api/requests": [[500, {}], [500, {}], [500, {}]] });
    await start(); submit(); await waitFor(() => expect(sent("/api/requests")).toHaveLength(1)); await waitFor(() => expect(alertText()).not.toBe(""));
    submit(); await waitFor(() => expect(sent("/api/requests")).toHaveLength(2)); await waitFor(() => expect(alertText()).not.toBe(""));
    type("remote-problem", "چیز دیگر"); submit(); await waitFor(() => expect(sent("/api/requests")).toHaveLength(3));
    const [a, b, c] = sent("/api/requests").map((x) => x.body!.clientKey); expect(b).toBe(a); expect(c).not.toBe(a);
  });
  it("wrong fields are named beside them, the first gets the focus, and nothing is sent", async () => {
    await start(false); submit();
    expect(["remote-name", "remote-phone", "remote-consent"].map((id) => document.getElementById(field(id).getAttribute("aria-describedby")!)!.textContent)).toEqual([fa["rform.error.name"], fa["form.phone.invalid"], fa["rform.error.consent"]]);
    expect(document.activeElement).toBe(field("remote-name")); expect(sent("/api/requests")).toHaveLength(0);
  });
});

describe("the urgent choice", () => {
  it("shows its fee and time only while a technician is free, and is sent", async () => {
    await start(); expect(form().textContent).toContain("۳۰ اعتبار، کارشناس تا ۱۵ دقیقه"); fireEvent.click(field("remote-urgent")); 
    serve({ "/api/auth/get-session": [200, { user }] }); submit();
    await screen.findByText(/کارشناس تا ۱۵ دقیقه با تو تماس می‌گیرد/); expect(sent("/api/requests")[0].body!.urgent).toBe(true);
  });
  it("is not offered when nobody is free", async () => { serve({ "/api/presence": [200, { ...presence, freeNow: 0 }] }); await start(); expect(field("remote-urgent")).toBeNull(); });
  it("without enough credit: buy, or send without it", async () => {
    serve({ "/api/requests": [[400, { message: "NOT_ENOUGH_CREDITS" }], [201, { code: "PC-ABC234" }]] });
    await start(); fireEvent.click(field("remote-urgent")); submit();
    await screen.findByText(fa["rform.urgent.short"]); fireEvent.click(screen.getByRole("button", { name: fa["rform.urgent.without"] }));
    await screen.findByText("PC-ABC234"); expect(sent("/api/requests")[1].body!.urgent).toBeUndefined();
  });
});

it("signing out clears the number and name the session filled in, not what the visitor typed", async () => {
  serve({ "/api/auth/get-session": [200, { user }] });
  await start(false); await waitFor(() => expect(field("remote-phone").value).not.toBe(""));
  type("remote-problem", "صدا قطع شده"); fireEvent.click(within(form()).getByRole("button", { name: fa["rform.customer.signout"] }));
  await waitFor(() => expect(field("remote-phone").value).toBe("")); expect([field("remote-name").value, field("remote-problem").value]).toEqual(["", "صدا قطع شده"]);
});

it("error rules are the live page's own (assets/js/site/app.js)", () => {
  const src = readFileSync("../assets/js/site/app.js", "utf8"), a = src.indexOf("const API_CODE_KEYS"), b = src.indexOf("/* w2:helpers:end */");
  const live = vm.runInNewContext(`const K = (k) => k;\n${src.slice(a, b)}\n(r, e) => apiErrorMessageKey(apiResult(r, e))`) as typeof errorKey;
  const data = [undefined, null, "x", {}, ...["PHONE_CODE_REQUIRED", "NOT_FOUND", "CUSTOMERS_ONLY", "NOT_ENOUGH_CREDITS", "HUMAN_CHECK_FAILED", "toString", "OTHER"].map((message) => ({ message }))];
  for (const d of data) for (let status = 100; status < 600; status++) expect(errorKey({ status, data: d } as never), `${status} ${JSON.stringify(d)}`).toBe(live({ status, data: d } as never));
  for (const e of [{ timedOut: true }, { aborted: true }, { networkError: true }, { networkError: true, offlineHint: true }, {}]) expect(errorKey(null, e)).toBe(live(null, e));
});

it("gives up after 10 seconds without an answer, and says so", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("fetch", (_: string, o: RequestInit) => new Promise((_, no) => o.signal!.addEventListener("abort", () => no(new DOMException("", "AbortError")))));
    const failed = call("/api/presence").then(() => null, (e) => errorKey(null, e));
    await vi.advanceTimersByTimeAsync(9_900); expect(await Promise.race([failed, "waiting"])).toBe("waiting");
    await vi.advanceTimersByTimeAsync(200); expect(await failed).toBe("api.error.timeout");
  } finally { vi.useRealTimers(); }
});

it("from the success page the request can be tracked at once", async () => {
  serve({ "/api/requests/track": [200, { status: "new", publicNote: null, appointment: null, urgentUntil: null, urgentMissed: false }] });
  await start(); submit(); await screen.findByText("PC-ABC234"); fireEvent.click(screen.getByRole("button", { name: fa["rform.done.track"] }));
  await waitFor(() => expect(document.querySelector("#track-form .flag")?.textContent).toBe(fa["track.status.new"]));
  expect(sent("/api/requests/track")[0].body).toEqual({ code: "PC-ABC234", last4: "4567" });
});
