"""S5 patch: connect the public site to the server (presence badge, remote form, booking, tracking),
remove DEMO_TICKETS and browser-stored requests, and apply the approved `after S5` copy (Copy Register).
Applies to the S4 source (commit 61b1816); it is not idempotent.
Usage (repo root): python3 tools/patches/patch_s5.py پشتیبان_رایانه.html
Every replacement asserts its exact match count in sequence; nothing is written if any check fails."""
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
s = SRC.read_text(encoding="utf-8")
R = []  # (id, old, new, expected_count)


def r(cid, old, new, n=1):
    R.append((cid, old, new, n))


PRIVACY = "اطلاعاتت فقط برای پیگیری همین درخواست استفاده می‌شود و ۱۲ ماه بعد از پایان کار پاک می‌شود."
PRIVACY_P = f'<p class="text-[10px] text-brand-gray text-center leading-relaxed">{PRIVACY}</p>'
TEXTAREA_CLS = ("w-full bg-brand-lightGray dark:bg-[#161617] border border-black/[0.08] dark:border-white/[0.08] rounded-xl "
                "px-3.5 py-2.5 text-xs text-brand-dark dark:text-white placeholder:text-neutral-400 "
                "dark:placeholder:text-neutral-500 focus:outline-none focus:border-brand-blue transition")

# ---------------- header, hero, cards, footer ----------------
r("C-108", 'transition">پیگیری اطلاعات درخواست</button>', 'transition">پیگیری درخواست</button>')
r("C-116/C-219", '\n        پیگیری وضعیت دستگاه\n', '\n        پیگیری درخواست\n')
r("C-219", 'class="hover:underline">پیگیری وضعیت دستگاه</button>', 'class="hover:underline">پیگیری درخواست</button>')
r("C-203", "اگر حل نشد، کارشناس ما با اجازهٔ خودت از طریق AnyDesk یا درسان‌دسک به سیستمت وصل می‌شود. اگر مشکل سخت‌افزاری بود، می‌توانی دستگاه را به دفتر ما در تهران بیاوری یا کارشناس پیش تو بیاید.",
  "اگر حل نشد، درخواست ریموت بده؛ هر وقت یک کارشناس آنلاین باشد، درخواستت را برمی‌دارد و با اجازهٔ خودت از طریق AnyDesk یا درسان‌دسک وصل می‌شود. اگر مشکل سخت‌افزاری بود، برای آوردن دستگاه به دفتر ما در تهران یا آمدن کارشناس پیش تو هماهنگ می‌کنیم.")
r("C-206", ">ثبت درخواست در تمام ساعات شبانه‌روز</span>", ">هر ساعت درخواست بده؛ هر وقت کارشناس آنلاین باشد، جوابت را می‌گیری</span>")
r("C-218", "با کد پیگیری اختصاصی، آخرین وضعیت ثبت‌شده دستگاه و مرحله فعلی بررسی یا تعمیر آن را مشاهده کنید.",
  "با کد پیگیری، آخرین وضعیت درخواستت را ببین؛ از ثبت درخواست تا حل مشکل یا تحویل دستگاه.")
r("C-912", 'transition">پیگیری اطلاعات</button>', 'transition">پیگیری درخواست</button>')
r("C-812", "زمان پاسخ‌گویی و پوشش خدمات مشخص نشده است؛ این فرم اطلاعات را فقط در همین مرورگر ذخیره می‌کند.",
  "هر ساعت می‌توانی درخواست بدهی؛ هر وقت کارشناسی آنلاین باشد، درخواستت را برمی‌دارد. تعداد کارشناس‌های آنلاین را بالای صفحه می‌بینی. حضوری هم شنبه تا چهارشنبه، ساعت ۱۰ تا ۱۷ در دفتر هستیم.")
r("C-1006", "<span>ذخیرهٔ محلی درخواست راهنمایی (این صفحه اتصال برقرار نمی‌کند)</span>", "<span>جوابت را نگرفتی؟ درخواست پشتیبانی ریموت بده ←</span>")

# ---------------- remote section ----------------
r("C-409", '<span class="text-[10px] text-brand-gray">زمان پاسخ‌گویی اعلام نشده</span>',
  '<span class="text-[10px] text-brand-gray">هر وقت کارشناس آنلاین باشد، درخواستت را برمی‌دارد</span>')
r("C-411", "زمان پاسخ‌گویی و امکان پیگیری درخواست مشخص نشده است. اطلاعات این فرم در همین مرورگر ذخیره می‌شود و به سامانهٔ پشتیبانی ارسال نمی‌شود.",
  "بعد از ثبت، یک کد پیگیری می‌گیری و هر وقت خواستی وضعیت درخواستت را می‌بینی.")
