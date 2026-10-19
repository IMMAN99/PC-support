/** Persian labels. The UI never claims identity verification (S3 honesty rule). */
export const STATUS: Record<string, string> = {
  contact_unverified: "تأیید ایمیل و موبایل",
  draft: "در حال تکمیل",
  submitted: "ارسال شد؛ منتظر بررسی",
  under_review: "در حال بررسی",
  info_requested: "اطلاعات بیشتر لازم است",
  approved: "تأیید شد — مدارک توسط مدیر بررسی شد",
  rejected: "رد شد",
  suspended: "همکاری موقتاً متوقف شده",
  revoked: "همکاری لغو شده",
  withdrawn: "پس گرفته شد",
};

export const SKILLS: Record<string, string> = {
  windows_boot: "ویندوز و بالا آمدن سیستم",
  network_wifi: "شبکه و وای‌فای",
  printers: "چاپگر",
  office_email: "آفیس و ایمیل",
  malware: "ویروس و بدافزار",
  data_backup: "نسخهٔ پشتیبان و بازیابی اطلاعات",
  hardware: "سخت‌افزار",
};

export const TOOLS: Record<string, string> = { anydesk: "AnyDesk", dorsandesk: "درسان‌دسک" };

export const DOCS: Record<string, string> = {
  national_id: "کارت ملی (روی کارت)",
  id_selfie: "عکس خودت همراه کارت ملی (اختیاری)",
  certificate: "مدرک فنی (اختیاری)",
  business_license: "جواز کسب یا ثبت مالیاتی (اختیاری)",
  criminal_record: "گواهی عدم سوءپیشینه",
  proof_of_address: "مدرک محل سکونت",
  agreement: "قرارداد همکاری امضاشده",
};

export function itemLabel(item: string): string {
  if (item === "profile") return "اطلاعات پروفایل";
  if (item === "profile:serviceArea") return "محدودهٔ کار حضوری";
  if (item.startsWith("doc:")) return DOCS[item.slice(4)] ?? item;
  if (item.startsWith("declaration:")) return "پذیرش اصول رفتار حرفه‌ای و متن‌ها";
  return item;
}

/** Server error codes → short Persian messages. Unknown codes fall back to a generic line. */
const ERRORS: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "ایمیل یا رمز عبور درست نیست.",
  EMAIL_IN_USE: "با این ایمیل قبلاً حساب ساخته شده است.",
  PASSWORD_LENGTH: "رمز عبور باید حداقل ۱۲ حرف باشد.",
  POLICIES_NOT_ACCEPTED: "برای ثبت‌نام، شرایط همکاری و اطلاعیهٔ حریم خصوصی را بپذیر.",
  INVALID_NAME: "نام و نام خانوادگی را کامل بنویس.",
  INVALID_EMAIL: "ایمیل درست نیست.",
  FILE_TYPE_NOT_ALLOWED: "فقط فایل JPG، PNG یا PDF قابل بارگذاری است.",
  FILE_TOO_LARGE: "حجم فایل بیشتر از ۱۰ مگابایت است.",
  TOO_MANY_FILES: "حداکثر ۱۰ فایل می‌توانی بارگذاری کنی.",
  FILE_DAMAGED: "این فایل باز نشد؛ فایل دیگری امتحان کن.",
  NOT_EDITABLE_NOW: "در این مرحله نمی‌توانی این بخش را تغییر بدهی.",
  INVALID_OTP: "کد درست نیست.",
  OTP_EXPIRED: "کد منقضی شده؛ دوباره کد بگیر.",
  TOO_MANY_ATTEMPTS: "تعداد تلاش‌ها زیاد بود؛ کمی بعد دوباره امتحان کن.",
  PHONE_NUMBER_EXIST: "این شماره قبلاً برای حساب دیگری ثبت شده است.",
  REASON_REQUIRED: "دلیل را بنویس (حداقل ۳ حرف).",
  MESSAGE_REQUIRED: "پیام برای کارشناس را بنویس.",
  INVALID_ITEMS: "حداقل یک مورد را انتخاب کن.",
  LAST_ADMIN: "آخرین مدیر فعال را نمی‌شود حذف کرد.",
  TOTP_REQUIRED: "اول ورود دومرحله‌ای (TOTP) را فعال کن.",
  INVALID_TWO_FACTOR_CODE: "کد ورود دومرحله‌ای درست نیست.",
  NOT_APPROVED: "این بخش فقط برای کارشناس‌های تأییدشده است.",
};

export function errorText(code: string, status?: number): string {
  if (ERRORS[code]) return ERRORS[code];
  if (code.startsWith("REAPPLY_AFTER:")) return "هنوز نمی‌توانی دوباره درخواست بدهی؛ ۳۰ روز بعد از رد درخواست امکانش هست.";
  if (code.startsWith("MOVE_NOT_ALLOWED") || code === "STATUS_CHANGED") return "وضعیت این درخواست اجازهٔ این کار را نمی‌دهد. صفحه را تازه کن.";
  if (status === 429) return "تعداد درخواست‌ها زیاد بود؛ یک دقیقه بعد دوباره امتحان کن.";
  if (status === 401) return "اول وارد حسابت شو.";
  if (status === 403) return "اجازهٔ این کار را نداری.";
  return "کاری که خواستی انجام نشد؛ دوباره امتحان کن.";
}
