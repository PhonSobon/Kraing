"use client";
// The windows Run Claude, Export and Push to Hugging Face of License plates.
import { useEffect, useRef, useState } from "react";
import { getJson } from "@/lib/api";
import { count } from "@/lib/format";
import { saveFile } from "../../../local/db.js";
import * as plates from "../../../local/plates.js";
import { onRelay } from "../../../local/relay.js";
import { HubPush, Window } from "./SpeechOut";

/** `todo`: photos that are not started; it goes down while Claude works. */
export function RunClaude({ todo, onClose, onReview }: { todo: number; onClose: () => void; onReview: () => void }) {
  const [connected, setConnected] = useState<boolean | null>(null), [here, setHere] = useState(false), [many, setMany] = useState(String(Math.min(todo, 20)));
  const [run, setRun] = useState<{ from: number; all: number } | null>(null), [copied, setCopied] = useState(false), review = useRef(false);
  useEffect(() => {
    const look = () => { getJson<{ connections: unknown[] }>("/api/connect").then(j => setConnected(j.connections.length > 0), () => {}); };
    look(); window.addEventListener("focus", look);
    const off = onRelay(setHere) as () => void;
    return () => { window.removeEventListener("focus", look); off(); };
  }, []);
  const n = Math.max(1, Math.min(todo, Math.round(+many) || 1)), all = run?.all ?? n, done = run ? Math.min(run.all, Math.max(0, run.from - todo)) : 0, over = !!run && done >= run.all;
  const words = all === 1 ? "Read the next license plate photo in Kraing" : `Read the next ${all} license plate photos in Kraing, one group after another, without asking me in between`;
  const start = () => setRun(r => r ?? { from: todo, all: n });
  return <Window title="Run Claude" onClose={() => (review.current ? onReview() : onClose())}>
    <p role="status">{connected === null ? "Checking the connection…" : !connected ? "Your Claude Code is not connected yet." : over ? `Done: ${count(all, "photo")} read. Now review them.`
      : run ? `${done} of ${count(all, "photo")} read.` : !todo ? "Claude has read every photo already." : !here ? "This page is connecting…" : "✓ Your Claude Code is connected."}</p>
    {connected && !over && (run || !!todo) && <>
      {!run && <label className="fld"><span>Photos to read, of {count(todo, "new photo")}</span><input type="number" min={1} max={todo} value={many} onChange={e => setMany(e.target.value)} onBlur={() => setMany(String(n))} /></label>}
      <p className="muted">Claude Code opens in a new window. Press <b>Enter</b> there to start, and keep this page open.</p>
      <details><summary>Nothing opened?</summary><p className="muted">Start Claude Code yourself and paste this:</p>
        <div className="connect-copy"><code>{words}</code><button type="button" className="sec" onClick={() => navigator.clipboard.writeText(words).then(() => { start(); setCopied(true); }, () => {})}>{copied ? "Copied" : "Copy"}</button></div></details></>}
    <form method="dialog" className="confirm-actions"><button className="sec">Close</button>
      {connected === false && <a className="btn" href="/connect">Connect Claude Code</a>}
      {connected && !over && (run || !!todo) && <a className="btn" id="plateRun" href={"claude-cli://open?q=" + encodeURIComponent(words)} onClick={start}>{run ? "Open Claude again" : "Run"}</a>}
      {over && <button onClick={() => { review.current = true; }}>Review the drafts</button>}</form>
  </Window>;
}

export function PlateExport({ ready, onClose }: { ready: number; onClose: () => void }) {
  const [step, setStep] = useState(""), [err, setErr] = useState("");
  const go = async () => {
    setErr(""); setStep("Working…");
    try { const r = await plates.exportZip(setStep); saveFile(r.blob, r.name); onClose(); } catch (x: any) { setErr(x.message); setStep(""); }
  };
  return <Window title="Export" onClose={onClose}>
    <p>{ready ? `${count(ready, "reviewed plate")} in one ZIP file: the photos, an image of each plate, and metadata.jsonl with the text and the boxes.` : "Nothing to export yet: review at least one photo first."}</p>
    <div className="errmsg" role="alert">{err}</div>
    <div className="confirm-actions"><span className="muted" role="status">{step}</span><button type="button" className="sec" onClick={onClose}>Cancel</button><button type="button" disabled={!!step || !ready} onClick={go}>Export</button></div>
  </Window>;
}

export const PlatePush = ({ ready, onClose }: { ready: number; onClose: () => void }) => <HubPush onClose={onClose} unit="plate" ready={ready} saved="hub-plates" push={plates.push}
  state={ready ? `Ready to push: ${count(ready, "reviewed plate")}.` : "Nothing to push yet: review at least one photo first."}
  right="I have the right to publish these photos. A plate number can lead to a person. Other people may keep copies even if I delete it later."
  remove="After the push, remove pushed photos from Kraing to free the space" note="Only the images of the plates and their text are pushed, not the whole photos. New plates are added to the last Parquet file of the dataset. At 250 MB the next file begins." />;
