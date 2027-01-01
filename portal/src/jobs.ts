/** Departments and jobs as the policy engine knows them (backend/src/policy/jobs.ts; a test compares the two): job, its name here, and what comes with it. */
export const DEPARTMENTS: { id: string; name: string; jobs: [job: string, text: string, needs?: string[]][] }[] = [
  { id: "hr", name: "منابع انسانی", jobs: [
    ["applications.view", "دیدن درخواست‌های همکاری"], ["applications.decide", "تصمیم دربارهٔ درخواست همکاری", ["applications.view"]], ["documents.view", "دیدن مدارک", ["applications.view"]],
    ["leave.view", "دیدن مرخصی‌ها"], ["leave.decide", "تصمیم دربارهٔ مرخصی", ["leave.view"]],
    ["change_requests.view", "دیدن درخواست‌های اصلاح"], ["change_requests.decide", "تصمیم دربارهٔ اصلاح", ["change_requests.view"]],
    ["technicians.senior_set", "تعیین کارشناس ارشد", ["applications.view"]]] },
  { id: "requests", name: "درخواست و پشتیبانی", jobs: [
    ["requests.view_all", "دیدن درخواست‌های مشتری"], ["requests.assign", "سپردن درخواست به کارشناس", ["requests.view_all"]], ["requests.cancel", "لغو درخواست", ["requests.view_all"]],
    ["onsite.view", "دیدن مراجعه‌های حضوری"], ["onsite.assign", "سپردن و زمان‌بندی مراجعه", ["onsite.view"]], ["reservations.handle", "نوبت‌های دفتر"], ["requests.work", "انجام کار فنی"], ["team.contact", "دیدن تیم و پیام به کارشناس‌ها"]] },
  { id: "finance", name: "مالی", jobs: [
    ["payments.view", "دیدن پرداخت‌ها"], ["balances.view", "دیدن اعتبار و اشتراک مشتری‌ها"], ["wallets.view", "دیدن کیف پول کارشناس‌ها"], ["jobs.view", "دیدن کارها و بدهی‌ها"],
    ["disputes.view", "دیدن اعتراض‌ها"], ["disputes.decide", "تصمیم دربارهٔ اعتراض", ["disputes.view"]], ["prices.edit", "تغییر قیمت‌ها", ["jobs.view"]], ["debts.record", "ثبت پرداخت بدهی", ["wallets.view"]],
    ["adjustments.prepare", "آماده‌کردن اصلاح اعتبار", ["balances.view"]], ["adjustments.approve", "تأیید اصلاح اعتبار", ["balances.view"]],
    ["cashouts.view", "دیدن برداشت مشتری‌ها"], ["cashouts.prepare", "آماده‌کردن برداشت مشتری", ["cashouts.view"]], ["cashouts.approve", "تأیید برداشت مشتری", ["cashouts.view"]], ["cashouts.mark_paid", "ثبت واریز به مشتری", ["cashouts.view"]],
    ["payouts.view", "دیدن برداشت کارشناس‌ها"], ["payouts.prepare", "آماده‌کردن برداشت کارشناس", ["payouts.view"]], ["payouts.approve", "تأیید برداشت کارشناس", ["payouts.view"]], ["payouts.mark_paid", "ثبت واریز به کارشناس", ["payouts.view"]], ["codes.start", "شروع کد هدیه"]] },
  { id: "growth", name: "رشد", jobs: [["stats.view", "دیدن آمار درخواست‌ها"], ["codes.prepare", "ساخت کد هدیه"]] },
  { id: "technical", name: "فنی", jobs: [["audit.read", "گزارش فعالیت"], ["people.search", "پیدا کردن افراد در گزارش فعالیت", ["audit.read"]], ["search.stats", "آمار جستجو (هنوز صفحه ندارد)"], ["outbox.read", "پیام‌های آزمایشی (فقط نسخهٔ توسعه)"]] },
];

/** Two steps of one payment: the second checks the first. */
const CHECKS = [["adjustments.prepare", "adjustments.approve"], ["cashouts.prepare", "cashouts.approve"], ["cashouts.approve", "cashouts.mark_paid"], ["payouts.prepare", "payouts.approve"], ["payouts.approve", "payouts.mark_paid"], ["codes.prepare", "codes.start"]];
export const checksThemselves = (jobs: readonly string[]) => CHECKS.some(([a, b]) => jobs.includes(a) && jobs.includes(b));

/** One line per department for a person's own page. */
export const myJobs = (jobs: readonly string[]): { name: string; text: string }[] => DEPARTMENTS.flatMap((d) => {
  const own = d.jobs.filter(([j]) => jobs.includes(j)).map(([, text]) => text);
  return jobs.includes(`manager:${d.id}`) ? [{ name: d.name, text: "مدیر این بخش" }] : own.length ? [{ name: d.name, text: own.join("، ") }] : [];
});
