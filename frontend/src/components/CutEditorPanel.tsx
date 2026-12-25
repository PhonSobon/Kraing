"use client";
// The cut editor's panel: waveform canvas, playback and cut tools. The CutEditor (lib/cut-editor.ts) draws into it;
// the page gets the editor through onReady and passes its hooks in `hooks` (read at call time, so they can change).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CutEditor, type EditorHooks } from "@/lib/cut-editor";
import { fmtDur } from "@/lib/format";
import { Icon } from "./Icon";
import { useSession } from "./session";

const HELP = [
  ["Play or pause", "Space"], ["Cut where you click", "C", "click"], ["Cut at the playhead", "S"], ["Stop cutting", "Esc"],
  ["Make a segment of one part", "Drag"], ["Move a cut", "Drag a dark line"], ["Join two segments", "Double-click a line"],
  ["Leave out or restore a segment", "Del"], ["Move 0.1 s (with Shift 1 s)", "Left", "Right"], ["Other segment", "Up", "Down"],
  ["Zoom", "Ctrl", "wheel"], ["Undo", "Ctrl", "Z"],
];

export function CutEditorPanel({ title, duration, info, hooks, onReady, status, setStatus, hidden }: {
  /** no title = the page already shows it */
  title?: string; duration: number; info?: ReactNode; hidden?: boolean;
  hooks: React.RefObject<Partial<EditorHooks>>;
  onReady: (ed: CutEditor | null) => void;
  status: string; setStatus: (t: string) => void;
}) {
  const { setSave } = useSession();
  const canvas = useRef<HTMLCanvasElement>(null), box = useRef<HTMLDivElement>(null), hbar = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null), clock = useRef<HTMLSpanElement>(null);
  const zoom = useRef<HTMLInputElement>(null), gain = useRef<HTMLInputElement>(null), speed = useRef<HTMLSelectElement>(null);
  const [ed, setEd] = useState<CutEditor | null>(null);
  const [playing, setPlaying] = useState(false);
  const [undo, setUndo] = useState([false, false]);
  const [gainOut, setGainOut] = useState(1);
  const [cutting, setCutting] = useState(false);
  const [help, setHelp] = useState(false);

  useEffect(() => {
    const editor = new CutEditor(
      { canvas: canvas.current!, box: box.current!, hbar: hbar.current!, spacer: spacer.current!, clock: clock.current!,
        zoom: zoom.current!, gain: gain.current!, speed: speed.current! },
      {
        save: segs => hooks.current?.save ? hooks.current.save(segs) : Promise.resolve(),
        structure: () => hooks.current?.structure?.(),
        select: s => hooks.current?.select?.(s),
        status: t => setStatus(t),
        saveState: (t, k) => setSave(t, k || ""),
        playing: p => setPlaying(p),
        undoState: (u, r) => setUndo([u, r]),
        cutMode: on => setCutting(on),
      });
    setEd(editor);
    onReady(editor);
    return () => { editor.destroy(); onReady(null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div hidden={hidden}>
      <div className="panel wavepanel">
        {title && <div className="wave-head">
          <b>{title}</b>
          <span className="pill dur"><Icon name="clock" />{fmtDur(duration)}</span>
          <span className="muted">{info}</span>
        </div>}
        <div className={`wavebox${cutting ? " cutting" : ""}`} ref={box}><canvas ref={canvas} /></div>
        <div className="hbar" ref={hbar}><div ref={spacer} /></div>
        <div className="controls">
          <span className="clock" ref={clock}>00:00.000/00:00.000</span>
          <button className="icon" title="Previous segment (Up arrow)" aria-label="Previous segment" onClick={() => ed?.stepSeg(-1)}><Icon name="skip-back" /></button>
          <button className="icon" title="Play / pause (Space, or Ctrl+Enter while typing)" aria-label="Play / pause" onClick={() => ed?.togglePlay()}>
            <Icon name={playing ? "pause" : "play"} /></button>
          <button className="icon" title="Next segment (Down arrow)" aria-label="Next segment" onClick={() => ed?.stepSeg(1)}><Icon name="skip-forward" /></button>
          <button className="icon" title="Undo cut / merge / move (Ctrl+Z)" aria-label="Undo" disabled={!undo[0]} onClick={() => ed?.undo()}><Icon name="undo" /></button>
          <button className="icon" title="Redo (Ctrl+Y)" aria-label="Redo" disabled={!undo[1]} onClick={() => ed?.redo()}><Icon name="redo" /></button>
          <button className={`small cut-tool${cutting ? " on" : ""}`} aria-pressed={cutting}
                  title={cutting ? "Cut tool is on: click the waveform where to cut (C or Esc to stop)" : "Cut tool: then click the waveform where to cut (C)"}
                  onClick={() => ed?.setCutMode()}><Icon name="scissors" /> {cutting ? "Click where to cut" : "Cut"}</button>
          <span className="sep" />
          <label>Speed
            <select ref={speed} defaultValue="1">
              {["0.5", "0.75", "1", "1.25", "1.5", "2"].map(v => <option key={v} value={v}>{v}x</option>)}
            </select>
          </label>
          <label>Zoom <input type="range" ref={zoom} min="0" max="100" defaultValue="0" /></label>
          <label title={`Height of the waveform: ${gainOut}x`}>Height <input type="range" ref={gain} min="0.5" max="6" step="0.25" defaultValue="1"
                                         onInput={e => setGainOut(+(e.target as HTMLInputElement).value)} /></label>
        </div>
        <div className="wave-foot">
          <div className="status" role="status">{status}</div>
          <button type="button" className="link" aria-expanded={help} onClick={() => setHelp(h => !h)}>{help ? "Hide help" : "How to cut"}</button>
        </div>
        {help && <dl className="keys">
          {HELP.map(([what, ...keys]) => <div key={what}><dt>{keys.map(k => <kbd key={k}>{k}</kbd>)}</dt><dd>{what}</dd></div>)}
        </dl>}
      </div>
    </div>
  );
}
