"use client";
// The first page after signing in: choose a tool.
import { useEffect, useState } from "react";
import { Book } from "@/components/Book";
import { useCrumbs, useSession } from "@/components/session";
import { TOOLS } from "@/lib/tools";

export default function ToolsPage() {
  const { can } = useSession();
  const [state, setState] = useState<Record<string, { text: string; bad?: boolean }>>({});
  useCrumbs([["All tools"]]);
  const tools = TOOLS.filter(t => !t.perm || can(t.perm));
  const ids = tools.map(t => t.id).join();

  useEffect(() => {
    let on = true;
    for (const t of TOOLS.filter(x => ids.split(",").includes(x.id))) {
      t.state().then(text => text || "", () => null).then(text => {
        if (on) setState(s => ({ ...s, [t.id]: text === null ? { text: "This tool is not running. Start Kraing again with start.bat.", bad: true } : { text } }));
      });
    }
    return () => { on = false; };
  }, [ids]);

  return (
    <div className="tools">
      <h1>Choose a tool</h1>
      <Book tools={tools} state={state} />
    </div>
  );
}
