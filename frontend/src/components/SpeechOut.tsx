"use client";
// The windows Export and Push to Hugging Face of Speech. The files are made in this browser.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { count } from "@/lib/format";
import { info, report, saveFile, today } from "../../../local/db.js";
import * as speech from "../../../local/speech.js";
import { saveSpeech, workName } from "../../../local/work.js";
import { ZipWriter } from "../../../local/zip.js";

interface Row { id: string; name: string; clips: number; written: number }

export function Window({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog className="confirm" ref={ref} onClose={onClose}><h3>{title}</h3>{children}</dialog>;
}

export function SpeechExport({ rows, onClose }: { rows: Row[]; onClose: () => void }) {
  const [what, setWhat] = useState("clips"), [step, setStep] = useState(""), [err, setErr] = useState("");
  const written = rows.reduce((n, r) => n + r.written, 0);
  const go = async (e: FormEvent) => {
    e.preventDefault(); setErr(""); setStep("Working…");
    try {
      if (what === "work") saveFile(await saveSpeech((n: number, all: number) => setStep(`Recording ${n} of ${all}`)), workName("speech"));
      else {
        const zip = new ZipWriter(), items: Record<string, object[]> = {};
        let many = 0;
        await speech.eachClip(rows.map(r => r.id), async ({ segment: s, folder, name, bytes }: any) => {
          await zip.add(`${folder}/wavs/${name}`, bytes);
          (items[folder] ??= []).push({ id: name.replace(/\.wav$/, ""), file: `wavs/${name}`, start: s.start, end: s.end, duration: Math.round((s.end - s.start) * 1000) / 1000, text: s.text.trim() });
          many++;
        }, (n: number, all: number) => setStep(`Recording ${n} of ${all}`));
        for (const [folder, list] of Object.entries(items)) await zip.add(`${folder}/metadata.json`, JSON.stringify(list, null, 2));
        saveFile(zip.finish(), `khmer-speech-${today()}.zip`);
        report("speech.export", many);
      }
      onClose();
    } catch (x: any) { setErr(x.message); setStep(""); }
  };
  return <Window title="Export" onClose={onClose}><form onSubmit={go}>
    <label className="pick"><input type="radio" name="what" checked={what === "clips"} onChange={() => setWhat("clips")} disabled={!written} /> {count(written, "clip")} with text: WAV files and metadata.json</label>
    <label className="pick"><input type="radio" name="what" checked={what === "work"} onChange={() => setWhat("work")} /> A work file: all recordings with your work, for another person to open here, or to keep as a copy</label>
    <div className="errmsg" role="alert">{err}</div>
    <div className="confirm-actions"><span className="muted" role="status">{step}</span><button type="button" className="sec" onClick={onClose}>Cancel</button>
      <button type="submit" disabled={!!step || (what === "clips" && !written)}>Export</button></div>
  </form></Window>;
}

export function SpeechPush({ rows, onClose }: { rows: Row[]; onClose: () => void }) {
  const written = rows.reduce((n, r) => n + r.written, 0);
  return <HubPush onClose={onClose} unit="clip" ready={written} saved="hub-speech" state={written ? `Ready to push: ${count(written, "clip")} with text.` : "Nothing to push yet: write the text of at least one clip first."}
    push={async (repo, how, step) => { const r = await speech.push(repo, how, step); if (r.lines) report("speech.push", r.lines); return r; }}
    right="The speakers agreed, or I have the right, to publish these recordings. Other people may keep copies even if I delete it later."
    remove="After the push, remove finished recordings from Kraing to free the space"
    note="New clips are added to the last Parquet file of the dataset. At 250 MB the next file begins. In a recording that is not finished, the pushed clips are left out." />;
}

interface Pushed { url: string; lines: number; all: number; files: number; changed: number }
/** The window for a push, the same for every tool. `saved`: where the browser keeps the name of the last dataset. */
export function HubPush({ unit, ready, saved, state, right, remove: removeText, note, push: send, onClose }: {
  unit: string; ready: number; saved: string; state: string; right: string; remove: string; note: string; onClose: () => void;
  push: (repo: string, how: { isPrivate: boolean; confirmed: boolean; keep: boolean }, step: (text: string) => void) => Promise<Pushed>;
}) {
  const [who, setWho] = useState<{ signed_in: boolean; name?: string; reason?: string } | null>(null);
  const [token, setToken] = useState(""), [repo, setRepo] = useState(""), [open, setOpen] = useState(false), [sure, setSure] = useState(false);
  const [step, setStep] = useState(""), [err, setErr] = useState(""), [done, setDone] = useState<Pushed | null>(null);
  const [remove, setRemove] = useState(true);
  const hub = () => import("../../../local/hub.js") as Promise<any>;
  const check = async () => { const s = await (await hub()).status(); setWho(s); if (s.signed_in) { const before = await info.get(saved); setRepo(r => r || before || `${s.name}/`); } };
  useEffect(() => { check().catch(e => setErr(e.message)); }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const push = async (e: FormEvent) => {
    e.preventDefault(); setErr(""); setStep("Working…");
    try {
      if (token.trim()) { await (await hub()).saveToken(token); setToken(""); await check(); }
      const r = await send(repo, { isPrivate: !open, confirmed: sure, keep: !remove }, setStep);
      setDone(r);
    } catch (x: any) { setErr(x.message); }
    setStep("");
  };

  return <Window title="Push to Hugging Face" onClose={onClose}>
    {done ? <><p>{!done.lines ? "Nothing new to add" : open ? "Published" : "Pushed privately"}: {count(done.lines, unit)}. The dataset has {count(done.all, unit)} in {count(done.files, "Parquet file")} now. <a href={done.url} target="_blank" rel="noopener noreferrer">Open the dataset</a></p>
      {!!done.changed && <p>{count(done.changed, unit)} with another text than before stayed here: the dataset keeps the first version.</p>}
      <div className="confirm-actions"><button type="button" onClick={onClose}>Close</button></div></>
    : <form onSubmit={push}>
      <p>{state}</p>
      <label className="fld"><span>Repo name</span><input required maxLength={193} spellCheck={false} placeholder="account/dataset" value={repo} onChange={e => setRepo(e.target.value)} /></label>
      <label className="fld"><span>HF_TOKEN</span><input type="password" autoComplete="new-password" required={!who?.signed_in} spellCheck={false} placeholder={who?.signed_in ? "Saved. Paste another one to change it" : "hf_…"} value={token} onChange={e => setToken(e.target.value)} /></label>
      <p className="muted">{who && (who.signed_in ? `Signed in as ${who.name}. ` : `${who.reason} `)}Make a token of the type Write at <a href="https://huggingface.co/settings/tokens" target="_blank" rel="noopener noreferrer">huggingface.co/settings/tokens</a>. It is saved only in this browser and is sent to Hugging Face only.</p>
      <label className="pick"><input type="radio" name="vis" checked={!open} onChange={() => setOpen(false)} /> Private: only you and people you add</label>
      <label className="pick"><input type="radio" name="vis" checked={open} onChange={() => setOpen(true)} /> Public: anyone can see and download it</label>
      {open && <label className="pick"><input type="checkbox" checked={sure} onChange={e => setSure(e.target.checked)} /> {right}</label>}
      <label className="pick"><input type="checkbox" checked={remove} onChange={e => setRemove(e.target.checked)} /> {removeText}</label>
      <p className="muted">{note}</p>
      <div className="errmsg" role="alert">{err}</div>
      <div className="confirm-actions"><span className="muted" role="status">{step}</span><button type="button" className="sec" onClick={onClose}>Cancel</button>
        <button type="submit" disabled={!!step || !who || !ready || (open && !sure)}>{open ? "Publish to everyone" : "Push privately"}</button></div>
    </form>}
  </Window>;
}
