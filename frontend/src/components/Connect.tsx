"use client";
// How to connect your own Claude Code: the steps, and the window that shows them after signing in until an app is connected.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { getJson } from "@/lib/api";
import { Icon } from "./Icon";
import { useNotify } from "./notify";
import { useSession } from "./session";

export interface Connection { id: string; app: string; created: string; last_used: string }

export function ConnectSteps() {
  const { notify } = useNotify();
  const steps: [string, string, string?][] = [
    ["Open a terminal and run this", `claude mcp add --transport http --scope user kraing ${location.origin}/mcp`, "If it says “already exists”, that is fine. Go on with step 2."],
    ["Run this. Your browser opens: click Allow", "claude mcp login kraing"],
    ["That is all. From now on, upload pages in Handwriting or photos in License plates, and click Run Claude", ""],
  ];
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => notify("Copied", "success"), () => notify("Select the text and copy it", "error"));
  return <>
    <p>You need Claude Code on this computer. <a href="https://code.claude.com/docs/en/setup" target="_blank" rel="noopener noreferrer">Install it</a> first if you do not have it.</p>
    <ol className="connect-steps">
      {steps.map(([text, code, more]) => <li key={text}>{text}
        {code && <div className="connect-copy"><code>{code}</code>
          <button type="button" className="sec" onClick={() => copy(code)} aria-label={`Copy: ${code}`}><Icon name="copy" /> Copy</button></div>}
        {more && <small className="muted">{more}</small>}</li>)}
    </ol>
  </>;
}

/** Shown once after each sign-in while no app is connected, unless the person chose not to see it again. */
export const LATER = "kraing-connect-later";
export function ConnectWelcome() {
  const { me } = useSession();
  const never = `kraing-connect-never-${me.home}`, ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false), [app, setApp] = useState("");
  const look = useCallback(() => getJson<{ connections: Connection[] }>("/api/connect").then(j => j.connections[0]?.app ?? ""), []);
  useEffect(() => {
    if (location.pathname.startsWith("/connect") || sessionStorage.getItem(LATER) || localStorage.getItem(never)) return;
    look().then(a => setOpen(!a), () => {});
  }, [look, never]);
  useEffect(() => { if (open) ref.current?.showModal(); }, [open]);
  useEffect(() => {                                            // says so by itself when the sign-in in the terminal is done
    if (!open || app) return;
    const t = setInterval(() => look().then(setApp, () => {}), 4000);
    return () => clearInterval(t);
  }, [open, app, look]);
  if (!open) return null;
  const close = () => ref.current?.close();
  return <dialog className="confirm connect connect-welcome" ref={ref} aria-labelledby="welcomeTitle" onClose={() => { sessionStorage.setItem(LATER, "1"); setOpen(false); }}>
    <h3 id="welcomeTitle">Connect your Claude Code</h3>
    <ConnectSteps />
    <p role="status">{app ? <b>{app} is connected. You can start.</b> : "Not connected yet."}</p>
    <div className="confirm-actions">
      {app ? <><button type="button" className="sec" onClick={close}>Close</button><button type="button" onClick={() => { location.href = "/handwriting"; }}>Open Handwriting</button></>
        : <><button type="button" className="link" onClick={() => { localStorage.setItem(never, "1"); close(); }}>Do not show again</button>
          <button type="button" onClick={close}>Later</button></>}
    </div>
  </dialog>;
}

/** In the top bar of every page: is the person's Claude Code connected? */
export function ConnectChip() {
  const [on, setOn] = useState<boolean | null>(null), path = usePathname();
  useEffect(() => {
    const look = () => getJson<{ connections: Connection[] }>("/api/connect").then(j => setOn(j.connections.length > 0), () => {});
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [path]);
  if (on === null) return null;
  return <Link className={`connect-chip${on ? " on" : ""}`} href="/connect" title={on ? "Your Claude Code is connected to Kraing" : "Your Claude Code is not connected yet"}>
    <Icon name={on ? "check-circle" : "recognize"} /> <span>{on ? "Claude connected" : "Connect Claude"}</span></Link>;
}
