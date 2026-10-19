import { useEffect, useState } from "react";
import { Navigate } from "react-router";
import { api, ApiError } from "../api";

export function TechnicianHome() {
  const [d, setD] = useState<{ name: string; isSenior: boolean } | null>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    api<{ name: string; isSenior: boolean }>("/api/technician/dashboard").then(setD)
      .catch((e) => { if (e instanceof ApiError && e.status === 403) setBlocked(true); });
  }, []);
  if (blocked) return <Navigate to="/apply" replace />;
  if (!d) return <main><p className="muted">در حال بارگذاری…</p></main>;
  return (
    <main>
      <h1>سلام {d.name}</h1>
      <p className="lead">{d.isSenior ? "کارشناس ارشد" : "کارشناس"} پشتیبان پی‌سی</p>
      <section className="card">
        <h2>صف درخواست‌ها</h2>
        <p className="muted">صف درخواست‌ها در مرحلهٔ بعد اضافه می‌شود.</p>
      </section>
    </main>
  );
}
