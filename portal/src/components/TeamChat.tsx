import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { api, ApiError, faDate, faDigits } from "../api";
import { REQUEST_TYPE } from "../fa";
import { useExpiredSession } from "../search/useExpiredSession";
import { usePermissions, useSession } from "../session";
import { ErrorCard, ErrorNote, Skeleton, useAction } from "./ui";

interface Ask { id: string; code: string; type: string; mine?: boolean; take?: boolean }
interface Message { id: number; mine: boolean; body: string; createdAt: string; seen?: boolean; author?: string | null; request: Ask | { gone: true } | null }
interface Thread { name?: string; canWrite: boolean; more: boolean; messages: Message[] }
const EVERY = 5_000, MAX = 1000;

/** Two answers may cross: every message once, in order, and «seen» never goes back. */
function merge(a: Message[], b: Message[]): Message[] {
  const all = new Map(a.map((m) => [m.id, m]));
  for (const m of b) all.set(m.id, m.mine ? { ...m, seen: m.seen || all.get(m.id)?.seen } : m);
  return [...all.values()].sort((x, y) => x.id - y.id);
}

/** The chat between the office and one technician; `base` is its address on the server, `office` which side this is. `title` gets the technician's name. */
export function TeamChat({ base, office = false, title }: { base: string; office?: boolean; title: (name: string) => ReactNode }) {
  const { me } = useSession();
  return me?.inside ? <main className="form"><h1>{title("")}</h1><p className="note">این گفت‌وگو از داخل حساب دیگری بسته است.</p></main> : <Chat base={base} office={office} title={title} />;
}