r("C-412", "\n            ذخیرهٔ درخواست راهنمایی در مرورگر\n", "\n            ثبت درخواست ریموت\n")
r("C-414", '>ثبت اطلاعات</h3>\n          <p class="text-[11px] text-brand-gray mt-2 leading-relaxed">نام و شرح مشکل را وارد کنید. شناسه‌ای محلی برای مشاهدهٔ اطلاعات ذخیره‌شده در همین مرورگر ساخته می‌شود.</p>',
  '>درخواست بده</h3>\n          <p class="text-[11px] text-brand-gray mt-2 leading-relaxed">اسم، شماره و مشکلت را بنویس؛ یک کد پیگیری می‌گیری.</p>')
r("C-415r", '>بررسی شرایط اتصال</h3>\n          <p class="text-[11px] text-brand-gray mt-2 leading-relaxed">این صفحه اتصال راه دور برقرار نمی‌کند. اگر از ابزار شخص ثالث استفاده می‌کنید، مجوزها و روش پایان اتصال را پیش از اجرا بررسی کنید.</p>',
  '>اتصال با اجازهٔ تو</h3>\n          <p class="text-[11px] text-brand-gray mt-2 leading-relaxed">کارشناس از راهی که خودت انتخاب کردی (تماس یا پیام‌رسان) با تو در ارتباط است؛ AnyDesk یا درسان‌دسک را باز می‌کنی و شناسه و کد یک‌بارمصرف را فقط به همان کارشناس می‌گویی.</p>')

# ---------------- booking ----------------
r("C-1102", "می‌توانید یک یا چند موضوع را هم‌زمان انتخاب فرمایید؛ درخواست فقط در همین مرورگر ذخیره می‌شود و این انتخاب ارائهٔ خدمت یا رزرو را تأیید نمی‌کند:",
  "یک یا چند مورد را انتخاب کن:")
r("C-1133", """          <p class="text-[10px] text-brand-gray mt-1">لازم نیست اسم فنی قطعه را بدانی؛ مشکل را ساده بنویس.</p>
        </div>
""", f"""          <p class="text-[10px] text-brand-gray mt-1">لازم نیست اسم فنی قطعه را بدانی؛ مشکل را ساده بنویس.</p>
        </div>

        <!-- F-01 / C-1133: office drop-off or a technician visit (Tehran only) -->
        <fieldset class="mt-4">
          <legend class="block text-xs font-semibold text-brand-dark dark:text-white mb-1.5">کجا بررسی شود؟</legend>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label class="flex items-center gap-2.5 p-3 rounded-2xl border border-black/[0.08] dark:border-white/[0.08] hover:border-brand-blue cursor-pointer transition">
              <input type="radio" name="bookVisitChoice" value="office" checked onchange="updateBookVisitChoice()" class="w-4 h-4 accent-brand-blue shrink-0">
              <span class="text-xs font-semibold text-brand-dark dark:text-white">دستگاه را به دفتر می‌آورم</span>
            </label>
            <label class="flex items-center gap-2.5 p-3 rounded-2xl border border-black/[0.08] dark:border-white/[0.08] hover:border-brand-blue cursor-pointer transition">
              <input type="radio" name="bookVisitChoice" value="visit" onchange="updateBookVisitChoice()" class="w-4 h-4 accent-brand-blue shrink-0">
              <span>
                <span class="block text-xs font-semibold text-brand-dark dark:text-white">کارشناس پیش من بیاید</span>
                <span class="block text-[10px] text-brand-gray">فعلاً فقط داخل تهران</span>
              </span>
            </label>
          </div>
          <div id="bookAddressWrap" class="hidden mt-3">
            <label for="bookAddressInput" class="block text-xs font-semibold text-brand-dark dark:text-white mb-1.5">نشانی تو:</label>
            <textarea id="bookAddressInput" rows="2" maxlength="300" placeholder="شهر، محله و نشانی دقیق"
                      class="{TEXTAREA_CLS}"></textarea>
          </div>
        </fieldset>
""")
r("C-1108", '\n          <span class="text-brand-gray">اطلاعات این فرم در مرورگر ذخیره می‌شود؛ خدمت یا سفارش بیرونی ایجاد نمی‌شود.</span>', "")
r("C-1111", "زمان انتخابی صرفاً پیشنهادی است؛ زمان نهایی و روش تحویل پس از هماهنگی مشخص می‌شود.",
  "زمانی که انتخاب می‌کنی پیشنهاد توست؛ کارشناس با تو تماس می‌گیرد و زمان قطعی را هماهنگ می‌کند.")
