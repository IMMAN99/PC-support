import { Component, Fragment, lazy, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Link, matchPath, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router";
import { formerWallet, type Group, type Item, mayOpen, mayWork, menuFor } from "./menu";
import { newPath } from "./paths";
import { homeFor, usePermissions, useSession } from "./session";
import { landingFor } from "./roleHome";
import { api, faDigits, siteUrl } from "./api";
import { HumanCheckStatus } from "./humanCheck";
import { AskAccount } from "./components/AskAccount";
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
  TechnicianWallet = technician("TechnicianWallet"), Leave = technician("Leave"), OfficeMessages = technician("OfficeMessages"), Account = technician("Account"), RequestDetail = technician("RequestDetail");

const admin = group(() => import("./pages/adminPages"));
const AdminHome = admin("AdminHome"), AdminApplications = admin("AdminApplications"), AdminReview = admin("AdminReview"),
  AdminAdmins = admin("AdminAdmins"), AdminAudit = admin("AdminAudit"), AdminRequests = admin("AdminRequests"), AdminTeam = admin("AdminTeam"), AdminTeamChat = admin("AdminTeamChat"), AdminWork = admin("AdminWork"),
  AdminChangeRequest = admin("AdminChangeRequest"), AdminChangeRequests = admin("AdminChangeRequests"), AdminLeave = admin("AdminLeave"),
  AdminStats = admin("AdminStats"), AdminOnsite = admin("AdminOnsite"), AdminReservations = admin("AdminReservations"), AdminPayments = admin("AdminPayments"), AdminCredits = admin("AdminCredits"),
  AdminAdjustments = admin("AdminAdjustments"), AdminCashouts = admin("AdminCashouts"), AdminServices = admin("AdminServices"), AdminDisputes = admin("AdminDisputes"),
  AdminCodes = admin("AdminCodes"), AdminJobs = admin("AdminJobs"), AdminDebts = admin("AdminDebts"), AdminPayouts = admin("AdminPayouts"), AdminSubscriptions = admin("AdminSubscriptions");
const AdminOutbox = import.meta.env.DEV ? group(() => import("./pages/AdminOutbox"))("AdminOutbox") : null; // C-23: development builds only

/** A page file that cannot load (an old tab after a new deploy) shows `fallback` instead of a blank page. React keeps the failure for that group, so only the reload in `fallback` tries it again. */
class LoadBoundary extends Component<{ at: string; fallback: (error: unknown) => ReactNode; children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  componentDidUpdate(prev: { at: string }) { if (this.state.error && prev.at !== this.props.at) this.setState({ error: null }); }
  render() { return this.state.error ? this.props.fallback(this.state.error) : this.props.children; }
}

/** A page this person's role doesn't open. */
function NoAccess() {
  return <main><h1>به این بخش دسترسی نداری.</h1><p><Link to="/dashboard">رفتن به داشبورد خودم</Link></p></main>;
}
const Waiting = () => <main><p className="muted">در حال بارگذاری…</p></main>;

/** UI-only routing. The server decides every permission; this only says it before a page full of refusals opens. role customer: every signed-in person, everybody is a customer too. */
function Require({ role, children }: { role: "admin" | "technician" | "customer"; children: ReactNode }) {
  const { me, loading } = useSession();
  const { can, loading: permsLoading, failed } = usePermissions();
  const at = useLocation();
  if (loading) return <Waiting />;
  // people come back here after signing in (e.g. the site's plan button → /dashboard/my/credits?plan=home)
  if (me?.setup) return <Navigate to="/setup" replace />;
  if (!me || me.more) return <Navigate to={`/login?next=${encodeURIComponent(at.pathname + at.search)}`} replace />;   // more: signed in, but a proof is missing
  if (me.nameNeeded) return <Navigate to={`/welcome?next=${encodeURIComponent(at.pathname + at.search)}`} replace />;
  if (role === "customer" || formerWallet(at.pathname, me)) return <>{children}</>;
  if (me.role !== role || (role === "technician" && !mayWork(at.pathname, me.applicationStatus))) return <NoAccess />;
  if (me.numberNeeded) return <Navigate to="/dashboard/my/info" replace />; // the server refuses the rest until the number is confirmed
  if (role === "admin") {
    if (failed) return <main><ErrorCard error={new Error("permissions")} onRetry={() => window.location.reload()} /></main>; // never a page with buttons that may not be theirs
    if (permsLoading) return <Waiting />;
    if (!mayOpen(at.pathname, can)) return <NoAccess />;
  }
  return <>{children}</>;
}

/** PA11Y-02: one Persian title per route (draft wording). */
const ROUTE_TITLES: [string, string][] = [
  ["/login", "ورود"], ["/setup", "راه دوم ورود"], ["/welcome", "تکمیل مشخصات"], ["/recover", "فراموشی رمز"], ["/reset", "تنظیم رمز تازه"], ["/policy/:key", "قوانین و سیاست‌ها"],
  ["/dashboard/apply", "درخواست همکاری"], ["/dashboard/tech", "صف درخواست‌ها"], ["/dashboard/tech/requests/:id", "درخواست"],
  ["/dashboard/tech/wallet", "کیف پول من"], ["/dashboard/tech/leave", "مرخصی"], ["/dashboard/tech/messages", "پیام‌های دفتر"], ["/dashboard/office/start", "در حال بارگذاری"], ["/dashboard/office", "نمای کلی"], ["/dashboard/office/applications", "درخواست‌های همکاری"],
  ["/dashboard/office/applications/:id", "بررسی درخواست همکاری"], ["/dashboard/office/admins", "مدیرها"], ["/dashboard/office/audit", "گزارش فعالیت"], ["/dashboard/office/outbox", "پیام‌های آزمایشی"],
  ["/dashboard/office/requests", "درخواست‌های مشتری"], ["/dashboard/office/requests/:id", "درخواست مشتری"], ["/dashboard/office/team", "تیم"], ["/dashboard/office/team/:id", "گفت‌وگو با کارشناس"], ["/dashboard/office/work", "کار فنی"], ["/dashboard/office/work/wallet", "کیف پول من"], ["/dashboard/office/change-requests", "درخواست‌های اصلاح"],
  ["/dashboard/office/change-requests/:id", "بررسی درخواست اصلاح"], ["/dashboard/office/leave", "مرخصی‌ها"], ["/dashboard/office/onsite", "ویزیت‌های حضوری"], ["/dashboard/office/reservations", "نوبت‌ها"], ["/dashboard/office/stats", "آمار درخواست‌ها"], ["/dashboard/office/payments", "پرداخت‌ها"], ["/dashboard/office/credits", "اعتبار مشتری‌ها"], ["/dashboard/office/adjustments", "اصلاح‌های اعتبار"], ["/dashboard/office/cashouts", "برداشت‌ها"], ["/dashboard/office/prices", "خدمات و قیمت اعتبار"], ["/dashboard/office/disputes", "اعتراض‌ها"], ["/dashboard/office/jobs", "کارهای پرداخت‌شده"], ["/dashboard/office/debts", "کیف پول کارشناس‌ها"], ["/dashboard/office/payouts", "برداشت کارشناس‌ها"], ["/dashboard/office/subscriptions", "اشتراک‌ها"], ["/dashboard/office/codes", "کدها"],
  ["/dashboard/my", "درخواست‌های من"], ["/dashboard/my/new", "درخواست جدید"], ["/dashboard/my/requests/:code", "پیگیری درخواست"], ["/dashboard/my/credits", "اعتبار من"], ["/dashboard/my/info", "اطلاعات من"],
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

/** Everybody gets the desktop side menu, once they are fully signed in. */
export const hasSide = (me: { more?: boolean } | null) => !!me && !me.more;

export function TopBar() {
  const { me, signOut } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const role = me?.more ? null : me?.role;   // a sign-in with a missing proof has no menu: every page would ask for it
  const admin = role === "admin", customer = role === "customer", technician = role === "technician";
  const { can, loading: permsLoading } = usePermissions();
  const groups = me && !me.more ? menuFor(me, can) : null;
  useEffect(() => { setOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); menuBtn.current?.focus(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  const out = async () => { setOpen(false); await signOut(); navigate("/login"); };
  const adminCounts = useAdminCounts(!!admin && !permsLoading, location.pathname, can); // wait for the permissions so a role asks only its own queues
  const [waiting, setWaiting] = useState<number | null>(null);
  const approved = technician && me?.applicationStatus === "approved";
  useEffect(() => {
    if (!approved) return;
    let live = true;   // one call per route change; a 403 or any failure just leaves the badge out
    api<{ waiting?: unknown[] }>("/api/queue").then((q) => { if (live && Array.isArray(q?.waiting)) setWaiting(q.waiting.length); }).catch(() => {});
    return () => { live = false; };
  }, [approved, location.pathname]);
  const counts: Record<string, number> = approved && waiting ? { ...adminCounts, "/dashboard/tech": waiting } : adminCounts;
  const link = ([to, text, end]: Item) => <NavLink key={to} to={to} end={end} onClick={() => setOpen(false)}>{text}
    {!!counts[to] && <><span className="menu-count" aria-hidden="true">{counts[to].toLocaleString("fa-IR")}</span><span className="sr-only"> ({counts[to].toLocaleString("fa-IR")} مورد تازه)</span></>}</NavLink>;
  const home = me ? homeFor(me) : "/login";
  const holds = (items: Item[]) => items.some(([to]) => !!matchPath({ path: to, end: to === "/dashboard/office" }, location.pathname));
  /** Staff may have twenty pages: their groups close, the one with the open page stays open. */
  const section = ({ name, items }: Group) => !admin
    ? <div key={name} role="group" aria-label={name}><div className="menu-group" aria-hidden="true">{name}</div>{items.map(link)}</div>
    : <details key={`${name}${holds(items)}`} open={holds(items)}>
      <summary>{name}{items.some(([to]) => !!counts[to]) && <span className="menu-dot"><span className="sr-only">کار تازه دارد</span></span>}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg></summary>
      {items.map(link)}</details>;
  return (
    <>
    <header className="topbar">
      <Link to={home} className="brand">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /><path d="M7 10h2l1.5-2.5L13 12l1.5-2H17" />
        </svg>
        پشتیبان پی‌سی
      </Link>
      <span className="who muted small">داشبورد{me && <> · <span className="top-name" title={faDigits(me.name)}>{faDigits(me.name)}</span></>}</span>
      <div className="right">
        {me && <OnlinePill />}
        {(customer || (!!groups && /^\/dashboard\/my(\/|$)/.test(location.pathname))) && <Link to="/dashboard/my/new" className="btn btn-primary hdr-cta">درخواست جدید</Link>}
        {admin && !me!.inside && can("requests.work") && !permsLoading && <LoadBoundary at={location.pathname} fallback={() => null}><Suspense fallback={null}><Availability compact /></Suspense></LoadBoundary>}
        {me && !me.inside && (admin || approved) && <MessageBell key={me.id} />}
        <ThemeToggle />
        {me && !me.inside && <button type="button" className={`btn-ghost${groups ? " desk" : ""}`} onClick={() => void out()}>خروج</button>}
        {groups && <button type="button" ref={menuBtn} className="menu-btn" aria-label="منو" aria-expanded={open} aria-controls="adminMenu" onClick={() => setOpen((o) => !o)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
        </button>}
      </div>
      {groups && open && <button type="button" className="menu-backdrop" aria-label="بستن منو" tabIndex={-1} onClick={() => setOpen(false)} />}
      {groups && <nav id="adminMenu" className="topbar-menu" aria-label="داشبورد" hidden={!open}>
        {me && <div className="menu-who">{faDigits(me.name)}</div>}
        {groups.map(section)}
        {!me!.inside && <button type="button" className="menu-out" onClick={() => void out()}>خروج</button>}
      </nav>}
    </header>
    {groups && <aside className="pv-side">
      <Link to={home} className="brand">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /><path d="M7 10h2l1.5-2.5L13 12l1.5-2H17" />
        </svg>
        پشتیبان پی‌سی
      </Link>
      <nav aria-label="داشبورد">
        {groups.map(section)}
      </nav>
    </aside>}
    </>
  );
}

/** The addresses from before the one login page: printed, saved and linked ones keep working. */
function OldSignIn() { return <Navigate to={`/login${useLocation().search}`} replace />; }
function OldAddress() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={newPath(pathname + search + hash) ?? "/dashboard"} replace />;
}

function Home() {
  const { me, loading } = useSession();
  if (loading) return null;
  return <Navigate to={me ? homeFor(me) : "/login"} replace />;
}

/** After sign-in: the first page of the person's own job. Require has waited for the permissions. */
function AdminStart() {
  const { admin, can } = usePermissions();
  return <Navigate to={landingFor(admin, can)} replace />;
}

/** The public site's own legal pages (tools/ops/assemble_offline.py). */
const LEGAL_PAGES = [["privacy.html", "حریم خصوصی"], ["terms.html", "شرایط استفاده"], ["cookies.html", "کوکی‌ها"]] as const;

export function App() {
  const { me, unsure } = useSession();
  const { pathname, key } = useLocation();
  const site = siteUrl();
  const first = useRef<string | null>(key);
  useEffect(() => { document.title = titleFor(pathname); }, [pathname]);
  if (unsure && me?.role === "customer" && !me.inside) return <div className="pv-shell"><div className="pv-main"><AskAccount /></div></div>;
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
        <Route path="/dashboard" element={<Home />} />
        <Route path="/signin" element={<OldSignIn />} />
        {["/customer/*", "/technician/*", "/admin/*", "/apply/*"].map((p) => <Route key={p} path={p} element={<OldAddress />} />)}
        <Route path="/setup" element={<Setup />} />
        <Route path="/welcome" element={<Welcome />} />
        {["/signup", "/verify"].map((p) => <Route key={p} path={p} element={<Navigate to="/dashboard/apply" replace />} />)}
        <Route path="/recover" element={<Recover />} />
        <Route path="/forgot" element={<Navigate to="/recover" replace />} />
        <Route path="/reset" element={<Reset />} />
        <Route path="/policy/:key" element={<PolicyPage />} />
        <Route path="/dashboard/apply" element={<Require role="customer"><Apply /></Require>} />
        <Route path="/dashboard/tech" element={<Require role="technician"><TechnicianHome /></Require>} />
        <Route path="/dashboard/tech/requests/:id" element={<Require role="technician"><RequestDetail role="technician" /></Require>} />
        <Route path="/dashboard/tech/wallet" element={<Require role="technician"><TechnicianWallet /></Require>} />
        <Route path="/dashboard/tech/leave" element={<Require role="technician"><Leave /></Require>} />
        <Route path="/dashboard/tech/messages" element={<Require role="technician"><OfficeMessages /></Require>} />
        <Route path="/dashboard/office/start" element={<Require role="admin"><AdminStart /></Require>} />
        <Route path="/dashboard/office" element={<Require role="admin"><AdminHome /></Require>} />
        <Route path="/dashboard/office/applications" element={<Require role="admin"><AdminApplications /></Require>} />
        <Route path="/dashboard/office/applications/:id" element={<Require role="admin"><AdminReview /></Require>} />
        <Route path="/dashboard/office/admins" element={<Require role="admin"><AdminAdmins /></Require>} />
        <Route path="/dashboard/office/audit" element={<Require role="admin"><AdminAudit /></Require>} />
        {AdminOutbox && <Route path="/dashboard/office/outbox" element={<Require role="admin"><AdminOutbox /></Require>} />}
        <Route path="/dashboard/office/requests" element={<Require role="admin"><AdminRequests /></Require>} />
        <Route path="/dashboard/office/requests/:id" element={<Require role="admin"><RequestDetail role="admin" /></Require>} />
        <Route path="/dashboard/office/team" element={<Require role="admin"><AdminTeam /></Require>} />
        <Route path="/dashboard/office/team/:id" element={<Require role="admin"><AdminTeamChat /></Require>} />
        <Route path="/dashboard/office/work" element={<Require role="admin"><AdminWork /></Require>} />
        <Route path="/dashboard/office/work/wallet" element={<Require role="admin"><TechnicianWallet /></Require>} />
        <Route path="/dashboard/office/change-requests" element={<Require role="admin"><AdminChangeRequests /></Require>} />
        <Route path="/dashboard/office/change-requests/:id" element={<Require role="admin"><AdminChangeRequest /></Require>} />
        <Route path="/dashboard/office/leave" element={<Require role="admin"><AdminLeave /></Require>} />
        <Route path="/dashboard/office/stats" element={<Require role="admin"><AdminStats /></Require>} />
        <Route path="/dashboard/office/onsite" element={<Require role="admin"><AdminOnsite /></Require>} />
        <Route path="/dashboard/office/reservations" element={<Require role="admin"><AdminReservations /></Require>} />
        <Route path="/dashboard/office/payments" element={<Require role="admin"><AdminPayments /></Require>} />
        <Route path="/dashboard/office/credits" element={<Require role="admin"><AdminCredits /></Require>} />
        <Route path="/dashboard/office/codes" element={<Require role="admin"><AdminCodes /></Require>} />
        <Route path="/dashboard/office/adjustments" element={<Require role="admin"><AdminAdjustments /></Require>} />
        <Route path="/dashboard/office/cashouts" element={<Require role="admin"><AdminCashouts /></Require>} />
        <Route path="/dashboard/office/prices" element={<Require role="admin"><AdminServices /></Require>} />
        <Route path="/dashboard/office/disputes" element={<Require role="admin"><AdminDisputes /></Require>} />
        <Route path="/dashboard/office/jobs" element={<Require role="admin"><AdminJobs /></Require>} />
        <Route path="/dashboard/office/debts" element={<Require role="admin"><AdminDebts /></Require>} />
        <Route path="/dashboard/office/payouts" element={<Require role="admin"><AdminPayouts /></Require>} />
        <Route path="/dashboard/office/subscriptions" element={<Require role="admin"><AdminSubscriptions /></Require>} />
        <Route path="/dashboard/my" element={<Require role="customer"><CustomerHome /></Require>} />
        <Route path="/dashboard/my/new" element={<Require role="customer"><CustomerNewRequest /></Require>} />
        <Route path="/dashboard/my/requests/:code" element={<Require role="customer"><CustomerRequest /></Require>} />
        <Route path="/dashboard/my/credits" element={<Require role="customer"><CustomerCredits /></Require>} />
        <Route path="/dashboard/my/info" element={<Require role="customer">{me?.role === "customer" ? <CustomerInfo /> : <Account />}</Require>} />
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
