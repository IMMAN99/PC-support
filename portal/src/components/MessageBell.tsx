import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { api, faDate, faDigits } from "../api";

interface Message { id: string; kind: string; code: string | null; count: number | null; rush: string | null; link: string; createdAt: string; unread: boolean }

/** Drafts until the owner approves them. Never a customer's name, number or problem (staff notifications design). */
export const MESSAGE_TEXT: Record<string, string | ((m: Message) => string)> = {
  request_new: (m) => (m.rush ? "درخواست فوری تازه در صف" : "درخواست تازه در صف"),
  assigned: "یک درخواست به تو سپرده شد",
  visit_changed: "زمان یا جای نوبت تغییر کرد",
  offer_declined: "مشتری آمدن کارشناس را نخواست و به دفتر می‌آید",
  price_accepted: "مشتری قیمت را پذیرفت", service_added: "مشتری خدمتی اضافه کرد",
  price_refused: "مشتری قیمت را نپذیرفت",
  customer_note: "یادداشت تازهٔ مشتری",
  customer_cancelled: "مشتری درخواست را لغو کرد",
  disputed: "مشتری به کار اعتراض کرد",
  taken_away: "این درخواست دیگر با تو نیست",
  request_stalled: "بیش از ده دقیقه است کسی این درخواست را برنداشته",
  visit_stuck: (m) => `کارشناس نمی‌تواند به ویزیت ${m.code ?? ""} برود؛ کارشناس دیگری بگذار.`,
  onsite_waiting: "درخواست حضوری کارشناس ندارد",
  office_closed: (m) => `دفتر تعطیل شد؛ ${faDigits(m.count ?? 0)} نوبت باید جابه‌جا شود`,
  office_opened: "تعطیلی دفتر برداشته شد؛ نوبت‌ها سر جایشان هستند",
  day_chosen: "مشتری روز تازه‌ای انتخاب کرد؛ زمان را تأیید کن",
  lost_sms_failed: "پیامک لغو نوبت به مشتری نرسید؛ تماس بگیر",
  cashout_prepare: "برداشت مشتری باید آماده شود",
  cashout_approve: "برداشت مشتری منتظر تأیید است",
  cashout_pay: "برداشت مشتری آمادهٔ پرداخت است",
  payout_prepare: "برداشت کارشناس باید آماده شود",
  payout_approve: "برداشت کارشناس منتظر تأیید است",
  payout_pay: "برداشت کارشناس آمادهٔ پرداخت است",
  adjustment_approve: "اصلاح اعتبار منتظر تأیید است",
  code_start: "کد هدیهٔ تازه منتظر شروع است",
  dispute_decide: "اعتراض مشتری منتظر تصمیم است",
  team_message: "پیام تازه از دفتر", team_reply: "پیام تازه از کارشناس",
  owner_skipped: "یک مالک قانون ایمنی را رد کرد",
  leave_asked: "درخواست مرخصی منتظر تصمیم است",
};
const textOf = (m: Message) => { const t = MESSAGE_TEXT[m.kind] ?? "پیام تازه"; return typeof t === "string" ? t : t(m); };

const store = { // private windows may refuse storage: then the choice lasts until the page closes
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};
const SOUND = "pp-msg-sound", LAST = "pp-msg-last";

