import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";
import { puzzleResponse } from "./hcPuzzle";

const CUSTOMER = { id: "c1", email: "09120000000@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false };
const S = (id: string, group: string, name: string, credits: number | null, place = "any") => ({ id, group, name, about: null, credits, place });
let list: object | null, answer: [number, object], posts: Record<string, unknown>[], asked: number;

beforeEach(() => {
  posts = []; asked = 0; answer = [201, { code: "PC-1" }];
  list = { creditToman: 7000, services: [S("win", "windows", "نصب ویندوز", 90, "in_person"), S("off", "software", "آفیس", 30), S("mail", "software", "ایمیل", 30), S("net", "network", "اینترنت", 45), S("file", "files", "بازیابی", null, "office")] };
  globalThis.fetch = vi.fn(async (u: string, init?: RequestInit) => {
    const url = String(u);
    if (url === "/api/human-check") return puzzleResponse();
    if (url === "/api/services") asked++;
    if (init?.method === "POST") posts.push(JSON.parse(String(init.body)));
    const [status, out]: [number, unknown] = init?.method === "POST" ? answer : url === "/api/me" ? [200, CUSTOMER] : url === "/api/services" ? (list ? [200, list] : [500, {}])
      : url === "/api/customer/me" ? [200, { name: "سارا", phone: "09120000000", contactMethod: "phone", address: "تهران، خیابان آزادی", devices: [] }]
      : url === "/api/customer/credit-check" ? [200, { available: 50, freeUrgent: false, paying: false }]
      : url === "/api/office-days" ? [200, { days: [{ day: "2026-12-26", slots: [0, 1] }] }] : [404, {}];
    return new Response(JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
const show = (p = "/dashboard/my/new") => render(<SessionProvider><MemoryRouter initialEntries={[p]}><App /></MemoryRouter></SessionProvider>);
const box = (name: string | RegExp) => screen.getByRole("checkbox", { name, hidden: true }) as HTMLInputElement;
const tick = (name: string | RegExp) => fireEvent.click(box(name));
const send = async () => { fireEvent.click(screen.getByRole("button", { name: "ثبت درخواست" })); await waitFor(() => expect(posts).toHaveLength(1)); return posts[0]; };
const UNKNOWN = "نمی‌دانم، بررسی کنید";

describe("choosing services on a new request", () => {
  it("starts at «نمی‌دانم»; a choice takes its place, and pressing it clears the choices", async () => {
    show();
    await screen.findByText("آفیس");
    expect(box(UNKNOWN).checked).toBe(true);
    tick("آفیس");
    expect(box(UNKNOWN).checked).toBe(false);
    tick(UNKNOWN);
    expect([box(UNKNOWN).checked, box("آفیس").checked]).toEqual([true, false]);
    tick(/اجازه می‌دهم/);
    expect(await send()).toMatchObject({ type: "remote", services: [] });
    expect(posts[0]).not.toHaveProperty("category");
  });
  it("the number, the total and what is missing; sending stays possible", async () => {
    show();
    await screen.findByText("آفیس");
    tick("آفیس"); tick("اینترنت");
    fireEvent.change(screen.getByLabelText("تعداد: آفیس"), { target: { value: "3" } });
    expect(screen.getByText("جمع: ۱۳۵ اعتبار (۹۴۵٬۰۰۰ تومان).")).toBeTruthy();
    expect(await screen.findByText(/الان ۸۵ اعتبار کم داری/)).toBeTruthy();
    tick(/اجازه می‌دهم/);
    expect(await send()).toMatchObject({ services: [{ id: "off", count: 3 }, { id: "net", count: 1 }] });
  });
  it("in-person services are locked in a remote request; the button moves over with the choices, and back loses nothing", async () => {
    show();
    await screen.findByText("آفیس");
    tick("آفیس");
    expect(box(/نصب ویندوز/).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "درخواست حضوری می‌دهم: نصب ویندوز", hidden: true }));
    expect((screen.getByRole("radio", { name: "حضوری" }) as HTMLInputElement).checked).toBe(true);
    expect([box(/نصب ویندوز/).checked, box("آفیس").checked]).toEqual([true, true]);
    fireEvent.click(screen.getByRole("radio", { name: "ریموت" }));
    expect([box(/نصب ویندوز/).checked, box("آفیس").checked]).toEqual([false, true]);
    expect(screen.getByText("جمع: ۳۰ اعتبار (۲۱۰٬۰۰۰ تومان).")).toBeTruthy();
    tick(/اجازه می‌دهم/);
    expect(await send()).toMatchObject({ services: [{ id: "off", count: 1 }] });
  });
  it("an office-only service locks the home visit, also one chosen before", async () => {
    show("/dashboard/my/new?type=onsite");
    await screen.findByText("آفیس");
    fireEvent.click(screen.getByRole("radio", { name: "کارشناس پیش من بیاید" }));
    tick(/بازیابی/);
    expect((screen.getByRole("radio", { name: "کارشناس پیش من بیاید" }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("این کار فقط در دفتر انجام می‌شود.")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "شنبه ۵ دی" }));
    const body = await send();
    expect(body).toMatchObject({ visitChoice: "office", services: [{ id: "file", count: 1 }] });
    expect(body.address).toBeUndefined();
  });
  it("ten at most", async () => {
    list = { creditToman: 7000, services: [...Array.from({ length: 11 }, (_, i) => S(`s${i}`, "software", `کار ${i}`, 10)), S("loc", "hardware", "در محل", 10, "in_person")] };
    show();
    await screen.findByText("کار 0");
    for (let i = 0; i < 10; i++) tick(`کار ${i}`);
    expect([box("کار 10").disabled, box("کار 9").disabled]).toEqual([true, false]);
    expect(screen.getByText("بیشتر از ۱۰ خدمت هم‌زمان نمی‌شود.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^درخواست حضوری می‌دهم/, hidden: true })); // moves over, but an eleventh is not chosen
    expect((screen.getByRole("radio", { name: "حضوری" }) as HTMLInputElement).checked).toBe(true);
    expect(box(/^در محل/).checked).toBe(false);
  });
  it("a service's credits times its number stay under what the server takes", async () => {
    list = { creditToman: 7000, services: [S("big", "software", "بزرگ", 1000)] };
    show();
    await screen.findByText("بزرگ");
    tick("بزرگ");
    expect(within(screen.getByLabelText("تعداد: بزرگ")).getAllByRole("option")).toHaveLength(3);
  });
  it("no list: only the first option, and the request still goes", async () => {
    list = null;
    show();
    expect(await screen.findByRole("checkbox", { name: UNKNOWN })).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "چه کاری لازم داری؟" })).getAllByRole("checkbox")).toHaveLength(1);
    tick(/اجازه می‌دهم/);
    expect(await send()).toMatchObject({ services: [] });
  });
  it("a service that was withdrawn meanwhile: said, and the list is read again", async () => {
    show();
    await screen.findByText("آفیس");
    tick("آفیس"); tick(/اجازه می‌دهم/);
    answer = [400, { message: "INVALID_SERVICES" }];
    list = { creditToman: 7000, services: [S("net", "network", "اینترنت", 45)] };
    await send();
    expect((await screen.findByRole("alert")).textContent).toContain("دوباره انتخاب کن");
    await waitFor(() => expect(screen.queryByText("آفیس")).toBeNull());
    expect([asked, box(UNKNOWN).checked]).toEqual([2, true]);
  });
});
