"use client";
// Connect your own Claude Code to Kraing, and the list of what is connected. ChatGPT and Codex can connect too: docs/connect.md.
import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { When } from "@/components/When";
import { useNotify } from "@/components/notify";
import { useCrumbs } from "@/components/session";
import { del, getJson } from "@/lib/api";

interface Connection { id: string; app: string; created: string; last_used: string }

export default function ConnectPage() {
  useCrumbs([["All tools", "/tools"], ["Connect Claude Code"]]);
  const { notify } = useNotify();
  const [home, setHome] = useState("");
  const [list, setList] = useState<Connection[] | null>(null);
  const load = () => getJson<{ connections: Connection[] }>("/api/connect").then(j => setList(j.connections), e => notify(e.message, "error"));
  useEffect(() => { setHome(location.origin); load(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!home) return null;

  const steps: [string, string][] = [
    ["Run this in a terminal", `claude mcp add --transport http --scope user kraing ${home}/mcp`],
    ["Run this, sign in to Kraing in the browser, and click Allow", "claude mcp login kraing"],
    ["Keep Kraing open in this browser, open Claude Code and ask", "Draft the next 5 pages in Kraing"],
  ];
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => notify("Copied", "success"), () => notify("Select the text and copy it", "error"));
  const remove = async (c: Connection) => {
    try { await del(`/api/connect/${c.id}`); notify(`${c.app} is disconnected`, "success"); } catch (e: any) { notify(e.message, "error"); }
    load();
  };

  return (
    <section className="tools connect">
      <h1>Connect Claude Code</h1>
      <p>Claude drafts pages with your own plan. It sees the pages it opens, straight from this browser. People review every draft.</p>
      <ol className="connect-steps">
        {steps.map(([text, code]) => <li key={text}>{text}
          <div className="connect-copy"><code>{code}</code>
            <button type="button" className="sec" onClick={() => copy(code)} aria-label={`Copy: ${code}`}><Icon name="copy" /> Copy</button></div></li>)}
      </ol>
      {!!list?.length && <>
        <h2>Connected</h2>
        <ul className="connect-list">
          {list.map(c => <li key={c.id}><span><b>{c.app}</b><small>Last used <When at={c.last_used} /></small></span>
            <button type="button" className="sec" onClick={() => remove(c)}>Disconnect</button></li>)}
        </ul>
      </>}
    </section>
  );
}
