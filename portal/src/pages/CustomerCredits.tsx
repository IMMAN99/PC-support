import { useCallback, useEffect, useState } from "react";
import { FreshError } from "../components/FreshError";
import { Link, useSearchParams } from "react-router";
import { api, ApiError, faDate, faDigits, latinDigits, siteUrl } from "../api";
import { errorText } from "../fa";
import { ErrorNote, Icon, useAction } from "../components/ui";
import { hoursLeft, timesName } from "../components/JobMoney";
import { PlanCard } from "../components/PlanCard";

interface Credits {
  available: number; cashable: number; held: number; heldForJobs?: number; creditToman: number; confirmHours: number;
  inProcess: { code: string; kind: "job" | "visit_fee" | "urgent_fee"; title: string | null; credits: number; status: string; doneAt: string | null; toldAt: string | null; quantity: number; disputed: boolean }[];
  history: { at: string; change: number; reason: string; note: string | null; source?: string | null; requestCode?: string | null }[];
  payments: { id: string; credits: number; amountToman: number; status: string; createdAt: string; plan?: "home" | "office" | null; giftCredits?: number }[];
  cashouts: { id: string; credits: number; amountToman: number; status: string; createdAt: string; shebaLast4: string }[];
}
// shortcut: copy of the site's PRICING for showing prices; the server prices the order itself (backend/src/credits/pricing.ts)
const PACKS = [60, 300, 900];
const price = (c: number, toman: number) => Math.round((c * toman * (100 - (c >= 900 ? 10 : c >= 300 ? 5 : 0))) / 100 / 1000) * 1000;
const n = (v: number) => v.toLocaleString("fa-IR");
const REASON: Record<string, string> = { purchase: "خرید اعتبار", adjustment: "اصلاح اعتبار", refund: "بازگشت اعتبار", cashout_hold: "درخواست برداشت", cashout_release: "بازگشت از برداشت", expire: "پایان اعتبار",
  job_hold: "نگه‌داشته برای کار", job_release: "برگشت از کار" };
const CASHOUT_STATUS: Record<string, string> = { requested: "ثبت شد", prepared: "در حال بررسی", approved: "تأیید شد، در صف واریز", paid: "واریز شد", rejected: "رد شد", cancelled: "لغو شد" };
interface Offer { code: string; percent: number; maxGift: number; minCredits: number }
const giftOf = (o: Offer, credits: number) => Math.min(Math.floor((credits * o.percent) / 100), o.maxGift);   // as in backend/src/codes/codes.ts; the server checks the number shown
const CODE = "pp-gift-code";   // a code in use survives the trip to Zarinpal, so a payment that failed doesn't lose it
const kept = { get: () => { try { return sessionStorage.getItem(CODE) ?? ""; } catch { return ""; } }, set: (v: string) => { try { if (v) sessionStorage.setItem(CODE, v); else sessionStorage.removeItem(CODE); } catch { /* storage off: typed again */ } } };
const NEEDED = "pp-credit-needed";   // this tab was opened by a page that waits for the credit; it survives the trip to Zarinpal
/** What a line in process waits for. */
const waits = (x: Credits["inProcess"][number], hours: number) => x.disputed ? "اعتراض در حال بررسی است"
  : x.kind === "visit_fee" ? "نگه داشته شده تا آمدن کارشناس" : x.kind === "urgent_fee" ? "نگه داشته شده تا قبول کارشناس"
  : x.status === "done" ? `تمام شد؛ منتظر تأیید تو${x.toldAt ? ` (${n(hoursLeft(x.toldAt, hours))} ساعت مانده)` : ""}` : "کار در حال انجام است";
const session = { get: () => { try { return sessionStorage.getItem(NEEDED); } catch { return null; } }, set: (on: boolean) => { try { if (on) sessionStorage.setItem(NEEDED, "1"); else sessionStorage.removeItem(NEEDED); } catch { /* storage off: no hint */ } } };
const OPEN = ["requested", "prepared", "approved"];

