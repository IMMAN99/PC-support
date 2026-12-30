import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, faDate, faDigits, latinDigits } from "../api";
import { CUSTOMER_NEXT, CUSTOMER_STATUS, REQUEST_TYPE } from "../fa";
import { ErrorNote, Icon, StatusBadge } from "../components/ui";
import { useSession } from "../session";
import { Highlight } from "../search/Highlight";
import { useLocalSearch } from "../search/useLocalSearch";

type Chip = "all" | "waiting" | "active" | "done";
const CHIPS: [Chip, string][] = [["all", "همه"], ["waiting", "منتظر جواب تو"], ["active", "در حال انجام"], ["done", "تمام‌شده"]];
/** It is the customer's turn: an answer, or office or home after a handover. */
const theirTurn = (status: string) => status === "waiting_customer" || status === "awaiting_choice";
const chipOf = (status: string): Chip => (theirTurn(status) ? "waiting" : status === "resolved" || status === "cancelled" ? "done" : "active");

interface Row { code: string; type: string; status: string; category: string; createdAt: string; hasTime?: boolean }
/** A reservation whose time was cancelled or isn't confirmed yet. */
const noTime = (r: Row) => r.status === "appointment_scheduled" && r.hasTime === false;
const statusOf = (r: Row) => noTime(r) ? "منتظر تعیین وقت" : CUSTOMER_STATUS[r.status] ?? "";

/** DES-18: a new customer's first page: what to do, the two choices, how fast we answer. */
function Welcome() {
  return (
    <section className="card welcome">
      <h2>خوش آمدی! مشکل رایانه‌ات را برایمان بنویس.</h2>
      <p>کارشناس‌های ما یا از راه دور به سیستمت وصل می‌شوند یا خودشان پیشت می‌آیند؛ تو فقط می‌گویی چه شده. هدف ما پاسخ تا ۱۵ دقیقه است.</p>
      <div className="choices">
        <Link to="/dashboard/my/new?type=remote" className="choice"><Icon name="wrench" /><strong>ریموت</strong>
          <span>از راه دور و بدون جابه‌جایی؛ برای خطاهای ویندوز، اینترنت، ویروس و نرم‌افزار.</span></Link>
        <Link to="/dashboard/my/new?type=onsite" className="choice"><Icon name="calendar" /><strong>حضوری</strong>
          <span>دستگاه را به دفتر می‌آوری یا کارشناس پیشت می‌آید؛ برای ارتقا و تعمیر سخت‌افزار.</span></Link>
      </div>
    </section>
  );
}

/** Customer panel home: every request linked to this account, newest first. */
export function CustomerHome() {
  const { me } = useSession();
  const first = me?.name.trim().split(/\s+/)[0];
  const greetName = first && !/^\+?\d{6,}$/.test(latinDigits(first)) ? first : null;   // F-19: a customer without a name is stored under the mobile number; greet without it
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [chip, setChip] = useState<Chip>("all");
  useEffect(() => { api<Row[]>("/api/customer/requests").then(setRows).catch(setError); }, []);
  // waiting requests first; Array.sort is stable, so the newest-first order holds inside each group
  const byChip = rows && [...rows].filter((r) => chip === "all" || chipOf(r.status) === chip).sort((a, b) => Number(theirTurn(b.status)) - Number(theirTurn(a.status)));
  const { box, filtered, words } = useLocalSearch(byChip, (r) => [r.code, REQUEST_TYPE[r.type], r.category, statusOf(r), faDate(r.createdAt)].join(" "));
  const empty = rows !== null && rows.length === 0;
  const count = (c: Chip) => rows ? rows.filter((r) => c === "all" || chipOf(r.status) === c).length : 0;
  const waiting = count("waiting");
  return (
    <main>
      <div className="spread">
        <h1>{greetName ? `سلام ${greetName}` : "سلام"}</h1>
        {/* the header already has this button from 561 px up (one primary action per view); the phone header hides it */}
        {!empty && <Link to="/dashboard/my/new" className="btn btn-primary cta-phone">درخواست جدید</Link>}
      </div>
      {waiting > 0 && <p className="lead pv-summary">{waiting === 1 ? "یک درخواست منتظر جواب توست." : `${faDigits(waiting)} درخواست منتظر جواب توست.`}</p>}
      <ErrorNote error={error} />
      {rows && rows.length > 0 && <div className="pv-chips" role="group" aria-label="وضعیت">
        {CHIPS.map(([k, label]) => <button key={k} type="button" aria-pressed={chip === k} disabled={k !== "all" && count(k) === 0} onClick={() => setChip(k)}>{label} <span className="pv-chip-n">{faDigits(count(k))}</span></button>)}
      </div>}
      {rows && rows.length > 0 && box}
      {empty && <Welcome />}
      {rows && filtered.length > 0 && (
        <ul className="plain req-list">{filtered.map((r) => (
          <li key={r.code} className={`card req-card${theirTurn(r.status) ? " needs-reply" : ""}`}>
            <div className="req-top">
              <StatusBadge domain="customer" status={r.status} label={<Highlight text={statusOf(r)} words={words} />} />
              <span className="muted small"><Highlight text={faDate(r.createdAt)} words={words} /></span>
            </div>
            <h2 className="req-title"><Link to={`/dashboard/my/requests/${r.code}`}><Highlight text={r.category} words={words} /></Link></h2>
            <p className="muted small"><Highlight text={REQUEST_TYPE[r.type] ?? ""} words={words} /> · <span className="mono"><Highlight text={r.code} words={words} /></span></p>
            <p className="req-next">{noTime(r) ? "وقت قطعی ندارد؛ درخواست را باز کن." : CUSTOMER_NEXT[r.status]}</p>
            <Link to={`/dashboard/my/requests/${r.code}`} className="btn btn-ghost pv-open">باز کردن ←</Link>
          </li>))}
        </ul>
      )}
    </main>
  );
}
