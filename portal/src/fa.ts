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

/** What a change request is about: the name or one of the document types. */
export const CR_SUBJECT: Record<string, string> = { name: "نام", ...DOCS };
export const CR_STATUS: Record<string, string> = { open: "در انتظار بررسی", approved: "تأیید شد", rejected: "رد شد", withdrawn: "پس گرفته شد" };

const ACCOUNT_ITEM: Record<string, string> = { name: "نام و نام خانوادگی", username: "نام کاربری", password: "رمز عبور", email: "ایمیل تأییدشده", mobile: "شمارهٔ موبایل تأییدشده" };
export function itemLabel(item: string): string {
  if (item.startsWith("account:")) return ACCOUNT_ITEM[item.slice(8)] ?? item;
  if (item === "profile") return "اطلاعات پروفایل";
  if (item === "profile:serviceArea") return "محدودهٔ کار حضوری";
  if (item.startsWith("doc:")) return DOCS[item.slice(4)] ?? item;
  if (item.startsWith("declaration:")) return "پذیرش اصول رفتار حرفه‌ای و متن‌ها";
  return item;
}

/** Server error codes → short Persian messages. Unknown codes fall back to a generic line. */
export const HUMAN_CHECK_STATUS = "در حال بررسی…";
const ERRORS: Record<string, string> = {
  // credits and payments (money project 1), draft wording 2026-12-16
  CREDITS_OUT_OF_RANGE: "مقدار اعتبار باید بین ۳۰ تا ۳٬۰۰۰ باشد.",
  // gift codes, draft wording 2026-12-31
  CODE_UNKNOWN: "این کد درست نیست.",
  CODE_OVER: "این کد تمام شده است.",
  CODE_USED: "این کد را قبلاً استفاده کرده‌ای.",
  CODE_OPEN: "این کد همین حالا در یک پرداخت باز توست؛ آن را تمام کن یا نیم ساعت دیگر امتحان کن.",
  CODE_NOT_FOR_PLANS: "کد هدیه برای طرح ماهانه نیست.",
  TOO_MANY_TRIES: "تعداد تلاش زیاد بود؛ یک ساعت دیگر امتحان کن.",
  CODE_TAKEN: "این کد قبلاً ساخته شده؛ نام دیگری بگذار.",
  "CODE_INVALID:code": "کد باید ۴ تا ۲۰ حرف انگلیسی یا عدد باشد، بدون فاصله.",
  "CODE_INVALID:name": "نام را بنویس؛ ۲ تا ۶۰ حرف.",
  "CODE_INVALID:percent": "درصد باید عددی از ۱ تا ۲۵ باشد.",
  "CODE_INVALID:maxGift": "بیشترین اعتبار هدیه باید بین ۱ تا ۳۰۰ باشد.",
  "CODE_INVALID:minCredits": "کمترین خرید باید بین ۳۰ تا ۳٬۰۰۰ اعتبار باشد.",
  "CODE_INVALID:maxUses": "تعداد استفاده باید بین ۱ تا ۱۰٬۰۰۰ باشد.",
  "CODE_INVALID:from": "روز شروع را درست بنویس.",
  "CODE_INVALID:to": "روز پایان باید امروز یا بعد از آن، بعد از روز شروع و حداکثر یک سال بعد از آن باشد.",
  TOO_MANY_PENDING: "چند پرداخت نیمه‌کاره داری؛ کمی بعد دوباره امتحان کن.",
  TOO_MANY_PAYMENTS: "امروز درخواست پرداخت زیادی ثبت کرده‌ای؛ فردا دوباره امتحان کن.",
  GATEWAY_UNAVAILABLE: "درگاه پرداخت الان در دسترس نیست؛ چند دقیقهٔ دیگر امتحان کن.",
  INVALID_SHEBA: "شمارهٔ شبا درست نیست؛ ۲۴ رقم بعد از IR را دوباره بررسی کن.",
  HOLDER_NAME_REQUIRED: "نام صاحب حساب را بنویس.",
  WORK_MONEY_OPEN: "کیف پول کاری‌ات هنوز تسویه نشده و حسابت پاک نمی‌شود. اگر پولی مانده، از «کیف پول من» برداشتش کن؛ برای بدهی با دفتر تماس بگیر.",
  JOB_MONEY_OPEN: "تا پول یک کارت روشن نشده (تأیید یا اعتراض)، نمی‌توانی حسابت را پاک کنی.",
  QUOTE_CHANGED: "این قیمت تغییر کرده یا دیگر معتبر نیست؛ صفحه را تازه کن.",
  QUOTE_OPEN: "اول برای هر خدمت «انجام شد» یا «انجام نشد» را بزن.",
  INVALID_SERVICES: "یکی از خدمت‌ها عوض شده یا به این نوع درخواست نمی‌خورد. فهرست تازه شد؛ دوباره انتخاب کن.",
  SERVICE_ALREADY_OPEN: "این خدمت همین الان در فهرست است.",
  TOO_MANY_SERVICES: "بیشتر از ۱۰ خدمت هم‌زمان نمی‌شود.",
  VISIT_FEE_OPEN: "هزینهٔ آمدن کارشناس هنوز روشن نشده؛ اول «کارشناس رسید» یا «مشتری نبود» را بزن.",
  REQUEST_CHANGED: "این درخواست دیگر دست همان کارشناس نیست یا بسته شده؛ قیمت تازه لازم است.",
  DISPUTE_EXISTS: "برای این کار قبلاً اعتراض ثبت شده.",
  DISPUTE_CLOSED: "مهلت اعتراض تمام شده است.",
  NOT_DISPUTABLE: "برای این مورد نمی‌شود اعتراض کرد.",
  FREE_CHECK_USED: "بررسی رایگان برای این شماره یا این دستگاه قبلاً استفاده شده؛ مستقیم قیمت بفرست.",
  NOT_REMOTE: "این کار فقط روی درخواست آنلاین انجام می‌شود.",
  NO_CUSTOMER_ACCOUNT: "حساب این مشتری پاک شده و نمی‌تواند جواب بدهد.",
  INVALID_DEVICE: "شناسهٔ دستگاه درست نیست (۴ تا ۴۰ حرف و رقم).",
  PRICE_KIND: "این کار برای نوع این درخواست نیست.",
  INVALID_QUOTE: "قیمت درست نیست؛ اعتبار ۱ تا ۳۰۰۰ و دلیل دست‌کم ۳ حرف.",
  VISIT_NOT_DUE: "اول زمان ویزیت را ثبت کن؛ هزینهٔ آمدن فقط بعد از رسیدن آن زمان روشن می‌شود.",
  DOCUMENTS_REQUIRED: "برای کار حضوری، گواهی عدم سوءپیشینه، مدرک نشانی و قرارداد باید در پرونده‌ات باشد؛ آن‌ها را با «درخواست اصلاح» بفرست.",
  NO_VISIT_FEE: "هزینهٔ آمدنی برای روشن کردن نیست.",
  REQUEST_NOT_ACTIVE: "این درخواست باز نیست.",
  INVALID_PRICE: "نام یا اعتبار کار درست نیست (اعتبار ۱ تا ۳۰۰۰).",
  INVALID_REPAYMENT: "مبلغ (دست‌کم ۱٬۰۰۰ تومان، یا همهٔ بدهی اگر کمتر است) یا کد پیگیری درست نیست.",
  BANK_REF_USED: "این کد پیگیری قبلاً ثبت شده؛ هر واریز فقط یک بار ثبت می‌شود.",
  MORE_THAN_OWED: "این مبلغ از بدهی کارشناس بیشتر است.",
  INVALID_HOLDER: "نام صاحب حساب را کامل بنویس.",
  NO_SHEBA: "اول شماره شبا را ثبت کن.",
  SHEBA_TOO_NEW: "شبای تازه هنوز برای برداشت قفل است.",
  BELOW_MINIMUM: "مبلغ از حداقل برداشت کمتر است.",
  NOT_ENOUGH_BALANCE: "موجودی قابل برداشت کافی نیست.",
  PAYOUT_OPEN: "یک درخواست برداشت باز داری.",
  DEBT_LIMIT: "به خاطر بدهی به شرکت فعلاً کار جدید نمی‌گیری.",
  NOT_ENOUGH_CREDITS: "اعتبارت کافی نیست. اول از «اعتبار من» اعتبار بخر.",
  URGENT_REMOTE_ONLY: "درخواست فوری فقط برای پشتیبانی از راه دور است.",
  URGENT_OFF: "درخواست فوری فعلاً فعال نیست؛ بدون آن بفرست.",
  BY_CUSTOMER_STAFF_ONLY: "فقط مدیر می‌تواند لغو را به درخواست مشتری ثبت کند.",
  PLAN_PAYMENT_PENDING: "یک پرداخت طرح در جریان است؛ کمی صبر کن.",
  PLAN_QUEUED: "ماه بعدی طرحت پرداخت شده؛ ارتقا بعد از آن ممکن است.",
  TOO_MANY_PLAN_DEVICES: "این طرح بیشتر از این تعداد رایانه نمی‌گیرد.",
  DEVICE_CHANGE_LIMIT: "این ماه رایانه‌های طرح را یک بار عوض کرده‌ای.",
  UNKNOWN_DEVICE: "این رایانه در «دستگاه‌های من» نیست.",
  NO_PLAN: "طرح فعالی نداری.",
  UNKNOWN_PLAN: "این طرح وجود ندارد.",
  NOT_ENOUGH_CASHABLE: "این مقدار از اعتبار قابل برداشتت بیشتر است.",
  GIFT_IN_JOB: "هدیهٔ این خرید الان برای کاری نگه داشته شده؛ بعد از پایان آن کار دوباره امتحان کن.",
  LOT_ALREADY_SPENT: "این مقدار از خرید قبلاً خرج شده؛ مقدار کمتری را برگردان.",
  OPEN_CASHOUT_EXISTS: "یک درخواست برداشت باز داری؛ صبر کن تا تمام شود.",
  TOO_MANY_CASHOUTS: "امروز درخواست برداشت زیادی ثبت کرده‌ای؛ فردا دوباره امتحان کن.",
  PAYMENT_PENDING: "یک پرداختت هنوز بررسی نشده؛ کمی بعد دوباره امتحان کن تا اعتبارش گم نشود.",
  OPEN_CASHOUT: "تا درخواست برداشتت تمام نشده، نمی‌توانی حسابت را پاک کنی.",
  SOURCE_LOT_REQUIRED: "برای بازگشت اعتبار، خرید مبدأ را انتخاب کن.",
  SOURCE_LOT_NOT_FOUND: "این خرید برای این مشتری پیدا نشد.",
  REFUND_EXCEEDS_LOT: "بازگشت از این خرید بیشتر از مقدار خریداری‌شده می‌شود.",
  INVALID_CREDITS: "تعداد اعتبار درست نیست.",
  CUSTOMER_NOT_FOUND: "مشتری پیدا نشد.",
  OWN_REQUEST: "این درخواست خودت است؛ همکار دیگری باید آن را بردارد.",
  WORK_ACCESS: "تا وقتی حسابت به کار وصل است، نمی‌توانی آن را پاک کنی. با دفتر تماس بگیر.",
  PHONE_NEEDED: "اول شمارهٔ موبایلت را در «اطلاعات من» تأیید کن.",
  // an owner inside another account (drafts, 2026-12-30)
  INSIDE_CLOSED: "این کار از داخل حساب دیگری بسته است. به حساب خودت برگرد.",
  OWNER_CLOSED: "نمی‌توانی وارد حساب یک مالک شوی.",
  OWNER_ONLY: "فقط مالک می‌تواند این کار را انجام بدهد.",
  USER_NOT_FOUND: "این حساب پیدا نشد.",
  OWNER_SKIP_CODE_WRONG: "کد درست نیست یا قبلاً استفاده شده؛ کد تازه را بنویس.",
  BANK_REF_REQUIRED: "شمارهٔ پیگیری بانک را بنویس.",
  // in-person visits (city lead), wording approved by the owner 2026-12-16
  NOT_SCHEDULABLE: "اول یک کارشناس به این درخواست بسپار.",
  NOT_SWAPPABLE: "تعویض کارشناس فقط وقتی وقت ویزیت تعیین شده ممکن است.",
  SAME_TECHNICIAN: "این کارشناس همین حالا روی این ویزیت است.",
  VISIT_CLASH: "این کارشناس در این ساعت ویزیت دیگری دارد؛ ساعت دیگری انتخاب کن.",
  // office reservations (draft wording, 2026-12-23)
  DAY_CLOSED: "دفتر در این زمان بسته است؛ روز یا ساعت دیگری انتخاب کن.",
  INVALID_DAY: "روز را از تقویم انتخاب کن.",
  PRICE_HELD: "قیمت کار را قبول کرده‌ای؛ برای لغو با دفتر تماس بگیر: ۰۲۱۸۸۹۷۲۲۱۱.",
  TOO_LATE: "روز نوبت رسیده؛ برای تغییر با دفتر تماس بگیر.",
  TOO_MANY_CHANGES: "سه بار روز را عوض کرده‌ای؛ برای تغییر بعدی با دفتر تماس بگیر.",
  NOT_OFFICE_RESERVATION: "این درخواست نوبت دفتر ندارد یا بسته شده؛ صفحه را تازه کن.",
  HUMAN_CHECK_FAILED: "بررسی امنیتی انجام نشد؛ دوباره امتحان کن.",
  HUMAN_CHECK_REQUIRED: "بررسی امنیتی انجام نشد؛ دوباره امتحان کن.",
  SERVICE_AREA_REQUIRED: "برای کار حضوری، محدودهٔ کار را بنویس.",
  INVALID_LIST: "دست‌کم یک مهارت و یک برنامهٔ اتصال انتخاب کن.",
  UNKNOWN_SKILL: "یکی از مهارت‌ها شناخته نشد؛ صفحه را تازه کن.",
  UNKNOWN_TOOL: "یکی از برنامه‌های اتصال شناخته نشد؛ صفحه را تازه کن.",
  PROFILE_NOT_FOUND: "پروفایل کاری‌ات پیدا نشد؛ با مدیر تماس بگیر.",
  FIELD_NOT_EDITABLE: "این بخش‌ها را فقط مدیر می‌تواند عوض کند؛ اگر لازم است به مدیر بگو.",
  INVALID_ON_SITE: "مشخص کن برای کار حضوری آماده‌ای یا نه.",
  INVALID_TEXT: "متن بلندتر از حد مجاز است.",
  INVALID_EMAIL_OR_PASSWORD: "ایمیل یا رمز عبور درست نیست.",
  // Same text: the sign-in never hints whether the username or the email exists.
  INVALID_USERNAME_OR_PASSWORD: "ایمیل یا رمز عبور درست نیست.",
  INVALID_USERNAME: "نام کاربری باید ۳ تا ۳۰ نویسه باشد: حرف فارسی یا انگلیسی، عدد، _ یا . — و فقط عدد نباشد.",
  USERNAME_TOO_SHORT: "نام کاربری باید ۳ تا ۳۰ نویسه باشد: حرف فارسی یا انگلیسی، عدد، _ یا . — و فقط عدد نباشد.",
  USERNAME_TOO_LONG: "نام کاربری باید ۳ تا ۳۰ نویسه باشد: حرف فارسی یا انگلیسی، عدد، _ یا . — و فقط عدد نباشد.",
  USERNAME_IS_ALREADY_TAKEN: "این نام کاربری گرفته شده.",
  NAME_BY_CHANGE_REQUEST: "نام فقط با درخواست اصلاح عوض می‌شود.",
  EMAIL_IN_USE: "با این ایمیل قبلاً حساب ساخته شده است.",
  PASSWORD_LENGTH: "رمز عبور باید حداقل ۱۲ حرف باشد.",
  POLICIES_NOT_ACCEPTED: "برای شروع درخواست، شرایط همکاری و اطلاعیهٔ حریم خصوصی را بپذیر.",
  INVALID_NAME: "نام و نام خانوادگی را کامل بنویس.",
  INVALID_EMAIL: "ایمیل درست نیست.",
  INVALID_PASSWORD: "رمز فعلی درست نیست.",
  NOT_A_WORKER: "این شخص حساب کاری ندارد؛ مشتری با کد پیامکی وارد می‌شود.",
  PASSWORD_FOR_EMAIL: "برای ثبت ایمیل تازه، رمزت را بنویس.",
  PASSWORD_NEEDED: "برای فرستادن درخواست، رمزت را بنویس.",
  NAME_LOCKED: "نام تا جواب درخواست همکاری‌ات عوض نمی‌شود.",
  ACCOUNT_INCOMPLETE: "حساب متقاضی کامل نیست: نام، نام کاربری، رمز، ایمیل تأییدشده و شمارهٔ موبایل لازم است.",
  APPLICATION_EXISTS: "برای این حساب قبلاً درخواست همکاری ثبت شده است. صفحه را تازه کن.",
  STAFF_ACCOUNT: "این شخص حالا حساب کارمند دارد؛ حساب کارشناس برایش ساخته نمی‌شود.",
  PASSWORD_FIRST: "اول برای حسابت رمز بگذار.",
  PASSWORD_EXISTS: "حسابت از قبل رمز دارد. صفحه را تازه کن و با رمز فعلی عوضش کن.",
  WORKER_NEEDS_STEP: "حساب کاری بدون مرحلهٔ دوم باز نمی‌شود.",
  LAST_WAY: "این آخرین راه بازیابی حسابت است؛ اول راه دیگری اضافه کن.",
  OWNER_APP_ONLY: "مرحلهٔ دوم حساب مالک فقط برنامهٔ کدساز است.",
  WORK_EMAIL_STAYS: "ایمیل حساب کاری حذف نمی‌شود؛ می‌توانی عوضش کنی.",
  SMS_FIRST: "اول یک بار خارج شو و با کد پیامکی وارد شو، تا مطمئن شویم پیامک به دستت می‌رسد.",
  WRONG_CODE: "کد درست نیست یا وقتش تمام شده؛ دوباره امتحان کن.",
  SMS_FAILED: "پیامک فرستاده نشد؛ کمی بعد دوباره امتحان کن.",
  "FIELD_INVALID:phone": "شمارهٔ موبایل را درست وارد کن؛ ۱۱ رقم و با ۰۹ شروع شود.",
  MOBILE_SAME: "این همان شمارهٔ فعلی این حساب است.",
  EMAIL_SAME: "این همان ایمیل فعلی حسابت است.",
  TOO_MANY_CODES: "تعداد درخواست کد زیاد شد؛ کمی بعد دوباره امتحان کن.",
  NO_EMAIL: "ایمیلی برای حذف نیست.",
  FILE_TYPE_NOT_ALLOWED: "فقط عکس JPG یا PNG قابل بارگذاری است؛ از مدرک PDF عکس یا اسکرین‌شات بگیر.",
  FILE_TOO_LARGE: "حجم فایل بیشتر از ۱۰ مگابایت است.",
  TOO_MANY_FILES: "حداکثر ۱۰ فایل می‌توانی بارگذاری کنی.",
  FILE_DAMAGED: "این فایل باز نشد؛ فایل دیگری امتحان کن.",
  NOT_EDITABLE_NOW: "در این مرحله نمی‌توانی این بخش را تغییر بدهی.",
  INVALID_OTP: "کد درست نیست.",
  OTP_EXPIRED: "کد منقضی شده؛ دوباره کد بگیر.",
  MESSAGE_LENGTH: "پیام باید بین ۱ تا ۱۰۰۰ حرف باشد.",
  TOO_MANY_MESSAGES: "در یک دقیقه پیام زیادی فرستادی؛ کمی صبر کن و دوباره بفرست.",
  THREAD_CLOSED: "همکاری این کارشناس متوقف شده؛ پیام تازه فرستاده نمی‌شود.",
  TOO_MANY_ATTEMPTS: "تعداد تلاش‌ها زیاد بود؛ کمی بعد دوباره امتحان کن.",
  FRESH_SIGN_IN_REQUIRED: "برای این تغییر دوباره وارد شو.",
  ACCOUNT_LOCKED: "به‌خاطر چند تلاش ناموفق، این حساب دست‌کم ۱۵ دقیقه قفل شد.",
  MOBILE_TAKEN: "این شماره به حساب دیگری وصل است. اگر مال توست، با پشتیبانی تماس بگیر.",
  PHONE_NUMBER_EXIST: "این شماره قبلاً برای حساب دیگری ثبت شده است.",
  REASON_REQUIRED: "دلیل را بنویس (حداقل ۳ حرف).",
  MESSAGE_REQUIRED: "پیام برای کارشناس را بنویس.",
  INVALID_ITEMS: "حداقل یک مورد را انتخاب کن.",
  INVALID_INPUT: "ایمیل یا شمارهٔ موبایل درست نیست؛ شماره ۱۱ رقم است و با ۰۹ شروع می‌شود.",
  NO_SUCH_NUMBER: "حسابی با این شماره نیست؛ ایمیلش را بنویس تا حساب ساخته شود.",
  NAME_NEEDED: "این ایمیل هنوز حساب ندارد؛ نامش را هم بنویس (۳ تا ۱۰۰ حرف).",
  TECHNICIAN_ACCOUNT: "این حساب کارشناس است؛ نمی‌شود کار دفتری به آن داد.",
  APPLICATION_WAITS: "درخواست همکاری این شخص منتظر جواب است؛ تا جواب نگیرد نمی‌شود اضافه‌اش کرد.",
  ALREADY_STAFF: "این شخص همین حالا همکار است.",
  ACCOUNT_BLOCKED: "این حساب بسته شده است و نمی‌شود به آن دسترسی داد.",
  LAST_ADMIN: "آخرین مدیر فعال را نمی‌شود حذف کرد.",
  LAST_MD: "آخرین مدیر کل را نمی‌شود برداشت.",
  CHANGED_MEANWHILE: "دسترسی‌های این نفر همین حالا عوض شد؛ دوباره ببین و ذخیره کن.",
  INVALID_JOB: "فهرست کارها تغییر کرده است. صفحه را دوباره بارگذاری کن و دوباره ذخیره کن.",
  MORE_PROOF: "برای باز کردن این بخش، یک بار دیگر هویتت را تأیید کن.",
  OWNER_NEEDS_APP: "حساب مالک بدون برنامهٔ کدساز باز نمی‌شود؛ خاموش کردنش ممکن نیست.",
  WAY_NOT_OFFERED: "این راه برای این ورود باز نیست.",
  INVALID_TWO_FACTOR_CODE: "کد ورود دومرحله‌ای درست نیست.",
  INVALID_CODE: "کد ورود دومرحله‌ای درست نیست.",
  INVALID_BACKUP_CODE: "کد پشتیبان درست نیست.",
  NOT_APPROVED: "این بخش فقط برای کارشناس‌های تأییدشده است.",
  ALREADY_TAKEN: "این درخواست را کارشناس دیگری برداشت.",
  ONE_ACTIVE_ONLY: "هم‌زمان فقط یک درخواست فعال می‌توانی داشته باشی؛ اول کار فعلی را تمام، ارجاع یا آزاد کن.",
  SENIORS_ONLY: "این درخواست فقط برای کارشناس‌های ارشد است.",
  ONSITE_NOT_ALLOWED: "این کار برای کارشناس‌های حضوری است.",
  HANDOVER_FIRST: "برای این کار «نیاز به خدمات حضوری» را بزن.",
  PLACE_FIXED: "جای این کار را مشتری انتخاب کرده و از اینجا عوض نمی‌شود.",
  OFFICE_ONLY: "یکی از خدمت‌ها فقط در دفتر انجام می‌شود. دفتر را انتخاب کن یا آن خدمت را حذف کن.",
  VISIT_PAID: "کارشناس یک بار آمده و هزینهٔ آمدن پرداخت شده؛ این کار دیگر ممکن نیست. با مدیر ویزیت‌ها هماهنگ کن.",
  ALREADY_OFFICE: "این درخواست همین الان برای دفتر است.",
  ALREADY_HOME: "این درخواست همین الان ویزیت در خانه است.",
  NOT_HOME_VISIT: "نشانی فقط برای ویزیت در خانه و درخواست باز عوض می‌شود.",
  NO_VISIT_TIME: "هنوز وقتی ثبت نشده؛ درخواست را به صف برگردان.",
  NOT_ONSITE_TECHNICIAN: "این درخواست حضوری است؛ فقط به کارشناسی که کار حضوری انجام می‌دهد سپرده می‌شود.",
  NOTE_REQUIRED: "یک توضیح کوتاه بنویس.",
  APPOINTMENT_DETAILS_REQUIRED: "نوع و زمان نوبت را مشخص کن.",
  NOT_RELEASABLE: "فقط قبل از شروع کار یا بعد از ۱۵ دقیقه انتظار برای مشتری می‌توانی درخواست را آزاد کنی.",
  NOT_YOUR_REQUEST: "این درخواست به تو سپرده نشده است.",
  NOT_AN_APPROVED_TECHNICIAN: "فقط به کارشناس تأییدشده می‌شود سپرد.",
  TECHNICIAN_REQUIRED: "یک کارشناس انتخاب کن.",
  OPEN_REQUEST_LIMIT: "هم‌زمان حداکثر ۳ درخواست باز می‌توانی داشته باشی؛ بعد از پایان یکی از آن‌ها دوباره امتحان کن.",
  DAILY_REQUEST_LIMIT: "در ۲۴ ساعت گذشته به حداکثر تعداد درخواست رسیده‌ای؛ فردا دوباره امتحان کن.",
  REQUEST_CLOSED: "این درخواست بسته شده است.",
  NOT_CANCELLABLE: "کارشناس این درخواست را برداشته؛ برای لغو با دفتر تماس بگیر.",
  CHANGE_REQUEST_OPEN: "برای همین مورد یک درخواست باز داری؛ اول نتیجه‌اش را صبر کن یا پسش بگیر.",
  CHANGE_REQUEST_NOT_FOUND: "این درخواست پیدا نشد؛ صفحه را تازه کن.",
  NOT_OPEN: "این درخواست دیگر باز نیست؛ صفحه را تازه کن.",
  FILE_REQUIRED: "برای این مورد باید فایل بفرستی.",
  NOTE_TOO_LONG: "توضیح حداکثر ۱۰۰۰ حرف باشد.",
  UNKNOWN_SUBJECT: "موضوع درخواست را از فهرست انتخاب کن.",
  LEAVE_HOURS: "مرخصی باید بین ۱ تا ۱۰ ساعت کامل باشد.",
  LEAVE_IN_PAST: "زمان شروع گذشته است.",
  INVALID_YEARS: "سابقهٔ کار باید بین ۰ تا ۶۰ سال باشد.",
  TOO_MANY_PENDING_LEAVES: "حداکثر ۵ درخواست مرخصیِ بررسی‌نشده می‌توانی داشته باشی.",
  INVALID_DATE: "تاریخ یا ساعت درست نیست.",
  REASON_TOO_LONG: "دلیل حداکثر ۳۰۰ حرف باشد.",
  LEAVE_NOT_FOUND: "این مرخصی پیدا نشد؛ صفحه را تازه کن.",
  NOT_PENDING: "این درخواست دیگر در انتظار تأیید نیست؛ صفحه را تازه کن.",
  LEAVE_ENDED: "زمان این مرخصی تمام شده؛ فقط می‌توانی ردش کنی.",
  ON_LEAVE: "الان در مرخصی هستی؛ بعد از پایانش می‌توانی در دسترس شوی.",
  NOT_ENDABLE: "این مرخصی الان قابل پایان‌دادن نیست؛ یا هنوز شروع نشده یا تمام شده. صفحه را تازه کن.",
  END_REQUEST_OPEN: "برای این مرخصی یک درخواست پایان باز داری؛ منتظر نتیجه‌اش باش.",
  NO_END_REQUEST: "درخواست پایانی در انتظار نیست؛ صفحه را تازه کن.",
  TOO_MANY_DEVICES: "حداکثر ۲۰ دستگاه می‌توانی ثبت کنی.",
  // Part S search. The two limit texts are also the search box messages.
  QUERY_TOO_LONG: "حداکثر ۱۰۰ نویسه",
  TOO_MANY_WORDS: "حداکثر ۵ کلمه",
  EMPTY_QUERY: "حداقل ۲ حرف بنویس",
  TOO_SHORT: "حداقل ۲ حرف بنویس؛ برای شماره دست‌کم ۴ رقم.",
  BAD_QUERY: "متن جستجو درست نیست؛ دوباره بنویس.",
  BAD_CURSOR: "فهرست عوض شده؛ دوباره جستجو کن.",
  CURSOR_MISMATCH: "فهرست عوض شده؛ دوباره جستجو کن.",
  BAD_LIMIT: "تعداد نتیجه‌ها درست نیست؛ صفحه را تازه کن.",
  BAD_PERSON: "این شخص پیدا نشد؛ از فهرست انتخاب کن.",
  BAD_DATE: "تاریخ درست نیست.",
  BAD_ACTION: "نوع کار را از فهرست انتخاب کن.",
};