r("C-1115", """        <!-- Intake Info Note -->
        <div class="mt-3 p-3 rounded-2xl bg-black/5 dark:bg-white/5 text-[11px] text-brand-gray flex items-center gap-2.5">
          <svg class="w-4 h-4 shrink-0 text-brand-blue" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="9" stroke-width="2"></circle>
            <path stroke-linecap="round" stroke-width="2" d="M12 8h.01M12 12v4"></path>
          </svg>
          <span>این انتخاب زمان، رزرو قطعی یا اعلام دسترس‌پذیری نیست. زمان و روش تحویل باید جداگانه هماهنگ شود.</span>
        </div>
""", "")
r("C-1123", """            <button type="submit" id="bookSubmitBtn" disabled class="w-2/3 py-3 rounded-full text-xs font-bold transition-all book-submit-btn-disabled">
              ذخیرهٔ درخواست در مرورگر ✓
            </button>
          </div>
""", f"""            <button type="submit" id="bookSubmitBtn" disabled class="w-2/3 py-3 rounded-full text-xs font-bold transition-all book-submit-btn-disabled">
              ثبت درخواست ✓
            </button>
          </div>
          <p id="bookSubmitError" role="alert" class="hidden text-[11px] font-semibold text-rose-500 dark:text-rose-400 leading-relaxed"></p>
          {PRIVACY_P}
""")
r("C-1124/C-1125", """        <h3 class="text-xl font-bold text-brand-dark dark:text-white">درخواست در مرورگر ذخیره شد</h3>
        <p class="text-xs text-brand-gray mt-1">اطلاعات فقط در همین مرورگر ذخیره شده است؛ پیامکی ارسال نشده و نوبت قطعی نیست.</p>""",
  """        <h3 class="text-xl font-bold text-brand-dark dark:text-white">درخواستت ثبت شد</h3>
        <p id="bookSuccessLine" class="text-xs text-brand-gray mt-1">کارشناس برای قطعی کردن زمان با تو تماس می‌گیرد؛ تا آن موقع لطفاً به دفتر نیا.</p>""")
r("booking code", '<b id="bookSuccessCode" class="font-mono text-brand-blue text-sm font-black">PC-1405-834</b>',
  '<b id="bookSuccessCode" class="font-mono text-brand-blue text-sm font-black" dir="ltr"></b>')
r("booking name", '<span id="bookSuccessName" class="font-bold text-brand-dark dark:text-white">علیرضا شمس</span>',
  '<span id="bookSuccessName" class="font-bold text-brand-dark dark:text-white"></span>')
r("F-01 office row", """          <div class="flex justify-between items-center">
            <span class="text-brand-gray shrink-0">نشانی دفتر:</span>""", """          <div id="bookSuccessOfficeRow" class="flex justify-between items-center">
            <span class="text-brand-gray shrink-0">نشانی دفتر:</span>""")
r("C-1129", """          <div class="font-bold flex items-center gap-1.5 text-[11px]">
            <span>✓</span>
            <span>این فرم مراجعه یا تحویل دستگاه را هماهنگ نمی‌کند؛ نشانی و شرایط را فقط از ارائه‌دهندهٔ موردنظر تأیید کنید.</span>
          </div>
""", "")
r("C-1132", """          <button onclick="openTrackingModalWithCode(document.getElementById('bookSuccessCode').textContent)" class="w-full sm:w-1/2 py-3 bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-brand-dark dark:text-white rounded-full text-xs font-bold transition">
            مشاهدهٔ اطلاعات درخواست
          </button>""", """          <button onclick="openTrackingModalWithCode(document.getElementById('bookSuccessCode').textContent, lastSubmittedLast4)" class="w-full sm:w-1/2 py-3 bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-brand-dark dark:text-white rounded-full text-xs font-bold transition">
            پیگیری درخواست
          </button>""")

# ---------------- tracking modal ----------------
r("C-1202", "شناسهٔ درخواست را برای جست‌وجو وارد کنید:", "کد پیگیری و ۴ رقم آخر موبایلت را وارد کن:")
r("C-1204", """        <input type="text" id="trackingSearchInput" aria-label="کد پیگیری" value="PC-1405-912" placeholder="مثلاً PC-1405-912" dir="ltr" class="flex-1 bg-brand-lightGray dark:bg-[#161617] border border-black/[0.08] dark:border-white/[0.08] rounded-2xl px-4 py-2.5 text-xs text-brand-dark dark:text-white font-mono focus:outline-none focus:border-brand-blue">""",
  """        <input type="text" id="trackingSearchInput" aria-label="کد پیگیری" placeholder="مثلاً PC-7K3QX9" dir="ltr" autocomplete="off" class="col-span-2 w-full min-w-0 bg-brand-lightGray dark:bg-[#161617] border border-black/[0.08] dark:border-white/[0.08] rounded-2xl px-4 py-2.5 text-xs text-brand-dark dark:text-white font-mono focus:outline-none focus:border-brand-blue">
        <input type="text" id="trackingLast4Input" aria-label="۴ رقم آخر موبایل" title="۴ رقم آخر موبایل" placeholder="مثلاً ۴۵۶۷" inputmode="numeric" maxlength="4" dir="ltr" autocomplete="off" class="w-full min-w-0 bg-brand-lightGray dark:bg-[#161617] border border-black/[0.08] dark:border-white/[0.08] rounded-2xl px-3 py-2.5 text-xs text-brand-dark dark:text-white font-mono text-center focus:outline-none focus:border-brand-blue">""")
