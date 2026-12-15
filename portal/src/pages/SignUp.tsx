import { useState, type FormEvent } from "react";
import { Button } from "glisse";
import { Link, useNavigate } from "react-router";
import { api } from "../api";
import { useSession } from "../session";
import { ErrorNote, useAction } from "../components/ui";
import { EntryLayout } from "../components/Entry";

export function SignUp() {
  const navigate = useNavigate();
  const { refresh } = useSession();
  const { busy, error, run } = useAction();
  const [f, setF] = useState({ name: "", email: "", username: "", password: "", acceptTerms: false, acceptPrivacy: false });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api("/api/technicians/sign-up", { humanCheck: true, method: "POST", json: { ...f, email: f.email.trim(), username: f.username.trim() } });
      await api("/api/auth/sign-in/email", { method: "POST", json: { email: f.email.trim(), password: f.password } });
      await refresh();
      navigate("/verify", { replace: true });
    });
  }

  return (
    <EntryLayout>
      <h2>ثبت‌نام کارشناس</h2>
      <p className="lead">با ثبت‌نام، درخواست همکاری‌ات را شروع می‌کنی. تا وقتی مدیر درخواستت را تأیید نکند، به درخواست‌های مشتری‌ها دسترسی نداری.</p>
      <form onSubmit={onSubmit} className="card">
        <label className="field"><span>نام و نام خانوادگی (مثل کارت ملی)</span>
          <input type="text" autoComplete="name" required minLength={3} value={f.name} onChange={set("name")} /></label>
        <label className="field"><span>ایمیل</span>
          <input type="email" dir="ltr" autoComplete="email" required value={f.email} onChange={set("email")} /></label>
        <label className="field"><span>نام کاربری</span>
          <input type="text" dir="ltr" autoComplete="username" required minLength={3} maxLength={30} value={f.username} onChange={set("username")} /></label>
        <label className="field"><span>رمز عبور (حداقل ۱۲ حرف)</span>
          <input type="password" dir="ltr" autoComplete="new-password" required minLength={12} value={f.password} onChange={set("password")} /></label>
        <label className="check"><input type="checkbox" checked={f.acceptTerms} onChange={set("acceptTerms")} required />
          <span><Link to="/policy/terms" target="_blank">شرایط همکاری کارشناس‌ها</Link> را خواندم و می‌پذیرم.</span></label>
        <label className="check"><input type="checkbox" checked={f.acceptPrivacy} onChange={set("acceptPrivacy")} required />
          <span><Link to="/policy/privacy" target="_blank">اطلاعیهٔ حریم خصوصی</Link> را خواندم و می‌پذیرم.</span></label>
        <p className="muted small">این متن‌ها هنوز پیش‌نویس‌اند و ممکن است تغییر کنند؛ در آن صورت دوباره از تو تأیید گرفته می‌شود.</p>
        <ErrorNote error={error} />
        <Button type="submit" className="block" variant="filled" disabled={busy}>{busy ? "در حال ثبت…" : "ساخت حساب"}</Button>
        <p className="small">حساب داری؟ <Link to="/signin">وارد شو</Link></p>
      </form>
    </EntryLayout>
  );
}
