import { useState, type FormEvent } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { api, latinDigits } from "../api";
import { FreshError } from "../components/FreshError";
import { NoCodeHint, useAction } from "../components/ui";
import { homeFor, useSession } from "../session";
import { nextPage } from "./Login";

/** After a first sign-in: a name, and an email if they want one; then on to the page they came for (claude/Poshtiban_PC_First_Sign_In_And_Join_Design.md §1). */
export function Welcome() {
  const { me, loading, refresh } = useSession();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const { busy, error, run, setError } = useAction();
  if (loading) return null;
  const next = nextPage(params.get("next"));
  if (!me) return <Navigate to={next ? `/login?next=${encodeURIComponent(next)}` : "/login"} replace />;
  const after = next ?? homeFor(me);
  if (!me.nameNeeded) return <Navigate to={after === "/welcome" ? homeFor(me) : after} replace />;
  const finish = async () => { await refresh(); navigate(after, { replace: true }); };

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!/\p{L}/u.test(name)) { setError(new Error("letters")); return; }
    void run(async () => {
      await api("/api/customer/me", { method: "PATCH", json: { name: name.trim() } });
      if (!email.trim()) return finish();
      await api("/api/auth/email-otp/request-email-change", { humanCheck: true, method: "POST", json: { newEmail: email.trim() } });
      setSentTo(email.trim());
    });
  }
  function onCode(e: FormEvent) {
    e.preventDefault();
    void run(async () => { await api("/api/auth/email-otp/change-email", { method: "POST", json: { newEmail: sentTo, otp: latinDigits(code.trim()) } }); await finish(); });
  }
  const letters = error instanceof Error && error.message === "letters";
  return (
    <main className="form">
      <h1>خوش آمدی، یک قدم مانده</h1>
      {!sentTo ? (
        <form className="card" onSubmit={onSubmit}>
          <label className="field"><span>نام و نام خانوادگی</span>
            <input type="text" autoComplete="name" required minLength={2} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field"><span>ایمیل</span>
            <input type="email" dir="ltr" autoComplete="email" maxLength={254} aria-describedby="email-why" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <p className="muted small" id="email-why">اختیاری؛ اگر شماره‌ات را از دست بدهی، با آن حسابت را پس می‌گیری.</p>
          {letters ? <div className="note bad" role="alert">نامت را با حروف بنویس.</div> : <FreshError error={error} />}
          <button className="btn-primary block" disabled={busy}>ادامه</button>
        </form>
      ) : (
        <form className="card" onSubmit={onCode}>
          {/* the server answers the same for a taken address, so the wording can't promise a mail */}
          <p className="muted small">اگر <span className="mono">{sentTo}</span> برای حساب دیگری ثبت نشده باشد، کد ۶ رقمی به آن فرستاده شد. کد ۵ دقیقه اعتبار دارد.</p>
          <NoCodeHint />
          <label className="field"><span>کد ایمیل</span>
            <input type="text" dir="ltr" inputMode="numeric" autoComplete="one-time-code" autoFocus required value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <FreshError error={error} />
          <button className="btn-primary block" disabled={busy}>تأیید ایمیل</button>
          <button type="button" className="btn-ghost block mt-14" disabled={busy} onClick={() => void run(finish)}>بعداً</button>
        </form>
      )}
    </main>
  );
}