r("C-1204 layout", '      <!-- Search Input -->\n      <div class="mt-6 flex gap-2">',
  '      <!-- Search: code on top; last 4 digits + button below (fits a 320px phone) -->\n      <div class="mt-6 grid grid-cols-2 gap-2">')
r("C-1205", """      <!-- Quick sample pills -->
      <div class="mt-2.5 flex items-center gap-1.5 text-[11px] text-brand-gray">
        <span>نمونه‌ها:</span>
        <button onclick="setTrackingDemo('PC-1405-912')" class="font-mono text-brand-blue hover:underline">PC-1405-912</button>
        <span>•</span>
        <button onclick="setTrackingDemo('BK-1405-408')" class="font-mono text-brand-blue hover:underline">BK-1405-408</button>
        <span>•</span>
        <button onclick="setTrackingDemo('QC-1405-215')" class="font-mono text-brand-blue hover:underline">QC-1405-215</button>
      </div>
""", "")
r("A-23 result hidden", '<div id="trackingResultCard" class="mt-6 p-5', '<div id="trackingResultCard" aria-live="polite" class="hidden mt-6 p-5')
r("C-1207", """            <span class="text-[10px] text-brand-gray block">دستگاه:</span>
            <b id="trackDeviceTitle" class="text-brand-dark dark:text-white">لپ‌تاپ Asus Vivobook Pro 15</b>""",
  """            <span class="text-[10px] text-brand-gray block">درخواست:</span>
            <b id="trackDeviceTitle" class="text-brand-dark dark:text-white" dir="auto"></b>""")
r("C-1208 default", """          <span id="trackStatusBadge" class="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-brand-blue/10 text-brand-blue">
            اطلاعات محلی — وضعیت بیرونی تأیید نشده
          </span>""", """          <span id="trackStatusBadge" class="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-brand-blue/10 text-brand-blue"></span>""")
r("C-1209", """            <span id="stepLabel1" class="text-emerald-500">گام ۱</span>
            <span id="stepLabel2" class="text-emerald-500">گام ۲</span>
            <span id="stepLabel3" class="text-brand-blue">گام ۳</span>
            <span id="stepLabel4" class="text-brand-gray">گام ۴</span>""", """            <span id="stepLabel1" class="text-brand-gray">ثبت</span>
            <span id="stepLabel2" class="text-brand-gray">کارشناس</span>
            <span id="stepLabel3" class="text-brand-gray">در حال انجام</span>
            <span id="stepLabel4" class="text-brand-gray">تمام</span>""")
r("progress default", '<div id="trackProgressBar" class="h-full bg-brand-blue rounded-full transition-all duration-500" style="width: 75%"></div>',
  '<div id="trackProgressBar" class="h-full bg-brand-blue rounded-full transition-all duration-500" style="width: 0%"></div>')
r("C-1210", """          <b>یادداشت محلی:</b> <span id="trackTechnicianNotes">این یادداشت محلی انجام تعمیر، نصب قطعه یا انتقال داده را تأیید نمی‌کند.</span>
        </div>""", """          <b>یادداشت کارشناس:</b> <span id="trackTechnicianNotes"></span>
        </div>
        <div id="trackAppointmentRow" class="hidden text-[11px] text-brand-gray leading-relaxed">
          <b>زمان نوبت:</b> <span id="trackAppointmentText"></span>
        </div>""")

# ---------------- remote modal ----------------
r("C-1303 default", '<p id="remoteModalPresence" class="mt-2 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">زمان پاسخ‌گویی و ارائهٔ خدمت تأیید نشده است.</p>',
  '<p id="remoteModalPresence" class="mt-2 text-[11px] font-semibold text-brand-gray">وضعیت کارشناس‌ها فعلاً معلوم نیست</p>')
r("C-1304", "\n          این صفحه اتصال از راه دور برقرار نمی‌کند. پیش از استفاده از ابزار شخص ثالث، شرایط و مجوزها را بررسی کنید؛ نشانی و ساعات پذیرش حضوری اعلام نشده است.\n",
  "\n          کارشناس از راهی که انتخاب می‌کنی با تو در ارتباط است و با اجازهٔ خودت از طریق AnyDesk یا درسان‌دسک وصل می‌شود. شناسه و کد یک‌بارمصرف را فقط به همان کارشناس بگو.\n")
r("C-1311", ">روش تماس ترجیحی (فقط در این مرورگر ذخیره می‌شود)</label>", ">از چه راهی با تو در ارتباط باشیم؟</label>")
r("C-1313", "\n              می‌دانم این فرم اتصال از راه دور برقرار نمی‌کند؛ اگر جداگانه از ابزار شخص ثالث استفاده کنم، مجوزها را بررسی و فقط با رضایت خود اقدام می‌کنم.\n",
  "\n              اجازه می‌دهم کارشناس پشتیبان پی‌سی برای حل این مشکل، با تأیید خودم از راه دور به سیستمم وصل شود. هر وقت بخواهم می‌توانم اتصال را قطع کنم.\n")
