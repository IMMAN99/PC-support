import type { ReactNode } from "react";
import { Link, Navigate, NavLink, Route, Routes, useNavigate } from "react-router";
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

function TopBar() {
  const { me, signOut } = useSession();
  const navigate = useNavigate();
  const admin = me?.role === "admin" && me.twoFactorEnabled;
  return (
    <header className="topbar">
      <Link to={me ? homeFor(me) : "/signin"} className="brand">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--blue)" strokeWidth="2.2" aria-hidden="true">
          <rect x="2" y="3" width="20" height="14" rx="2" /><line x1="8" y1="21" x2="16" y2="21" /><line x1="12" y1="17" x2="12" y2="21" />
        </svg>
        پشتیبان پی‌سی <span className="muted small">· پرتال کارشناس‌ها</span>
      </Link>
      {admin && (
        <nav aria-label="منوی مدیر">
          <NavLink to="/admin/requests">درخواست‌های مشتری</NavLink>
          <NavLink to="/admin" end>درخواست‌های همکاری</NavLink>
          <NavLink to="/admin/admins">مدیرها</NavLink>
          <NavLink to="/admin/audit">گزارش فعالیت</NavLink>
          <NavLink to="/admin/outbox">پیام‌های آزمایشی</NavLink>
        </nav>
      )}
      <div className="right">
        <ThemeToggle />
        {me && <button type="button" className="btn-ghost" onClick={async () => { await signOut(); navigate("/signin"); }}>خروج</button>}
      </div>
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
