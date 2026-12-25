"use client";
// The first page after signing in: choose a tool. Its features are on the next page.
import Link from "next/link";
import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { useCrumbs, useSession } from "@/components/session";
import { NOT_RUNNING, toolsFor } from "@/lib/tools";

export default function ToolsPage() {
  const { can } = useSession();
  const [state, setState] = useState<Record<string, string>>({});
  useCrumbs([["All tools"]]);
  const tools = toolsFor(can).filter(t => t.id !== "admin");

  useEffect(() => {
    let on = true;
    for (const t of toolsFor(can)) t.state?.().then(s => s.text, () => NOT_RUNNING).then(text => { if (on) setState(s => ({ ...s, [t.id]: text })); });
    return () => { on = false; };
  }, [can]);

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
    </section>
  );
}
