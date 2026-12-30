import { Component, Fragment, lazy, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Link, matchPath, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router";
import { homeFor, usePermissions, useSession } from "./session";
import { landingFor } from "./roleHome";
import { api, faDigits, siteUrl } from "./api";
import { HumanCheckStatus } from "./humanCheck";
import { InsideBar } from "./components/Inside";
import { OwnerSkipDialog } from "./components/OwnerSkip";
import { ErrorCard, OnlinePill, ThemeToggle } from "./components/ui";
import { Login } from "./pages/Login";
import { Welcome } from "./pages/Welcome";
import { Reset } from "./pages/Password";
import { Recover } from "./pages/Recover";
import { PolicyPage } from "./pages/Policy";
import { MessageBell } from "./components/MessageBell";
import { useAdminCounts } from "./adminCounts";

/** Pages are loaded by group, so a customer never downloads the staff pages. */
const group = <M extends Record<string, ComponentType<any>>>(load: () => Promise<M>) =>
  <K extends keyof M>(name: K) => lazy(async () => ({ default: (await load())[name] }));

const customer = group(() => import("./pages/customerPages"));
const CustomerHome = customer("CustomerHome"), CustomerCredits = customer("CustomerCredits"), CustomerNewRequest = customer("CustomerNewRequest"),
  CustomerRequest = customer("CustomerRequest"), CustomerInfo = customer("CustomerInfo");

const Setup = lazy(async () => ({ default: (await import("./pages/Setup")).Setup }));

const technician = group(() => import("./pages/technicianPages"));
const Apply = technician("Apply"), Availability = technician("Availability"), TechnicianHome = technician("TechnicianHome"),
  TechnicianWallet = technician("TechnicianWallet"), Leave = technician("Leave"), Account = technician("Account"), RequestDetail = technician("RequestDetail");

const admin = group(() => import("./pages/adminPages"));
const AdminHome = admin("AdminHome"), AdminApplications = admin("AdminApplications"), AdminReview = admin("AdminReview"),
  AdminAdmins = admin("AdminAdmins"), AdminAudit = admin("AdminAudit"), AdminRequests = admin("AdminRequests"), AdminWork = admin("AdminWork"),
  AdminChangeRequest = admin("AdminChangeRequest"), AdminChangeRequests = admin("AdminChangeRequests"), AdminLeave = admin("AdminLeave"),
  AdminStats = admin("AdminStats"), AdminOnsite = admin("AdminOnsite"), AdminReservations = admin("AdminReservations"), AdminPayments = admin("AdminPayments"), AdminCredits = admin("AdminCredits"),
  AdminAdjustments = admin("AdminAdjustments"), AdminCashouts = admin("AdminCashouts"), AdminServices = admin("AdminServices"), AdminDisputes = admin("AdminDisputes"),
  AdminJobs = admin("AdminJobs"), AdminDebts = admin("AdminDebts"), AdminPayouts = admin("AdminPayouts"), AdminSubscriptions = admin("AdminSubscriptions");
const AdminOutbox = import.meta.env.DEV ? group(() => import("./pages/AdminOutbox"))("AdminOutbox") : null; // C-23: development builds only

/** A page file that cannot load (an old tab after a new deploy) shows `fallback` instead of a blank page. React keeps the failure for that group, so only the reload in `fallback` tries it again. */
class LoadBoundary extends Component<{ at: string; fallback: (error: unknown) => ReactNode; children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  componentDidUpdate(prev: { at: string }) { if (this.state.error && prev.at !== this.props.at) this.setState({ error: null }); }
  render() { return this.state.error ? this.props.fallback(this.state.error) : this.props.children; }
}

/** UI-only routing. The server decides every permission; these redirects only avoid showing dead ends. */
function Require({ role, children }: { role: "admin" | "technician" | "customer"; children: ReactNode }) {
  const { me, loading } = useSession();
  const at = useLocation();
  if (loading) return <main><p className="muted">در حال بارگذاری…</p></main>;
  // people come back here after signing in (e.g. the site's plan button → /customer/credits?plan=home)
  if (me?.setup) return <Navigate to="/setup" replace />;
  if (!me || me.more) return <Navigate to={`/login?next=${encodeURIComponent(at.pathname + at.search)}`} replace />;   // more: signed in, but a proof is missing
  if (me.nameNeeded) return <Navigate to={`/welcome?next=${encodeURIComponent(at.pathname + at.search)}`} replace />;
  if (role === "customer") {   // everyone is a customer too; a worker's own details stay on their account page
    if (me.role !== "customer" && at.pathname === "/customer/info") return <Navigate to={me.role === "admin" ? "/admin/account" : "/technician/account"} replace />;
    return <>{me.role !== "customer" && at.pathname !== "/apply" && <OwnNav />}{children}</>;
  }
  if (me.role !== role) return <Navigate to={homeFor(me)} replace />;
  if (me.numberNeeded && at.pathname !== "/admin/account") return <Navigate to="/admin/account" replace />; // the server refuses the rest until the number is confirmed
  return <>{children}</>;
}

const OWN_LINK: [string, string, boolean?] = ["/customer", "درخواست‌های خودم", true];
/** A worker on their own customer pages: the links a customer has in the header. */
function OwnNav() {
  return <nav className="own-nav" aria-label={OWN_LINK[1]}>
    {[OWN_LINK, ["/customer/new", "درخواست جدید"], ["/customer/credits", "اعتبار من"]].map(([to, text]) => <NavLink key={String(to)} to={String(to)} end>{text}</NavLink>)}
  </nav>;
}

export const ADMIN_LINKS: [string, string, boolean?][] = [
  ["/admin", "نمای کلی", true], ["/admin/requests", "درخواست‌های مشتری"], ["/admin/work", "کار فنی"], ["/admin/applications", "درخواست‌های همکاری"], ["/admin/admins", "مدیرها"],
  ["/admin/audit", "گزارش فعالیت"], ...(import.meta.env.DEV ? [["/admin/outbox", "پیام‌های آزمایشی"] as [string, string]] : []), // C-23: development builds only
  ["/admin/change-requests", "درخواست‌های اصلاح"], ["/admin/leave", "مرخصی‌ها"], ["/admin/onsite", "ویزیت‌های حضوری"], ["/admin/reservations", "نوبت‌ها"], ["/admin/stats", "آمار درخواست‌ها"], ["/admin/payments", "پرداخت‌ها"], ["/admin/credits", "اعتبار مشتری‌ها"], ["/admin/adjustments", "اصلاح‌های اعتبار"], ["/admin/cashouts", "برداشت‌ها"], ["/admin/prices", "خدمات و قیمت اعتبار"], ["/admin/disputes", "اعتراض‌ها"], ["/admin/jobs", "کارهای پرداخت‌شده"], ["/admin/debts", "کیف پول کارشناس‌ها"], ["/admin/payouts", "برداشت کارشناس‌ها"], ["/admin/subscriptions", "اشتراک‌ها"], ["/admin/account", "اطلاعات من"],
];
/** The policy action each admin link needs (policy engine); links not listed always show. */
const LINK_ACTION: Record<string, string> = {
  "/admin/requests": "requests.view_all", "/admin/work": "requests.work", "/admin/applications": "applications.view", "/admin/admins": "staff.manage_admins", "/admin/audit": "audit.read",
  "/admin/outbox": "outbox.read", "/admin/change-requests": "change_requests.view", "/admin/leave": "leave.view",
  "/admin/onsite": "onsite.view", "/admin/reservations": "reservations.handle", "/admin/stats": "stats.view",
  "/admin/payments": "payments.view", "/admin/credits": "balances.view", "/admin/adjustments": "balances.view", "/admin/cashouts": "cashouts.view",
  "/admin/prices": "jobs.view", "/admin/disputes": "disputes.view", "/admin/jobs": "jobs.view", "/admin/debts": "wallets.view", "/admin/payouts": "payouts.view", "/admin/subscriptions": "subscriptions.view",
};
/** Phone menu groups for admins (DES-33): paths from ADMIN_LINKS, grouped as work / people / system. */
const ADMIN_GROUPS: [string, string[]][] = [
  ["کار", ["/admin", "/admin/requests", "/admin/work", "/admin/applications", "/admin/change-requests", "/admin/leave", "/admin/onsite", "/admin/reservations", "/admin/stats"]],
  ["مالی", ["/admin/payments", "/admin/credits", "/admin/adjustments", "/admin/cashouts", "/admin/prices", "/admin/disputes", "/admin/jobs", "/admin/debts", "/admin/payouts", "/admin/subscriptions"]],
  ["افراد", ["/admin/admins", "/admin/account", "/customer"]],
  ["سیستم", import.meta.env.DEV ? ["/admin/audit", "/admin/outbox"] : ["/admin/audit"]],
];
const APPLY_LINK: [string, string, boolean?] = ["/apply", "درخواست همکاری", true];
const CUSTOMER_LINKS: [string, string, boolean?][] = [["/customer", "درخواست‌ها", true], ["/customer/credits", "اعتبار من"], ["/customer/info", "اطلاعات من"]];
export const TECH_LINKS_APPROVED: [string, string, boolean?][] = [
  ["/technician", "صف درخواست‌ها", true], ["/technician/wallet", "کیف پول من"], ["/technician/leave", "مرخصی"], ["/technician/account", "اطلاعات من"], ["/apply", "وضعیت همکاری"],
];
/** Work stopped by the office: what was earned can still be taken out. */
const TECH_LINKS_STOPPED: [string, string, boolean?][] = [["/apply", "وضعیت همکاری", true], ["/technician/wallet", "کیف پول من"], ["/technician/account", "اطلاعات من"]];
export const TECH_LINKS_PENDING: [string, string, boolean?][] = [APPLY_LINK, ["/technician/account", "اطلاعات من"]];

/** PA11Y-02: one Persian title per route (draft wording). */
const ROUTE_TITLES: [string, string][] = [
  ["/login", "ورود"], ["/setup", "راه دوم ورود"], ["/welcome", "تکمیل مشخصات"], ["/recover", "فراموشی رمز"], ["/reset", "تنظیم رمز تازه"], ["/policy/:key", "قوانین و سیاست‌ها"],
  ["/apply", "درخواست همکاری"], ["/technician", "صف درخواست‌ها"], ["/technician/requests/:id", "درخواست"],
  ["/technician/wallet", "کیف پول من"], ["/technician/leave", "مرخصی"], ["/technician/account", "اطلاعات من"], ["/admin/start", "در حال بارگذاری"], ["/admin", "نمای کلی"], ["/admin/applications", "درخواست‌های همکاری"],
  ["/admin/applications/:id", "بررسی درخواست همکاری"], ["/admin/admins", "مدیرها"], ["/admin/audit", "گزارش فعالیت"], ["/admin/outbox", "پیام‌های آزمایشی"],
  ["/admin/requests", "درخواست‌های مشتری"], ["/admin/requests/:id", "درخواست مشتری"], ["/admin/work", "کار فنی"], ["/admin/work/wallet", "کیف پول من"], ["/admin/change-requests", "درخواست‌های اصلاح"],
  ["/admin/change-requests/:id", "بررسی درخواست اصلاح"], ["/admin/leave", "مرخصی‌ها"], ["/admin/onsite", "ویزیت‌های حضوری"], ["/admin/reservations", "نوبت‌ها"], ["/admin/stats", "آمار درخواست‌ها"], ["/admin/payments", "پرداخت‌ها"], ["/admin/credits", "اعتبار مشتری‌ها"], ["/admin/adjustments", "اصلاح‌های اعتبار"], ["/admin/cashouts", "برداشت‌ها"], ["/admin/prices", "خدمات و قیمت اعتبار"], ["/admin/disputes", "اعتراض‌ها"], ["/admin/jobs", "کارهای پرداخت‌شده"], ["/admin/debts", "کیف پول کارشناس‌ها"], ["/admin/payouts", "برداشت کارشناس‌ها"], ["/admin/subscriptions", "اشتراک‌ها"], ["/admin/account", "اطلاعات من"], ["/customer/signin", "ورود مشتری"],
  ["/customer", "درخواست‌ها"], ["/customer/new", "درخواست جدید"], ["/customer/requests/:code", "پیگیری درخواست"], ["/customer/credits", "اعتبار من"], ["/customer/info", "اطلاعات من"],
];
export const SITE_NAME = "پشتیبان پی‌سی";
export function titleFor(pathname: string): string {
  const hit = ROUTE_TITLES.find(([p]) => matchPath({ path: p, end: true }, pathname));
  return `${hit ? hit[1] : "صفحه پیدا نشد"} | ${SITE_NAME}`;
}

/** After a route change (not the first load), moves focus to the page heading so screen readers announce the new page. Inside Suspense, so it waits for the page's file. */
function RouteFocus({ first }: { first: { current: string | null } }) {
  const { pathname, key } = useLocation();
  useEffect(() => {
    if (key === first.current) return;
    first.current = null;   // Back to the first page is a route change like any other
    const t = setTimeout(() => {
      const target = document.querySelector<HTMLElement>("main h1") ?? document.querySelector<HTMLElement>("main");
      if (!target) return;
      target.tabIndex = -1;
      target.focus({ preventScroll: false });
    }, 0);
    return () => clearTimeout(t);
  }, [pathname]);
  return null;
}

export function SkipLink() {
  return <a href="#main" className="skip-link" onClick={(e) => {
    e.preventDefault();
    const m = document.querySelector<HTMLElement>("main");
    if (m) { m.tabIndex = -1; m.focus(); }
  }}>رفتن به محتوا</a>;
}

/** Workers get the desktop side menu, once they are fully signed in. */
export const hasSide = (me: { role: string; more?: boolean } | null) => !!me && !me.more && (me.role === "admin" || me.role === "technician");

export function TopBar() {
  const { me, signOut } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const role = me?.more ? null : me?.role;   // a sign-in with a missing proof has no menu: every page would ask for it
  const admin = role === "admin", customer = role === "customer", technician = role === "technician";
  const { can, loading: permsLoading, failed: permsFailed } = usePermissions();
  const adminLinks = [...ADMIN_LINKS, OWN_LINK].filter(([to]) => !LINK_ACTION[to] || can(LINK_ACTION[to]));
  const menu = admin ? adminLinks : customer ? (me!.applicationStatus ? [...CUSTOMER_LINKS, APPLY_LINK] : CUSTOMER_LINKS)
    : technician ? [...(me!.applicationStatus === "approved" ? TECH_LINKS_APPROVED : me!.applicationStatus === "suspended" || me!.applicationStatus === "revoked" ? TECH_LINKS_STOPPED : TECH_LINKS_PENDING), OWN_LINK] : null;
  useEffect(() => { setOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); menuBtn.current?.focus(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  const out = async () => { setOpen(false); await signOut(); navigate("/login"); };
  const adminCounts = useAdminCounts(!!admin && (!permsLoading || permsFailed), location.pathname, can); // wait for the permissions so a role asks only its own queues
  const [waiting, setWaiting] = useState<number | null>(null);
  const approved = technician && me?.applicationStatus === "approved";
  useEffect(() => {
    if (!approved) return;
    let live = true;   // one call per route change; a 403 or any failure just leaves the badge out
    api<{ waiting?: unknown[] }>("/api/queue").then((q) => { if (live && Array.isArray(q?.waiting)) setWaiting(q.waiting.length); }).catch(() => {});
    return () => { live = false; };
  }, [approved, location.pathname]);
  const counts: Record<string, number> = approved && waiting ? { ...adminCounts, "/technician": waiting } : adminCounts;
  const link = ([to, text, end]: [string, string, boolean?]) => <NavLink key={to} to={to} end={end} onClick={() => setOpen(false)}>{text}
    {!!counts[to] && <><span className="menu-count" aria-hidden="true">{counts[to].toLocaleString("fa-IR")}</span><span className="sr-only"> ({counts[to].toLocaleString("fa-IR")} مورد تازه)</span></>}</NavLink>;
  const links = menu?.map(link);
  const home = me ? homeFor(me) : "/login";
  const groups = admin ? ADMIN_GROUPS.map(([name, paths]) => [name, paths.flatMap((p) => adminLinks.filter((l) => l[0] === p))] as const)
    .filter(([, items]) => items.length) : null;
  return (
    <>
    <header className="topbar">
      <Link to={home} className="brand">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /><path d="M7 10h2l1.5-2.5L13 12l1.5-2H17" />
        </svg>
        پشتیبان پی‌سی
      </Link>
      <span className="who muted small">{customer ? "پنل مشتری" : me ? <>پرتال · <span className="top-name" title={faDigits(me.name)}>{faDigits(me.name)}</span></> : "پرتال کارشناس‌ها"}</span>
      {customer && menu && <nav className="desk" aria-label="منو">{links}</nav>}
      <div className="right">
        {me && <OnlinePill />}
        {customer && <Link to="/customer/new" className="btn btn-primary hdr-cta">درخواست جدید</Link>}
        {admin && !me!.inside && can("requests.work") && (!permsLoading || permsFailed) && <LoadBoundary at={location.pathname} fallback={() => null}><Suspense fallback={null}><Availability compact /></Suspense></LoadBoundary>}
        {me && !me.inside && (admin || approved) && <MessageBell key={me.id} />}
        <ThemeToggle />
        {me && !me.inside && <button type="button" className={`btn-ghost${menu ? " desk" : ""}`} onClick={() => void out()}>خروج</button>}
        {menu && <button type="button" ref={menuBtn} className="menu-btn" aria-label="منو" aria-expanded={open} aria-controls="adminMenu" onClick={() => setOpen((o) => !o)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
        </button>}
      </div>
      {menu && open && <button type="button" className="menu-backdrop" aria-label="بستن منو" tabIndex={-1} onClick={() => setOpen(false)} />}
      {menu && <nav id="adminMenu" className="topbar-menu" aria-label={admin ? "منوی مدیر" : "منو"} hidden={!open}>
        {me && <div className="menu-who">{faDigits(me.name)}</div>}
        {groups ? groups.map(([name, items]) => <div key={name} role="group" aria-label={name}><div className="menu-group" aria-hidden="true">{name}</div>{items.map(link)}</div>) : links}
        {!me!.inside && <button type="button" className="menu-out" onClick={() => void out()}>خروج</button>}
      </nav>}
    </header>
    {hasSide(me) && menu && <aside className="pv-side">
      <Link to={home} className="brand">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /><path d="M7 10h2l1.5-2.5L13 12l1.5-2H17" />
        </svg>
        پشتیبان پی‌سی
      </Link>
      <nav aria-label={admin ? "منوی مدیر" : "منو"}>
        {groups ? groups.map(([name, items]) => <div key={name} role="group" aria-label={name}><div className="menu-group" aria-hidden="true">{name}</div>{items.map(link)}</div>) : links}
      </nav>
    </aside>}
    </>
  );
}

/** The addresses from before the one login page: printed, saved and linked ones keep working. */
function OldSignIn() { return <Navigate to={`/login${useLocation().search}`} replace />; }

function Home() {
  const { me, loading } = useSession();
  if (loading) return null;
  return <Navigate to={me ? homeFor(me) : "/login"} replace />;
}

/** After sign-in: wait for the permissions, then open the first page of the person's own job (the overview if the call fails). */
function AdminStart() {
  const { roles, can, loading, failed } = usePermissions();
  if (loading && !failed) return <main><p className="muted">در حال بارگذاری…</p></main>;
  return <Navigate to={failed ? "/admin" : landingFor(roles, can)} replace />;
}

/** The public site's own legal pages (tools/ops/assemble_offline.py). */
const LEGAL_PAGES = [["privacy.html", "حریم خصوصی"], ["terms.html", "شرایط استفاده"], ["cookies.html", "کوکی‌ها"]] as const;

export function App() {
  const { me } = useSession();
  const { pathname, key } = useLocation();
  const site = siteUrl();
  const first = useRef<string | null>(key);
  useEffect(() => { document.title = titleFor(pathname); }, [pathname]);
  return (<>
    <InsideBar />
    <div className={`pv-shell${hasSide(me) ? " has-side" : ""}`}>
      <SkipLink />
      <HumanCheckStatus />
      <OwnerSkipDialog />
      <TopBar />
      <div className="pv-main">
      <LoadBoundary at={pathname} fallback={(error) => <main><ErrorCard error={error} onRetry={() => window.location.reload()} /></main>}>
      <Suspense fallback={<main><p className="muted">در حال بارگذاری…</p></main>}>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/login" element={<Login />} />
        {["/signin", "/customer/signin"].map((p) => <Route key={p} path={p} element={<OldSignIn />} />)}
        <Route path="/setup" element={<Setup />} />
        <Route path="/admin/totp" element={<Navigate to="/setup" replace />} />
        <Route path="/welcome" element={<Welcome />} />
        {["/signup", "/verify"].map((p) => <Route key={p} path={p} element={<Navigate to="/apply" replace />} />)}
        <Route path="/recover" element={<Recover />} />
        <Route path="/forgot" element={<Navigate to="/recover" replace />} />
        <Route path="/reset" element={<Reset />} />
        <Route path="/policy/:key" element={<PolicyPage />} />
        <Route path="/apply" element={<Require role="customer"><Apply /></Require>} />
        <Route path="/technician" element={<Require role="technician"><TechnicianHome /></Require>} />
        <Route path="/technician/requests/:id" element={<Require role="technician"><RequestDetail role="technician" /></Require>} />
        <Route path="/technician/wallet" element={<Require role="technician"><TechnicianWallet /></Require>} />
        <Route path="/technician/leave" element={<Require role="technician"><Leave /></Require>} />
        <Route path="/technician/account" element={<Require role="technician"><Account /></Require>} />
        <Route path="/admin/start" element={<Require role="admin"><AdminStart /></Require>} />
        <Route path="/admin" element={<Require role="admin"><AdminHome /></Require>} />
        <Route path="/admin/applications" element={<Require role="admin"><AdminApplications /></Require>} />
        <Route path="/admin/applications/:id" element={<Require role="admin"><AdminReview /></Require>} />
        <Route path="/admin/admins" element={<Require role="admin"><AdminAdmins /></Require>} />
        <Route path="/admin/audit" element={<Require role="admin"><AdminAudit /></Require>} />
        {AdminOutbox && <Route path="/admin/outbox" element={<Require role="admin"><AdminOutbox /></Require>} />}
        <Route path="/admin/requests" element={<Require role="admin"><AdminRequests /></Require>} />
        <Route path="/admin/requests/:id" element={<Require role="admin"><RequestDetail role="admin" /></Require>} />
        <Route path="/admin/work" element={<Require role="admin"><AdminWork /></Require>} />
        <Route path="/admin/work/wallet" element={<Require role="admin"><TechnicianWallet /></Require>} />
        <Route path="/admin/change-requests" element={<Require role="admin"><AdminChangeRequests /></Require>} />
        <Route path="/admin/change-requests/:id" element={<Require role="admin"><AdminChangeRequest /></Require>} />
        <Route path="/admin/leave" element={<Require role="admin"><AdminLeave /></Require>} />
        <Route path="/admin/stats" element={<Require role="admin"><AdminStats /></Require>} />
        <Route path="/admin/onsite" element={<Require role="admin"><AdminOnsite /></Require>} />
        <Route path="/admin/reservations" element={<Require role="admin"><AdminReservations /></Require>} />
        <Route path="/admin/payments" element={<Require role="admin"><AdminPayments /></Require>} />
        <Route path="/admin/credits" element={<Require role="admin"><AdminCredits /></Require>} />
        <Route path="/admin/adjustments" element={<Require role="admin"><AdminAdjustments /></Require>} />
        <Route path="/admin/cashouts" element={<Require role="admin"><AdminCashouts /></Require>} />
        <Route path="/admin/prices" element={<Require role="admin"><AdminServices /></Require>} />
        <Route path="/admin/disputes" element={<Require role="admin"><AdminDisputes /></Require>} />
        <Route path="/admin/jobs" element={<Require role="admin"><AdminJobs /></Require>} />
        <Route path="/admin/debts" element={<Require role="admin"><AdminDebts /></Require>} />
        <Route path="/admin/payouts" element={<Require role="admin"><AdminPayouts /></Require>} />
        <Route path="/admin/subscriptions" element={<Require role="admin"><AdminSubscriptions /></Require>} />
        <Route path="/admin/account" element={<Require role="admin"><Account /></Require>} />
        <Route path="/customer" element={<Require role="customer"><CustomerHome /></Require>} />
        <Route path="/customer/new" element={<Require role="customer"><CustomerNewRequest /></Require>} />
        <Route path="/customer/requests/:code" element={<Require role="customer"><CustomerRequest /></Require>} />
        <Route path="/customer/credits" element={<Require role="customer"><CustomerCredits /></Require>} />
        <Route path="/customer/info" element={<Require role="customer"><CustomerInfo /></Require>} />
        <Route path="*" element={<main><h1>صفحه پیدا نشد</h1><Link to="/">بازگشت</Link></main>} />
      </Routes>
      <RouteFocus first={first} />
      </Suspense>
      </LoadBoundary>
      </div>
      <footer className="pv-foot">© ۱۴۰۵ پشتیبان پی‌سی{site && LEGAL_PAGES.map(([page, name]) => <Fragment key={page}> · <a href={`${site}${page}`}>{name}</a></Fragment>)}</footer>
    </div>
  </>);
}
