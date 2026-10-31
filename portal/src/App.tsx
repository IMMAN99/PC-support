import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router";
import { homeFor, useSession } from "./session";
import { ThemeToggle } from "./components/ui";
import { SignIn } from "./pages/SignIn";
import { SignUp } from "./pages/SignUp";
import { Forgot, Reset } from "./pages/Password";
import { Verify } from "./pages/Verify";
import { Apply } from "./pages/Apply";
import { PolicyPage } from "./pages/Policy";
import { TechnicianHome } from "./pages/TechnicianHome";
import { AdminTotp } from "./pages/AdminTotp";
import { AdminApplications } from "./pages/AdminApplications";
import { AdminReview } from "./pages/AdminReview";
import { AdminChangeRequest, AdminChangeRequests } from "./pages/AdminChangeRequests";
import { Leave } from "./pages/Leave";
import { AdminLeave } from "./pages/AdminLeave";
import { AdminAdmins } from "./pages/AdminAdmins";
import { AdminAudit } from "./pages/AdminAudit";
import { AdminOutbox } from "./pages/AdminOutbox";
import { AdminRequests } from "./pages/AdminRequests";
import { RequestDetail } from "./components/RequestDetail";
import { CustomerSignIn } from "./pages/CustomerSignIn";
import { CustomerHome } from "./pages/CustomerHome";
import { CustomerNewRequest } from "./pages/CustomerNewRequest";
import { CustomerRequest } from "./pages/CustomerRequest";
import { CustomerInfo } from "./pages/CustomerInfo";
import { Account } from "./pages/Account";

/** UI-only routing. The server decides every permission; these redirects only avoid showing dead ends. */
function Require({ role, children, totp = true }: { role: "admin" | "technician" | "customer"; children: ReactNode; totp?: boolean }) {
  const { me, loading } = useSession();
  if (loading) return <main><p className="muted">در حال بارگذاری…</p></main>;
  if (!me) return <Navigate to={role === "customer" ? "/customer/signin" : "/signin"} replace />;
  if (me.role !== role) return <Navigate to={homeFor(me)} replace />;
  if (role === "admin" && totp && !me.twoFactorEnabled) return <Navigate to="/admin/totp" replace />;
  return <>{children}</>;
}

export const ADMIN_LINKS: [string, string, boolean?][] = [
  ["/admin/requests", "درخواست‌های مشتری"], ["/admin", "درخواست‌های همکاری", true], ["/admin/admins", "مدیرها"],
  ["/admin/audit", "گزارش فعالیت"], ["/admin/outbox", "پیام‌های آزمایشی"],
  ["/admin/change-requests", "درخواست‌های اصلاح"], ["/admin/leave", "مرخصی‌ها"], ["/admin/account", "اطلاعات من"],
];
const CUSTOMER_LINKS: [string, string, boolean?][] = [["/customer", "درخواست‌ها", true], ["/customer/info", "اطلاعات من"]];
export const TECH_LINKS_APPROVED: [string, string, boolean?][] = [
  ["/technician", "صف درخواست‌ها", true], ["/technician/leave", "مرخصی"], ["/technician/account", "اطلاعات من"], ["/apply", "وضعیت همکاری"],
];
export const TECH_LINKS_PENDING: [string, string, boolean?][] = [["/apply", "درخواست همکاری", true], ["/technician/account", "اطلاعات من"]];