function Chat({ base, office, title }: { base: string; office: boolean; title: (name: string) => ReactNode }) {
  const navigate = useNavigate();
  const { can } = usePermissions();
  const [thread, setThread] = useState<Thread | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [news, setNews] = useState<{ id: number; text: string } | null>(null);
  const [text, setText] = useState("");
  const [requestId, setRequestId] = useState("");
  const [waiting, setWaiting] = useState<Ask[]>([]);
  const act = useAction();
  const list = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null), key = useRef(crypto.randomUUID());
  const shown = useRef<Thread | null>(null), asking = useRef(false), sending = useRef(false), atEnd = useRef(true), fromEnd = useRef<number | null>(null);
  useExpiredSession(failed instanceof ApiError ? failed.status : null);
  const show = (t: Thread) => { shown.current = t; setThread(t); };

  const load = useCallback(async () => {
    try {
      const t = await api<Thread>(base, { signal: AbortSignal.timeout(15_000) });
      if (!Array.isArray(t?.messages)) return;
      const old = shown.current, last = old?.messages.at(-1)?.id ?? 0, fresh = t.messages.filter((m) => !m.mine && m.id > last);
      // after a long pause the newest page may not reach what is shown: start again from it, so no message is missing in between
      const gap = !!old?.messages.length && t.more && t.messages[0]!.id > last;
      show(old && !gap ? { ...t, more: old.more, messages: merge(old.messages, t.messages) } : t);
      setFailed(null);
      if (old && fresh.length) { const m = fresh.at(-1)!; setNews({ id: m.id, text: `${fresh.length > 1 ? `${faDigits(fresh.length)} پیام تازه. آخری` : "پیام تازه"}: ${m.body}` }); }
      if (!old || fresh.length) window.dispatchEvent(new Event("chat-read")); // the bell asks again
    } catch (e) { setFailed(e); }
  }, [base]);
  const stopped = failed instanceof ApiError && (failed.status === 403 || failed.status === 404); // refused: stop asking
  useEffect(() => {
    if (stopped) return;
    const look = () => { if (!document.hidden && !asking.current) { asking.current = true; void load().finally(() => { asking.current = false; }); } };
    look();
    const t = setInterval(look, EVERY);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", look); };
  }, [load, stopped]);
  const loadWaiting = useCallback(() => { if (office) api<Ask[]>(base.replace(/messages$/, "requests")).then((r) => setWaiting(Array.isArray(r) ? r : [])).catch(() => {}); }, [base, office]);
  useEffect(loadWaiting, [loadWaiting]);

  // stay at the newest message, unless the reader has gone up; older ones are added above without moving what is being read
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (fromEnd.current !== null) { el.scrollTop = el.scrollHeight - fromEnd.current; fromEnd.current = null; }
    else if (atEnd.current) el.scrollTop = el.scrollHeight;
  }, [thread]);
  useEffect(() => { // a turned phone changes the height of the list
    const keep = () => { if (atEnd.current && list.current) list.current.scrollTop = list.current.scrollHeight; };
    window.addEventListener("resize", keep);
    return () => window.removeEventListener("resize", keep);
  }, []);

  const older = () => act.run(async () => {
    const t = await api<Thread>(`${base}?before=${shown.current!.messages[0]!.id}`), now = shown.current!, el = list.current!;
    fromEnd.current = el.scrollHeight - el.scrollTop;
    show({ ...now, more: t.more, messages: merge(t.messages, now.messages) });
    el.focus({ preventScroll: true }); // the pressed button may be gone
  });
  const changed = () => { key.current = crypto.randomUUID(); };
  const send = (e: FormEvent) => {
    e.preventDefault();
    box.current?.focus();
    if (sending.current || !text.trim()) return;
    sending.current = true;
    const mine = key.current;
    void act.run(async () => {
      await api(base, { method: "POST", json: { body: text, key: mine, ...(requestId ? { requestId } : {}) } });
      if (key.current === mine) { setText(""); setRequestId(""); changed(); } // what was typed meanwhile stays
      atEnd.current = true;
      await load();
    }).finally(() => { sending.current = false; if (document.activeElement === document.body) box.current?.focus(); }); // the second press of a double one landed on the button while it was off
  };
  const claim = (id: string) => act.run(async () => {
    try { await api(`/api/queue/${id}/claim`, { method: "POST", json: {} }); } catch (e) { void load(); throw e; }
    navigate(`/dashboard/tech/requests/${id}`);
  });

  const asked = (r: NonNullable<Message["request"]>) => {
    if ("gone" in r) return <p className="muted small">این درخواست در صف تو نیست.</p>;
    const to = office ? can("requests.view_all") && `/dashboard/office/requests/${r.id}` : r.mine && `/dashboard/tech/requests/${r.id}`;
    return <p className="row chat-ask">{to ? <Link to={to} className="mono">{r.code}</Link> : <span className="mono">{r.code}</span>}<span className="small">{REQUEST_TYPE[r.type]}</span>
      {r.take && <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void claim(r.id)}>برداشتن{" "}<span className="sr-only">درخواست {r.code}</span></button>}</p>;
  };
  const heading = <h1>{title(faDigits(thread?.name ?? ""))}</h1>;
  if (!thread || stopped) return <main className="form">{heading}{failed ? <ErrorCard error={failed} onRetry={() => { setFailed(null); void load(); }} /> : <Skeleton rows={2} />}</main>;
  return (
    <main className="form">
      {office && <p className="small"><Link to="/dashboard/office/team">بازگشت به تیم</Link></p>}
      {heading}
      <p className="lead">{office ? "همهٔ همکارهایی که این کار را دارند همین گفت‌وگو را می‌بینند." : "این گفت‌وگو بین تو و دفتر است. همهٔ همکارهای دفتر که مسئول تیم‌اند آن را می‌بینند."} پیام‌ها ۱۲ ماه می‌مانند.</p>
      <section className="card chat">
        <div ref={list} className="chat-list" role="region" aria-label="پیام‌های گفت‌وگو" tabIndex={0} onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
          {thread.more && <button type="button" className="btn-ghost chat-older" disabled={act.busy} onClick={() => void older()}>پیام‌های قدیمی‌تر</button>}
          {thread.messages.length === 0 && <p className="muted">هنوز پیامی نیست.</p>}
          <ol>{thread.messages.map((m) => <li key={m.id} data-mine={m.mine}>
            <small>{m.mine && !office ? "تو" : office ? faDigits(m.author ?? "همکار پیشین") : "دفتر"}</small>
            <p className="user-text">{m.body}</p>
            {m.request && asked(m.request)}
            <small><time dateTime={m.createdAt}>{faDate(m.createdAt)}</time>{m.seen && " · دیده شد"}</small>
          </li>)}</ol>
        </div>
        <p className="sr-only" data-testid="chat-news" aria-live="polite">{news && <span key={news.id}>{news.text}</span>}</p>
        {failed ? <p className="muted small" role="status">ارتباط با سرور برقرار نشد؛ پیام‌ها ممکن است به‌روز نباشند.</p> : null}
        <ErrorNote error={act.error} />
        {thread.canWrite ? <form onSubmit={send}>
          {office && waiting.length > 0 && <label className="field"><span>همراه با درخواست (اختیاری)</span>
            <select value={requestId} onFocus={loadWaiting} onChange={(e) => { setRequestId(e.target.value); changed(); }}>
              <option value="">هیچ‌کدام</option>
              {waiting.map((r) => <option key={r.id} value={r.id}>{`${r.code} · ${REQUEST_TYPE[r.type] ?? ""}`}</option>)}</select></label>}
          <label className="field"><span>پیام</span>
            <textarea ref={box} rows={3} maxLength={MAX} value={text} onChange={(e) => { setText(e.target.value); changed(); }} /></label>
          <button className="btn-primary" disabled={act.busy || !text.trim()}>فرستادن</button>
        </form> : <p className="note">همکاری این کارشناس متوقف شده؛ فقط می‌توانی پیام‌های قبلی را بخوانی.</p>}
      </section>
    </main>
  );
}