export const LEAVE_STATUS: Record<string, string> = { pending: "در انتظار تأیید", approved: "تأیید شد", rejected: "رد شد", cancelled: "لغو شد" };
/** The team page (backend/src/team). */
export const TEAM_STATE: Record<string, string> = { available: "در دسترس", busy: "مشغول", away: "در دسترس نیست", on_leave: "در مرخصی", day_off: "روز تعطیل", offline: "آفلاین" };
/** NOT_CANCELLABLE is shared with the customer's cancel; on the leave page it means this. */
export const LEAVE_ERRORS: Record<string, string> = { NOT_CANCELLABLE: "این مرخصی دیگر لغو نمی‌شود." };

/** Policy refusals by rule (POLICY_DENIED:<rule>); other rules get the general 403 text. Approved 2026-12-10. */
const POLICY_DENIED: Record<string, string> = {
  "number-not-confirmed": "اول شمارهٔ موبایلت را در «اطلاعات من» تأیید کن.",
  "money-prepare-approve": "کسی که این مورد را آماده یا تأیید کرده نمی‌تواند قدم بعدی را هم بردارد.",
  "dispute-not-own-job": "دربارهٔ کار خودت نمی‌توانی تصمیم بگیری.",
  "over-limit-needs-md": "بالاتر از سقف فقط مدیر کل می‌تواند تأیید کند.",
  "payout-not-own": "برداشت یا بدهی خودت را نمی‌توانی ثبت یا تأیید کنی.",
  "approved-reject-needs-approver": "برداشتِ تأییدشده را فقط کسی که اجازهٔ تأیید دارد می‌تواند رد کند.",
  "no-self-grant": "نمی‌توانی به خودت دسترسی بدهی.",
  "admin-by-owner-only": "فقط مالک می‌تواند مدیر کل اضافه کند، بردارد یا به او کد بازیابی بدهد.",
  "no-self-recovery": "نمی‌توانی برای خودت کد بازیابی بسازی.",
  "owner-by-command-only": "حساب مالک از این صفحه عوض نمی‌شود.",
  "not-own-request": "این درخواست خودت است؛ همکار دیگری باید آن را بردارد.",
  "not-own-credits": "دربارهٔ اعتبار خودت نمی‌توانی تصمیم بگیری.",
  "strict-pairing": "این دو کار همدیگر را کنترل می‌کنند و نباید با یک نفر باشند.",
  "needs-reason-when-loose": "این دو کار همدیگر را کنترل می‌کنند؛ برای دادن هر دو به یک نفر دلیل بنویس.",
};
export const policyText = (rule: string): string => POLICY_DENIED[rule] ?? "اجازهٔ این کار را نداری.";

