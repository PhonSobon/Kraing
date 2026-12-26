"use client";
// Connect your own AI: how to add Kraing to Claude Code, Codex or ChatGPT, and the list of what is connected.
import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { useNotify } from "@/components/notify";
import { useCrumbs } from "@/components/session";
import { del, getJson } from "@/lib/api";

interface Connection { id: string; app: string; created: string; last_used: string }
type Kind = "claude" | "chatgpt" | "codex";
const NAMES: [Kind, string][] = [["claude", "Claude Code"], ["chatgpt", "ChatGPT"], ["codex", "Codex"]];

export default function ConnectPage() {
  useCrumbs([["All tools", "/tools"], ["Handwriting", "/tools/handwriting"], ["Connect your AI"]]);
  const { notify } = useNotify();
  const [kind, setKind] = useState<Kind>("claude");
  const [home, setHome] = useState("");
  const [list, setList] = useState<Connection[] | null>(null);
  const load = () => getJson<{ connections: Connection[] }>("/api/connect").then(j => setList(j.connections), e => notify(e.message, "error"));
  useEffect(() => { setHome(location.origin); load(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!home) return null;

  const url = `${home}/mcp`, https = home.startsWith("https://");
  const steps: Record<Kind, [string, string?][]> = {
    claude: [["Run this in a terminal", `claude mcp add --transport http --scope user kraing ${url}`],
             ["Sign in to Kraing in the browser", "claude mcp login kraing"],
             ["Open Claude Code and ask", "Draft the next 5 pages in Kraing"]],
    chatgpt: [["Open chatgpt.com/plugins, click the plus, then Add custom MCP server. Paste this address and choose OAuth", url],
              ["Click Allow when Kraing asks"],
              ["Type @, choose Kraing and ask", "Draft the next 5 pages in Kraing"]],
    codex: [["Run this in a terminal", `codex mcp add kraing --url ${url}`],
            ["Sign in to Kraing in the browser that opens, and click Allow"],
            ["Open Codex and ask", "Draft the next 5 pages in Kraing"]],
  };
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => notify("Copied", "success"), () => notify("Select the text and copy it", "error"));
  const remove = async (c: Connection) => {
    try { await del(`/api/connect/${c.id}`); notify(`${c.app} is disconnected`, "success"); } catch (e: any) { notify(e.message, "error"); }
    load();
  };

  return (
    <section className="tools connect">
      <h1>Connect your AI</h1>
      <p>Your AI drafts pages with your own plan. It sees the photos of the pages it opens. People review every draft.</p>
      <div className="connect-kinds" role="group" aria-label="Your AI">
        {NAMES.map(([k, name]) => <button key={k} type="button" className={k === kind ? "on" : "sec"} aria-pressed={k === kind} onClick={() => setKind(k)}>{name}</button>)}
      </div>
      {kind === "chatgpt" && !https
        ? <p role="status">ChatGPT needs the internet address of Kraing. Open Kraing at that address, then come back to this page.</p>
        : <ol className="connect-steps">
            {steps[kind].map(([text, code]) => <li key={text}>{text}
              {code && <div className="connect-copy"><code>{code}</code>
                <button type="button" className="sec" onClick={() => copy(code)} aria-label={`Copy: ${code}`}><Icon name="copy" /> Copy</button></div>}</li>)}
          </ol>}
      {!!list?.length && <>
        <h2>Connected</h2>
        <ul className="connect-list">
          {list.map(c => <li key={c.id}><span><b>{c.app}</b><small>Last used {c.last_used.slice(0, 16)}</small></span>
            <button type="button" className="sec" onClick={() => remove(c)}>Disconnect</button></li>)}
        </ul>
      </>}
    </section>
  );
}
