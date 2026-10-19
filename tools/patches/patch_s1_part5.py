# ---------------- S1-d F-10: root cause = translucent glass surface on modal cards over the dark scrim ----------------
r("F-10", '''    /* Selection cards in AI diagnosis: glass without losing hover/keyboard feedback. */''',
  '''    /* F-10: a modal card sits on the 58% black scrim, so the translucent glass surface rendered grey in the
       light theme and pushed modal text (e.g. disabled calendar days) below 4.5:1. Modal surfaces stay opaque. */
    body .modal-glass-blur > div[class*="bg-white"] { background-color: #ffffff !important; }
    html.dark body .modal-glass-blur > div[class*="bg-white"] { background-color: #1c1c1e !important; }

    /* Selection cards in AI diagnosis: glass without losing hover/keyboard feedback. */''')
r("F-10", '''      color: #75757a !important;            /* F-10: ≈4.6:1 روی کارت سفید (قبلاً 1.47:1) */''',
  '''      color: #6e6e73 !important;            /* F-10: ≈4.7:1 on the calendar card inside the modal (was 1.47:1) */''')