r("C-1314", """          <button type="submit" class="w-full py-3 bg-brand-blue hover:bg-brand-blueHover text-white rounded-full text-xs font-bold transition shadow-sm">
            ذخیرهٔ اطلاعات در مرورگر
          </button>""", f"""          <p id="remoteSubmitError" role="alert" class="hidden text-[11px] font-semibold text-rose-500 dark:text-rose-400 leading-relaxed"></p>
          <button type="submit" id="remoteSubmitBtn" class="w-full py-3 bg-brand-blue hover:bg-brand-blueHover text-white rounded-full text-xs font-bold transition shadow-sm">
            ثبت درخواست
          </button>
          {PRIVACY_P}""")
r("C-1315", ">اطلاعات درخواست در مرورگر ذخیره شد</h3>", ">درخواستت ثبت شد</h3>")
r("remote code default", '<b id="remoteSuccessCode" class="block mt-1 font-mono text-2xl font-black text-brand-blue" dir="ltr">RM-1405-000</b>',
  '<b id="remoteSuccessCode" class="block mt-1 font-mono text-2xl font-black text-brand-blue" dir="ltr"></b>')
r("remote track button", "var c=document.getElementById('remoteSuccessCode').textContent; closeRemoteModal(); openTrackingModalWithCode(c);",
  "var c=document.getElementById('remoteSuccessCode').textContent; closeRemoteModal(); openTrackingModalWithCode(c, lastSubmittedLast4);")

# ---------------- JS: presence (A-06, A-22) ----------------
r("presence comment", """    /* T-17 / A-22: number of technicians online. null = unknown: there is no server in S1,
       so the badge stays grey. S5 sets it from the presence API through setPresenceOnline(). */""",
  """    /* T-17 / A-22: number of technicians online, from GET /api/presence (see refreshPresence).
       null = unknown (server not reachable, or the page was opened as a file): the badge is grey. */""")
r("C-1303", """      if (modalPresence) {
        modalPresence.textContent = 'زمان پاسخ‌گویی و امکان ارائهٔ خدمت اعلام نشده است.';
        modalPresence.className = 'mt-2 text-[11px] font-semibold text-brand-gray';
      }""", """      if (modalPresence) {
        modalPresence.textContent = {
          online: `${faNum(n)} کارشناس آنلاین است — درخواستت را ثبت کن`,
          offline: '۰ کارشناس آنلاین — درخواستت در صف می‌ماند',
          unknown: 'وضعیت کارشناس‌ها فعلاً معلوم نیست'
        }[state];
        modalPresence.className = 'mt-2 text-[11px] font-semibold ' + {
          online: 'text-emerald-600 dark:text-emerald-400', offline: 'text-rose-500 dark:text-rose-400', unknown: 'text-brand-gray'
        }[state];
      }""")
r("API client", """    function renderIntakeHours() {""", """    /* S5: the server API. apiBase comes from window.POSHTIBAN_CONFIG (set at build time) or defaults to this
       page's own origin over http(s) (run-preview.sh forwards /api to the backend). Opened as a file: no API and
       no network request at all. Cookies are never sent; the public routes don't need them. */
    const API_BASE = (function () {
      const c = window.POSHTIBAN_CONFIG;
      if (c && typeof c.apiBase === 'string') return c.apiBase.replace(/\\/$/, '');
      return /^https?:$/.test(location.protocol) ? '' : null;
    })();
    async function apiCall(path, body) {
      if (API_BASE === null) throw new Error('NO_API');
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      try {
        const res = await fetch(API_BASE + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          credentials: 'omit', cache: 'no-store', signal: ctrl.signal
        });
        let data = null;
        try { data = await res.json(); } catch (_) {}
        return { status: res.status, data };
      } finally { clearTimeout(timer); }
    }
    async function refreshPresence() {
      if (API_BASE === null) return setPresenceOnline(null);
      let n = null;
      try {
        const r = await apiCall('/api/presence');
        if (r.status === 200 && r.data) n = r.data.online;
      } catch (_) {}
      return setPresenceOnline(n);
    }
    function startPresencePolling() {
      refreshPresence();
      setInterval(() => { if (!document.hidden) refreshPresence(); }, 30000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshPresence(); });
    }

    /* Requests go to the server only; nothing is kept in the browser. On failure the form keeps what was typed. */
    const SUBMIT_ERRORS = {
      unreachable: 'الان نمی‌توانیم درخواستت را ثبت کنیم؛ چیزهایی که نوشتی سر جایش است. کمی بعد دوباره امتحان کن.',
      invalid: 'بعضی از اطلاعات درست نیست؛ یک بار دیگر بررسی کن.',
      busy: 'چند درخواست پشت‌سرهم فرستادی؛ چند دقیقه بعد دوباره امتحان کن.'
    };
    let lastSubmittedLast4 = '';
    async function submitServiceRequest(body) {
      try {
        const r = await apiCall('/api/requests', body);
        if (r.status === 201 && r.data && /^PC-[A-Z0-9]{6}$/.test(r.data.code)) {
          lastSubmittedLast4 = body.phone.slice(-4);
          return { ok: true, code: r.data.code };
        }
        if (r.status === 429) return { ok: false, message: SUBMIT_ERRORS.busy };
        if (r.status >= 400 && r.status < 500) return { ok: false, message: SUBMIT_ERRORS.invalid };
      } catch (_) {}
      return { ok: false, message: SUBMIT_ERRORS.unreachable };
    }
    function showFormError(id, message) {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = message || '';
      el.classList.toggle('hidden', !message);
    }

    function renderIntakeHours() {""")

