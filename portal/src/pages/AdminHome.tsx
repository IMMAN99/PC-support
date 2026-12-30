import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { SOURCES, useAdminQueues } from "../adminCounts";
import { api, faRelative } from "../api";
import { AUDIT_LABEL, STAFF_ROLE } from "../fa";
import { OFFICE } from "../menu";
import { usePermissions } from "../session";
import { OfficeClosed } from "../components/OfficeClosed";
import { Icon, StatusBadge, type IconName } from "../components/ui";

const TILES: [path: string, to: string, icon: IconName, label: string][] = [
  ["/dashboard/office/applications", "/dashboard/office/applications", "user", "درخواست همکاری برای بررسی"],
  ["/dashboard/office/requests", "/dashboard/office/requests?status=new", "inbox", "درخواست مشتری بدون کارشناس"],
  ["/dashboard/office/change-requests", "/dashboard/office/change-requests", "list", "درخواست اصلاح باز"],
  ["/dashboard/office/leave", "/dashboard/office/leave", "calendar", "مرخصی در انتظار تصمیم"],
];

type Raw = Record<string, unknown>;
interface Item { key: string; type: string; who: string; at: string | null; domain: "application" | "request" | "change" | "leave"; status: string; to: string; action: string }
const str = (v: unknown) => (typeof v === "string" ? v : "");
const nameOf = (r: Raw, k: string) => str((r[k] as Raw | null)?.name);

/** One row per waiting item, with the existing page that holds it. */
const toItems: Record<string, (r: Raw) => Item> = {
  "/dashboard/office/applications": (r) => ({ key: `ap${r.id}`, type: "درخواست همکاری", who: nameOf(r, "user"), at: str(r.submittedAt) || str(r.createdAt) || null, domain: "application", status: str(r.status), to: `/dashboard/office/applications/${r.id}`, action: "بررسی" }),
  "/dashboard/office/requests": (r) => ({ key: `rq${r.id}`, type: "درخواست مشتری", who: str(r.customerName), at: str(r.createdAt) || null, domain: "request", status: str(r.status), to: `/dashboard/office/requests/${r.id}`, action: "باز کردن" }),
  "/dashboard/office/change-requests": (r) => ({ key: `cr${r.id}`, type: "درخواست اصلاح", who: nameOf(r, "user"), at: str(r.createdAt) || null, domain: "change", status: str(r.status), to: `/dashboard/office/change-requests/${r.id}`, action: "بررسی" }),
  "/dashboard/office/leave": (r) => ({ key: `lv${r.id}`, type: "مرخصی", who: nameOf(r, "technician"), at: str(r.createdAt) || null, domain: "leave", status: str(r.status), to: "/dashboard/office/leave", action: "بررسی" }),
};
const ms = (at: string | null) => { const t = at ? new Date(at).getTime() : NaN; return Number.isNaN(t) ? null : t; };
const ROWS = 8;

interface Audit { id: string; action: string; actorName?: string | null; createdAt: string }

/** DES-01 + V3 phase 3: stat cards, what waits (newest first), recent activity. */
export function AdminHome() {
  const { roles, can, loading, failed } = usePermissions();
  const { counts, rows } = useAdminQueues(!loading || failed, undefined, can);
  const tiles = TILES.filter(([p]) => can(SOURCES.find(([sp]) => sp === p)![2])); // a role sees only the queues it may open
  const canAudit = can("audit.read");
  const [audit, setAudit] = useState<Audit[]>([]);
  const asked = useRef(false); // once per visit, also under StrictMode's dev double run
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    if (!asked.current && canAudit) {
      asked.current = true;
      // The search endpoint (as the audit page) carries actorName; its own audit.viewed row is not an activity, so it is left out and a few extra rows are asked for.
      api<{ items?: Audit[] }>("/api/admin/audit/search", { method: "POST", json: { limit: 20 } })
        .then((r) => { if (alive.current && Array.isArray(r?.items)) setAudit(r.items.filter((a) => a.action !== "audit.viewed").slice(0, ROWS)); }).catch(() => {});
    }
    return () => { alive.current = false; };
  }, [canAudit]);
  const items = Object.entries(toItems).flatMap(([path, f]) => (rows[path] ?? []).map(f))
    .sort((a, b) => (ms(b.at) ?? -Infinity) - (ms(a.at) ?? -Infinity)).slice(0, ROWS);
  // The card whose oldest waiting item is the oldest is the one that has waited longest.
  const oldest = (path: string) => Math.min(...(rows[path] ?? []).map((r) => ms(toItems[path](r).at) ?? Infinity));
  const hot = tiles.map(([p]) => p).filter((p) => counts[p]).sort((a, b) => oldest(a) - oldest(b))[0];
  return (
    <main className="wide">
      <h1>نمای کلی</h1>
      <p className="muted">کارهایی که منتظر تصمیم تو هستند.</p>
      {!OFFICE.some(([, pages]) => pages.some(([page, , needs]) => page && needs.some(can))) && <section className="card ov-block">
        <h2>بخش‌های نقش تو در حال آماده‌سازی است.</h2>
        <ul className="plain">{roles.map((r) => <li key={r}>{STAFF_ROLE[r] ?? r}</li>)}</ul>
        <p className="muted">تا آن موقع «اطلاعات من» را ببین؛ اگر کار دیگری لازم داری، به مدیر بگو.</p>
      </section>}
      <div className="tiles">{tiles.map(([path, to, icon, label]) => {
        const n = counts[path];
        return <Link key={path} to={to} className={`card tile${n ? " has-work" : ""}${path === hot ? " tile-hot" : ""}`}>
          <Icon name={icon} />
          <strong className="tile-n">{n === undefined ? "—" : n.toLocaleString("fa-IR")}</strong>
          <span>{label}</span>
        </Link>;
      })}</div>
      {!loading && !failed && can("settings.edit") && <OfficeClosed />}
      <div className="ov-grid">
        {items.length > 0 && <section className="card ov-block">
          <div className="ov-head"><h2>منتظر تو</h2>{can("requests.view_all") && <Link to="/dashboard/office/requests?status=new">همه ←</Link>}</div>
          <table className="cards-on-phone pv-table">
            <thead><tr><th>نوع</th><th>نام</th><th>زمان</th><th>وضعیت</th><th></th></tr></thead>
            <tbody>{items.map((i) => <tr key={i.key}>
              <td data-label="نوع" className="nw">{i.type}</td>
              <td data-label="نام" className="user-text">{i.who || "—"}</td>
              <td data-label="زمان" className="nw">{i.at && ms(i.at) !== null ? faRelative(i.at) : "—"}</td>
              <td data-label="وضعیت" className="nw"><StatusBadge domain={i.domain} status={i.status} /></td>
              <td data-label=""><Link to={i.to}>{i.action}</Link></td>
            </tr>)}</tbody>
          </table>
        </section>}
        {audit.length > 0 && <section className="card ov-block">
          <div className="ov-head"><h2>آخرین فعالیت‌ها</h2><Link to="/dashboard/office/audit">همه ←</Link></div>
          <ul className="plain ov-feed">{audit.map((a) => <li key={a.id}>
            <span>{AUDIT_LABEL[a.action] ?? a.action}{a.actorName ? <span className="muted"> · {a.actorName}</span> : null}</span>
            <span className="muted small nw">{faRelative(a.createdAt)}</span>
          </li>)}</ul>
        </section>}
      </div>
    </main>
  );
}
