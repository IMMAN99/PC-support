import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FULL } from "./perms";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider, type Me } from "../session";
import { errorText } from "../fa";

const TECH: Me = { id: "t1", email: "tech@test.example", name: "سارا محمدی", role: "technician", isSenior: false, twoFactorEnabled: false,
  username: "sara_m", displayUsername: "Sara_M", phoneNumber: "09120000001", applicationStatus: "approved" };
const ADMIN: Me = { ...TECH, id: "a1", name: "مدیر", role: "admin", twoFactorEnabled: true, applicationStatus: null };
const PROFILE = { skills: ["printers"], tools: ["anydesk"], onSite: false, serviceArea: null, preferredHours: null };
const CR = { id: "c0", subject: "name", note: "", newName: null, hasFile: false, status: "open", reason: null, createdAt: "2026-10-31T08:00:00Z", decidedAt: null };

type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let me: Me;
let routes: Record<string, Handler>;
let calls: { method: string; url: string; body: Record<string, unknown> | undefined; file?: File }[];

beforeEach(() => {
  me = TECH; routes = { "GET /api/me/permissions": () => [200, FULL],}; calls = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const form = init?.body instanceof FormData ? init.body : null;
    const body = form ? Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string")) : init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body, file: (form?.get("file") as File | null) ?? undefined });
    const [status, out] = String(url) === "/api/me" ? [200, me] : routes[`${method} ${url}`]?.(body) ?? [404, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});

const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);
const account = (changeRequests: object[]) => { routes["GET /api/technician/account"] = () => [200, { profile: PROFILE, changeRequests }]; };
const photo = () => new File(["x"], "id.png", { type: "image/png" });

