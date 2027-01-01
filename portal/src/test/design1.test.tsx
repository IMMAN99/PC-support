import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FULL } from "./perms";
import { MemoryRouter, useNavigate } from "react-router";
import { App, titleFor } from "../App";
import { SessionProvider } from "../session";
import { StatusBadge, useConfirm } from "../components/ui";

const ME = { id: "a1", email: "admin@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true };
function serve(me: object | null, extra: Record<string, unknown> = {}) {
  globalThis.fetch = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.endsWith("/api/me")) return me ? new Response(JSON.stringify(me), { status: 200 }) : new Response("{}", { status: 401 });
    if (u.endsWith("/api/me/permissions")) return new Response(JSON.stringify(FULL), { status: 200 });
    for (const [k, v] of Object.entries(extra)) if (u.includes(k)) return new Response(JSON.stringify(v), { status: 200 });
    if (u.endsWith("/search")) return new Response(JSON.stringify({ items: [], nextCursor: null, total: 0, mode: "all" }), { status: 200 });
    return new Response("[]", { status: 200 });
  }) as unknown as typeof fetch;
}
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);

describe("StatusBadge (DES-27)", () => {
  it("uses one tone per status, in every domain, with the word shown", () => {
    const cases: [Parameters<typeof StatusBadge>[0]["domain"], string, string, string][] = [
      ["request", "new", "tone-new", "در صف"], ["request", "in_progress", "tone-work", "در حال انجام"], ["request", "waiting_customer", "tone-wait", "منتظر مشتری"],
      ["request", "appointment_scheduled", "tone-appt", "نوبت حضوری"], ["request", "resolved", "tone-ok", "تمام شد"], ["request", "cancelled", "tone-cancel", "لغو شد"],
      ["request", "escalated", "tone-bad", "ارجاع به کارشناس ارشد"], ["customer", "resolved", "tone-ok", "تمام شد"],
      ["application", "rejected", "tone-bad", "رد شد"], ["application", "under_review", "tone-work", "در حال بررسی"],
      ["leave", "pending", "tone-wait", "در انتظار تأیید"], ["change", "approved", "tone-ok", "تأیید شد"],
    ];
    for (const [domain, status, cls, text] of cases) {
      const { unmount } = render(<StatusBadge domain={domain} status={status} />);
      expect(screen.getByText(text)).toHaveClass("badge", cls);
      unmount();
    }
  });
});

describe("useConfirm / dialog (DES-31)", () => {
  function Host({ onDone }: { onDone: (v: boolean) => void }) {
    const { confirm, dialog } = useConfirm();
    return <main><button onClick={async () => onDone(await confirm({ title: "حذف شود؟", message: "پیام", confirmLabel: "حذف", destructive: true }))}>باز کن</button>{dialog}</main>;
  }
  it("focuses the safe button, resolves true on confirm, false on cancel, Escape and backdrop; restores focus", async () => {
    const done = vi.fn();
    render(<Host onDone={done} />);
    const trigger = screen.getByRole("button", { name: "باز کن" });
    trigger.focus();
    fireEvent.click(trigger);
    const dlg = await screen.findByRole("alertdialog", { name: "حذف شود؟" });
    expect(within(dlg).getByRole("button", { name: "انصراف" })).toHaveFocus();
    expect(within(dlg).getByRole("button", { name: "حذف" })).toHaveClass("btn-danger");
    fireEvent.keyDown(dlg, { key: "Escape" });
    await waitFor(() => expect(done).toHaveBeenLastCalledWith(false));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "حذف" }));
    await waitFor(() => expect(done).toHaveBeenLastCalledWith(true));
    fireEvent.click(trigger);
    fireEvent.click((await screen.findByRole("alertdialog")).parentElement!);
    await waitFor(() => expect(done).toHaveBeenLastCalledWith(false));
  });
});

