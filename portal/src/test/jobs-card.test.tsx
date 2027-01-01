import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { MemoryRouter } from "react-router";
import * as server from "../../../backend/src/policy/jobs";
import { JobsCard } from "../components/JobsCard";
import { checksThemselves, DEPARTMENTS } from "../jobs";

const STAFF = [{ userId: "a1", name: "مدیر", isOwner: false, isAdmin: true, jobs: [] as string[] }, { userId: "o1", name: "مالک", isOwner: true, isAdmin: true, jobs: [] }, { userId: "s1", name: "سارا", isOwner: false, isAdmin: false, jobs: ["leave.view"] }];
let put: { url: string; body: unknown }[] = [], staff = STAFF;
function serve(answer: { status: number; message?: string } = { status: 204 }) {
  put = []; staff = STAFF;
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") return new Response(JSON.stringify(staff));
    const body = JSON.parse(String(init.body)); put.push({ url: String(url), body });
    if (answer.status === 204) staff = STAFF.map((s) => (s.userId === "s1" ? { ...s, isAdmin: body.admin, jobs: body.jobs } : s));
    return new Response(answer.status === 204 ? null : JSON.stringify({ statusCode: answer.status, message: answer.message }), { status: answer.status });
  }) as unknown as typeof fetch;
}
async function open(owner = false) {
  render(<MemoryRouter><JobsCard meId="a1" owner={owner} /></MemoryRouter>);
  await screen.findByRole("option", { name: "سارا" });
  fireEvent.change(screen.getByLabelText("نفر"), { target: { value: "s1" } });
}
const part = (name: string) => [...document.querySelectorAll<HTMLElement>("details")].find((d) => d.querySelector("summary")!.textContent!.startsWith(name))!;
const box = (dept: string, name: string | RegExp) => within(part(dept)).getByLabelText<HTMLInputElement>(name);
const HR = "منابع انسانی", MONEY = "مالی", MANAGER = /مدیر این بخش/;
const save = (reason = "پوشش شیفت") => { fireEvent.change(screen.getByLabelText("دلیل"), { target: { value: reason } }); fireEvent.click(screen.getByRole("button", { name: "ذخیره" })); };

describe("the list here and the server's", () => {
  it("the same departments, jobs in the same order, and what comes with them", () => {
    expect(DEPARTMENTS.map((d) => [d.id, d.jobs.map(([j]) => j)])).toEqual(Object.entries(server.DEPARTMENTS).map(([id, jobs]) => [id, Object.keys(jobs)]));
    for (const d of DEPARTMENTS) for (const [job, text, needs = []] of d.jobs) {
      expect(text).toMatch(/[آ-ی]/);
      const opens = Object.entries(server.DEPARTMENTS).flatMap(([, jobs]) => Object.keys(jobs)).filter((j) => j !== job && server.actionsOf([job]).has(j as never));
      expect([...needs].sort(), job).toEqual(opens.sort());
    }
  });
  it("the same pairs that check each other", () => {
    const all = DEPARTMENTS.flatMap((d) => d.jobs.map(([j]) => j));
    for (const a of all) for (const b of all) expect(checksThemselves([a, b]), `${a} ${b}`).toBe(server.pairsHeld([a, b]).length > 0);
  });
});

