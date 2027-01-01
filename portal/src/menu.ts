import type { Me } from "./session";

type Can = (action: string) => boolean;
export type Item = [path: string, text: string, end?: boolean];
export interface Group { name: string; items: Item[] }

/** The office pages: what each one needs from the policy engine (any one of them). A page missing here is closed to everybody, so a new one can't be forgotten. */
const OVERVIEW = ["applications.view", "requests.view_all", "change_requests.view", "leave.view", "settings.edit", "audit.read"];
export const OFFICE: [group: string, pages: [path: string, text: string, needs: string[]][]][] = [
  ["کار", [["", "نمای کلی", OVERVIEW], ["requests", "درخواست‌های مشتری", ["requests.view_all"]], ["team", "تیم", ["team.contact"]], ["work", "کار فنی", ["requests.work"]],
    ["applications", "درخواست‌های همکاری", ["applications.view"]], ["change-requests", "درخواست‌های اصلاح", ["change_requests.view"]], ["leave", "مرخصی‌ها", ["leave.view"]],
    ["onsite", "ویزیت‌های حضوری", ["onsite.view"]], ["reservations", "نوبت‌ها", ["reservations.handle"]], ["stats", "آمار درخواست‌ها", ["stats.view"]]]],
  ["مالی", [["payments", "پرداخت‌ها", ["payments.view"]], ["credits", "اعتبار مشتری‌ها", ["balances.view"]], ["adjustments", "اصلاح‌های اعتبار", ["balances.view"]],
    ["cashouts", "برداشت‌ها", ["cashouts.view"]], ["prices", "خدمات و قیمت اعتبار", ["jobs.view"]], ["disputes", "اعتراض‌ها", ["disputes.view"]], ["jobs", "کارهای پرداخت‌شده", ["jobs.view"]],
    ["debts", "کیف پول کارشناس‌ها", ["wallets.view"]], ["payouts", "برداشت کارشناس‌ها", ["payouts.view"]], ["subscriptions", "اشتراک‌ها", ["subscriptions.view"]]]],
  ["رشد", [["codes", "کدها", ["codes.view"]]]],
  ["افراد", [["admins", "مدیرها", ["staff.manage_admins"]]]],
  ["سیستم", [["audit", "گزارش فعالیت", ["audit.read"]], ...(import.meta.env.DEV ? [["outbox", "پیام‌های آزمایشی", ["outbox.read"]] as [string, string, string[]]] : [])]], // C-23: development builds only
];
const at = (page: string) => (page ? `/dashboard/office/${page}` : "/dashboard/office");
const NEEDS = new Map(OFFICE.flatMap(([, pages]) => pages.map(([p, , needs]) => [p, needs] as const)));

/** May this staff member open the page? `start` and an overview with nothing on it stay open: everybody lands somewhere. */
export function mayOpen(pathname: string, can: Can): boolean {
  const [page = "", id] = pathname.toLowerCase().replace(/^\/dashboard\/office\/?/, "").split("/");   // the router doesn't tell capitals apart either
  if (page === "" || page === "start") return true;
  // whoever takes requests opens the ones that are theirs without seeing the list; the server checks which
  return (NEEDS.get(page) ?? []).some(can) || (page === "requests" && !!id && can("requests.work"));
}

const WALLET_PAGE = /^\/dashboard\/tech\/wallet\/?$/i;
/** Former staff with work money left: their wallet, and no other work page. */
export const formerWallet = (pathname: string, me: Me): boolean => !!me.workWallet && WALLET_PAGE.test(pathname);
const STOPPED = ["suspended", "revoked"];
/** A technician's work pages (ApprovedTechnicianGuard on the server). `/dashboard/tech` itself leads those who aren't approved to their application; the wallet stays for work that was stopped. */
export const mayWork = (pathname: string, status?: string | null): boolean =>
  status === "approved" || /^\/dashboard\/tech\/?$/i.test(pathname) || (WALLET_PAGE.test(pathname) && STOPPED.includes(status ?? ""));

const APPLY: Item = ["/dashboard/apply", "درخواست همکاری", true], STATE: Item = ["/dashboard/apply", "وضعیت همکاری", true], WALLET: Item = ["/dashboard/tech/wallet", "کیف پول من"];
/** Everything this person may open, and nothing else: the side menu and the phone menu. */
export function menuFor(me: Me, can: Can): Group[] {
  const own: Group = { name: "حساب من", items: [["/dashboard/my", "درخواست‌های من", true], ["/dashboard/my/credits", "اعتبار من"], ["/dashboard/my/info", "اطلاعات من"]] };
  if (me.role === "admin") return [own, ...OFFICE.map(([name, pages]) => ({ name, items: pages.filter(([, , needs]) => needs.some(can)).map(([p, text]): Item => [at(p), text, p === ""]) })).filter((g) => g.items.length)];
  if (me.role === "technician" && me.applicationStatus === "approved") return [own, { name: "کار", items: [["/dashboard/tech", "صف درخواست‌ها", true], WALLET, ...(me.inside ? [] : [["/dashboard/tech/messages", "پیام‌های دفتر"] as Item]), ["/dashboard/tech/leave", "مرخصی"], STATE] }];
  // work stopped by the office: what was earned can still be taken out
  if (me.role === "technician" && STOPPED.includes(me.applicationStatus ?? "")) return [own, { name: "کار", items: [STATE, WALLET] }];
  if (me.workWallet) own.items.push(WALLET);
  if (me.role === "technician" || me.applicationStatus) own.items.push(APPLY);
  return [own];
}