describe("route titles, skip link, focus (PA11Y-02)", () => {
  it("gives every route its own Persian title", () => {
    const paths = ["/login", "/setup", "/welcome", "/recover", "/reset", "/policy/privacy", "/dashboard/apply", "/dashboard/tech", "/dashboard/tech/requests/x", "/dashboard/tech/leave",
      "/dashboard/my/info", "/dashboard/office", "/dashboard/office/applications/x", "/dashboard/office/admins", "/dashboard/office/audit", "/dashboard/office/outbox", "/dashboard/office/requests", "/dashboard/office/requests/x",
      "/dashboard/office/change-requests", "/dashboard/office/change-requests/x", "/dashboard/office/leave", "/dashboard/my/info", "/dashboard/my", "/dashboard/my/new", "/dashboard/my/requests/PC-X", "/dashboard/my/info"];
    const titles = paths.map(titleFor);
    expect(titles.every((t) => t.endsWith(" | پشتیبان پی‌سی") && !t.startsWith("صفحه پیدا نشد"))).toBe(true);
    expect(new Set(titles).size).toBeGreaterThan(23);   // «اطلاعات من» is shared by design (3 roles)
    expect(titleFor("/nope")).toBe("صفحه پیدا نشد | پشتیبان پی‌سی");
  });

  it("sets the title, offers a skip link, and moves focus to the heading after navigation", async () => {
    serve(ME);
    show("/dashboard/office/requests");
    expect(document.title).toBe("درخواست‌های مشتری | پشتیبان پی‌سی");
    const skip = screen.getByRole("link", { name: "رفتن به محتوا" });
    fireEvent.click(skip);
    expect(document.querySelector("main")).toHaveFocus();
    fireEvent.click(await screen.findByRole("button", { name: "منو" }));
    const link = [...document.querySelectorAll("#adminMenu a")].find((a) => a.textContent === "گزارش فعالیت")!;
    await act(async () => { fireEvent.click(link); });
    await waitFor(() => expect(document.title).toBe("گزارش فعالیت | پشتیبان پی‌سی"));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
  });
  it("moves focus to the heading on Back to the first page too, but not on the first load", async () => {
    serve(null);
    const Go = () => { const go = useNavigate(); return <><button onClick={() => go("/recover")}>go</button><button onClick={() => go(-1)}>back</button></>; };
    render(<SessionProvider><MemoryRouter initialEntries={["/login"]}><App /><Go /></MemoryRouter></SessionProvider>);
    await screen.findByRole("heading", { level: 1 });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(document.body).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "go" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
    fireEvent.click(screen.getByRole("button", { name: "back" }));
    await waitFor(() => expect(document.title).toContain("ورود"));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
  });
});

describe("phone menu (DES-33)", () => {
  it("groups the admin links, shows counts, marks the active page and has a backdrop that closes it", async () => {
    serve(ME, { "/api/admin/requests?status=new": [{}, {}, {}] });
    show("/dashboard/office/requests");
    fireEvent.click(await screen.findByRole("button", { name: "منو" }));
    const menu = document.getElementById("adminMenu")!;
    expect([...menu.querySelectorAll("details > summary")].map((g) => g.firstChild!.textContent)).toEqual(["حساب من", "کار", "مالی", "رشد", "افراد", "سیستم"]);
    expect(menu.querySelectorAll("a")).toHaveLength(27);
    await waitFor(() => expect(menu.querySelector(".menu-count")).toHaveTextContent("۳"));
    expect(menu.querySelector("a.active")).toHaveTextContent("درخواست‌های مشتری");
    expect(menu.lastElementChild).toHaveTextContent("خروج");
    fireEvent.click(screen.getByRole("button", { name: "بستن منو" }));
    expect(screen.getByRole("button", { name: "منو" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "بستن منو" })).toBeNull();
  });
});

describe("header (DES-28)", () => {
  it("shows the new-request CTA for customers and the online count when the server gives one", async () => {
    serve({ ...ME, role: "customer", name: "سارا" }, { "/api/presence": { online: 3 } });
    show("/dashboard/my");
    expect((await screen.findAllByRole("link", { name: "درخواست جدید" }))[0]).toHaveClass("hdr-cta");
    expect(await screen.findByText("۳ آنلاین")).toHaveClass("pill-online");
  });
});

describe("technician action bar (DES-34)", () => {
  const TECH = { id: "t1", email: "t@example.test", name: "سارا", role: "technician", isSenior: false, twoFactorEnabled: false, applicationStatus: "approved" };
  const detail = { id: "x", code: "PC-AAA111", type: "remote", status: "in_progress", category: "شبکه", os: null, tool: null, description: "d", customerName: "علی", hasPhone: false,
    contactMethod: null, preferredDate: null, preferredSlot: null, visitChoice: null, address: null, escalationNote: null, appointmentKind: null, appointmentAt: null,
    appointmentNote: null, publicNote: null, closingNote: null, waitingSince: null, isSample: false, createdAt: "2026-11-01T08:00:00Z", assignee: null, events: [] };
  it("keeps the primary action in the bar and the rest behind «بیشتر»; cancel opens its panel", async () => {
    serve(TECH, { "/api/requests/x": detail });
    show("/dashboard/tech/requests/x");
    const more = await screen.findByRole("button", { name: /بیشتر/ });
    const sheet = document.getElementById("actionsMore")!;
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(sheet).toHaveAttribute("data-open", "false");
    expect(document.querySelector(".actions-main")).toContainElement(screen.getByRole("button", { name: "تمام شد" }));
    for (const n of ["منتظر مشتری", "ارجاع به کارشناس ارشد", "لغو"]) expect(sheet).toContainElement(screen.getByRole("button", { name: n }));
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(sheet).toHaveAttribute("data-open", "true");
    fireEvent.click(screen.getByRole("button", { name: "لغو" }));
    expect(await screen.findByRole("heading", { name: "لغو درخواست: یادداشت لازم است" })).toBeInTheDocument();   // DES-14: the panel replaced the dialog
    expect(screen.getByText("در حال انجام", { selector: ".badge" })).toHaveClass("tone-work");
  });
});