# ---------------- JS: booking ----------------
r("F-01 visit choice fn", """    function updateIntakeCheckboxesState() {""", """    function getBookVisitChoice() {
      const el = document.querySelector('input[name="bookVisitChoice"]:checked');
      return el ? el.value : 'office';
    }
    function updateBookVisitChoice() {
      const wrap = document.getElementById('bookAddressWrap');
      if (wrap) wrap.classList.toggle('hidden', getBookVisitChoice() !== 'visit');
    }

    function updateIntakeCheckboxesState() {""")
r("booking submit", """    function confirmBooking(e) {
      e.preventDefault();
""", """    async function confirmBooking(e) {
      e.preventDefault();
      showFormError('bookSubmitError', '');
""")

R2 = []  # (id, start marker, end marker, replacement) — replaces start..end inclusive


def between(cid, start, end, new):
    R2.append((cid, start, end, new))


between("booking send", "      playHapticSound('success');\n      const nameInput = document.getElementById(\"bookNameInput\");",
        '      showToast("درخواست در همین مرورگر ذخیره شد؛ نوبت قطعی نیست.");\n    }', """      const visitChoice = getBookVisitChoice();
      const addressEl = document.getElementById('bookAddressInput');
      const address = addressEl ? addressEl.value.trim() : '';
      if (visitChoice === 'visit' && address.length < 5) {
        goToBookingStep(1);
        showToast("نشانی‌ات را کامل بنویس.");
        if (addressEl) addressEl.focus();
        return;
      }
      const nameInput = document.getElementById("bookNameInput");
      const clientName = nameInput ? nameInput.value.trim() : "";
      const modelInput = document.getElementById("bookModelInput");
      const deviceModel = modelInput ? modelInput.value.trim() : "";
      const phoneInput = document.getElementById("bookPhoneInput");
      const clientPhone = normalizeFaDigits(phoneInput ? phoneInput.value.trim() : "");

      const phoneRegex = /^09[0-9]{9}$/;
      if (!phoneRegex.test(clientPhone)) {
        showToast("شماره موبایلت را درست وارد کن؛ ۱۱ رقم، مثلاً ۰۹۱۲XXXXXXX");
        if (phoneInput) phoneInput.focus();
        return;
      }

      const SERVICE_NAMES = { ssd: 'ارتقای SSD', thermal: 'تعویض خمیر حرارتی و سرویس فن', ram: 'ارتقای رم', mobo: 'تعمیر مادربرد و مدار تغذیه', other: 'کار دیگر' };
      const otherText = ((document.getElementById('bookOtherServiceInput') || {}).value || '').trim();
      const description = [deviceModel && `دستگاه: ${deviceModel}`, selectedBookingServiceIds.has('other') && otherText && `توضیح: ${otherText}`]
        .filter(Boolean).join('\\n').slice(0, 1000);
      const btn = document.getElementById("bookSubmitBtn");
      if (btn) btn.disabled = true;
      const result = await submitServiceRequest({
        type: 'onsite', name: clientName, phone: clientPhone,
        category: Array.from(selectedBookingServiceIds).map(id => SERVICE_NAMES[id] || id).join('، ').slice(0, 200),
        description, preferredDate: selectedBookingDateStr, preferredSlot: selectedBookingTimeStr,
        visitChoice, address: visitChoice === 'visit' ? address : undefined
      });
      updateIntakeCheckboxesState();
      if (!result.ok) {
        showFormError('bookSubmitError', result.message);
        showToast(result.message);
        return;
      }
      playHapticSound('success');

      const successCode = document.getElementById("bookSuccessCode");
      const successName = document.getElementById("bookSuccessName");
      const successCount = document.getElementById("bookSuccessServicesCount");
      const successTime = document.getElementById("bookSuccessTime");
      const successLine = document.getElementById("bookSuccessLine");
      const officeRow = document.getElementById("bookSuccessOfficeRow");

      if (successCode) successCode.textContent = result.code;
      if (successName) successName.textContent = clientName;
      if (successCount) successCount.textContent = `${selectedBookingServiceIds.size} مورد`;
      if (successTime) successTime.textContent = `${selectedBookingDateStr} — زمان پیشنهادی`;
      if (successLine) successLine.textContent = visitChoice === 'visit'
        ? 'کارشناس برای قطعی کردن زمان و نشانی با تو تماس می‌گیرد.'
        : 'کارشناس برای قطعی کردن زمان با تو تماس می‌گیرد؛ تا آن موقع لطفاً به دفتر نیا.';
      if (officeRow) officeRow.classList.toggle('hidden', visitChoice === 'visit');

      goToBookingStep(4);
      showToast("درخواستت ثبت شد ✓");
    }""")