/** «اعتبار من»: balance, buying credit through Zarinpal, cashing out refunded credit (design: claude/Poshtiban_PC_Credits_Payments_Design.md §13). */
export function CustomerCredits() {
  const [params] = useSearchParams();
  const [c, setC] = useState<Credits | null>(null);
  const [error, setError] = useState<unknown>(null);
  const need = Number(params.get("need")) || 0;   // what is missing for the option the customer came from; a purchase is 30 to 3000
  const [custom, setCustom] = useState(need > 0 ? String(Math.min(3000, Math.max(30, Math.ceil(need)))) : "");
  const returned = params.has("payment");
  useEffect(() => { if (!returned) session.set(need > 0); }, [need, returned]);
  const [co, setCo] = useState({ credits: "", sheba: "", holderName: "" });
  useEffect(() => { if (c && (need > 0 || params.has("code"))) document.getElementById("buy-credit")?.scrollIntoView?.(); }, [!!c, need]);   // past the plans, to the filled-in amount or code
  const buy = useAction(), cash = useAction(), checking = useAction();
  const [code, setCode] = useState(() => params.get("code") ?? kept.get()), [offer, setOffer] = useState<Offer | null>(null);
  const check = (typed: string) => void checking.run(async () => {
    setOffer(null);
    kept.set("");   // kept again only when it works
    const o = await api<Offer>("/api/customer/codes/check", { method: "POST", json: { code: typed } });
    setOffer(o); setCode(o.code); kept.set(o.code);
  });
  const drop = () => { setCode(""); setOffer(null); kept.set(""); buy.setError(null); checking.setError(null); };
  const loaded = !!c;
  useEffect(() => { // a code from a link or from before the payment is looked up by itself; after a paid purchase it is used up
    if (!c || !code) return;
    if (back?.status === "paid") drop(); else check(code);
  }, [loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  const back = params.get("payment") ? c?.payments.find((p) => p.id === params.get("payment")) : undefined;
  const load = useCallback(() => { api<Credits>("/api/customer/credits").then(setC).catch(setError); }, []);
  useEffect(load, [load]);

  const pay = (credits: number) => void buy.run(async () => {
    // the page has said that the code gives nothing below its smallest purchase; a typed code that wasn't looked up is sent too, so it is never lost in silence
    const gift = !code.trim() || (offer && credits < offer.minCredits) ? {} : offer ? { code: offer.code, giftCredits: giftOf(offer, credits) } : { code: code.trim() };
    const r = await api<{ redirectUrl: string }>("/api/customer/payments", { method: "POST", json: { credits, amountToman: price(credits, c!.creditToman), ...gift } })
      .catch((e) => { load(); if (e instanceof ApiError && /^(CODE_|GIFT_)/.test(e.code)) setOffer(null); throw e; }); // a price changed meanwhile: the new one shows, and the next press sends it
    window.location.assign(r.redirectUrl);
  });
  const requestCashout = () => void cash.run(async () => {
    await api("/api/customer/cashouts", { method: "POST", json: { credits: Number(latinDigits(co.credits)), sheba: latinDigits(co.sheba).replace(/\s/g, "").toUpperCase(), holderName: co.holderName } });
    setCo({ credits: "", sheba: "", holderName: "" });
    load();
  });
  const cancel = (id: string) => void cash.run(async () => { await api(`/api/customer/cashouts/${id}/cancel`, { method: "POST", json: {} }); load(); });

  const customN = Number(custom);
  const customOk = Number.isInteger(customN) && customN >= 30 && customN <= 3000;
  const open = c?.cashouts.find((x) => OPEN.includes(x.status));
  const site = siteUrl();
  const giftNote = (credits: number) => !offer ? null : credits < offer.minCredits ? <span className="muted small">{errorText(`CODE_MIN:${offer.minCredits}`)}</span> : <strong className="gift-n">+{n(giftOf(offer, credits))} اعتبار هدیه با این کد</strong>;

  return (
    <main className="read">
      <h1>اعتبار من</h1>
      <ErrorNote error={error} />
      {back && <p className={`note ${back.status === "paid" ? "ok" : back.status === "pending" ? "" : "bad"}`} role="status">
        {back.status === "paid" ? (back.plan ? `پرداخت انجام شد و طرح ${back.plan === "home" ? "خانگی" : "دفتر"} فعال شد؛ ${n(back.credits)} اعتبار طرح به حسابت اضافه شد.` : back.giftCredits ? `پرداخت انجام شد؛ ${n(back.credits)} اعتبار خریدی و ${n(back.giftCredits)} اعتبار هدیه گرفتی.` : `پرداخت انجام شد و ${n(back.credits)} اعتبار به حسابت اضافه شد.`)
          : back.status === "pending" ? "در حال بررسی پرداخت… چند دقیقهٔ دیگر دوباره سر بزن." : "پرداخت تأیید نشد. اگر پولی از حسابت کم شده، دوباره بررسی می‌شود و اعتبارش اضافه می‌شود؛ اگر تا فردا اضافه نشد، با پشتیبانی تماس بگیر."}
      </p>}
      {back?.status === "paid" && session.get() && <p className="note" role="status">حالا به صفحه‌ای که باز گذاشتی برگرد و ادامه بده.</p>}
      {c && <>
        <div className="tiles">
          <div className="card tile"><strong className="tile-n">{n(c.available)}</strong><span>اعتبار قابل استفاده</span></div>
          <div className="card tile"><strong className="tile-n">{n(c.cashable)}</strong><span>قابل برداشت</span></div>
          {c.held > 0 && <div className="card tile"><strong className="tile-n">{n(c.held)}</strong><span>در انتظار برداشت</span></div>}
          {(c.heldForJobs ?? 0) > 0 && <div className="card tile"><strong className="tile-n">{n(c.heldForJobs ?? 0)}</strong><span>در جریان</span></div>}
        </div>

        {c.inProcess.length > 0 && <section className="card">
          <h2><Icon name="clock" />در جریان</h2>
          <ul className="plain">{c.inProcess.map((x, i) => <li key={i}><Link className="process-row" to={`/dashboard/my/requests/${x.code}`}>
            <span><strong>{x.kind === "visit_fee" ? "هزینهٔ آمدن کارشناس" : x.kind === "urgent_fee" ? "هزینهٔ فوری" : timesName(x.title, x.quantity)}</strong> · <span className="mono nw">{x.code}</span></span>
            <span className="nw">{n(x.credits)} اعتبار</span>
            <span className="muted small">{waits(x, c.confirmHours)}</span>
          </Link></li>)}</ul>
        </section>}

        <PlanCard preselect={params.get("plan")} />

        <section className="card" id="buy-credit">
          <h2><Icon name="inbox" />خرید اعتبار</h2>
          <p className="muted small">هر اعتبار {n(c.creditToman)} تومان؛ از ۳۰۰ اعتبار ۵٪ و از ۹۰۰ اعتبار ۱۰٪ تخفیف. اعتبار خریداری‌شده تا ۱۲ ماه قابل استفاده است.</p>
          <form className="code-row" onSubmit={(e) => { e.preventDefault(); if (offer) drop(); else if (code.trim()) check(code); }}>
            <label className="field"><span>کد هدیه داری؟</span><input dir="ltr" autoCapitalize="characters" autoComplete="off" maxLength={40} value={code} readOnly={!!offer} onChange={(e) => setCode(e.target.value)} /></label>
            <button className="btn-ghost" disabled={checking.busy}>{offer ? "برداشتن کد" : "ثبت کد"}</button>
          </form>
          <ErrorNote error={checking.error} />
          {offer && <p className="note ok" role="status">{n(offer.percent)}٪ اعتبار بیشتر، تا {n(offer.maxGift)} اعتبار. این کد برای خرید اعتبار است، نه طرح ماهانه. اعتبار هدیه قابل برداشت نیست و ۱۲ ماه اعتبار دارد.</p>}
          <ul className="plain credit-packs">{PACKS.map((p) => <li key={p} className="card">
            <strong>{n(p)} اعتبار</strong><span>{n(price(p, c.creditToman))} تومان</span>{giftNote(p)}
            <button type="button" className="btn btn-primary" disabled={buy.busy} onClick={() => pay(p)}>پرداخت با زرین‌پال</button>
          </li>)}</ul>
          <label className="field"><span>مقدار دلخواه (۳۰ تا ۳٬۰۰۰ اعتبار)</span>
            <input inputMode="numeric" value={custom} onChange={(e) => setCustom(latinDigits(e.target.value).replace(/[^\d]/g, ""))} /></label>
          {customOk && <p>{n(price(customN, c.creditToman))} تومان {giftNote(customN)}</p>}
          <button type="button" className="btn btn-primary" disabled={buy.busy || !customOk} onClick={() => pay(customN)}>پرداخت با زرین‌پال</button>
          <ErrorNote error={buy.error} />
          <p className="muted small">برای کار از راه دور هیچ‌وقت مستقیم به کارشناس پول نده؛ همهٔ پرداخت‌ها از طریق سایت است.</p>
          <p className="muted small">اگر کاری انجام نشود یا اعتراضت پذیرفته شود، اعتبارش برمی‌گردد. اعتبار خریداری‌شده و اعتبار طرح را نمی‌توانی از داشبورد برداشت کنی؛ فقط اعتبار پولی‌ای که بعد از پذیرش اعتراض یا با تصمیم پشتیبانی برگشته قابل برداشت است. برای انصراف از خرید با <a href="tel:+982188972211" dir="ltr" className="nw">۰۲۱-۸۸۹۷۲۲۱۱</a> تماس بگیر. {site ? <a href={`${site}terms.html`} target="_blank" rel="noreferrer">شرایط استفاده</a> : "شرایط استفاده"}</p>
        </section>

        {(c.cashable > 0 || open) && <section className="card">
          <h2><Icon name="list" />برداشت اعتبار بازگشتی</h2>
          {open ? <p>درخواست برداشت {n(open.credits)} اعتبار ({n(open.amountToman)} تومان، شبای …{faDigits(open.shebaLast4)}): {CASHOUT_STATUS[open.status]}
            {open.status === "requested" && <> <button type="button" className="btn-ghost" disabled={cash.busy} onClick={() => cancel(open.id)}>لغو درخواست</button></>}</p>
          : <>
            <p className="muted small">اعتبار پولی‌ای را که بعد از پذیرش اعتراض یا با تصمیم پشتیبانی برگشته، می‌توانی به حساب بانکی به نام خودت برداشت کنی.</p>
            {c.payments.some((p) => p.status === "paid" && !!p.giftCredits) && <p className="muted small">اگر اعتباری که برداشت می‌کنی با کد هدیه خریده شده باشد، همان سهم از هدیهٔ آن خرید هم برمی‌گردد.</p>}
            <label className="field"><span>تعداد اعتبار</span><input inputMode="numeric" value={co.credits} onChange={(e) => setCo({ ...co, credits: e.target.value })} /></label>
            <label className="field"><span>شماره شبا</span><input dir="ltr" placeholder="IR…" value={co.sheba} onChange={(e) => setCo({ ...co, sheba: e.target.value })} /></label>
            <label className="field"><span>نام صاحب حساب</span><input value={co.holderName} onChange={(e) => setCo({ ...co, holderName: e.target.value })} /></label>
            <button type="button" className="btn btn-primary" disabled={cash.busy} onClick={requestCashout}>درخواست برداشت</button>
          </>}
          <FreshError error={cash.error} />
        </section>}

        <section className="card">
          <h2>سابقه</h2>
          {c.history.length ? <ul className="plain ov-feed">{c.history.map((h, i) => <li key={i}>
            <span>{h.source === "plan" && h.reason === "purchase" ? "اعتبار طرح ماهانه" : h.source === "goodwill" && h.reason === "purchase" ? "هدیهٔ کد" : REASON[h.reason] ?? h.reason}{h.requestCode ? <> · <span className="mono nw">{h.requestCode}</span></> : null}{h.note ? ` · ${h.note}` : ""}</span>
            <span className="nw">{h.change > 0 ? "+" : "−"}{n(Math.abs(h.change))} · <span className="muted small">{faDate(h.at)}</span></span>
          </li>)}</ul> : <p className="muted">هنوز اعتباری نداری.</p>}
        </section>
      </>}
    </main>
  );
}
