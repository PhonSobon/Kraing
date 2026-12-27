"use client";
// Packages: a manager gives pages or recordings to another person, sees how far they are, and takes the finished work back.
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Icon } from "@/components/Icon";
import { MoreMenu } from "@/components/MoreMenu";
import { useNotify } from "@/components/notify";
import { ROLE_LABEL, useCrumbs, useSession } from "@/components/session";
import { count, fmtWhen } from "@/lib/format";
import * as packages from "../../../../../local/packages.js";

type Kind = "handwriting" | "speech";
interface Person { username: string; name: string; role?: string }
interface Pack {
  id: string; name: string; kind: Kind; amount: number; done: number; state: "sending" | "waiting" | "working" | "returned" | "finished";
  created: string; updated: string; expired: boolean; from: Person; to: Person; sent: boolean; mine: boolean;
}
const TOOL: Record<Kind, string> = { handwriting: "Handwriting", speech: "Speech" }, UNIT: Record<Kind, string> = { handwriting: "page", speech: "clip" };
const nameOf = (p: Person) => p.name || p.username;

export default function PackagesPage() { return <Suspense><Packages /></Suspense>; }

function Packages() {
  const asked = useSearchParams().get("tool"), kind: Kind = asked === "speech" ? "speech" : "handwriting";
  useCrumbs([[TOOL[kind], `/tools/${kind}`], ["Packages"]]);
  const { can } = useSession();
  const router = useRouter();
  const { notify, askConfirm } = useNotify();
  const [all, setAll] = useState<Pack[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [here, setHere] = useState<Record<string, { done: number; amount: number }>>({});
  const [busy, setBusy] = useState<{ id: string; text: string } | null>(null);
  const [making, setMaking] = useState(false);
  const [both, setBoth] = useState<{ p: Pack; many: number } | null>(null);
  const working = useRef(false);

  const load = useCallback(async () => {
    const j = await packages.load();
    setHere(await packages.refresh(j.packages)); setAll(j.packages); setPeople(j.people);
  }, []);
  useEffect(() => {
    const quiet = () => { if (!working.current && document.visibilityState === "visible") load().catch(() => {}); };
    load().catch(e => { notify(e.message, "error"); setAll(a => a || []); });
    const t = setInterval(quiet, 60_000);
    document.addEventListener("visibilitychange", quiet);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", quiet); };
  }, [load, notify]);
  useEffect(() => {                                            // a package that is on its way must not be cut off by accident
    if (!busy) return;
    const leave = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", leave);
    return () => window.removeEventListener("beforeunload", leave);
  }, [busy]);

  const run = async (p: Pack, work: (step: (text: string) => void) => Promise<unknown>, done: string) => {
    if (working.current) return;
    working.current = true; setBusy({ id: p.id, text: "Working…" });
    try { await work(text => setBusy({ id: p.id, text })); notify(done, "success"); } catch (e: any) { notify(e.message, "error"); }
    working.current = false; setBusy(null);
    await load().catch(e => notify(e.message, "error"));
  };
  const receive = (p: Pack) => run(p, step => packages.receive(p, step), `${p.name} is in this browser now. You can start.`);
  const sendBack = async (p: Pack) => {
    const now = here[p.id], left = now ? p.kind === "speech" ? now.amount - now.done : p.amount - now.done : 0;
    const text = `${left > 0 ? `${count(left, UNIT[p.kind])} ${left === 1 ? "is" : "are"} not finished yet. ` : ""}Send ${p.name} back to ${nameOf(p.from)}? When ${nameOf(p.from)} has received it, it is removed from this browser.`;
    if (await askConfirm(text, { title: "Send back", ok: "Send back" })) run(p, step => packages.sendBack(p, step), `${p.name} was sent back to ${nameOf(p.from)}.`);
  };
  const collect = async (p: Pack) => {
    const many = await packages.changedHere(p);
    if (many) setBoth({ p, many }); else take(p, true);
  };
  const take = (p: Pack, theirs: boolean) => { setBoth(null); run(p, step => packages.collect(p, theirs, step), `The work of ${nameOf(p.to)} is in this browser now.`); };
  const remove = async (p: Pack) => {
    const open = p.state !== "finished";
    if (!await askConfirm(open ? `Take ${p.name} back from ${nameOf(p.to)}? Work they have not sent back does not come to you. Your own copy stays in your browser.` : `Remove ${p.name} from this list? The work stays in your browser.`,
                          { title: open ? "Take back" : "Remove from the list", ok: open ? "Take back" : "Remove", danger: open })) return;
    await packages.remove(p).catch((e: Error) => notify(e.message, "error"));
    load().catch(e => notify(e.message, "error"));
  };
  if (!all) return null;

  const list = all.filter(p => p.kind === kind), mine = list.filter(p => p.mine), sent = list.filter(p => !p.mine), boss = can("packages.send");
  const other: Kind = kind === "speech" ? "handwriting" : "speech", there = all.filter(p => p.kind === other && ((p.mine && p.state === "waiting") || (p.sent && p.state === "returned"))).length;

  const row = (p: Pack) => {
    const done = p.mine && here[p.id] ? here[p.id].done : p.done, amount = p.kind === "speech" && p.mine && here[p.id] ? here[p.id].amount : p.amount;
    const words = p.state === "sending" ? "Was not sent completely"
      : p.expired ? (p.mine === (p.state === "waiting") ? "Waited longer than 14 days and was deleted online" : "Was not collected for 14 days")
      : p.state === "waiting" ? (p.mine ? "New" : `Waiting for ${nameOf(p.to)}`)
      : p.state === "working" ? `${done.toLocaleString("en-US")} of ${count(amount, UNIT[p.kind])} done`
      : p.state === "returned" ? (p.mine ? `Sent back, waiting for ${nameOf(p.from)}` : p.sent ? `${nameOf(p.to)} has sent it back` : "Sent back") : "Finished";
    return <li key={p.id} data-package={p.name}>
      <div className="pack-text"><b>{p.name}</b>
        <small>{count(amount, UNIT[p.kind])}, {p.mine ? `from ${nameOf(p.from)}` : p.sent ? `for ${nameOf(p.to)}` : `from ${nameOf(p.from)} for ${nameOf(p.to)}`}, {fmtWhen(p.created)}</small>
        {p.state === "working" && <progress max={Math.max(1, amount)} value={done} aria-label={`Progress of ${p.name}`} />}</div>
      <span className={`st ${p.state === "finished" ? "done" : p.state === "working" ? "running" : p.expired || p.state === "sending" ? "error" : "review"}`} role="status">{busy?.id === p.id ? busy.text : words}</span>
      <div className="acts end">
        {p.mine && p.state === "waiting" && !p.expired && <button disabled={!!busy} onClick={() => receive(p)}>Receive</button>}
        {p.mine && p.state === "working" && (here[p.id] ? <>
          <button className="sec" onClick={() => { if (p.kind === "speech") router.push("/speech"); else location.href = "/handwriting"; }}>Open</button>
          <button disabled={!!busy} onClick={() => sendBack(p)}>Send back</button></> : <small className="muted">Opened in another browser</small>)}
        {p.mine && p.state === "returned" && p.expired && here[p.id] && <button disabled={!!busy} onClick={() => sendBack(p)}>Send back again</button>}
        {p.sent && p.state === "returned" && !p.expired && <button disabled={!!busy} onClick={() => collect(p)}>Receive the work</button>}
        {!p.mine && <MoreMenu label="More"><button onClick={() => remove(p)}><Icon name={p.state === "finished" ? "trash" : "restore"} /> {p.state === "finished" ? "Remove from the list" : "Take back"}</button></MoreMenu>}
      </div></li>;
  };

  return (
    <section className="tools packs">
      <div className="speech-head"><h1>Packages</h1>
        {boss && <button type="button" disabled={!!busy} onClick={() => setMaking(true)}><Icon name="plus" /> New package</button>}</div>
      {!!there && <p><Link href={`/packages?tool=${other}`}>{count(there, "package")} for you in {TOOL[other]}</Link></p>}
      {!!mine.length && <><h2>For you</h2><ul className="pack-list">{mine.map(row)}</ul></>}
      {!!sent.length && <><h2>For other people</h2><ul className="pack-list">{sent.map(row)}</ul></>}
      {!list.length && <p className="muted">{boss ? `No packages yet. Click New package to give ${kind === "speech" ? "recordings" : "pages"} to another person.` : "No packages for you yet. When somebody gives you one, you find it here."}</p>}
      {both && <ChangedInBoth {...both} onClose={() => setBoth(null)} onChoose={theirs => take(both.p, theirs)} />}
      {making && <NewPackage kind={kind} all={all} people={people} onClose={() => setMaking(false)} onAddPeople={() => router.push("/users")}
                             onSent={text => { setMaking(false); notify(text, "success"); load().catch(() => {}); }} />}
    </section>
  );
}

/** The sender changed the same pages meanwhile. Closing this window changes nothing. */
function ChangedInBoth({ p, many, onClose, onChoose }: { p: Pack; many: number; onClose: () => void; onChoose: (theirs: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog className="confirm" ref={ref} onClose={onClose}>
    <h3>Changed by both of you</h3>
    <p>You also changed {count(many, p.kind === "speech" ? "recording" : "page")} of this package. Which work do you want for {many === 1 ? "it" : "them"}? The other one is lost.</p>
    <div className="confirm-actions"><button type="button" className="sec" onClick={onClose}>Not now</button>
      <button type="button" className="sec" onClick={() => onChoose(false)}>Keep mine</button>
      <button type="button" onClick={() => onChoose(true)}>Use the work of {nameOf(p.to)}</button></div>
  </dialog>;
}

function NewPackage({ kind, all, people, onClose, onSent, onAddPeople }: { kind: Kind; all: Pack[]; people: Person[]; onClose: () => void; onSent: (text: string) => void; onAddPeople: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { can } = useSession();
  const [free, setFree] = useState<{ drafts?: string[]; empty?: string[]; recordings?: { id: string; name: string; clips: number }[] } | null>(null);
  const [name, setName] = useState(`Package ${all.filter(p => p.sent).length + 1}`), [to, setTo] = useState("");
  const [what, setWhat] = useState<"drafts" | "empty">("drafts"), [many, setMany] = useState("20"), [picked, setPicked] = useState<string[]>([]);
  const [step, setStep] = useState(""), [err, setErr] = useState("");
  useEffect(() => {
    ref.current?.showModal();
    packages.free(kind, all).then((f: any) => { setFree(f); if (f.drafts && !f.drafts.length && f.empty.length) setWhat("empty"); }, (e: Error) => setErr(e.message));
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!step) return;
    const leave = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", leave);
    return () => window.removeEventListener("beforeunload", leave);
  }, [step]);
  const pages = (what === "drafts" ? free?.drafts : free?.empty) || [];
  const ids = kind === "speech" ? picked : pages.slice(0, Math.max(0, parseInt(many, 10) || 0));
  const go = async (e: FormEvent) => {
    e.preventDefault(); setErr(""); setStep("Working…");
    try {
      await packages.send({ name: name.trim(), kind, to, ids }, setStep);
      onSent(`${name.trim()} was sent to ${nameOf(people.find(p => p.username === to)!)}.`);
    } catch (x: any) { setErr(x.message); setStep(""); }
  };
  const nothing = free && (kind === "speech" ? !free.recordings!.length : !free.drafts!.length && !free.empty!.length);
  const close = (e: { preventDefault: () => void }) => { if (step) e.preventDefault(); };
  return <dialog className="confirm" ref={ref} onClose={onClose} onCancel={close}>
    <h3>New package</h3>
    {!people.length || nothing ? <>
      <p>{!people.length ? "There is nobody else in Kraing yet." : kind === "speech" ? "There are no recordings to give. Add recordings first." : "There are no pages to give. Upload pages first."}</p>
      <div className="confirm-actions"><button type="button" className="sec" onClick={onClose}>Close</button>
        {!people.length && can("users.manage") && <button type="button" onClick={onAddPeople}>Add a user</button>}</div></>
    : <form onSubmit={go}>
      <label className="fld"><span>For</span><select required value={to} onChange={e => setTo(e.target.value)}>
        <option value="">Choose a person</option>{people.map(p => <option key={p.username} value={p.username}>{nameOf(p)} ({ROLE_LABEL[p.role!]})</option>)}</select></label>
      <label className="fld"><span>Name of the package</span><input required maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
      {kind === "handwriting" && free && <>
        <label className="pick"><input type="radio" name="what" checked={what === "drafts"} disabled={!free.drafts!.length} onChange={() => setWhat("drafts")} /> Pages with a draft, to review ({free.drafts!.length.toLocaleString("en-US")})</label>
        <label className="pick"><input type="radio" name="what" checked={what === "empty"} disabled={!free.empty!.length} onChange={() => setWhat("empty")} /> Pages without text ({free.empty!.length.toLocaleString("en-US")})</label>
        <label className="fld"><span>How many pages</span><input type="number" required min={1} max={pages.length} value={many} onChange={e => setMany(e.target.value)} onBlur={() => setMany(m => String(Math.min(pages.length, Math.max(1, parseInt(m, 10) || 1))))} /></label></>}
      {kind === "speech" && free && <fieldset className="pack-pick"><legend>Recordings</legend>
        {free.recordings!.map(r => <label key={r.id} className="pick"><input type="checkbox" checked={picked.includes(r.id)} onChange={e => setPicked(l => e.target.checked ? [...l, r.id] : l.filter(x => x !== r.id))} /> {r.name} ({count(r.clips, "clip")})</label>)}</fieldset>}
      <p className="muted">The files wait on the website until the person has received them, 14 days at most. Then they are deleted there.</p>
      <div className="errmsg" role="alert">{err}</div>
      <div className="confirm-actions"><span className="muted" role="status">{step}</span><button type="button" className="sec" disabled={!!step} onClick={onClose}>Cancel</button>
        <button type="submit" disabled={!!step || !to || !name.trim() || !ids.length}>Send package</button></div>
    </form>}
  </dialog>;
}
