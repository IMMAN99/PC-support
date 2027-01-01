import { faDigits } from "../api";
import { useSession } from "../session";
import { EntryLayout } from "./Entry";
import { useAction } from "./ui";

/** On a shared computer the person from the website may not be the one signed in here; a payment would go to the wrong account. */
export function AskAccount() {
  const { me, sure, signOut } = useSession();
  const { busy, run } = useAction();
  const phone = me!.phoneNumber;
  return (
    <EntryLayout>
      <h2>با این حساب ادامه می‌دهی؟</h2>
      <div className="card">
        <p className="lead">در این مرورگر، حساب «{faDigits(me!.name)}»{phone && <> با شمارهٔ <span className="mono">{phone.slice(0, 4)}•••{phone.slice(7)}</span></>} باز است.</p>
        <button type="button" className="btn-primary block" disabled={busy} onClick={sure}>بله، ادامه می‌دهم</button>
        <div className="row"><button type="button" className="btn-ghost" disabled={busy} onClick={() => void run(signOut)}>ورود با حساب دیگر</button></div>
      </div>
    </EntryLayout>
  );
}
