import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { api, ApiError } from "../api";
import { OwnerSkipDialog } from "../components/OwnerSkip";
import { ErrorNote } from "../components/ui";

const URL_ = "/api/admin/cashouts/c1/approve";
let sent: Headers[] = [];
/** Answers in this order, one per request; the last one repeats. */
function answers(...list: [number, unknown][]) {
  sent = [];
  globalThis.fetch = vi.fn(async (_u: string, init?: RequestInit) => {
    sent.push(new Headers(init?.headers));
    const [status, body] = list[Math.min(sent.length, list.length) - 1];
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}
const refused = (rules = "money-prepare-approve"): [number, unknown] => [403, { statusCode: 403, message: `OWNER_SKIP:${rules}` }];
const wrong: [number, unknown] = [403, { statusCode: 403, message: "OWNER_SKIP_CODE_WRONG" }];
const press = () => api(URL_, { method: "POST", json: {} });
const fill = (dlg: HTMLElement, reason: string, code: string) => {
  fireEvent.change(within(dlg).getByLabelText("دلیل"), { target: { value: reason } });
  fireEvent.change(within(dlg).getByLabelText("رقم ۱ از ۶"), { target: { value: code } });
};
const go = (dlg: HTMLElement) => fireEvent.click(within(dlg).getByRole("button", { name: "ثبت و ادامه" }));

describe("an owner skips a safety rule", () => {
  beforeEach(() => { render(<OwnerSkipDialog />); });

  it("a refused action opens the dialog and is sent again with the reason and the code", async () => {
    answers(refused(), [200, { status: "approved" }]);
    const done = press();
    const dlg = await screen.findByRole("dialog", { name: "رد کردن قانون ایمنی" });
    expect(dlg).toHaveTextContent("کسی که این مورد را آماده یا تأیید کرده نمی‌تواند قدم بعدی را هم بردارد.");
    fill(dlg, "حسابدار در مرخصی است", "۱۲۳۴۵۶");
    go(dlg);
    await expect(done).resolves.toEqual({ status: "approved" });
    expect(sent).toHaveLength(2);
    expect(sent[0].get("x-owner-skip-code")).toBeNull();
    expect(sent[1].get("x-owner-skip-code")).toBe("123456");
    expect(decodeURIComponent(sent[1].get("x-owner-skip-reason")!)).toBe("حسابدار در مرخصی است");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("cancel and Escape send nothing more", async () => {
    for (const leave of [(d: HTMLElement) => fireEvent.click(within(d).getByRole("button", { name: "انصراف" })), (d: HTMLElement) => fireEvent.keyDown(d, { key: "Escape" })]) {
      answers(refused());
      const done = press().catch((e: unknown) => e);
      leave(await screen.findByRole("dialog"));
      expect(((await done) as ApiError).code).toBe("OWNER_SKIP:money-prepare-approve");
      expect(sent).toHaveLength(1);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  });

  it("a second refusal while the dialog is open: the first action ends instead of waiting for ever", async () => {
    answers(refused());
    const first = press().catch((e: unknown) => e);
    await screen.findByRole("dialog");
    const second = press().catch((e: unknown) => e);
    expect(((await first) as ApiError).code).toBe("OWNER_SKIP:money-prepare-approve");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "انصراف" }));
    await second;
  });

  it("a wrong code keeps the reason and asks for a new code", async () => {
    answers(refused(), wrong, [200, {}]);
    const done = press();
    const first = await screen.findByRole("dialog");
    fill(first, "دلیل من", "111111");
    go(first);
    expect(await screen.findByRole("alert")).toHaveTextContent("کد درست نیست یا قبلاً استفاده شده؛ کد تازه را بنویس.");
    const dlg = screen.getByRole("dialog");
    expect(within(dlg).getByLabelText("دلیل")).toHaveValue("دلیل من");
    expect(within(dlg).getByLabelText("رقم ۱ از ۶")).toHaveValue("");
    fill(dlg, "دلیل من", "222222");
    go(dlg);
    await done;
    expect(sent).toHaveLength(3);
  });

  it("nothing is sent without a reason of 3 letters and all 6 digits", async () => {
    answers(refused());
    const done = press().catch(() => "stopped");
    const dlg = await screen.findByRole("dialog");
    expect(within(dlg).getByRole("button", { name: "ثبت و ادامه" })).toBeDisabled();
    fill(dlg, "xy", "123456");
    expect(within(dlg).getByRole("button", { name: "ثبت و ادامه" })).toBeDisabled();
    fill(dlg, "xyz", "123456");
    expect(within(dlg).getByRole("button", { name: "ثبت و ادامه" })).toBeEnabled();
    const r = await axe.run(dlg, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
    fireEvent.click(within(dlg).getByRole("button", { name: "انصراف" }));
    expect(await done).toBe("stopped");
  });

  it("the dialog names each rule", async () => {
    answers(refused("not-own-credits,money-prepare-approve"));
    const done = press().catch(() => null);
    const dlg = await screen.findByRole("dialog");
    expect(within(dlg).getAllByRole("listitem").map((x) => x.textContent)).toEqual(["دربارهٔ اعتبار خودت نمی‌توانی تصمیم بگیری.", "کسی که این مورد را آماده یا تأیید کرده نمی‌تواند قدم بعدی را هم بردارد."]);
    fireEvent.click(within(dlg).getByRole("button", { name: "انصراف" }));
    await done;
  });
});

it("the refusal left on the page after «انصراف» says which rule", () => {
  render(<ErrorNote error={new ApiError(403, "OWNER_SKIP:not-own-request", null)} />);
  expect(screen.getByRole("alert")).toHaveTextContent("این درخواست خودت است؛ همکار دیگری باید آن را بردارد.");
});
