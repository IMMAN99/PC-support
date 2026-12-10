import { useEffect, useState } from "react";
import { useParams } from "react-router";
import { api } from "../api";
import { Markdown } from "../components/Markdown";

export function PolicyPage() {
  const { key } = useParams();
  const [p, setP] = useState<{ title: string; version: string; text: string } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { api<{ title: string; version: string; text: string }>(`/api/policies/${key}`).then(setP).catch(() => setFailed(true)); }, [key]);
  if (failed) return <main><div className="note bad">این متن پیدا نشد.</div></main>;
  if (!p) return <main><p className="muted">در حال بارگذاری…</p></main>;
  return (
    <main className="read">
      <h1>{p.title}</h1>
      <p className="muted small">نسخه: <span className="mono">{p.version}</span></p>
      <div className="card"><Markdown text={p.text} /></div>
    </main>
  );
}
