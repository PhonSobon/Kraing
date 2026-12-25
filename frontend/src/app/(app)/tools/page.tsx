"use client";
// The first page after signing in: choose a tool. Its features are on the next page.
import Link from "next/link";
import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { useCrumbs, useSession } from "@/components/session";
import { NOT_RUNNING, toolsFor, type Next } from "@/lib/tools";

export default function ToolsPage() {
  const { can, me } = useSession();
  const [state, setState] = useState<Record<string, string>>({});
  const [next, setNext] = useState<Next[]>([]);
  useCrumbs([["All tools"]]);
  const tools = toolsFor(can).filter(t => t.id !== "admin");

  useEffect(() => {
    let on = true;
    for (const t of toolsFor(can)) t.state?.(me.role).then(s => { if (on && s.next) setNext(s.next); return s.text; }, () => NOT_RUNNING)
      .then(text => { if (on) setState(s => ({ ...s, [t.id]: text })); });
    return () => { on = false; };
  }, [can, me.role]);

  return (
    <section className="tools">
      <h1>Choose a tool</h1>
      <div className="tool-tiles">
        {tools.map(t => (
          <Link key={t.id} className="tool-tile" href={`/tools/${t.id}`} data-tool={t.id}>
            <span className="tool-icon"><Icon name={t.icon} /></span>
            <b>{t.name}</b>
            <span lang="km">{t.km}</span>
            <small role="status">{state[t.id] ?? "\u00a0"}</small>
          </Link>
        ))}
      </div>
      {next.length > 0 && <>
        <h2>Continue your work</h2>
        <ul className="features">
          {next.map(x => <li key={x.href}><Link href={x.href}>
            <span className="feature-text"><b>{x.name}</b><small>{x.text}</small></span><Icon name="chevron-right" /></Link></li>)}
        </ul>
      </>}
    </section>
  );
}
