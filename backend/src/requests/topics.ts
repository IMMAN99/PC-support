// The problem types an admin can filter requests by. Must stay identical to REMOTE_TOPICS and ONSITE_TOPICS in
// portal/src/fa.ts (backend/test/search-category.test.ts reads that file and fails when they differ).
export const REMOTE_TOPICS = ["خطاهای ویندوز و صفحهٔ آبی", "شبکه، اینترنت و وای‌فای", "ویروس، بدافزار و امنیت", "نرم‌افزار، آفیس و ایمیل",
  "درایور و سخت‌افزار", "نسخهٔ پشتیبان و بازیابی فایل", "سایر"];
export const ONSITE_TOPICS = ["ارتقای SSD", "تعویض خمیر حرارتی و سرویس فن", "ارتقای رم", "تعمیر مادربرد و مدار تغذیه", "کار دیگر"];
export const TOPICS: readonly string[] = [...REMOTE_TOPICS, ...ONSITE_TOPICS];