export function errorText(code: string, status?: number): string {
  if (ERRORS[code]) return ERRORS[code];
  if (code.startsWith("POLICY_DENIED:")) return policyText(code.slice(14));
  if (code.startsWith("OWNER_SKIP:")) return policyText(code.slice(11).split(",")[0]);
  if (code.startsWith("PRICE_CHANGED:")) return `قیمت همین الان عوض شد؛ مبلغ تازه ${Number(code.slice(14)).toLocaleString("fa-IR")} تومان است. اگر موافقی، دوباره بزن.`;
  if (code.startsWith("TOTAL_CHANGED:")) return `جمع عوض شد و حالا ${Number(code.slice(14)).toLocaleString("fa-IR")} اعتبار است. اگر موافقی، دوباره بزن.`;
  if (code.startsWith("COST_CHANGED:")) return `هزینهٔ آمدن عوض شد: ${Number(code.slice(13)).toLocaleString("fa-IR")} اعتبار. دوباره ببین و تأیید کن.`;
  if (code.startsWith("CODE_MIN:")) return `این کد برای خرید ${Number(code.slice(9)).toLocaleString("fa-IR")} اعتبار به بالاست.`;
  if (code.startsWith("GIFT_CHANGED:")) return `مقدار هدیه عوض شد و حالا ${Number(code.slice(13)).toLocaleString("fa-IR")} اعتبار است. اگر موافقی، دوباره بزن.`;
  if (code.startsWith("CODE_OVER_LIMIT:")) return `با تنظیم‌های فعلی سهم کارشناس، بیشترین درصد ${Number(code.slice(16)).toLocaleString("fa-IR")} است.`;
  if (code.startsWith("REAPPLY_AFTER:")) return "هنوز نمی‌توانی دوباره درخواست بدهی؛ ۳۰ روز بعد از رد درخواست امکانش هست.";
  if (code.startsWith("MOVE_NOT_ALLOWED") || code === "STATUS_CHANGED") return "وضعیت این درخواست اجازهٔ این کار را نمی‌دهد. صفحه را تازه کن.";
  if (code.startsWith("RELEASE_AFTER:")) return `هنوز ۱۵ دقیقه از انتظار برای مشتری نگذشته؛ از ${new Date(code.slice(14)).toLocaleTimeString("fa-IR", { timeZone: "Asia/Tehran", hour: "2-digit", minute: "2-digit" })} می‌توانی آزادش کنی.`;
  if (status === 404) return "این مورد دیگر وجود ندارد"; // spec §8a: a listed row deleted meanwhile
  if (status === 429) return "تعداد درخواست‌ها زیاد بود؛ یک دقیقه بعد دوباره امتحان کن.";
  if (status === 401) return "اول وارد حسابت شو.";
  if (status === 403) return "اجازهٔ این کار را نداری.";
  return "کاری که خواستی انجام نشد؛ دوباره امتحان کن.";
}