/** Two short tones made here, so there is no file to load. */
function chime(ctx: AudioContext) {
  [660, 880].forEach((hz, i) => {
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + i * 0.16;
    o.frequency.value = hz;
    g.gain.setValueAtTime(0.12, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    o.connect(g); g.connect(ctx.destination);
    o.start(t); o.stop(t + 0.16);
  });
}

/** The worker's messages in the top bar. Asking every 20 seconds also tells the server that the panel is open. */
export function MessageBell() {
  const [data, setData] = useState<{ unread: number; items: Message[] }>({ unread: 0, items: [] });
  const [open, setOpen] = useState(false);
  const [sound, setSound] = useState(() => store.get(SOUND) !== "off");
  const [popups, setPopups] = useState(() => ("Notification" in window ? Notification.permission : "denied"));
  const [heard, setHeard] = useState("");
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const audio = useRef<AudioContext | null>(null), last = useRef<string | null>(null), soundOn = useRef(sound), asking = useRef(false), marking = useRef<Promise<unknown>>(Promise.resolve());
  soundOn.current = sound;

  const announce = useCallback((fresh: Message[]) => {
    setHeard(`${textOf(fresh[0])} ${fresh[0].code ?? ""}`);
    const popup = document.visibilityState === "hidden" && "Notification" in window && Notification.permission === "granted";
    if (!(soundOn.current && audio.current) && !popup) return; // leave it to a tab that can
    // several open tabs hear about the same message; the first one takes it
    if ((store.get(LAST) ?? "") >= fresh[0].createdAt) return;
    store.set(LAST, fresh[0].createdAt);
    if (soundOn.current && audio.current) { void audio.current.resume().catch(() => {}); chime(audio.current); }
    if (popup) {
      try {
        const n = new Notification(textOf(fresh[0]), { tag: "poshtiban-messages" });
        n.onclick = () => { window.focus(); n.close(); };
      } catch { /* phone browsers allow this only from a service worker */ }
    }
  }, []);
  const ask = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    try {
      let d: { unread: number; items: Message[] }, before;
      do { // an answer from before something was read could show it as new again
        before = marking.current;
        await before;
        d = await api("/api/messages", { signal: AbortSignal.timeout(15_000) }); // a lost answer must not stop the asking
      } while (before !== marking.current);
      if (!Array.isArray(d?.items)) return;
      setData(d);
      const seen = last.current, fresh = seen === null ? [] : d.items.filter((m) => m.unread && m.createdAt > seen);
      last.current = d.items.reduce((max, m) => (m.createdAt > max ? m.createdAt : max), seen ?? "");
      if (fresh.length) announce(fresh);
    } catch { /* the last list stays; asked again in 20 seconds */ }
    finally { asking.current = false; }
  }, [announce]);
  useEffect(() => {
    const t = setInterval(() => void ask(), 20_000);
    const back = () => { if (document.visibilityState === "visible") void ask(); };
    const read = () => void ask(); // an open chat has just been read (TeamChat.tsx)
    document.addEventListener("visibilitychange", back);
    window.addEventListener("chat-read", read);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", back); window.removeEventListener("chat-read", read); };
  }, [ask]);
  const { pathname } = useLocation();
  useEffect(() => { void ask(); }, [ask, pathname]); // what was just done on a page may have finished a message's work
  // browsers allow sound only after the first press on the page
  useEffect(() => {
    const ready = () => { if (!audio.current && "AudioContext" in window) audio.current = new AudioContext(); off(); };
    const off = () => { document.removeEventListener("pointerdown", ready); document.removeEventListener("keydown", ready); };
    document.addEventListener("pointerdown", ready); document.addEventListener("keydown", ready);
    return () => { off(); void audio.current?.close?.().catch(() => {}); audio.current = null; };
  }, []);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("keydown", key); document.addEventListener("pointerdown", away);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("pointerdown", away); };
  }, [open]);

  const read = (m: Message) => {
    setOpen(false);
    if (!m.unread) return;
    setData((d) => ({ unread: Math.max(0, d.unread - 1), items: d.items.map((x) => (x.id === m.id ? { ...x, unread: false } : x)) }));
    marking.current = api(`/api/messages/${m.id}/read`, { method: "POST", signal: AbortSignal.timeout(15_000) }).catch(() => {});
  };
  const readAll = () => {
    button.current?.focus(); // the pressed button goes away
    const until = data.items.reduce((max, m) => (m.createdAt > max ? m.createdAt : max), "");
    setData((d) => ({ unread: 0, items: d.items.map((x) => ({ ...x, unread: false })) }));
    marking.current = api("/api/messages/read-all", { method: "POST", json: { until }, signal: AbortSignal.timeout(15_000) }).catch(() => {});
  };
  const { unread, items } = data;
  return (
    <div className="bell" ref={box}>
      <button type="button" ref={button} className="icon-btn" aria-label={unread ? `پیام‌ها، ${faDigits(unread)} تازه` : "پیام‌ها"} aria-expanded={open} aria-controls="messages" onClick={() => setOpen((o) => !o)}>
        <svg viewBox="0 1.7 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z" /><path d="M10 20.5a2 2 0 0 0 4 0" /></svg>
        {unread > 0 && <span className="bell-count" aria-hidden="true">{unread > 99 ? "۹۹+" : faDigits(unread)}</span>}
      </button>
      <span className="sr-only" role="status">{heard}</span>
      {open && <section id="messages" className="bell-panel" aria-label="پیام‌ها">
        <div className="bell-head">
          <h2>پیام‌ها</h2>
          {unread > 0 && <button type="button" className="btn-link" onClick={readAll}>همه را خواندم</button>}
        </div>
        {items.length ? <ul>{items.map((m) => <li key={m.id} data-unread={m.unread}>
          <Link to={m.link} onClick={() => read(m)}>
            <span>{textOf(m)}{m.unread && <span className="sr-only"> (تازه)</span>}</span>
            <small>{m.code && <span className="mono" dir="ltr">{m.code}</span>}<time dateTime={m.createdAt}>{faDate(m.createdAt)}</time></small>
          </Link></li>)}</ul> : <p className="muted">پیامی نداری.</p>}
        <div className="bell-foot">
          <button type="button" role="switch" className="switch" aria-checked={sound} onClick={() => { store.set(SOUND, sound ? "off" : "on"); setSound(!sound); }}>صدا</button>
          {popups === "default" && <button type="button" className="btn-link" onClick={() => void Notification.requestPermission().then(setPopups)}>روشن کردن اعلان مرورگر</button>}
        </div>
      </section>}
    </div>
  );
}
