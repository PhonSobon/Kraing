"use client";
// Review of the open package (one review step). ReviewNote, above the audio: why it came back, or where it is.
// ReviewActions, in the bar at the bottom: the reviewer's buttons (Accept / Return to annotator).
// POST /api/tasks/<id>/review {decision}; the server checks the role, the stage and that nobody reviews their own package.
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { When } from "@/components/When";
import { useNotify } from "@/components/notify";
import { useSession } from "@/components/session";
import { api } from "@/lib/api";
import { cropStage, STAGE_TEXT } from "@/lib/review";
import type { Pkg, TaskStore } from "@/lib/task-store";

const inReview = (store: TaskStore, pkg: Pkg) => cropStage(pkg.seg) === "inspecting" && !!store.access?.review;
const isOwn = (pkg: Pkg, me: { username: string; role: string }) => pkg.seg.annotator === me.username && me.role !== "admin";
/** may this person accept or return the open package? */
export const canDecide = (store: TaskStore, pkg: Pkg, me: { username: string; role: string }) => inReview(store, pkg) && !isOwn(pkg, me);

export function ReviewNote({ store, pkg }: { store: TaskStore; pkg: Pkg }) {
  const { me, nameOf } = useSession();
  const s = pkg.seg, g = cropStage(s);
  if (g === "annotating" || g === "skipped") return null;      // nothing to tell yet
  const note = g === "returned" ? s.returned : null;
  return (
    <div className={"panel review-bar " + g}>
      <span className="rb-icon"><Icon name={note ? "alert" : g === "accepted" ? "check-circle" : "shield"} /></span>
      <div className="rb-text">
        {note ? <>
          <div><b>Returned by {nameOf(note.by)}</b> <span className="muted"><When at={note.at} /></span></div>
          <div className="rb-note" lang="km">{note.note}</div>
        </> : <div><b>{STAGE_TEXT[g]}</b>{" "}
          <span className="muted">{s.acceptance ? <>by {nameOf(s.acceptance.by)}, <When at={s.acceptance.at} /></>
            : s.annotator ? `annotated by ${nameOf(s.annotator)}` : ""}</span></div>}
        {inReview(store, pkg) && isOwn(pkg, me) && <div className="rb-note">You annotated it, so another person has to review it.</div>}
      </div>
    </div>
  );
}

export function ReviewActions({ store, pkg, onDone, flush }: { store: TaskStore; pkg: Pkg; onDone: () => void; flush: () => Promise<void> }) {
  const { notify } = useNotify();
  const [returning, setReturning] = useState(false), [busy, setBusy] = useState(false);

  const decide = async (decision: "accept" | "return", text = "") => {
    setBusy(true);
    try {
      await flush();                      // a reviewer's text fixes are saved before the decision
      const { crop } = await api(`/api/tasks/${store.task.id}/review`, { audio_id: pkg.audio.id,
        index: pkg.audio.segments.indexOf(pkg.seg), decision, note: text });
      for (const k of ["completed", "inspection", "acceptance", "returned", "history"]) pkg.seg[k] = crop[k] ?? null;
    } catch (e: any) { return notify("Not saved: " + e.message, "error"); }
    finally { setBusy(false); }
    notify(decision === "accept" ? "Package accepted." : "Returned to the annotator with your note.", "success");
    store.emit();
    onDone();
  };

  return (
    <>
      <button className="sec" disabled={busy} onClick={() => setReturning(true)}>Return to annotator</button>
      <button disabled={busy} onClick={() => decide("accept")}><Icon name="check" /> Accept</button>
      {returning && <ReturnDialog onClose={() => setReturning(false)} onReturn={t => { setReturning(false); decide("return", t); }} />}
    </>
  );
}

function ReturnDialog({ onClose, onReturn }: { onClose: () => void; onReturn: (note: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState(""), [err, setErr] = useState("");
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog className="confirm" ref={ref} onClose={onClose}>
      <h3>Return to annotator</h3>
      <p className="muted">Say what has to be fixed. The annotator sees this note when they open the package.</p>
      <textarea id="returnNote" rows={4} lang="km" autoFocus aria-label="What has to be fixed" placeholder="Segment 2: the last word is missing" value={note} onChange={e => setNote(e.target.value)} />
      <div className="errmsg" role="alert">{err}</div>
      <div className="confirm-actions">
        <button type="button" className="sec" onClick={onClose}>Cancel</button>
        <button type="button" className="stop" onClick={() => note.trim() ? onReturn(note.trim()) : setErr("Write what the annotator has to fix.")}>Return to annotator</button>
      </div>
    </dialog>
  );
}
