import type { ReactNode } from "react";
import { siteUrl } from "../api";
import { Icon } from "./ui";

/** DES-25: entry pages (sign-in, sign-up, password): what the portal is beside the form; one column on phones. */
export function EntryLayout({ children }: { children: ReactNode }) {
  const site = siteUrl();
  return (
    <main className="entry">
      <aside className="entry-side">
        <h1>پشتیبان پی‌سی؛ کمک رایانه، وقتی لازم داری</h1>
        <p className="lead">ریموت یا حضوری؛ هدف ما پاسخ تا ۱۵ دقیقه است.</p>
        <ul className="entry-points">
          <li><Icon name="inbox" />مشتری‌ها درخواست می‌دهند و وضعیتش را قدم‌به‌قدم می‌بینند.</li>
          <li><Icon name="wrench" />کارشناس‌ها صف کار، مرخصی و اطلاعاتشان را اینجا مدیریت می‌کنند.</li>
          <li><Icon name="phone" />ورود مشتری فقط با شمارهٔ موبایل و کد پیامکی است؛ رمز لازم نیست.</li>
        </ul>
        {site && <a className="entry-back arrow-link" href={site}><Icon name="back" />بازگشت به سایت پشتیبان پی‌سی</a>}
      </aside>
      <div className="entry-main">{children}</div>
    </main>
  );
}
