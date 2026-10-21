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
import { AdminAdmins } from "./pages/AdminAdmins";
import { AdminAudit } from "./pages/AdminAudit";
import { AdminOutbox } from "./pages/AdminOutbox";
import { AdminRequests } from "./pages/AdminRequests";
import { RequestDetail } from "./components/RequestDetail";

/** UI-only routing. The server decides every permission; these redirects only avoid showing dead ends. */
function Require({ role, children, totp = true }: { role: "admin" | "technician"; children: ReactNode; totp?: boolean }) {
  const { me, loading } = useSession();
  if (loading) return <main><p className="muted">در حال بارگذاری…</p></main>;
  if (!me) return <Navigate to="/signin" replace />;
  if (me.role !== role) return <Navigate to={homeFor(me)} replace />;
  if (role === "admin" && totp && !me.twoFactorEnabled) return <Navigate to="/admin/totp" replace />;
  return <>{children}</>;
}

const ADMIN_LINKS: [string, string, boolean?][] = [
  ["/admin/requests", "درخواست‌های مشتری"], ["/admin", "درخواست‌های همکاری", true], ["/admin/admins", "مدیرها"],
  ["/admin/audit", "گزارش فعالیت"], ["/admin/outbox", "پیام‌های آزمایشی"],
];

function TopBar() {
  const { me, signOut } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const admin = me?.role === "admin" && me.twoFactorEnabled;
  useEffect(() => { setOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); menuBtn.current?.focus(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  const out = async () => { setOpen(false); await signOut(); navigate("/signin"); };
  const links = ADMIN_LINKS.map(([to, text, end]) => <NavLink key={to} to={to} end={end} onClick={() => setOpen(false)}>{text}</NavLink>);
  return (
    <header className="topbar">
      <Link to={me ? homeFor(me) : "/signin"} className="brand">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#FFB38A" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /><path d="M7 10h2l1.5-2.5L13 12l1.5-2H17" />
        </svg>
        پشتیبان پی‌سی <span className="muted small">· پرتال کارشناس‌ها</span>
      </Link>
      {admin && <nav className="desk" aria-label="منوی مدیر">{links}</nav>}
      <div className="right">
        <ThemeToggle />
        {me && <button type="button" className={`btn-ghost${admin ? " desk" : ""}`} onClick={() => void out()}>خروج</button>}
        {admin && <button type="button" ref={menuBtn} className="menu-btn" aria-label="منو" aria-expanded={open} aria-controls="adminMenu" onClick={() => setOpen((o) => !o)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
        </button>}
      </div>
      {admin && <nav id="adminMenu" className="topbar-menu" aria-label="منوی مدیر" hidden={!open}>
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
        <Route path="/admin/totp" element={<Require role="admin" totp={false}><AdminTotp /></Require>} />
        <Route path="/admin" element={<Require role="admin"><AdminApplications /></Require>} />
        <Route path="/admin/applications/:id" element={<Require role="admin"><AdminReview /></Require>} />
        <Route path="/admin/admins" element={<Require role="admin"><AdminAdmins /></Require>} />
        <Route path="/admin/audit" element={<Require role="admin"><AdminAudit /></Require>} />
        <Route path="/admin/outbox" element={<Require role="admin"><AdminOutbox /></Require>} />
        <Route path="/admin/requests" element={<Require role="admin"><AdminRequests /></Require>} />
        <Route path="/admin/requests/:id" element={<Require role="admin"><RequestDetail role="admin" /></Require>} />
        <Route path="*" element={<main><h1>صفحه پیدا نشد</h1><Link to="/">بازگشت</Link></main>} />
      </Routes>
    </>
  );
}
