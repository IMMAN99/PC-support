// @vitest-environment jsdom
// Booking, tracking, sign-in and what the server says about technicians, against a pretend server (server.ts).
import "./setup";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fa from "../src/copy.fa.json";
import { dateText } from "../src/logic";
import { Root } from "../src/root";
import { field, presence, ready, sent, serve, startServer, top, user, type Reply } from "./server";

const NOW = Date.parse("2026-12-23T10:00+03:30");   // a Wednesday morning in Tehran
beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }); startServer(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const press = (name: string | RegExp, d: HTMLElement = document.body) => fireEvent.click(within(d).getAllByRole("button", { name })[0]);
const type = (id: string, value: string) => fireEvent.change(field(id), { target: { value } });
const fee = "هزینهٔ آمدن کارشناس ۵۰ اعتبار (۳۵۰٬۰۰۰ تومان) است";

async function book({ visit = false, other = false } = {}) {
  render(<Root lang="fa" />); await ready();
  press(fa["office.book"]); const d = await top();
  await waitFor(() => expect(field("book-ssd")).not.toBeNull());
  fireEvent.click(field("book-ssd")); if (other) { fireEvent.click(field("book-other")); type("book-other-text", "کابل شکسته"); }
  if (visit) { fireEvent.click(within(d).getByRole("radio", { name: fa["booking.where.visit"] })); await waitFor(() => expect(field("book-address")).not.toBeNull()); type("book-address", "تهران، میدان فاطمی"); }
  return d;
}
async function finish(d: HTMLElement) {
  press(fa["booking.step1.next"], d); await within(d).findByText(fa["booking.step2.title"]);
  press(fa["booking.step2.next"], d); await waitFor(() => expect(field("book-name")).not.toBeNull());
  if (!field("book-phone").readOnly) { type("book-name", "سارا محمدی"); type("book-phone", "09121234567"); }
  type("book-model", "لپ‌تاپ ۱۵ اینچی"); for (const k of ["charger", "backup", "passwords"]) fireEvent.click(field(`book-${k}`));
  fireEvent.submit(document.querySelector("#book-form")!);
}

describe("booking", () => {
  it("bringing the device: the first open day is chosen, and the request goes out in the staff's words", async () => {
    const d = await book({ other: true }); expect(d.textContent).not.toContain("۵۰ اعتبار");
    await finish(d); await screen.findByText("PC-ABC234");
    const { clientKey, ...body } = sent("/api/requests")[0].body!; expect(clientKey).toBeTruthy();
    expect(body).toEqual({ type: "onsite", name: "سارا محمدی", phone: "09121234567", category: "ارتقای SSD، کار دیگر", description: "دستگاه: لپ‌تاپ ۱۵ اینچی\nتوضیح: کابل شکسته",
      preferredDate: dateText(NOW), preferredSlot: "۱۰:۰۰ الی ۱۳:۰۰", visitChoice: "office" });
    expect(d.textContent).toContain(fa["booking.success.office"]); expect(d.textContent).toContain(fa["booking.done.office.address"]);
  });
  it("a home visit: the fee and its rules show before anything is sent, and again in the summary", async () => {
    const d = await book({ visit: true }); expect(d.textContent).toContain(fee); expect(within(d).getByRole("link", { name: fa["booking.visit.buy"] }).getAttribute("href")).toBe("http://127.0.0.1:5173/customer/credits?lang=fa");
    expect(sent("/api/requests")).toHaveLength(0);
    press(fa["booking.step1.next"], d); await within(d).findByText(fa["booking.step2.title"]); press(fa["booking.step2.next"], d);
    await waitFor(() => expect(d.textContent).toContain("۵۰ اعتبار برای آمدن کارشناس")); press(fa["booking.step3.back"], d); await within(d).findByText(fa["booking.step2.title"]);
    press(fa["booking.step2.back"], d); await finish(d); await screen.findByText("PC-ABC234");
    expect(sent("/api/requests")[0].body).toMatchObject({ visitChoice: "visit", address: "تهران، میدان فاطمی" }); expect(d.textContent).toContain(fa["booking.success.visit"]);
  });
  it("not enough credit: says so, keeps the form, no success", async () => {
    serve({ "/api/requests": [409, { message: "NOT_ENOUGH_CREDITS" }] });
    const d = await book({ visit: true }); await finish(d);
    await waitFor(() => expect(d.querySelector("[role=alert]")!.textContent).toBe(fa["api.error.notEnoughCredits"])); expect(field("book-name").value).toBe("سارا محمدی"); expect(d.textContent).not.toContain(fa["booking.done.title"]);
  });
  it("after 13:00 only the afternoon is left today; after 17:00 the next open day is chosen", async () => {
    vi.setSystemTime(Date.parse("2026-12-23T13:30+03:30")); let d = await book(); await finish(d); await screen.findByText("PC-ABC234");
    expect(sent("/api/requests")[0].body).toMatchObject({ preferredDate: "چهارشنبه، ۲ دی ۱۴۰۵", preferredSlot: "۱۴:۰۰ الی ۱۷:۰۰" });
    cleanup(); vi.setSystemTime(Date.parse("2026-12-23T18:00+03:30")); startServer(); d = await book(); await finish(d); await screen.findByText("PC-ABC234");
    expect(sent("/api/requests")[0].body).toMatchObject({ preferredDate: "شنبه، ۵ دی ۱۴۰۵", preferredSlot: "۱۰:۰۰ الی ۱۳:۰۰" });
  });
});

describe("tracking", () => {
  const track = async (r: Reply, code = " pc-7k3qx9 ", last = "۴۵۶۷") => {
    serve({ "/api/requests/track": r }); render(<Root lang="fa" />); await ready(); press(fa["header.track.aria"]); const d = await top();
    await waitFor(() => expect(field("track-code")).not.toBeNull()); type("track-code", code); type("track-last4", last); fireEvent.submit(document.querySelector("#track-form")!); return d;
  };
  const found = { status: "in_progress", publicNote: "منتظر قطعه‌ایم", appointment: null, urgentUntil: null, urgentMissed: false };
  it("shows status, step and note; the code may be typed in any case and digits", async () => {
    const d = await track([200, found]); await waitFor(() => expect(d.querySelector(".flag")?.textContent).toBe(fa["track.status.inprogress"]));
    expect(sent("/api/requests/track")[0]).toMatchObject({ body: { code: "PC-7K3QX9", last4: "4567" }, human: { number: 3 } });
    expect(d.textContent).toContain("درخواست PC-7K3QX9"); expect(d.textContent).toContain("منتظر قطعه‌ایم"); expect(d.querySelector("[aria-current=step]")!.textContent).toBe(fa["track.step.label3"]);
  });
  it("an appointment shows its day, hour and place in Tehran time", async () => {
    const d = await track([200, { ...found, status: "appointment_scheduled", appointment: { kind: "onsite", at: "2026-12-26T08:00:00Z" } }]);
    await waitFor(() => expect(d.textContent).toMatch(/مراجعهٔ کارشناس · شنبه ۵ دی · ۱۱:۳۰/));
  });
  it("urgent: until when, or that the fee comes back", async () => {
    let d = await track([200, { ...found, status: "new", urgentUntil: "2026-12-23T06:45:00Z" }]); await waitFor(() => expect(d.textContent).toContain("تا ساعت ۱۰:۱۵ پاسخ می‌گیری")); cleanup();
    startServer(); d = await track([200, { ...found, status: "new", urgentMissed: true }]); await waitFor(() => expect(d.textContent).toContain(fa["track.urgent.missed"]));
  });
  it.each<[string, Reply, string]>([["unknown code", [404, { message: "NOT_FOUND" }], "track.notfound.text"], ["server fault", [500, {}], "track.error.unreachable"], ["no connection", () => Promise.reject(new TypeError("x")), "track.error.unreachable"],
    ["too many tries", [429, {}], "api.error.busy"], ["a status we do not know", [200, { ...found, status: "odd" }], "track.notfound.text"]])("%s", async (_, r, key) => {
    const d = await track(r); await waitFor(() => expect(d.textContent).toContain(fa[key as keyof typeof fa]));
  });
  it("says what is missing before asking the server", async () => {
    const d = await track([200, found], "", "12"); await within(d).findByText(fa["track.toast.code"]); type("track-code", "PC-7K3QX9"); fireEvent.submit(document.querySelector("#track-form")!);
    await within(d).findByText(fa["track.toast.last4"]); expect(sent("/api/requests/track")).toHaveLength(0);
  });
  it("from the success page: opens with the code and number filled in, and looks at once", async () => {
    serve({ "/api/requests/track": [200, found] }); const d = await book(); await finish(d); await screen.findByText("PC-ABC234"); press(fa["booking.done.track"], d);
    await waitFor(() => expect(document.querySelector("#track-form .flag")?.textContent).toBe(fa["track.status.inprogress"])); expect(sent("/api/requests/track")[0].body).toEqual({ code: "PC-ABC234", last4: "4567" });
  });
});

describe("sign-in and status", () => {
  it("signed out: three ways into the portal, and «همکاری با ما» in the footer", async () => {
    render(<Root lang="fa" />); await ready(); press(fa["login.label"]); const d = await top();
    await waitFor(() => expect(within(d).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/customer/signin", "/signin", "/signup"].map((p) => `http://127.0.0.1:5173${p}?lang=fa`)));
    expect(within(document.querySelector("footer")!).getByRole("link", { name: fa["footer.join"], hidden: true }).getAttribute("href")).toBe("http://127.0.0.1:5173/signup?lang=fa");
  });
  it("signed in: the name, the panel, and signing out", async () => {
    serve({ "/api/auth/get-session": [200, { user }] }); render(<Root lang="fa" />);
    fireEvent.click((await screen.findAllByRole("button", { name: "سارا محمدی" }))[0]); const d = await top();
    expect((await within(d).findByRole("link", { name: fa["login.panel"] })).getAttribute("href")).toBe("http://127.0.0.1:5173/customer?lang=fa"); press(fa["rform.customer.signout"], d);
    await waitFor(() => expect(screen.queryAllByRole("button", { name: "سارا محمدی", hidden: true })).toHaveLength(0)); expect(sent("/api/auth/sign-out")).toHaveLength(1);
  });
  it("technicians online, nobody online, and unknown; and the office hours of this minute", async () => {
    const hero = () => document.getElementById("top")!.textContent, view = () => render(<Root lang="fa" />);
    view(); await waitFor(() => expect(hero()).toContain("۲ کارشناس آنلاین")); expect(hero()).toContain(fa["office.status.open"]); expect(document.getElementById("office")!.textContent).toContain(fa["office.status.until"]); cleanup();
    startServer(); serve({ "/api/presence": [200, { ...presence, online: 0 }] }); vi.setSystemTime(Date.parse("2026-12-23T18:00+03:30")); view(); await waitFor(() => expect(hero()).toContain(fa["presence.long.offline"])); expect(hero()).toContain("شنبه ساعت ۱۰:۰۰ باز می‌شود"); cleanup();
    startServer(); serve({ "/api/presence": [500, {}] }); view(); await ready(); expect(hero()).toContain(fa["presence.sub.unknown"]);
  });
});