# ---------------- JS: tracking (A-23, A-24) ----------------
between("tracking", "    const DEMO_TICKETS = {", "    /* SSD Speed Booster Benchmark Logic */", """    function openTrackingModal() {
      playHapticSound('click');
      const modal = document.getElementById("trackingModal");
      if (!modal) return;
      modal.classList.remove("hidden");
      modal.classList.add("grid");
      lockBodyScroll();
    }

    function openTrackingModalWithCode(code, last4) {
      closeBookingModal();
      openTrackingModal();
      const input = document.getElementById("trackingSearchInput");
      const last4Input = document.getElementById("trackingLast4Input");
      if (input) input.value = code || '';
      if (last4Input) last4Input.value = last4 || '';
      if (code && last4) searchTrackingTicket();
    }

    function closeTrackingModal() {
      const modal = document.getElementById("trackingModal");
      if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("grid");
      }
      unlockBodyScroll();
    }

    // C-1208 / C-1209: server status → customer wording and progress step (ثبت · کارشناس · در حال انجام · تمام)
    const TRACK_STATUS = {
      new: ['ثبت شد؛ منتظر کارشناس', 1], assigned: ['کارشناس درخواستت را برداشت', 2], in_progress: ['در حال انجام', 3],
      waiting_customer: ['منتظر تو هستیم', 3], escalated: ['به کارشناس ارشد سپرده شد', 2],
      appointment_scheduled: ['نوبت حضوری هماهنگ شد', 3], resolved: ['تمام شد', 4], cancelled: ['لغو شد', 0]
    };
    const APPOINTMENT_KIND = { office: 'آوردن دستگاه به دفتر', onsite: 'مراجعهٔ کارشناس' };
    let trackingBusy = false;

    async function searchTrackingTicket() {
      if (trackingBusy) return;
      playHapticSound('click');
      const input = document.getElementById("trackingSearchInput");
      const last4Input = document.getElementById("trackingLast4Input");
      const val = normalizeFaDigits(input ? input.value : "").trim().toUpperCase();
      const last4 = normalizeFaDigits(last4Input ? last4Input.value : "").trim();

      if (!val) {
        showToast("کد پیگیری را وارد کن.");
        return;
      }
      if (!/^\\d{4}$/.test(last4)) {
        showToast("۴ رقم آخر موبایلت را وارد کن.");
        if (last4Input) last4Input.focus();
        return;
      }

      const card = document.getElementById("trackingResultCard");
      const deviceTitle = document.getElementById("trackDeviceTitle");
      const statusBadge = document.getElementById("trackStatusBadge");
      const techNotes = document.getElementById("trackTechnicianNotes");
      const apptRow = document.getElementById("trackAppointmentRow");
      const apptText = document.getElementById("trackAppointmentText");
      const progressBar = document.getElementById("trackProgressBar");
      const labels = [1, 2, 3, 4].map(i => document.getElementById(`stepLabel${i}`));

      let r = null;
      trackingBusy = true;
      try { r = await apiCall('/api/requests/track', { code: val, last4 }); } catch (_) {}
      trackingBusy = false;

      if (!r || (r.status !== 200 && r.status !== 404)) {
        if (card) card.classList.add("hidden");
        showToast("الان نمی‌توانیم وضعیت را ببینیم؛ کمی بعد دوباره امتحان کن.");
        return;
      }
      if (card) card.classList.remove("hidden");
      if (deviceTitle) deviceTitle.textContent = `درخواست ${val}`;
      if (apptRow) apptRow.classList.add("hidden");
      renderTrackDispute(val);

      if (r.status === 404 || !r.data || !TRACK_STATUS[r.data.status]) {
        if (statusBadge) statusBadge.textContent = "درخواستی پیدا نشد";
        if (techNotes) techNotes.textContent = "با این کد و شماره درخواستی پیدا نکردیم؛ یک بار دیگر بررسی کن.";
        if (progressBar) progressBar.style.width = "0%";
        labels.forEach(el => { if (el) el.className = "text-brand-gray"; });
        return;
      }

      const [statusText, step] = TRACK_STATUS[r.data.status];
      if (statusBadge) statusBadge.textContent = statusText;
      if (techNotes) techNotes.textContent = r.data.publicNote || '—';
      if (r.data.appointment && r.data.appointment.at && apptRow && apptText) {
        const when = new Date(r.data.appointment.at).toLocaleString('fa-IR', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Tehran' });
        apptText.textContent = [APPOINTMENT_KIND[r.data.appointment.kind], when].filter(Boolean).join(' · ');
        apptRow.classList.remove("hidden");
      }
      if (progressBar) progressBar.style.width = `${step * 25}%`;
      labels.forEach((el, i) => {
        if (el) el.className = i + 1 < step || step === 4 ? "text-emerald-500 font-bold" : i + 1 === step ? "text-brand-blue font-bold" : "text-brand-gray";
      });
      showToast(`وضعیت درخواست ${val} ✓`);
    }

    /* SSD Speed Booster Benchmark Logic */""")

