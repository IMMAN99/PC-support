# ---------------- S1-d F-10: root cause = translucent glass surface on modal cards over the dark scrim ----------------
r("F-10", '''    /* Selection cards in AI diagnosis: glass without losing hover/keyboard feedback. */''',
  '''    /* F-10: a modal card sits on the 58% black scrim, so the translucent glass surface rendered grey in the
       light theme and pushed modal text (e.g. disabled calendar days) below 4.5:1. Modal surfaces stay opaque. */
    body .modal-glass-blur > div[class*="bg-white"] { background-color: #ffffff !important; }
    html.dark body .modal-glass-blur > div[class*="bg-white"] { background-color: #1c1c1e !important; }

    /* Selection cards in AI diagnosis: glass without losing hover/keyboard feedback. */''')
r("F-10", '''      color: #75757a !important;            /* F-10: ≈4.6:1 روی کارت سفید (قبلاً 1.47:1) */''',
  '''      color: #6e6e73 !important;            /* F-10: ≈4.7:1 on the calendar card inside the modal (was 1.47:1) */''')

# ---------------- C-203i: interim hero paragraph (owner chose option B, 2026-10-19) until C-203 lands in S5 ----------------
r("C-203i", 'برای مشکلات ویندوز، شبکه، ایمیل و نرم‌افزار، درخواست پشتیبانی از راه دور ثبت کنید؛ نیازی به جابه‌جایی دستگاه نیست. اتصال با اجازه شما برقرار می‌شود و اگر کارشناس در دسترس نباشد، پس از ثبت درخواست با شما تماس گرفته خواهد شد. برای مشکلات سخت‌افزاری نیز می‌توانید به کارگاه تخصصی ما در تهران مراجعه کنید.',
  'مشکل ویندوز، شبکه، ایمیل یا نرم‌افزار داری؟ اول از عیب‌یاب هوشمند کمک بگیر. اگر حل نشد، کارشناس ما با اجازهٔ خودت از طریق AnyDesk یا درسان‌دسک به سیستمت وصل می‌شود. اگر مشکل سخت‌افزاری بود، می‌توانی دستگاه را به دفتر ما در تهران بیاوری یا کارشناس پیش تو بیاید.')
