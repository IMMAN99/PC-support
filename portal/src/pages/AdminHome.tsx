import { Link } from "react-router";
import { useAdminCounts } from "../adminCounts";
import { Icon, type IconName } from "../components/ui";

const TILES: [path: string, to: string, icon: IconName, label: string][] = [
  ["/admin/applications", "/admin/applications", "user", "درخواست همکاری برای بررسی"],
  ["/admin/requests", "/admin/requests?status=new", "inbox", "درخواست مشتری بدون کارشناس"],
  ["/admin/change-requests", "/admin/change-requests", "list", "درخواست اصلاح باز"],
  ["/admin/leave", "/admin/leave", "calendar", "مرخصی در انتظار تصمیم"],
];

/** DES-01: where work is waiting, one tile per queue. */
export function AdminHome() {
  const counts = useAdminCounts(true);
  return (
    <main className="wide">
      <h1>نمای کلی</h1>
      <p className="muted">کارهایی که منتظر تصمیم تو هستند.</p>
      <div className="tiles">{TILES.map(([path, to, icon, label]) => {
        const n = counts[path];
        return <Link key={path} to={to} className={`card tile${n ? " has-work" : ""}`}>
          <Icon name={icon} />
          <strong className="tile-n">{n === undefined ? "—" : n.toLocaleString("fa-IR")}</strong>
          <span>{label}</span>
        </Link>;
      })}</div>
    </main>
  );
}