/** Request statuses as technicians and admins see them (customer wording lives on the public site, S5). */
export const REQUEST_STATUS: Record<string, string> = {
  new: "در صف",
  assigned: "برداشته شده",
  in_progress: "در حال انجام",
  waiting_customer: "منتظر مشتری",
  escalated: "ارجاع به کارشناس ارشد",
  appointment_scheduled: "نوبت حضوری",
  awaiting_choice: "منتظر انتخاب مشتری",
  resolved: "تمام شد",
  cancelled: "لغو شد",
};
export const REQUEST_TYPE: Record<string, string> = { remote: "ریموت", onsite: "حضوری" };
/** The service list (claude/Poshtiban_PC_Services_In_Person_Design.md part 3), groups in their order. */
export const SERVICE_GROUP: Record<string, string> = { windows: "ویندوز", software: "نرم‌افزار", network: "شبکه", security: "امنیت", files: "فایل‌ها", hardware: "سخت‌افزار", printers: "چاپگر" };
export const SERVICE_PLACE: Record<string, string> = { any: "از راه دور یا حضوری", in_person: "فقط حضوری", office: "فقط در دفتر" };
export const PRICE_LATER = "قیمت بعد از بررسی";
/** The first option of the request forms, and the category of a request without services (backend/src/requests/topics.ts). */
export const UNKNOWN_SERVICE = "نمی‌دانم، بررسی کنید";
export const REQUEST_TOOL: Record<string, string> = { anydesk: "AnyDesk", dorsandesk: "درسان‌دسک", unknown: "نمی‌دانم" };
export const CONTACT: Record<string, string> = { phone: "تماس تلفنی", whatsapp: "واتساپ", telegram: "تلگرام", bale: "بله" };
export const APPOINTMENT: Record<string, string> = { office: "آوردن دستگاه به دفتر", onsite: "مراجعهٔ کارشناس" };
export const SAMPLE_LABEL = "نمونهٔ آزمایشی";

