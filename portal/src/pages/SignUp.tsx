import { useState, type FormEvent } from "react";
import { Button, Checkbox, Input } from "glisse";
import { Link } from "react-router";
import { api } from "../api";
import { ErrorNote, useAction } from "../components/ui";
import { EntryLayout } from "../components/Entry";

export function SignUp() {
  const { busy, error, run } = useAction();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [f, setF] = useState({ name: "", email: "", username: "", password: "", acceptTerms: false, acceptPrivacy: false });
  const set = (k: keyof typeof f) => (v: string | boolean) => setF({ ...f, [k]: v });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api("/api/technicians/sign-up", { humanCheck: true, method: "POST", json: { ...f, email: f.email.trim(), username: f.username.trim() } });
      setSentTo(f.email.trim());
    });
  }

  // The server gives a taken email the same answer as a new one, so this page can't say which it was either.
  if (sentTo) return (
    <EntryLayout>
      <h2>ایمیلت را باز کن</h2>
      <p className="lead">اگر <span className="mono">{sentTo}</span> قبلاً حساب نداشته باشد، پیوند تأیید را برایش فرستادیم. روی پیوند بزن تا وارد شوی و ادامه بدهی.</p>
      <p className="muted small">پیوندی نرسید؟ پوشهٔ هرزنامه را هم ببین. اگر قبلاً با این ایمیل حساب ساخته‌ای، <Link to="/signin">وارد شو</Link> یا رمز عبورت را بازیابی کن.</p>
      <ErrorNote error={error} />
      <button type="button" className="btn-ghost" disabled={busy} onClick={() => void run(() =>
        api("/api/auth/send-verification-email", { humanCheck: true, method: "POST", json: { email: sentTo, callbackURL: `${location.origin}/verify` } }))}>فرستادن دوبارهٔ پیوند</button>
    </EntryLayout>
  );

  return (
    <EntryLayout>
      <h2>ثبت‌نام کارشناس</h2>
      <p className="lead">با ثبت‌نام، درخواست همکاری‌ات را شروع می‌کنی. تا وقتی مدیر درخواستت را تأیید نکند، به درخواست‌های مشتری‌ها دسترسی نداری.</p>
      <form onSubmit={onSubmit} className="card">
        <label className="field"><span>نام و نام خانوادگی (مثل کارت ملی)</span>
          <Input size="lg" type="text" autoComplete="name" required minLength={3} value={f.name} onValueChange={set("name")} /></label>
        <label className="field"><span>ایمیل</span>
          <Input size="lg" type="email" dir="ltr" autoComplete="email" required value={f.email} onValueChange={set("email")} /></label>
        <label className="field"><span>نام کاربری</span>
          <Input size="lg" type="text" dir="ltr" autoComplete="username" required minLength={3} maxLength={30} value={f.username} onValueChange={set("username")} /></label>
        <label className="field"><span>رمز عبور (حداقل ۱۲ حرف)</span>
          <Input size="lg" type="password" dir="ltr" autoComplete="new-password" required minLength={12} value={f.password} onValueChange={set("password")} /></label>
        <label className="check"><Checkbox checked={f.acceptTerms} onCheckedChange={set("acceptTerms")} required />
          <span><Link to="/policy/terms" target="_blank">شرایط همکاری کارشناس‌ها</Link> را خواندم و می‌پذیرم.</span></label>
        <label className="check"><Checkbox checked={f.acceptPrivacy} onCheckedChange={set("acceptPrivacy")} required />
          <span><Link to="/policy/privacy" target="_blank">اطلاعیهٔ حریم خصوصی</Link> را خواندم و می‌پذیرم.</span></label>
        <p className="muted small">این متن‌ها هنوز پیش‌نویس‌اند و ممکن است تغییر کنند؛ در آن صورت دوباره از تو تأیید گرفته می‌شود.</p>
        <ErrorNote error={error} />
        <Button type="submit" className="block" variant="filled" disabled={busy}>{busy ? "در حال ثبت…" : "ساخت حساب"}</Button>
        <p className="small">حساب داری؟ <Link to="/signin">وارد شو</Link></p>
      </form>
    </EntryLayout>
  );
}
