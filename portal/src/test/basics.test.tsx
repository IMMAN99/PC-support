import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { api, ApiError, faDigits, latinDigits } from "../api";
import { DOCS, errorText, itemLabel, STATUS } from "../fa";
import { Markdown } from "../components/Markdown";
import { puzzleResponse } from "./hcPuzzle";
import { SignUp } from "../pages/SignUp";
import { SignIn } from "../pages/SignIn";

describe("honest wording", () => {
  it("never claims identity verification", () => {
    const all = [...Object.values(STATUS), ...Object.values(DOCS)].join(" ");
    expect(all).not.toMatch(/احراز هویت|هویت احراز|هویت تأیید/);
    expect(STATUS.approved).toContain("مدارک توسط مدیر بررسی شد");
  });
  it("a wrong username reads like a wrong email (no hint which one exists)", () => {
    expect(errorText("INVALID_USERNAME_OR_PASSWORD")).toBe(errorText("INVALID_EMAIL_OR_PASSWORD"));
  });
  it("maps server codes and falls back to a generic line", () => {
    expect(errorText("EMAIL_IN_USE")).toContain("قبلاً");
    expect(errorText("REAPPLY_AFTER:2026-11-18T00:00:00.000Z")).toContain("۳۰ روز");
    expect(errorText("SOMETHING_NEW", 500)).toBe("کاری که خواستی انجام نشد؛ دوباره امتحان کن.");
    expect(errorText("X", 429)).toContain("یک دقیقه");
    expect(itemLabel("doc:criminal_record")).toBe(DOCS.criminal_record);
  });
});

describe("digits", () => {
  it("converts Persian and Arabic digits for phone numbers and codes", () => {
    expect(latinDigits("۰۹۱۲۳۴۵۶۷۸۹")).toBe("09123456789");
    expect(latinDigits("٠١٢")).toBe("012");
    expect(faDigits(2026)).toBe("۲۰۲۶");
  });
});

describe("api()", () => {
  it("throws ApiError with the server's message code and status", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ message: "NOT_EDITABLE_NOW" }), { status: 403 })) as typeof fetch;
    await expect(api("/api/x")).rejects.toMatchObject({ status: 403, code: "NOT_EDITABLE_NOW" });
    await expect(api("/api/x")).rejects.toBeInstanceOf(ApiError);
  });
  it("prefers Better Auth's code over its English message (wrong password)", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ message: "Invalid email or password", code: "INVALID_EMAIL_OR_PASSWORD" }), { status: 401 })) as typeof fetch;
    await expect(api("/api/auth/sign-in/email")).rejects.toMatchObject({ status: 401, code: "INVALID_EMAIL_OR_PASSWORD" });
  });
  it("sends JSON with credentials", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 200 }));
    globalThis.fetch = f as unknown as typeof fetch;
    await api("/api/y", { method: "POST", json: { a: 1 } });
    expect(f).toHaveBeenCalledWith("/api/y", expect.objectContaining({ credentials: "include", body: '{"a":1}' }));
  });
});

describe("Markdown", () => {
  it("renders headings, lists and bold without injecting HTML", () => {
    const { container } = render(<Markdown text={"# عنوان\n- یک **مهم**\n<img src=x onerror=alert(1)>"} />);
    expect(container.querySelector("h2")?.textContent).toBe("عنوان");
    expect(container.querySelector("strong")?.textContent).toBe("مهم");
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("SignUp page", () => {
  it("requires both policy checkboxes and links to the drafts", () => {
    render(<MemoryRouter><SignUp /></MemoryRouter>);
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    boxes.forEach((b) => expect(b).toBeRequired());
    expect(screen.getByRole("link", { name: "شرایط همکاری کارشناس‌ها" })).toHaveAttribute("href", "/policy/terms");
    expect(screen.getByRole("link", { name: "اطلاعیهٔ حریم خصوصی" })).toHaveAttribute("href", "/policy/privacy");
  });
  it("after sign-up asks to open the emailed link and signs nobody in", async () => {
    const f = vi.fn(async (url: string) => String(url) === "/api/human-check" ? puzzleResponse() : new Response(JSON.stringify({ ok: true }), { status: 201 }));
    globalThis.fetch = f as unknown as typeof fetch;
    render(<MemoryRouter><SignUp /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/نام و نام خانوادگی/), { target: { value: "سارا محمدی" } });
    fireEvent.change(screen.getByLabelText("ایمیل"), { target: { value: "sara@example.test" } });
    fireEvent.change(screen.getByLabelText("نام کاربری"), { target: { value: "sara_k" } });
    fireEvent.change(screen.getByLabelText(/رمز عبور/), { target: { value: "correct-horse-battery-staple" } });
    screen.getAllByRole("checkbox").forEach((b) => fireEvent.click(b));
    fireEvent.click(screen.getByRole("button", { name: "ساخت حساب" }));
    expect(await screen.findByRole("heading", { name: "ایمیلت را باز کن" })).toBeInTheDocument();
    expect(screen.getByText("sara@example.test")).toBeInTheDocument();
    expect(f.mock.calls.some(([u]) => String(u).includes("sign-in"))).toBe(false);
  });
  it("asks for a username and never checks it while typing (S-06)", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ message: "USERNAME_IS_ALREADY_TAKEN", statusCode: 400 }), { status: 400 }));
    globalThis.fetch = f as unknown as typeof fetch;
    render(<MemoryRouter><SignUp /></MemoryRouter>);
    const field = screen.getByLabelText("نام کاربری");
    expect(field).toBeRequired();
    fireEvent.change(field, { target: { value: "sara_k" } });
    await new Promise((r) => setTimeout(r, 600));
    expect(f).not.toHaveBeenCalled();
  });
});

describe("SignIn page", () => {
  async function signInWith(value: string) {
    const f = vi.fn(async () => new Response(JSON.stringify({ twoFactorRedirect: true }), { status: 200 }));
    globalThis.fetch = f as unknown as typeof fetch;
    render(<MemoryRouter><SignIn /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText("ایمیل یا نام کاربری"), { target: { value } });
    fireEvent.change(screen.getByLabelText("رمز عبور"), { target: { value: "correct-horse-battery-staple" } });
    fireEvent.click(screen.getByRole("button", { name: "ورود" }));
    await waitFor(() => expect(f).toHaveBeenCalled());
    return f.mock.calls[0] as unknown as [string, RequestInit];
  }
  it("a username signs in by username", async () => {
    const [url, init] = await signInWith("sara_k");
    expect(url).toBe("/api/auth/sign-in/username");
    expect(JSON.parse(String(init.body))).toEqual({ username: "sara_k", password: "correct-horse-battery-staple" });
  });
  it("an email signs in by email", async () => {
    const [url, init] = await signInWith("a@b.example");
    expect(url).toBe("/api/auth/sign-in/email");
    expect(JSON.parse(String(init.body))).toEqual({ email: "a@b.example", password: "correct-horse-battery-staple" });
  });
});