/** Part B customer panel: the website's own customer wording and form choices (same strings as پشتیبان_رایانه.html). */
export const CUSTOMER_STATUS: Record<string, string> = {
  new: "ثبت شد؛ منتظر کارشناس", assigned: "کارشناس درخواستت را برداشت", in_progress: "در حال انجام", waiting_customer: "منتظر تو هستیم",
  escalated: "به کارشناس ارشد سپرده شد", appointment_scheduled: "نوبت حضوری هماهنگ شد", awaiting_choice: "منتظر انتخاب توست", resolved: "تمام شد", cancelled: "لغو شد",
};
/** DES-19: what the customer should do next, per request status (draft wording). */
export const CUSTOMER_NEXT: Record<string, string> = {
  new: "منتظر برداشتن توسط کارشناس؛ هدف ما پاسخ تا ۱۵ دقیقه است.",
  assigned: "کارشناس درخواستت را برداشته و به‌زودی با تو تماس می‌گیرد.",
  in_progress: "کارشناس روی مشکلت کار می‌کند؛ کاری از تو لازم نیست.",
  waiting_customer: "کارشناس منتظر جواب توست؛ درخواست را باز کن و یادداشت بگذار.",
  escalated: "به کارشناس ارشد سپرده شد؛ کاری از تو لازم نیست.",
  appointment_scheduled: "نوبت حضوری هماهنگ شد؛ زمان و جزئیات را در درخواست ببین.",
  awaiting_choice: "کارشناس می‌گوید این کار حضوری حل می‌شود؛ درخواست را باز کن و دفتر یا خانه را انتخاب کن.",
  resolved: "کار تمام شد. اگر مشکل برگشت، درخواست تازه بفرست.",
  cancelled: "این درخواست لغو شده است.",
};
export const VISIT: Record<string, string> = { office: "دستگاه را به دفتر می‌آورم", visit: "کارشناس پیش من بیاید" };
/** The same two places as staff read them. */
export const VISIT_STAFF: Record<string, string> = { office: "آوردن به دفتر", visit: "مراجعهٔ کارشناس" };
export const OS_CHOICES = ["ویندوز ۱۰ / ۱۱", "ویندوز ۷ / ۸", "مک (macOS)", "لینوکس", "سایر / نمی‌دانم"];
export const REMOTE_TOPICS = ["خطاهای ویندوز و صفحهٔ آبی", "شبکه، اینترنت و وای‌فای", "ویروس، بدافزار و امنیت", "نرم‌افزار، آفیس و ایمیل",
  "درایور و سخت‌افزار", "نسخهٔ پشتیبان و بازیابی فایل", "سایر"];
