import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { api, ApiError, faDigits, latinDigits } from "../api";
import { DOCS, errorText, itemLabel, STATUS } from "../fa";
import { Markdown } from "../components/Markdown";
import { SignUp } from "../pages/SignUp";

describe("honest wording", () => {
  it("never claims identity verification", () => {
    const all = [...Object.values(STATUS), ...Object.values(DOCS)].join(" ");
    expect(all).not.toMatch(/احراز هویت|هویت احراز|هویت تأیید/);
    expect(STATUS.approved).toContain("مدارک توسط مدیر بررسی شد");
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
});
