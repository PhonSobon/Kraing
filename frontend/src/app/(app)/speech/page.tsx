"use client";
// Speech: recordings are added, cut into clips in their pauses, and people listen and write the text. Everything stays in
// this browser (local/speech.js). There is no speech model; a person's own Claude Code can correct typing mistakes.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { CutEditorPanel } from "@/components/CutEditorPanel";
import { Icon } from "@/components/Icon";
import { MoreMenu } from "@/components/MoreMenu";
import { useNotify } from "@/components/notify";
import { useCrumbs, useSession } from "@/components/session";
import { SpeechExport, SpeechPush } from "@/components/SpeechOut";
import type { CutEditor, EditorHooks } from "@/lib/cut-editor";
import { count, fmtDur } from "@/lib/format";
import type { Seg } from "@/lib/types";
import { onChange, report } from "../../../../../local/db.js";
import { soon } from "../../../../../local/packages.js";
import * as speech from "../../../../../local/speech.js";
import { openSpeech, workOf } from "../../../../../local/work.js";
import { readZip } from "../../../../../local/zip.js";

interface Row { id: string; name: string; duration: number; clips: number; written: number }

export default function SpeechPage() {
  const [open, setOpen] = useState("");
  const [asked, setAsked] = useState("");
  const router = useRouter();
  const read = useCallback(() => { const q = new URLSearchParams(location.search); setOpen(q.get("id") || ""); setAsked(q.get("open") || ""); }, []);
  useEffect(() => { read(); window.addEventListener("popstate", read); return () => window.removeEventListener("popstate", read); }, [read]);
  const go = (id: string) => { window.history.pushState(null, "", id ? `/speech?id=${id}` : "/speech"); read(); window.scrollTo(0, 0); };
  const [again, setAgain] = useState(0);
  return open ? <Recording key={open + again} id={open} onBack={() => go("")} onNewer={() => setAgain(n => n + 1)} />
              : <Recordings onOpen={go} asked={asked} onAnswered={() => { setAsked(""); router.replace("/speech"); }} />;
}

// ---------- the list ----------
function Recordings({ onOpen, asked, onAnswered }: { onOpen: (id: string) => void; asked: string; onAnswered: () => void }) {
  useCrumbs([["Speech", "/tools/speech"], ["Recordings"]]);
  const { notify, askConfirm } = useNotify();
  const router = useRouter();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState("");
  const [over, setOver] = useState(false);
  const [out, setOut] = useState<"" | "export" | "push">("");
  const pick = useRef<HTMLInputElement>(null);
  const load = useCallback(() => speech.list().then(setRows, (e: Error) => notify(e.message, "error")), [notify]);
  useEffect(() => { load(); return onChange((what: string) => { if (what === "speech") load(); }) as () => void; }, [load]);
  useEffect(() => { if (asked === "export" || asked === "push") setOut(asked); }, [asked]);

  const add = async (files: File[]) => {
    if (busy || !files.length) return;
    let added = 0, updated = 0, same = 0;
    const problems: string[] = [];
    for (const [k, f] of files.entries()) {
      setBusy(`Adding ${k + 1} of ${files.length}: ${f.name}`);
      try {
        if (/\.zip$/i.test(f.name)) {
          const entries = await readZip(f), work = await workOf(entries);
          if (work?.kind !== "speech") throw new Error(work ? "this is a work file of Handwriting. Open it there" : "only a work file of Speech can be opened as ZIP");
          const r = await openSpeech(work, entries);
          added += r.added.length; updated += r.updated; same += r.same; problems.push(...r.problems);
        } else if (!speech.TYPES.test(f.name)) throw new Error("only sound files (WAV, MP3, M4A, FLAC, OGG) and work files can be added");
        else if (await speech.add(f.name, f)) { added++; report("speech.upload"); } else same++;
      } catch (e: any) { problems.push(`${f.name}: ${e.message}`); }
    }
    setBusy(""); load();
    if (added || updated || same) notify([added && `${count(added, "recording")} added`, updated && `${updated} brought up to date`, same && `${same} already there`].filter(Boolean).join(", "), "success");
    problems.forEach(p => notify(p, "error"));
  };
  const remove = async (r: Row) => {
    if (!await askConfirm(`Remove ${r.name} and its ${count(r.clips, "clip")} from your account? This cannot be undone.`, { title: "Remove recording", ok: "Remove", danger: true })) return;
    await speech.remove(r.id).catch((e: Error) => notify(e.message, "error"));
    load();
  };
  if (!rows) return null;
  const written = rows.reduce((n, r) => n + r.written, 0);

  return (
    <section className="tools speech">
      <div className="speech-head"><h1>Recordings</h1>
        {!!rows.length && <><button type="button" className="sec" onClick={() => router.push("/packages?tool=speech")}><Icon name="users" /> Packages</button>
          <button type="button" className="sec" onClick={() => setOut("export")}><Icon name="download" /> Export</button>
          <button type="button" className="sec" disabled={!written} onClick={() => setOut("push")}><Icon name="database" /> Push to Hugging Face</button></>}</div>
      <button type="button" className={`speech-drop${over ? " over" : ""}`} disabled={!!busy} onClick={() => pick.current?.click()}
              onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
              onDrop={e => { e.preventDefault(); setOver(false); add([...e.dataTransfer.files]); }}>
        <Icon name={busy ? "loader" : "upload"} className={busy ? "spin" : ""} />
        <b>{busy || "Drop recordings here, or click to choose"}</b>
        <small>WAV, MP3, M4A, FLAC, OGG or a work file. Only you see them, unless you send them in a package.</small>
      </button>
      <input ref={pick} id="speechFiles" type="file" multiple hidden accept="audio/*,.wav,.mp3,.m4a,.aac,.flac,.ogg,.opus,.webm,.zip"
             onChange={e => { add([...(e.target.files || [])]); e.target.value = ""; }} />
      {!!rows.length && <ul className="features speech-list">
        {rows.map(r => <li key={r.id}>
          <a href={`/speech?id=${r.id}`} onClick={e => { e.preventDefault(); onOpen(r.id); }}><Icon name="mic" />
            <span className="feature-text"><b>{r.name}</b><small>{fmtDur(r.duration)}, {r.written} of {count(r.clips, "clip")} with text</small></span><Icon name="chevron-right" /></a>
          <button type="button" className="icon" aria-label={`Remove ${r.name}`} title="Remove" onClick={() => remove(r)}><Icon name="trash" /></button></li>)}
      </ul>}
      {out === "export" && <SpeechExport rows={rows} onClose={() => { setOut(""); if (asked) onAnswered(); }} />}
      {out === "push" && <SpeechPush rows={rows} onClose={() => { setOut(""); if (asked) onAnswered(); }} />}
    </section>
  );
}