export function TopBar() {
  const { me, signOut } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const admin = me?.role === "admin" && me.twoFactorEnabled;
  const customer = me?.role === "customer";
  const technician = me?.role === "technician";
  const menu = admin ? ADMIN_LINKS : customer ? CUSTOMER_LINKS
    : technician ? (me.applicationStatus === "approved" ? TECH_LINKS_APPROVED : TECH_LINKS_PENDING) : null;
  useEffect(() => { setOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); menuBtn.current?.focus(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  const out = async () => { setOpen(false); await signOut(); navigate(customer ? "/customer/signin" : "/signin"); };
  const links = menu?.map(([to, text, end]) => <NavLink key={to} to={to} end={end} onClick={() => setOpen(false)}>{text}</NavLink>);
  return (
    <header className="topbar">
      <Link to={me ? homeFor(me) : "/signin"} className="brand">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#FFB38A" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /><path d="M7 10h2l1.5-2.5L13 12l1.5-2H17" />
        </svg>
        پشتیبان پی‌سی <span className="muted small">· {customer ? "پنل مشتری" : me ? <>پرتال · <span className="top-name" title={me.name}>{me.name}</span></> : "پرتال کارشناس‌ها"}</span>
      </Link>
      {menu && <nav className="desk" aria-label={admin ? "منوی مدیر" : "منو"}>{links}</nav>}
      <div className="right">
        <ThemeToggle />
        {me && <button type="button" className={`btn-ghost${menu ? " desk" : ""}`} onClick={() => void out()}>خروج</button>}
        {menu && <button type="button" ref={menuBtn} className="menu-btn" aria-label="منو" aria-expanded={open} aria-controls="adminMenu" onClick={() => setOpen((o) => !o)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
        </button>}
      </div>
      {menu && <nav id="adminMenu" className="topbar-menu" aria-label={admin ? "منوی مدیر" : "منو"} hidden={!open}>
        {links}
        <button type="button" onClick={() => void out()}>خروج</button>
      </nav>}
    </header>
  );
}

function Home() {
  const { me, loading } = useSession();
  if (loading) return null;
  return <Navigate to={me ? homeFor(me) : "/signin"} replace />;
}

export function App() {
  return (
    <>
      <TopBar />
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/signin" element={<SignIn />} />
        <Route path="/signup" element={<SignUp />} />
        <Route path="/forgot" element={<Forgot />} />
        <Route path="/reset" element={<Reset />} />
        <Route path="/policy/:key" element={<PolicyPage />} />
        <Route path="/verify" element={<Require role="technician"><Verify /></Require>} />
        <Route path="/apply" element={<Require role="technician"><Apply /></Require>} />
        <Route path="/technician" element={<Require role="technician"><TechnicianHome /></Require>} />
        <Route path="/technician/requests/:id" element={<Require role="technician"><RequestDetail role="technician" /></Require>} />
        <Route path="/technician/leave" element={<Require role="technician"><Leave /></Require>} />
        <Route path="/technician/account" element={<Require role="technician"><Account /></Require>} />
        <Route path="/admin/totp" element={<Require role="admin" totp={false}><AdminTotp /></Require>} />
        <Route path="/admin" element={<Require role="admin"><AdminApplications /></Require>} />
        <Route path="/admin/applications/:id" element={<Require role="admin"><AdminReview /></Require>} />
        <Route path="/admin/admins" element={<Require role="admin"><AdminAdmins /></Require>} />
        <Route path="/admin/audit" element={<Require role="admin"><AdminAudit /></Require>} />
        <Route path="/admin/outbox" element={<Require role="admin"><AdminOutbox /></Require>} />
        <Route path="/admin/requests" element={<Require role="admin"><AdminRequests /></Require>} />
        <Route path="/admin/requests/:id" element={<Require role="admin"><RequestDetail role="admin" /></Require>} />
        <Route path="/admin/change-requests" element={<Require role="admin"><AdminChangeRequests /></Require>} />
        <Route path="/admin/change-requests/:id" element={<Require role="admin"><AdminChangeRequest /></Require>} />
        <Route path="/admin/leave" element={<Require role="admin"><AdminLeave /></Require>} />
        <Route path="/admin/account" element={<Require role="admin"><Account /></Require>} />
        <Route path="/customer/signin" element={<CustomerSignIn />} />
        <Route path="/customer" element={<Require role="customer"><CustomerHome /></Require>} />
        <Route path="/customer/new" element={<Require role="customer"><CustomerNewRequest /></Require>} />
        <Route path="/customer/requests/:code" element={<Require role="customer"><CustomerRequest /></Require>} />
        <Route path="/customer/info" element={<Require role="customer"><CustomerInfo /></Require>} />
        <Route path="*" element={<main><h1>صفحه پیدا نشد</h1><Link to="/">بازگشت</Link></main>} />
      </Routes>
    </>
  );
}