export const ONSITE_TOPICS = ["ارتقای SSD", "تعویض خمیر حرارتی و سرویس فن", "ارتقای رم", "تعمیر مادربرد و مدار تغذیه", "کار دیگر"];
export const SLOTS = ["۱۰:۰۰ الی ۱۳:۰۰", "۱۴:۰۰ الی ۱۷:۰۰"];
export const OPEN_STATUSES = ["new", "assigned", "in_progress", "waiting_customer", "escalated", "appointment_scheduled", "awaiting_choice"];

/** Activity-log actions (every `writeAudit` action in the backend) plus the prefix groups «leave.» etc. — the filter is a prefix match (spec §10). */
export const AUDIT_ACTION_GROUPS = ["account.", "admin.", "application.", "audit.", "auth.", "change_request.", "code.", "customer.", "document.", "leave.", "owner.", "request.", "technician."];
export const AUDIT_ACTIONS = [
  "account.desk_code_asked", "account.email_changed", "account.email_code_asked", "account.email_code_sent", "account.email_removed", "account.mobile_changed", "account.mobile_changed_in_person", "account.mobile_conflict", "account.password_changed", "account.password_reset", "account.recovery_code", "account.sign_in_code_mailed", "account.sms_step_off", "account.sms_step_on", "account.username_changed",
  "admin.created", "admin.removed",
  "application.started", "application.interview_recorded", "application.note_added", "application.profile_saved", "application.viewed",
  "audit.viewed", "auth.account_locked", "auth.account_locked_any_ip", "auth.account_unlocked", "auth.second_step_failed", "auth.second_step_locked", "auth.second_step_locked_any_ip", "auth.second_step_ok", "auth.sign_in", "auth.sign_in_failed", "auth.sign_in_ok",
  "change_request.approved", "change_request.created", "change_request.rejected", "change_request.withdrawn",
  "applicant.erased", "customer.code_sent", "customer.day_changed", "customer.deleted", "customer.device_added", "customer.device_removed", "customer.device_updated", "customer.note_added",
  "customer.profile_updated", "customer.request_cancelled", "customer.signed_in",
  "code.made", "code.started", "code.stopped", "code.used", "code.wrong", "declarations.accepted", "document.deleted", "document.uploaded", "document.viewed",
  "leave.approved", "leave.cancelled", "leave.end_approved", "leave.end_rejected", "leave.end_requested", "leave.rejected", "leave.requested",
  "owner.entered", "owner.inside_action", "owner.left",
  "request.address_corrected", "request.back_online", "request.cancelled", "request.closed_unanswered", "request.created", "request.handed_over", "request.home_accepted", "request.home_declined", "request.home_offered", "request.personal_data_erased", "request.place_chosen", "request.time_lost", "request.unassigned", "request.viewed", "request.visit_stuck", "seed.demo", "sms.daily_cap_reached",
  "control_exception", "staff.job_granted", "staff.job_removed",
  "technician.days_off_set", "technician.phone_viewed", "technician.profile_updated", "retention.ran", "technician.sign_up_existing", "technician.senior_removed", "technician.senior_set", "technician.signed_up",
];
/** DES-03 (draft wording): readable names for the log. An action not listed here is shown as its key. */
export const AUDIT_LABEL: Record<string, string> = {
  "account.email_code_asked": "کد ایمیل خواسته شد", "account.email_removed": "ایمیل حذف شد", "account.sms_step_on": "کد پیامکی مرحلهٔ دوم روشن شد", "account.sms_step_off": "کد پیامکی مرحلهٔ دوم خاموش شد",
  "account.desk_code_asked": "کد شمارهٔ تازه، حضوری فرستاده شد", "account.email_changed": "ایمیل عوض شد", "account.mobile_changed": "موبایل عوض شد", "account.mobile_changed_in_person": "موبایل حضوری عوض شد", "account.mobile_conflict": "شمارهٔ موبایل تکراری بود",
  "account.password_changed": "رمز عوض شد", "account.password_reset": "رمز فراموش‌شده با کد عوض شد", "account.recovery_code": "کد بازیابی حضوری داده شد", "account.email_code_sent": "کد رمز تازه به ایمیل فرستاده شد", "account.sign_in_code_mailed": "کد ورود به ایمیل فرستاده شد", "account.username_changed": "نام کاربری عوض شد",
  "staff.job_granted": "کاری به همکار داده شد", "staff.job_removed": "کاری از همکار گرفته شد", "control_exception": "دو کارِ کنترل‌کنندهٔ هم به یک نفر داده شد",
  "admin.created": "مدیر ساخته شد", "admin.removed": "دسترسی مدیر برداشته شد",
  "application.started": "درخواست همکاری شروع شد", "application.interview_recorded": "مصاحبه ثبت شد", "application.note_added": "یادداشت به درخواست همکاری اضافه شد",
  "application.profile_saved": "پروفایل کارشناس ذخیره شد", "application.viewed": "درخواست همکاری دیده شد",
  "audit.viewed": "گزارش فعالیت دیده شد", "auth.sign_in": "ورود",
  "auth.sign_in_ok": "ورود موفق", "auth.sign_in_failed": "ورود ناموفق", "auth.account_locked": "حساب قفل شد", "auth.account_locked_any_ip": "حساب از چند آی‌پی قفل شد",
  "auth.account_unlocked": "قفل حساب باز شد", "auth.second_step_ok": "مرحلهٔ دوم ورود موفق", "auth.second_step_failed": "مرحلهٔ دوم ورود ناموفق",
  "auth.second_step_locked": "مرحلهٔ دوم ورود قفل شد", "auth.second_step_locked_any_ip": "مرحلهٔ دوم ورود از چند آی‌پی قفل شد",
  "applicant.erased": "اطلاعات متقاضی پاک شد", "customer.deleted": "حساب مشتری حذف شد", "request.cancelled": "درخواست لغو شد",
  "request.personal_data_erased": "اطلاعات شخصی درخواست پاک شد", "request.unassigned": "درخواست از کارشناس گرفته شد",
  "request.address_corrected": "نشانی درخواست اصلاح شد", "request.home_offered": "آمدن کارشناس به مشتری پیشنهاد شد", "request.home_accepted": "مشتری آمدن کارشناس را قبول کرد", "request.home_declined": "مشتری در دفتر ماند", "request.visit_stuck": "کارشناس نمی‌تواند به ویزیت برود",
  "request.handed_over": "درخواست به خدمات حضوری سپرده شد", "request.place_chosen": "مشتری جای کار حضوری را انتخاب کرد", "request.back_online": "درخواست به صف آنلاین برگشت", "request.closed_unanswered": "درخواست بدون کار حضوری بسته شد",
  "request.time_lost": "وقت نوبت به‌خاطر تعطیلی دفتر لغو شد", "sms.daily_cap_reached": "سقف پیامک روزانه پر شد",
  "change_request.approved": "درخواست اصلاح تأیید شد", "change_request.created": "درخواست اصلاح ثبت شد",
  "change_request.rejected": "درخواست اصلاح رد شد", "change_request.withdrawn": "درخواست اصلاح پس گرفته شد",
  "customer.code_sent": "کد ورود برای مشتری فرستاده شد", "customer.day_changed": "مشتری روز نوبت را عوض کرد", "customer.device_added": "دستگاه مشتری اضافه شد", "customer.device_removed": "دستگاه مشتری حذف شد",
  "customer.device_updated": "دستگاه مشتری ویرایش شد", "customer.note_added": "مشتری یادداشت افزود", "customer.profile_updated": "اطلاعات مشتری عوض شد",
  "customer.request_cancelled": "مشتری درخواست را لغو کرد", "customer.signed_in": "ورود مشتری",
  "code.made": "کد هدیه ساخته شد", "code.started": "کد هدیه شروع شد", "code.stopped": "کد هدیه تمام شد", "code.used": "با کد هدیه خرید شد", "code.wrong": "کد هدیهٔ نادرست",
  "declarations.accepted": "متن‌ها پذیرفته شد", "document.deleted": "مدرک پاک شد", "document.uploaded": "مدرک بارگذاری شد", "document.viewed": "مدرک دیده شد",
  "leave.approved": "مرخصی تأیید شد", "leave.cancelled": "مرخصی لغو شد", "leave.end_approved": "پایان زودتر مرخصی تأیید شد",
  "leave.end_rejected": "پایان زودتر مرخصی رد شد", "leave.end_requested": "پایان زودتر مرخصی خواسته شد", "leave.rejected": "مرخصی رد شد", "leave.requested": "مرخصی خواسته شد",
  "owner.entered": "مالک وارد حساب شد", "owner.inside_action": "کار مالک داخل حساب", "owner.left": "مالک از حساب برگشت",
  "request.created": "درخواست مشتری ثبت شد", "request.viewed": "درخواست مشتری دیده شد", "seed.demo": "داده‌های نمونه ساخته شد",
  "technician.days_off_set": "روزهای تعطیل کارشناس عوض شد", "technician.phone_viewed": "شمارهٔ همکار دیده شد", "technician.profile_updated": "پروفایل کارشناس عوض شد", "technician.senior_removed": "سطح ارشد برداشته شد", "technician.senior_set": "کارشناس ارشد شد",
  "technician.signed_up": "کارشناس ثبت‌نام کرد", "technician.sign_up_existing": "ثبت‌نام با ایمیلی که حساب دارد", "retention.ran": "پاک‌سازی روزانه انجام شد",
};
export const AUDIT_GROUP_LABEL: Record<string, string> = {
  "account.": "حساب", "admin.": "مدیرها", "application.": "درخواست همکاری", "audit.": "گزارش فعالیت", "auth.": "ورود", "change_request.": "درخواست اصلاح",
  "code.": "کد هدیه", "customer.": "مشتری", "document.": "مدارک", "leave.": "مرخصی", "owner.": "مالک", "request.": "درخواست مشتری", "technician.": "کارشناس",
};
export const ROLE_NAME: Record<string, string> = { admin: "مدیر", technician: "کارشناس", customer: "مشتری" };

/** Notes the server writes in English on request history lines (backend/src/requests/moves.ts). */
export const EVENT_NOTES: Record<string, string> = { "assigned by admin": "سپرده‌شده توسط مدیر", "unassigned by admin": "پس‌گرفته‌شده توسط مدیر", "released to queue": "برگشت به صف", "visit time changed": "وقت عوض شد", "technician changed": "کارشناس عوض شد",
  "address corrected": "نشانی اصلاح شد", "technician can\'t go": "کارشناس نمی‌تواند برود", "home visit offered": "آمدن کارشناس پیشنهاد شد" };
