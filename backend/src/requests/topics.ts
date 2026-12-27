import { prisma } from "../prisma.js";

// The problem types an admin can filter requests by. Must stay identical to REMOTE_TOPICS and ONSITE_TOPICS in
// portal/src/fa.ts (backend/test/search-category.test.ts reads that file and fails when they differ).
export const REMOTE_TOPICS = ["خطاهای ویندوز و صفحهٔ آبی", "شبکه، اینترنت و وای‌فای", "ویروس، بدافزار و امنیت", "نرم‌افزار، آفیس و ایمیل",
  "درایور و سخت‌افزار", "نسخهٔ پشتیبان و بازیابی فایل", "سایر"];
export const ONSITE_TOPICS = ["ارتقای SSD", "تعویض خمیر حرارتی و سرویس فن", "ارتقای رم", "تعمیر مادربرد و مدار تغذیه", "کار دیگر"];
export const TOPICS: readonly string[] = [...REMOTE_TOPICS, ...ONSITE_TOPICS];
/** The first option of the request forms: the technician looks first. It is also the category of a request without a chosen service. */
export const UNKNOWN_SERVICE = "نمی‌دانم، بررسی کنید";

/** What requests can be filtered and counted by: today's services, then the older problem types, so older requests are still found. */
export async function allTopics(): Promise<string[]> {
  const services = await prisma.priceItem.findMany({ where: { active: true }, orderBy: [{ group: "asc" }, { sort: "asc" }, { name: "asc" }], select: { name: true } });
  return [...new Set([UNKNOWN_SERVICE, ...services.map((x) => x.name), ...TOPICS])];
}