// ---------- one recording ----------
function Recording({ id, onBack, onNewer }: { id: string; onBack: () => void; onNewer: () => void }) {
  const { notify, askConfirm } = useNotify();
  const [rec, setRec] = useState<{ name: string; duration: number } | null>(null);
  useCrumbs([["Speech", "/tools/speech"], ["Recordings", "/speech"], [rec?.name || ""]]);
  const { setSave } = useSession();
  const [ed, setEd] = useState<CutEditor | null>(null);
  const [segs, setSegs] = useState<Seg[]>([]);
  const [sel, setSel] = useState<number | null>(null);
  const [status, setStatus] = useState("");
  const typed = useRef(new Set<number>());
  const show = useCallback(() => { if (ed) setSegs(ed.segs.map(s => ({ ...s }))); }, [ed]);

  const hooks = useRef<Partial<EditorHooks>>({});
  hooks.current = {
    save: async list => {
      const kept: Seg[] = await speech.save(id, list), many = typed.current.size;
      typed.current.clear(); soon();
      if (many) report("speech.text", many);
      take(kept);
    },
    structure: show, select: s => setSel(s?.id ?? null),
  };
  /** Texts Claude corrected meanwhile, for clips the person did not touch. */
  const take = (list: Seg[]) => {
    if (!ed) return;
    let any = false;
    for (const s of ed.segs) {
      const k = list.find(x => x.id === s.id);
      if (k && typeof k.before === "string" && s.before === undefined && s.text === k.before) { s.text = k.text; s.before = k.before; any = true; }
    }
    if (any) show();
  };

  useEffect(() => {
    if (!ed) return;
    let url = "", on = true;
    (async () => {
      try {
        const r = await speech.loadWave(id);
        url = URL.createObjectURL(await speech.sound(id));
        if (!on) return;
        setRec({ name: r.name, duration: r.duration });
        ed.load({ src: url, name: r.name, duration: r.duration, offset: 0 }, r.segments, r.peaks, speech.PEAKS);
      } catch (e: any) { notify(e.message, "error"); onBack(); }
    })();
    const off = onChange((what: string) => { if (what === `rec:${id}`) { if (!ed.savePending) speech.load(id).then(onNewer, onBack); } else if (what === "speech") speech.load(id).then((r: any) => take(r.segments), () => {}); });
    const flush = () => { ed.saveNow().catch(() => {}); };
    const leave = (e: BeforeUnloadEvent) => { if (ed.savePending) { flush(); e.preventDefault(); } };
    window.addEventListener("app:flush", flush); window.addEventListener("beforeunload", leave);
    return () => { on = false; flush(); off(); setSave(""); window.removeEventListener("app:flush", flush); window.removeEventListener("beforeunload", leave); if (url) URL.revokeObjectURL(url); };
  }, [ed, id]);   // eslint-disable-line react-hooks/exhaustive-deps

  const change = (s: Seg, what: Partial<Seg>, isText = true) => {
    const mine = ed?.segs.find(x => x.id === s.id);
    if (!ed || !mine) return;
    Object.assign(mine, what);
    if (isText) typed.current.add(s.id);
    ed.dirty(); show();
  };
  const again = async (seconds: number) => {
    if (!ed) return;
    if (ed.segs.some(s => s.text) && !await askConfirm("Cut this recording again? The text you wrote is removed. You can undo this.", { title: "Cut again", ok: "Cut again", danger: true })) return;
    const r = await speech.loadWave(id);
    ed.pushUndo();
    ed.setSegments(speech.cutAtPauses(r.peaks, r.duration, seconds));
    ed.dirty();
  };
  const shown = segs.filter(s => !s.deleted), written = shown.filter(s => s.text.trim()).length;
  const move = (k: number, d: number) => { const next = segs[k + d]; if (!next) return; document.getElementById(`clip-${next.id}`)?.focus(); };

  return (
    <section className="speech">
      <CutEditorPanel title={rec?.name || " "} duration={rec?.duration || 0} info={`${written} of ${count(shown.length, "clip")} with text`} hooks={hooks} onReady={setEd} status={status} setStatus={setStatus} />
      <div className="panel">
        <div className="speech-head"><b className="sec-title">Clips</b><span className="muted">Enter goes to the next clip and plays it. Ctrl+Enter plays or pauses.</span>
          <MoreMenu label="Cut again">
            <button onClick={() => again(6)}>Short clips, up to 6 seconds</button>
            <button onClick={() => again(12)}>Up to 12 seconds</button>
            <button onClick={() => again(25)}>Long clips, up to 25 seconds</button>
          </MoreMenu></div>
        <ol className="clips">
          {segs.map((s, k) => <li key={s.id} className={`${sel === s.id ? "on" : ""}${s.deleted ? " out" : ""}`}>
            <button type="button" className="icon" aria-label={`Play clip ${k + 1}`} title="Play" onClick={() => { const c = ed?.segs[k]; if (c) { ed!.select(c); ed!.playFrom(c.start, c.end); } }}><Icon name="play" /></button>
            <span className="clip-no">{k + 1}<small>{(s.end - s.start).toFixed(1)} s</small></span>
            <div className="clip-text">
              <textarea id={`clip-${s.id}`} lang="km" rows={1} spellCheck={false} disabled={s.deleted} aria-label={`Text of clip ${k + 1}`} value={s.text}
                        onFocus={() => { const c = ed?.segs[k]; if (c && sel !== c.id) { ed!.select(c, { seek: true }); ed!.playFrom(c.start, c.end); } }}
                        onChange={e => change(s, { text: e.target.value.replace(/\n/g, " "), ...(s.before !== undefined && { before: null }) })}
                        onKeyDown={e => { if (e.key === "Enter" && !e.ctrlKey && !e.nativeEvent.isComposing) { e.preventDefault(); move(k, e.shiftKey ? -1 : 1); } }} />
              {typeof s.before === "string" && <div className="clip-ai"><span>Corrected by Claude. Before: <span lang="km">{s.before}</span></span>
                <button type="button" className="link" onClick={() => change(s, { before: null }, false)}>Keep</button>
                <button type="button" className="link" onClick={() => change(s, { text: s.before as string, before: null }, false)}>Take back</button></div>}
            </div>
            <button type="button" className="icon" aria-label={s.deleted ? `Bring back clip ${k + 1}` : `Leave out clip ${k + 1}`} title={s.deleted ? "Bring back" : "Leave out"}
                    onClick={() => { const c = ed?.segs[k]; if (c) ed!.toggleDelete(c); }}><Icon name={s.deleted ? "restore" : "trash"} /></button></li>)}
        </ol>
      </div>
    </section>
  );
}