# ---------------- JS: remote form ----------------
r("remote submit", """    function handleRemoteSubmit(e) {
      e.preventDefault();
""", """    async function handleRemoteSubmit(e) {
      e.preventDefault();
      showFormError('remoteSubmitError', '');
""")
between("remote send", "      const clientName = (nameEl && nameEl.value.trim()) || \"کاربر گرامی\";",
        "        nextEl.textContent = 'شناسه در همین مرورگر ذخیره شد؛ درخواست به پشتیبان ارسال نشده و تماسی برقرار نمی‌شود.';\n      }",
        """      const clientName = nameEl ? nameEl.value.trim() : "";
      const phone = normalizeFaDigits(phoneEl ? phoneEl.value.trim() : "");
      const osLabel = osEl ? osEl.value : "سایر / نمی‌دانم";
      const category = catEl ? catEl.value : "سایر";
      const tool = toolEl ? toolEl.value : "";
      const problem = problemEl ? problemEl.value.trim() : "";
      const channel = channelEl ? channelEl.value : "تماس تلفنی";

      if (!/^09[0-9]{9}$/.test(phone)) {
        showToast("شماره موبایلت را درست وارد کن؛ ۱۱ رقم، مثلاً ۰۹۱۲XXXXXXX");
        if (phoneEl) phoneEl.focus();
        return;
      }
      if (!consentEl || !consentEl.checked) {
        showToast("برای ثبت درخواست، تیک اجازهٔ اتصال را بزن.");
        return;
      }

      const TOOL_KEYS = { 'AnyDesk': 'anydesk', 'درسان‌دسک (DorsanDesk)': 'dorsandesk' };
      const CONTACT_KEYS = { 'تماس تلفنی': 'phone', 'واتساپ': 'whatsapp', 'تلگرام': 'telegram', 'بله': 'bale' };
      const btn = document.getElementById("remoteSubmitBtn");
      if (btn) btn.disabled = true;
      const result = await submitServiceRequest({
        type: 'remote', name: clientName, phone, os: osLabel, category, tool: TOOL_KEYS[tool] || 'unknown',
        contactMethod: CONTACT_KEYS[channel] || 'phone', consent: true, description: problem
      });
      if (btn) btn.disabled = false;
      if (!result.ok) {
        showFormError('remoteSubmitError', result.message);
        showToast(result.message);
        return;
      }
      const code = result.code;

      const codeEl = document.getElementById("remoteSuccessCode");
      const nextEl = document.getElementById("remoteSuccessNext");
      const handoffEl = document.getElementById("remoteSuccessHandoff");
      if (codeEl) codeEl.textContent = code;

      if (nextEl) {
        nextEl.textContent = 'هر وقت کارشناسی آنلاین باشد، از راهی که انتخاب کردی با تو در ارتباط می‌شود. این کد را نگه دار.';
      }""")
r("C-1319", """      if (successView) successView.classList.remove("hidden");
      playHapticSound("success");
    }""", """      if (successView) successView.classList.remove("hidden");
      playHapticSound("success");
      showToast("درخواستت ثبت شد ✓");
    }""")

# ---------------- start polling; drop requests kept by older versions of this page ----------------
r("init", """    function initShopHours() {   // legacy initializer retained for existing callers
      renderPresence();""", """    function initShopHours() {   // legacy initializer retained for existing callers
      renderPresence();
      startPresencePolling();
      // S5: requests now live on the server; remove customer data older versions stored in this browser.
      try { localStorage.removeItem('poshtiban_tickets'); localStorage.removeItem('poshtiban_last_phone'); } catch (_) {}""")

# ---------------- apply ----------------
for cid, old, new, n in R:
    c = s.count(old)
    if c != n:
        raise SystemExit(f"{cid}: expected {n} match(es), found {c}")
    s = s.replace(old, new)
for cid, start, end, new in R2:
    if s.count(start) != 1 or s.count(end) != 1:
        raise SystemExit(f"{cid}: markers not unique ({s.count(start)}, {s.count(end)})")
    a = s.index(start)
    b = s.index(end, a) + len(end)
    s = s[:a] + new + s[b:]
SRC.write_text(s, encoding="utf-8")
print(f"S5 patch applied: {len(R)} replacements, {len(R2)} block rewrites")
