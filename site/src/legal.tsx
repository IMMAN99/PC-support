import { useEffect, useState } from "react";
import { Modal } from "glisse";
import { Answer, Segmented, useSite } from "./lib";

/** The approved legal texts, read from policies/*.fa.md and downloaded only when someone opens them (as on the live page: one window, three texts, Persian only). */
const TEXTS = { privacy: () => import("../../policies/customer-privacy.fa.md?raw"), terms: () => import("../../policies/customer-terms.fa.md?raw"), cookies: () => import("../../policies/cookies.fa.md?raw") };
export type LegalKey = keyof typeof TEXTS;
export function Legal({ which, onOpenChange }: { which: LegalKey | null; onOpenChange: (open: boolean) => void }) {
  const { t } = useSite();
  const [tab, setTab] = useState<LegalKey>("privacy"), [text, setText] = useState("");
  useEffect(() => { if (which) setTab(which); }, [which]);
  useEffect(() => { if (!which) return; let live = true; void TEXTS[tab]().then((m) => { if (live) setText(m.default); }); return () => { live = false; }; }, [which, tab]);
  return <Modal className="modal" size="lg" open={which !== null} onOpenChange={onOpenChange} title={t("legal.title")}>
    <div className="legal">
      <Segmented w={124} aria-label={t("legal.tabs.aria")} value={tab} onValueChange={(v) => setTab(v as LegalKey)} items={(Object.keys(TEXTS) as LegalKey[]).map((value) => ({ value, label: t(`legal.tab.${value}`) }))} />
      <div lang="fa" dir="rtl" tabIndex={0} role="region" aria-label={t(`legal.tab.${tab}`)}><Answer text={text} /></div>
    </div>
  </Modal>;
}
