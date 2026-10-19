import type { ReactNode } from "react";

/** Minimal renderer for the policy drafts (headings, quote, lists, **bold**). No HTML is injected. */
export function Markdown({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let list: { ordered: boolean; items: ReactNode[] } | null = null;
  const flush = () => {
    if (list) out.push(list.ordered ? <ol key={out.length}>{list.items}</ol> : <ul key={out.length}>{list.items}</ul>);
    list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const ol = /^\d+\.\s+(.*)$/.exec(line);
    const ul = /^-\s+(.*)$/.exec(line);
    if (ol || ul) {
      const ordered = !!ol;
      if (!list || list.ordered !== ordered) { flush(); list = { ordered, items: [] }; }
      list.items.push(<li key={list.items.length}>{inline((ol ?? ul)![1])}</li>);
      continue;
    }
    flush();
    if (!line) continue;
    if (line.startsWith("## ")) out.push(<h3 key={out.length}>{inline(line.slice(3))}</h3>);
    else if (line.startsWith("# ")) out.push(<h2 key={out.length}>{inline(line.slice(2))}</h2>);
    else if (line.startsWith("> ")) out.push(<div key={out.length} className="note warn">{inline(line.slice(2))}</div>);
    else out.push(<p key={out.length}>{inline(line)}</p>);
  }
  flush();
  return <div className="markdown">{out}</div>;
}

function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong> : part);
}
