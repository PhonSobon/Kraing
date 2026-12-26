"use client";
// Connect your own Claude Code to Kraing, and the list of what is connected. ChatGPT and Codex can connect too: docs/connect.md.
import { useEffect, useState } from "react";
import { ConnectSteps, type Connection } from "@/components/Connect";
import { When } from "@/components/When";
import { useNotify } from "@/components/notify";
import { useCrumbs } from "@/components/session";
import { del, getJson } from "@/lib/api";

export default function ConnectPage() {
  useCrumbs([["All tools", "/tools"], ["Connect Claude Code"]]);
  const { notify } = useNotify();
  const [list, setList] = useState<Connection[] | null>(null);
  const load = () => getJson<{ connections: Connection[] }>("/api/connect").then(j => setList(j.connections), e => notify(e.message, "error"));
  useEffect(() => { load(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const remove = async (c: Connection) => {
    try { await del(`/api/connect/${c.id}`); notify(`${c.app} is disconnected`, "success"); } catch (e: any) { notify(e.message, "error"); }
    load();
  };

  return (
    <section className="tools connect">
      <h1>Connect Claude Code</h1>
      <p>Claude drafts pages with your own plan. It sees the pages it opens, straight from this browser. People review every draft.</p>
      <ConnectSteps />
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
