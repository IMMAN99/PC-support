import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { TechnicianHome } from "../pages/TechnicianHome";
import { App } from "../App";
import { SessionProvider } from "../session";
import { Apply } from "../pages/Apply";
import { AUDIT_ACTIONS, AUDIT_LABEL, errorText } from "../fa";
import { exampleDate, isoToJalali, jalaliToIso, latinDigits } from "../api";

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const QUEUE = { isSenior: false, waiting: [], escalated: [], mine: null, appointments: [] };

describe("error codes", () => {
  it("maps the real second-step and backup-code server codes", () => {
    expect(errorText("INVALID_CODE", 401)).toBe("کد ورود دومرحله‌ای درست نیست.");
    expect(errorText("INVALID_BACKUP_CODE", 401)).toBe("کد پشتیبان درست نیست.");
  });
});

describe("audit labels", () => {
  it("every filter action has a Persian label", () => {
    expect(AUDIT_ACTIONS.filter((a) => !AUDIT_LABEL[a])).toEqual([]);
    expect(AUDIT_LABEL["auth.second_step_ok"]).toBeTruthy();
  });
});

describe("date example", () => {
  it("is tomorrow, a real Jalali date, in Persian digits", () => {
    const now = Date.parse("2026-12-03T10:00:00Z");
    expect(exampleDate(now)).toBe("۱۴۰۵/۰۹/۱۳");
    expect(jalaliToIso(latinDigits(exampleDate(now)))).toBe("2026-12-04");
    expect(isoToJalali("2026-12-04")).toBe("1405/09/13");
  });
});

describe("queue poll failures", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("keeps the rows and shows an error when a later poll fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    globalThis.fetch = vi.fn(async (url: string) => {
      if (String(url).endsWith("/api/queue")) return n++ === 0
        ? json({ ...QUEUE, waiting: [{ id: "r1", code: "PC-AAA111", type: "remote", createdAt: new Date().toISOString(), description: "x" }] })
        : json({ message: "BOOM" }, 500);
      return json({ available: false, onLeaveUntil: null });
    }) as unknown as typeof fetch;
    render(<MemoryRouter><TechnicianHome /></MemoryRouter>);
    await screen.findByText("PC-AAA111");
    await act(async () => { await vi.advanceTimersByTimeAsync(15_100); });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("PC-AAA111")).toBeInTheDocument();
  });

  it("a 401 poll refreshes the session", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0, me = 0;
    globalThis.fetch = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.endsWith("/api/queue")) return n++ === 0 ? json(QUEUE) : json({ message: "UNAUTHORIZED" }, 401);
      if (u.endsWith("/api/me")) { me++; return json({ message: "UNAUTHORIZED" }, 401); }
      return json({ available: false, onLeaveUntil: null });
    }) as unknown as typeof fetch;
    render(<SessionProvider><MemoryRouter><TechnicianHome /></MemoryRouter></SessionProvider>);
    await screen.findByText("درخواستی در صف نیست.");
    const before = me;
    await act(async () => { await vi.advanceTimersByTimeAsync(15_100); });
    await waitFor(() => expect(me).toBeGreaterThan(before));
  });
});

describe("signed-in visitor on /signin", () => {
  it("goes to the home page", async () => {
    globalThis.fetch = vi.fn(async (url: string) => String(url) === "/api/me"
      ? json({ id: "u", email: "c@x.ir", name: "c", role: "customer", isSenior: false, twoFactorEnabled: false, username: null, displayUsername: null, phoneNumber: null, applicationStatus: null })
      : json({})) as unknown as typeof fetch;
    render(<SessionProvider><MemoryRouter initialEntries={["/signin"]}><App /></MemoryRouter></SessionProvider>);
    await waitFor(() => expect(screen.queryByText("ورود با ایمیل یا نام کاربری")).toBeNull());
  });
});

describe("sign-out heartbeat", () => {
  it("is skipped for customers", async () => {
    const f = vi.fn(async (url: string) => String(url) === "/api/me"
      ? json({ id: "u", email: "c@x.ir", name: "c", role: "customer", isSenior: false, twoFactorEnabled: false, username: null, displayUsername: null, phoneNumber: null, applicationStatus: null })
      : json({}));
    globalThis.fetch = f as unknown as typeof fetch;
    const { useSession } = await import("../session");
    function Btn() { const { signOut, me } = useSession(); return me ? <button onClick={() => void signOut()}>out</button> : null; }
    render(<SessionProvider><Btn /></SessionProvider>);
    fireEvent.click(await screen.findByText("out"));
    await waitFor(() => expect(f.mock.calls.some(([u]) => String(u).endsWith("/api/auth/sign-out"))).toBe(true));
    expect(f.mock.calls.some(([u]) => String(u).includes("heartbeat"))).toBe(false);
  });
});

describe("years of experience", () => {
  it("accepts Persian digits as text", async () => {
    globalThis.fetch = vi.fn(async (url: string) => String(url) === "/api/me"
      ? json({ id: "u", email: "t@x.ir", name: "t", role: "technician", isSenior: false, twoFactorEnabled: false, username: null, displayUsername: null, phoneNumber: null, applicationStatus: "draft" })
      : json({ status: "draft", profile: null, documents: [], declarations: [], missing: ["profile"], requiredDocuments: [], requestedItems: [], contact: { name: "t", email: "t@x.ir", emailVerified: true, phoneNumber: null, phoneNumberVerified: false } })) as unknown as typeof fetch;
    render(<SessionProvider><MemoryRouter><Apply /></MemoryRouter></SessionProvider>);
    const input = await screen.findByLabelText(/چند سال سابقهٔ کار داری/) as HTMLInputElement;
    expect(input.type).toBe("text");
    fireEvent.change(input, { target: { value: "۱۲" } });
    expect(input.value).toBe("۱۲");
  });
});