describe("«دسترسی‌ها»", () => {
  it("shows what the person has, with counts, and saves the change next to what was shown", async () => {
    serve(); await open();
    expect([...document.querySelectorAll("summary")].map((s) => s.textContent)).toEqual(["منابع انسانی۱ از ۸", "درخواست و پشتیبانی۰ از ۸", "مالی۰ از ۱۹", "رشد۰ از ۲", "فنی۰ از ۴"]);
    fireEvent.click(box(HR, "دیدن درخواست‌های اصلاح"));
    fireEvent.click(box("رشد", "دیدن آمار درخواست‌ها"));
    save();
    expect(await screen.findByRole("status")).toHaveTextContent("دسترسی‌ها ذخیره شد.");
    expect(put).toEqual([{ url: "/api/admin/staff/s1/jobs", body: { admin: false, jobs: ["leave.view", "change_requests.view", "stats.view"], was: { admin: false, jobs: ["leave.view"] }, reason: "پوشش شیفت" } }]);
    fireEvent.click(box(HR, "دیدن درخواست‌های اصلاح")); save();
    await waitFor(() => expect(put).toHaveLength(2));
    expect(put[1].body).toMatchObject({ jobs: ["leave.view", "stats.view"], was: { jobs: ["leave.view", "change_requests.view", "stats.view"] } });
  });
  it("a job brings what it needs, ticked and locked, and says so", async () => {
    serve(); await open();
    fireEvent.click(box(HR, "تصمیم دربارهٔ درخواست همکاری"));
    expect(box(HR, "دیدن درخواست‌های همکاری").checked && box(HR, "دیدن درخواست‌های همکاری").disabled).toBe(true);
    expect(part(HR)).toHaveTextContent("کارهای قفل‌شده همراه یک کار دیگر می‌آیند.");
    expect(part(HR).querySelector("summary")).toHaveTextContent("۳ از ۸");
    fireEvent.click(box(HR, "تصمیم دربارهٔ درخواست همکاری"));
    expect(box(HR, "دیدن درخواست‌های همکاری").checked).toBe(false);
    expect(box(HR, "دیدن مرخصی‌ها").checked).toBe(true);
  });
  it("a manager has the whole department, locked, and nothing of the others", async () => {
    serve(); await open();
    fireEvent.click(box(HR, MANAGER));
    const boxes = [...part(HR).querySelectorAll<HTMLInputElement>("input")];
    expect(boxes.every((b) => b.checked)).toBe(true);
    expect(boxes.map((b) => b.disabled)).toEqual([false, ...Array(8).fill(true)]);
    expect(part(HR).querySelector("summary")).toHaveTextContent("مدیر این بخش");
    expect(part(MONEY).querySelectorAll("input:checked")).toHaveLength(0);
  });
  it("two jobs that check each other: a note, not for the manager", async () => {
    serve(); await open();
    fireEvent.click(box(MONEY, "آماده‌کردن برداشت مشتری"));
    expect(screen.queryByText(/همدیگر را کنترل/)).toBeNull();
    fireEvent.click(box(MONEY, "تأیید برداشت مشتری"));
    expect(screen.getByText(/همدیگر را کنترل/)).toBeInTheDocument();
    fireEvent.click(box(MONEY, MANAGER));
    expect(screen.queryByText(/همدیگر را کنترل/)).toBeNull();
  });
  it("only an owner changes «مدیر کل»; nobody picks themselves or an owner", async () => {
    serve(); await open();
    expect(screen.getByLabelText("مدیر کل")).toBeDisabled();
    expect(screen.getByRole("option", { name: "مدیر (خودت)" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "مالک (مالک)" })).toBeDisabled();
  });
  it("an owner may", async () => {
    serve(); await open(true);
    fireEvent.click(screen.getByLabelText("مدیر کل")); save();
    await waitFor(() => expect(put[0]?.body).toMatchObject({ admin: true, was: { admin: false } }));
  });
  it("changed by somebody else meanwhile: says so and shows what is true now", async () => {
    serve({ status: 409, message: "CHANGED_MEANWHILE" }); await open();
    fireEvent.click(box(HR, "دیدن درخواست‌های اصلاح"));
    staff = STAFF.map((s) => (s.userId === "s1" ? { ...s, jobs: ["stats.view"] } : s));
    save();
    expect(await screen.findByRole("alert")).toHaveTextContent("دسترسی‌های این نفر همین حالا عوض شد");
    expect(box("رشد", "دیدن آمار درخواست‌ها").checked).toBe(true);
    expect(box(HR, "دیدن درخواست‌های اصلاح").checked).toBe(false);
  });
  it("the reason written for one person doesn't stay for the next, and nobody else can be picked while saving", async () => {
    serve(); await open();
    let answer!: (r: Response) => void;
    const plain = globalThis.fetch;
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => (init?.method === "PUT" ? new Promise<Response>((r) => { answer = r; }) : plain(url, init))) as unknown as typeof fetch;
    save("برای سارا");
    await waitFor(() => expect(screen.getByLabelText("نفر")).toBeDisabled());
    expect(box(HR, "دیدن مرخصی‌ها")).toBeDisabled();
    answer(new Response(JSON.stringify({ message: "LAST_MD" }), { status: 409 }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText("دلیل")).toHaveValue("برای سارا");
    fireEvent.change(screen.getByLabelText("نفر"), { target: { value: "" } });
    expect(screen.getByLabelText("دلیل")).toHaveValue("");
  });
  it("the server's refusal in words", async () => {
    serve({ status: 403, message: "POLICY_DENIED:strict-pairing" }); await open(); save();
    expect(await screen.findByRole("alert")).toHaveTextContent("نباید با یک نفر باشند");
  });
  it("axe finds nothing with every department open", async () => {
    serve(); await open();
    document.querySelectorAll("details").forEach((d) => { d.open = true; });
    const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });
});
