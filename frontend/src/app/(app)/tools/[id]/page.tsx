"use client";
// The page of one tool: the list of its features.
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { useCrumbs, useSession } from "@/components/session";
import { NOT_RUNNING, toolsFor } from "@/lib/tools";

export default function ToolPage() {
  const { id } = useParams<{ id: string }>();
  const { can, me } = useSession();
  const router = useRouter();
  const tool = toolsFor(can).find(t => t.id === id);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [problem, setProblem] = useState("");
  useCrumbs([["All tools", "/tools"], [tool?.name || ""]]);

  useEffect(() => {
    let on = true;
    const t = toolsFor(can).find(x => x.id === id);
    if (!t) { router.replace("/tools"); return; }
    setCounts({}); setProblem("");
    t.state?.(me.role).then(s => { if (on) setCounts(s.counts || {}); }, () => { if (on) setProblem(NOT_RUNNING); });
    return () => { on = false; };
  }, [id, can, me.role, router]);
  if (!tool) return null;

  return (
    <section className="tools">
      <h1>{tool.name} {tool.km && <span lang="km">{tool.km}</span>}</h1>
      {problem && <p className="errmsg" role="alert">{problem}</p>}
      <ul className="features">
        {tool.features.map(f => {
          const inside = <>
            <Icon name={f.icon} />
            <span className="feature-text"><b>{f.label}</b><small>{f.text}</small></span>
            {counts[f.href] > 0 && <span className="feature-count">{counts[f.href].toLocaleString("en-US")}</span>}
            <Icon name="chevron-right" />
          </>;
          return <li key={f.href}>{f.external ? <a href={f.href}>{inside}</a> : <Link href={f.href}>{inside}</Link>}</li>;
        })}
      </ul>
    </section>
  );
}