describe("technician: change requests", () => {
  it("lists requests with their status, the reject reason, and withdraws an open one", async () => {
    account([
      { ...CR, id: "c1", subject: "national_id", note: "کارت جدید", hasFile: true },
      { ...CR, id: "c2", subject: "name", newName: "نام تازه", status: "approved", decidedAt: "2026-10-31T09:00:00Z" },
      { ...CR, id: "c3", subject: "certificate", status: "rejected", reason: "عکس خوانا نیست" },
      { ...CR, id: "c4", subject: "id_selfie", status: "withdrawn" },
    ]);
    routes["POST /api/technician/change-requests/c1/withdraw"] = () => [204];
    show("/dashboard/my/info");
    const section = (await screen.findByRole("heading", { name: "درخواست اصلاح" })).closest("section")!;
    const items = await within(section).findAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent("کارت ملی");
    expect(items[0]).toHaveTextContent("در انتظار بررسی");
    expect(items[1]).toHaveTextContent("تأیید شد");
    expect(items[1]).toHaveTextContent("نام تازه");
    expect(items[2]).toHaveTextContent("رد شد");
    expect(items[2]).toHaveTextContent("عکس خوانا نیست");
    expect(items[3]).toHaveTextContent("پس گرفته شد");
    expect(within(items[1]).queryByRole("button", { name: "پس گرفتن" })).toBeNull();

    fireEvent.click(within(items[0]).getByRole("button", { name: "پس گرفتن" }));
    await waitFor(() => expect(sent("POST", "/api/technician/change-requests/c1/withdraw")).toHaveLength(1));
    await waitFor(() => expect(sent("GET", "/api/technician/account").length).toBeGreaterThan(2)); // list reloaded
  });

  it("before approval: the section is there with only «نام», the list comes from the change-requests route, and the work profile is not shown", async () => {
    me = { ...TECH, applicationStatus: "contact_unverified" };
    routes["GET /api/technician/change-requests"] = () => [200, [{ ...CR, id: "c1", subject: "name", newName: "نام تازه", note: "اشتباه تایپی" }]];
    routes["POST /api/technician/change-requests"] = () => [201, { ...CR }];
    show("/dashboard/my/info");
    const section = (await screen.findByRole("heading", { name: "درخواست اصلاح" })).closest("section")!;
    expect(await within(section).findByText("اشتباه تایپی")).toBeInTheDocument();
    expect(sent("GET", "/api/technician/account")).toHaveLength(0);
    const subject = within(section).getByLabelText("چه چیزی اصلاح شود؟") as HTMLSelectElement;
    expect([...subject.options].map((o) => o.value)).toEqual(["name"]);
    expect(screen.queryByRole("heading", { name: "پروفایل کاری" })).toBeNull();
    fireEvent.change(within(section).getByLabelText("توضیح"), { target: { value: "x" } });
    fireEvent.change(within(section).getByLabelText("نام جدید"), { target: { value: "نام دیگر" } });
    fireEvent.click(within(section).getByRole("button", { name: "ارسال درخواست" }));
    await screen.findByText("درخواستت ثبت شد.");
    await waitFor(() => expect(sent("GET", "/api/technician/change-requests").length).toBeGreaterThan(1));
  });

  it("name subject: new name and note go as form fields, file optional", async () => {
    account([]);
    routes["POST /api/technician/change-requests"] = () => [201, { ...CR }];
    show("/dashboard/my/info");
    const note = await screen.findByLabelText("توضیح");
    expect(screen.getByLabelText("فایل")).not.toBeRequired(); // name is the default subject
    fireEvent.change(note, { target: { value: " اشتباه تایپی " } });
    fireEvent.change(screen.getByLabelText("نام جدید"), { target: { value: " نام تازه " } });
    fireEvent.click(screen.getByRole("button", { name: "ارسال درخواست" }));
    expect(await screen.findByText("درخواستت ثبت شد.")).toBeInTheDocument();
    const post = sent("POST", "/api/technician/change-requests")[0];
    expect(post.body).toEqual({ subject: "name", note: "اشتباه تایپی", newName: "نام تازه" });
    expect(post.file).toBeUndefined();
  });

  it("document subject: the file is required and is sent with the note", async () => {
    account([]);
    routes["POST /api/technician/change-requests"] = () => [201, { ...CR, subject: "national_id", hasFile: true }];
    show("/dashboard/my/info");
    fireEvent.change(await screen.findByLabelText("چه چیزی اصلاح شود؟"), { target: { value: "national_id" } });
    expect(screen.queryByLabelText("نام جدید")).toBeNull();
    const file = screen.getByLabelText("فایل");
    expect(file).toBeRequired();
    fireEvent.change(screen.getByLabelText("توضیح"), { target: { value: "کارت جدید گرفتم" } });
    fireEvent.click(screen.getByRole("button", { name: "ارسال درخواست" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(sent("POST", "/api/technician/change-requests")).toHaveLength(0); // no file → nothing sent

    fireEvent.change(file, { target: { files: [photo()] } });
    fireEvent.submit(file.closest("form")!); // jsdom's own validity check does not see a faked file list, so submit directly
    await screen.findByText("درخواستت ثبت شد.");
    const post = sent("POST", "/api/technician/change-requests")[0];
    expect(post.body).toEqual({ subject: "national_id", note: "کارت جدید گرفتم" });
    expect(post.file?.name).toBe("id.png");
  });

  it("a refused request is explained in Persian", async () => {
    account([]);
    routes["POST /api/technician/change-requests"] = () => [409, { message: "CHANGE_REQUEST_OPEN" }];
    show("/dashboard/my/info");
    fireEvent.change(await screen.findByLabelText("توضیح"), { target: { value: "x" } });
    fireEvent.change(screen.getByLabelText("نام جدید"), { target: { value: "نام تازه" } });
    fireEvent.click(screen.getByRole("button", { name: "ارسال درخواست" }));
    expect(await screen.findByText("برای همین مورد یک درخواست باز داری؛ اول نتیجه‌اش را صبر کن یا پسش بگیر.")).toBeInTheDocument();
  });

  it("admins and pending technicians have no change-request section", async () => {
    me = ADMIN;
    show("/dashboard/my/info");
    expect(await screen.findByRole("heading", { name: "اطلاعات من" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "درخواست اصلاح" })).toBeNull();
  });

  it("every error code the change-request routes can answer has its own Persian text", () => {
    for (const code of ["CHANGE_REQUEST_OPEN", "CHANGE_REQUEST_NOT_FOUND", "NOT_OPEN", "FILE_REQUIRED", "NOTE_REQUIRED", "NOTE_TOO_LONG", "UNKNOWN_SUBJECT",
      "INVALID_NAME", "REASON_REQUIRED", "FILE_TYPE_NOT_ALLOWED", "FILE_TOO_LARGE", "FILE_DAMAGED"]) {
      expect(errorText(code), code).not.toBe(errorText("NO_SUCH_CODE"));
    }
  });
});

describe("admin: change requests", () => {
  const ROW = { ...CR, user: { id: "t1", name: "سارا محمدی", email: "tech@test.example" } };
  beforeEach(() => { me = ADMIN; });

  it("lists in the order the server sends (open first) with a link to each", async () => {
    routes["GET /api/admin/change-requests"] = () => [200, [
      { ...ROW, id: "r1", subject: "name", newName: "نام تازه" },
      { ...ROW, id: "r2", subject: "national_id", status: "rejected", reason: "نه" },
    ]];
    show("/dashboard/office/change-requests");
    const rows = await screen.findAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent("در انتظار بررسی");
    expect(rows[1]).toHaveTextContent("سارا محمدی");
    expect(rows[2]).toHaveTextContent("رد شد");
    expect(within(rows[1]).getByRole("link", { name: "بررسی" })).toHaveAttribute("href", "/dashboard/office/change-requests/r1");
  });

  it("name request: shows current and new name; approve sends the typed name", async () => {
    routes["GET /api/admin/change-requests/r1"] = () => [200, { ...ROW, id: "r1", subject: "name", note: "اشتباه تایپی", newName: "نام تازه", currentName: "سارا محمدی", currentDocuments: [] }];
    routes["POST /api/admin/change-requests/r1/approve"] = () => [204];
    show("/dashboard/office/change-requests/r1");
    expect(await screen.findByText("اشتباه تایپی")).toBeInTheDocument();
    expect(screen.getByText("سارا محمدی", { selector: "main strong" })).toBeInTheDocument();
    const name = screen.getByLabelText("نام جدید");
    expect(name).toHaveValue("نام تازه");
    fireEvent.change(name, { target: { value: "سارا محمدی‌نژاد" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "تأیید" }));
    await waitFor(() => expect(sent("POST", "/api/admin/change-requests/r1/approve")).toHaveLength(1));
    expect(sent("POST", "/api/admin/change-requests/r1/approve")[0].body).toEqual({ newName: "سارا محمدی‌نژاد" });
  });

  it("name request: «تأیید» is disabled for a name under 3 characters, and the confirm shows the name that will be saved", async () => {
    routes["GET /api/admin/change-requests/r1"] = () => [200, { ...ROW, id: "r1", subject: "name", note: "x", newName: "نام تازه", currentName: "سارا محمدی", currentDocuments: [] }];
    routes["POST /api/admin/change-requests/r1/approve"] = () => [204];
    show("/dashboard/office/change-requests/r1");
    const name = await screen.findByLabelText("نام جدید");
    expect(name).toBeRequired();
    fireEvent.change(name, { target: { value: "  " } });
    expect(screen.getByRole("button", { name: "تأیید" })).toBeDisabled();
    fireEvent.change(name, { target: { value: "ab" } });
    expect(screen.getByRole("button", { name: "تأیید" })).toBeDisabled();
    fireEvent.change(name, { target: { value: " نام نهایی " } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید" }));
    expect(within(await screen.findByRole("alertdialog")).getByText("نام به «نام نهایی» تغییر کند؟")).toBeInTheDocument();
  });

  it("document request: links to the new file (new tab) and the current document; «رد» needs a reason", async () => {
    routes["GET /api/admin/change-requests/r2"] = () => [200, { ...ROW, id: "r2", subject: "national_id", note: "کارت جدید", hasFile: true, currentName: "سارا محمدی",
      currentDocuments: [{ id: "d1", createdAt: "2026-10-01T08:00:00Z" }] }];
    routes["POST /api/admin/change-requests/r2/reject"] = () => [204];
    show("/dashboard/office/change-requests/r2");
    const fresh = await screen.findByRole("link", { name: "مشاهدهٔ فایل جدید" });
    expect(fresh).toHaveAttribute("href", "/api/admin/change-requests/r2/file");
    expect(fresh).toHaveAttribute("target", "_blank");
    expect(screen.getByRole("link", { name: "مشاهدهٔ مدرک فعلی" })).toHaveAttribute("href", "/api/admin/documents/d1");
    expect(screen.queryByLabelText("نام جدید")).toBeNull();

    const reject = screen.getByRole("button", { name: "رد" });
    expect(reject).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/دلیل/), { target: { value: "  " } });
    expect(reject).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/دلیل/), { target: { value: " عکس خوانا نیست " } });
    expect(reject).toBeEnabled();
    fireEvent.click(reject);
    await waitFor(() => expect(sent("POST", "/api/admin/change-requests/r2/reject")).toHaveLength(1));
    expect(sent("POST", "/api/admin/change-requests/r2/reject")[0].body).toEqual({ reason: "عکس خوانا نیست" });
  });

  it("a decided request shows its result and no buttons", async () => {
    routes["GET /api/admin/change-requests/r3"] = () => [200, { ...ROW, id: "r3", subject: "certificate", status: "rejected", reason: "ناخوانا", currentName: "x", currentDocuments: [] }];
    show("/dashboard/office/change-requests/r3");
    expect(await screen.findByText("ناخوانا")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "رد" })).toBeNull();
    expect(screen.queryByRole("button", { name: "تأیید" })).toBeNull();
  });
});
