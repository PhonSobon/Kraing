"use client";
// License plates: photos are added, the person's own Claude Code reads them, and a person checks the text and the box.
// Everything is kept by local/plates.js.
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { Icon } from "@/components/Icon";
import { useNotify } from "@/components/notify";
import { Pager } from "@/components/Pager";
import { PlateExport, PlatePush, RunClaude } from "@/components/PlateOut";
import { useCrumbs, useSession } from "@/components/session";
import { count } from "@/lib/format";
import { onChange, report } from "../../../../../local/db.js";
import { guess, typeName, typeOf, TYPES } from "../../../../../local/plate-types.js";
import * as plates from "../../../../../local/plates.js";

type Status = "todo" | "auto" | "reviewed" | "skipped";
interface Plate { bbox: number[]; number: string; khmer: string; english: string; uncertain: boolean; type?: string }
interface Photo { id: string; name: string; width: number; height: number; status: Status; plates: Plate[]; rev: number }
type Tab = Status | "red";
const TABS: [Tab, string][] = [["auto", "To review"], ["red", "Cannot read"], ["todo", "Not started"], ["reviewed", "Reviewed"], ["skipped", "No plate"]];
const KINDS = Object.entries(TYPES) as [string, { name: string; km: string }][];
const PER = 24;
/** Claude found a plate but could not read its number: shown in red until a person has checked it. */
const isRed = (p: Photo) => p.status === "auto" && p.plates.some(x => !x.number.trim());
const inTab = (p: Photo, t: Tab) => t === "red" ? isRed(p) : p.status === t;
const WORDS: [string, string][] = [["ភ្នំពេញ", "PHNOM PENH"], ["បន្ទាយមានជ័យ", "BANTEAY MEANCHEY"], ["បាត់ដំបង", "BATTAMBANG"], ["កំពង់ចាម", "KAMPONG CHAM"], ["កំពង់ឆ្នាំង", "KAMPONG CHHNANG"],
  ["កំពង់ស្ពឺ", "KAMPONG SPEU"], ["កំពង់ធំ", "KAMPONG THOM"], ["កំពត", "KAMPOT"], ["កណ្ដាល", "KANDAL"], ["កែប", "KEP"], ["កោះកុង", "KOH KONG"], ["ក្រចេះ", "KRATIE"], ["មណ្ឌលគិរី", "MONDULKIRI"],
  ["ឧត្ដរមានជ័យ", "ODDAR MEANCHEY"], ["ប៉ៃលិន", "PAILIN"], ["ព្រះសីហនុ", "PREAH SIHANOUK"], ["ព្រះវិហារ", "PREAH VIHEAR"], ["ព្រៃវែង", "PREY VENG"], ["ពោធិ៍សាត់", "PURSAT"], ["រតនគិរី", "RATANAKIRI"],
  ["សៀមរាប", "SIEM REAP"], ["ស្ទឹងត្រែង", "STUNG TRENG"], ["ស្វាយរៀង", "SVAY RIENG"], ["តាកែវ", "TAKEO"], ["ត្បូងឃ្មុំ", "TBOUNG KHMUM"], ["កម្ពុជា", "CAMBODIA"],
  ["នគរបាល", "POLICE"], ["ខេមរភូមិន្ទ", "RCAF"], ["រដ្ឋ", "STATE"], ["គជប", "NEC"], ["ចង្កូតស្ដាំ", ""]];

export default function PlatesPage() { return <Suspense><Plates /></Suspense>; }

function Plates() {
  const q = useSearchParams(), router = useRouter(), id = q.get("id") || "", asked = q.get("open") || "";
  const { notify } = useNotify();
  const [all, setAll] = useState<Photo[] | null>(null);
  const load = useCallback(() => plates.list().then(l => setAll(l as Photo[]), (e: Error) => notify(e.message, "error")), [notify]);
  useEffect(() => { load(); return onChange((what: string) => { if (what === "plates") load(); }) as () => void; }, [load]);
  if (!all) return null;
  const of = (t: Tab) => all.filter(p => inTab(p, t)), wish = q.get("show") as Tab;
  const show = TABS.some(([s]) => s === wish) ? wish : TABS.find(([s]) => of(s).length)?.[0] ?? "todo";
  const go = (to: { id?: string; show?: Tab; open?: string }) => router.push("/plates?" + new URLSearchParams(Object.entries({ show, ...to }).filter(([, v]) => v) as [string, string][]), { scroll: false });
  if (id) return <Editor key={id} id={id} list={of(show)} onOpen={next => go({ id: next })} onSaved={load} />;
  return <Grid all={all} show={show} asked={asked} go={go} reload={load} />;
}

// ---------- the photos ----------
function Grid({ all, show, asked, go, reload }: { all: Photo[]; show: Tab; asked: string; go: (to: { id?: string; show?: Tab; open?: string }) => void; reload: () => void }) {
  useCrumbs([["License plates", "/tools/plates"], ["Photos"]]);
  const { notify, askConfirm } = useNotify();
  const [busy, setBusy] = useState(""), [over, setOver] = useState(false), [page, setPage] = useState(1), [kind, setKind] = useState("");
  const pick = useRef<HTMLInputElement>(null);
  useEffect(() => setPage(1), [show, kind]);
  const inShow = all.filter(p => inTab(p, show)), ofKind = (p: Photo, k: string) => p.plates.some(x => (typeOf(x) || "unknown") === k);
  const kinds = ([...KINDS.map(([k, t]) => [k, t.name]), ["unknown", "Not known"]] as [string, string][]).map(([k, name]) => ({ k, name, n: inShow.filter(p => ofKind(p, k)).length })).filter(x => x.n || x.k === kind);
  const list = kind ? inShow.filter(p => ofKind(p, kind)) : inShow, pages = Math.max(1, Math.ceil(list.length / PER)), at = Math.min(page, pages);
  const many = (t: Tab) => all.filter(p => inTab(p, t)).length, done = all.filter(p => p.status === "reviewed").reduce((n, p) => n + p.plates.length, 0);

  const add = async (files: File[]) => {
    if (busy || !files.length) return;
    setBusy("Adding…");
    try {
      const r = await plates.add(files, setBusy);
      if (r.added || r.same || r.drafts) notify([r.added && `${count(r.added, "photo")} added`, r.same && `${r.same} already there`, r.drafts && `${count(r.drafts, "photo")} read by Claude`].filter(Boolean).join(", "), "success");
      (r.problems as string[]).slice(0, 5).forEach(p => notify(p, "error"));
      if (r.problems.length > 5) notify(`${r.problems.length - 5} more files could not be added`, "error");
    } catch (e: any) { notify(e.message, "error"); }
    setBusy(""); reload();
  };
  const remove = async (p: Photo) => {
    if (!await askConfirm(`Remove ${p.name} and its text from your account? This cannot be undone.`, { title: "Remove photo", ok: "Remove", danger: true })) return;
    await plates.forget([p]).catch((e: Error) => notify(e.message, "error"));
    reload();
  };
  const close = () => go({});

  return (
    <section className="tools speech plates">
      <div className="speech-head"><h1>License plates</h1>
        {!!all.length && <><button type="button" className={many("todo") ? "" : "sec"} disabled={!many("todo")} onClick={() => go({ open: "claude" })}><Icon name="recognize" /> Run Claude</button>
          <button type="button" className="sec" disabled={!done} onClick={() => go({ open: "export" })}><Icon name="download" /> Export</button>
          <button type="button" className="sec" disabled={!done} onClick={() => go({ open: "push" })}><Icon name="database" /> Push to Hugging Face</button></>}</div>
      <button type="button" className={`speech-drop${over ? " over" : ""}`} disabled={!!busy} onClick={() => pick.current?.click()}
              onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
              onDrop={e => { e.preventDefault(); setOver(false); add([...e.dataTransfer.files]); }}>
        <Icon name={busy ? "loader" : "upload"} className={busy ? "spin" : ""} />
        <b>{busy || "Drop photos of plates here, or click to choose"}</b>
        <small>JPG, PNG, WEBP, BMP, or a ZIP of photos. Only you see them.</small>
      </button>
      <input ref={pick} id="plateFiles" type="file" multiple hidden accept="image/jpeg,image/png,image/webp,image/bmp,.zip,.jsonl" onChange={e => { add([...(e.target.files || [])]); e.target.value = ""; }} />
      {!!all.length && <>
        <div className="plate-tabs" role="group" aria-label="Photos to show">
          {TABS.map(([s, label]) => <button key={s} type="button" className={`sec${s === "red" && many(s) ? " plate-red" : ""}`} aria-pressed={s === show} onClick={() => go({ show: s })}>{label} <span className="count">{many(s).toLocaleString("en-US")}</span></button>)}
          {(kinds.length > 1 || kind) && <select aria-label="Kind of plate" value={kind} onChange={e => setKind(e.target.value)}><option value="">All kinds</option>{kinds.map(x => <option key={x.k} value={x.k}>{x.name} ({x.n.toLocaleString("en-US")})</option>)}</select>}
        </div>
        {!list.length && <p className="muted">{show === "auto" ? many("todo") ? "Nothing to review yet. Click Run Claude, and your Claude Code reads the new photos." : "Everything is reviewed." : show === "red" ? "Claude could read the number of every plate." : "No photos here."}</p>}
        <ul className="plate-grid">
          {list.slice((at - 1) * PER, at * PER).map(p => <li key={p.id}>
            <button type="button" className={`plate-card${isRed(p) ? " plate-red" : ""}`} onClick={() => go({ id: p.id })}><Thumb id={p.id} /><b>{p.plates.map(x => x.number || "?").join(", ") || p.name}</b>
              <small lang={p.plates.length ? "km" : undefined}>{p.plates.map(x => x.khmer).filter(Boolean).join(", ") || "\u00a0"}</small>
              {!!p.plates.length && <small>{[...new Set(p.plates.map(typeName))].filter(Boolean).join(", ") || "Kind not known"}</small>}
              {isRed(p) ? <span className="plate-check plate-no">Cannot read</span> : p.status !== "reviewed" && p.plates.some(x => x.uncertain) && <span className="plate-check">Check</span>}</button>
            <button type="button" className="icon" aria-label={`Remove ${p.name}`} title="Remove" onClick={() => remove(p)}><Icon name="trash" /></button></li>)}
        </ul>
        {pages > 1 && <Pager page={at} pages={pages} onPage={setPage} />}
      </>}
      {asked === "claude" && <RunClaude todo={many("todo")} onClose={close} onReview={() => go({ show: "auto" })} />}
      {asked === "export" && <PlateExport ready={done} onClose={close} />}
      {asked === "push" && <PlatePush ready={done} onClose={() => { close(); reload(); }} />}
    </section>
  );
}

/** The address of a photo on the screen, or "" until it is here. */
function usePhoto(id: string) {
  const { notify } = useNotify();
  const [url, setUrl] = useState("");
  useEffect(() => {
    let on = true, made = "";
    plates.photo(id).then((b: Blob) => { if (on) setUrl(made = URL.createObjectURL(b)); }, (e: Error) => { if (on) notify(e.message, "error"); });
    return () => { on = false; if (made) URL.revokeObjectURL(made); };
  }, [id, notify]);
  return url;
}
function Thumb({ id }: { id: string }) {
  const url = usePhoto(id);
  return <span className="plate-thumb">{url && <img src={url} alt="" />}</span>;
}

// ---------- one photo ----------
const full = (x: Plate) => !!(x.number.trim() || x.khmer.trim() || x.english.trim());

function Editor({ id, list, onOpen, onSaved }: { id: string; list: Photo[]; onOpen: (id?: string) => void; onSaved: () => void }) {
  const { notify } = useNotify();
  const { me, setSave } = useSession();
  const [photo, setPhoto] = useState<Photo | null>(null), [sel, setSel] = useState(0), [drag, setDrag] = useState<number[] | null>(null);
  const url = usePhoto(id), now = useRef<Photo | null>(null), dirty = useRef(false), timer = useRef(0), saving = useRef<Promise<unknown>>(Promise.resolve()), frame = useRef<HTMLDivElement>(null);
  useCrumbs([["License plates", "/tools/plates"], ["Photos", "/plates"], [photo?.name || ""]]);
  // the photos of the tab as they were when this one was opened: a reviewed photo leaves the tab
  const [queue] = useState(() => list.map(p => p.id)), at = queue.indexOf(id);
  const near = (d: number) => at < 0 ? undefined : queue[at + d];
  const take = useCallback((p: Photo) => { now.current = p; setPhoto(p); }, []);
  const fetchIt = useCallback(() => plates.load(id).then((p: any) => { if (!dirty.current && p.rev !== now.current?.rev) take(p); }), [id, take]);

  /** Saves what is on the screen. Without a status, the photo is only kept as a draft. */
  const save = useCallback((status?: Status) => {
    clearTimeout(timer.current);
    return saving.current = saving.current.catch(() => {}).then(async () => {
      const p = now.current;
      if (!p || (!dirty.current && !status)) return;
      const to = status ?? (!p.plates.length ? (p.status === "skipped" ? "skipped" : "todo") : p.status === "reviewed" && p.plates.every(full) ? "reviewed" : "auto");
      dirty.current = false;
      try {
        const next: any = await plates.save(id, p.rev, { status: to, plates: p.plates }, me.username);
        // text typed while this was saved stays
        now.current = dirty.current ? { ...now.current!, rev: next.rev, status: next.status } : { ...now.current!, rev: next.rev, status: next.status };
        setPhoto(now.current);
        report(status === "reviewed" ? "plate.review" : "plate.save");
        setSave(dirty.current ? "Saving…" : "All changes saved"); onSaved();
      } catch (e: any) {
        if (e.status === 409 || e.status === 404) { if (e.status === 409) await fetchIt(); } else dirty.current = true;
        setSave("Not saved"); throw e;
      }
    });
  }, [id, me.username, setSave, onSaved, fetchIt]);

  useEffect(() => {
    fetchIt().catch((e: Error) => { notify(e.message, "error"); onOpen(); });
    const off = onChange((what: string) => { if (what === "plates") fetchIt().catch(() => {}); });
    const flush = () => { save().catch(() => {}); };
    const leave = (e: BeforeUnloadEvent) => { if (dirty.current) { flush(); e.preventDefault(); } };
    window.addEventListener("app:flush", flush); window.addEventListener("beforeunload", leave);
    return () => { off(); flush(); setSave(""); window.removeEventListener("app:flush", flush); window.removeEventListener("beforeunload", leave); };
  }, [id]);   // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (list: Plate[]) => {
    take({ ...now.current!, plates: list }); dirty.current = true; setSave("Saving…");
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => save().catch((e: Error) => notify(e.message, "error")), 800);
  };
  const change = (k: number, what: Partial<Plate>) => edit(now.current!.plates.map((x, i) => i === k ? { ...x, ...what } : x));
  const blank = (bbox?: number[]): Plate => ({ bbox: bbox ?? [0, 0, photo!.width, photo!.height], number: "", khmer: "", english: "", uncertain: false });
  const finish = async (status: Status) => {
    try {
      if (status === "skipped") take({ ...now.current!, plates: [] });
      await save(status);
      const next = near(1);
      if (next) onOpen(next); else { notify("That was the last photo of this list", "success"); onOpen(); }
    } catch (e: any) { notify(e.message, "error"); }
  };

  // drawing a box
  const point = (e: PointerEvent) => {
    const r = frame.current!.getBoundingClientRect(), p = photo!;
    return [Math.max(0, Math.min(p.width, (e.clientX - r.left) / r.width * p.width)), Math.max(0, Math.min(p.height, (e.clientY - r.top) / r.height * p.height))];
  };
  const down = (e: PointerEvent) => { if (e.button) return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); const [x, y] = point(e); setDrag([x, y, x, y]); };
  const move = (e: PointerEvent) => { if (drag) { const [x, y] = point(e); setDrag([drag[0], drag[1], x, y]); } };
  const up = () => {
    if (!drag || !photo) return;
    const b = [Math.min(drag[0], drag[2]), Math.min(drag[1], drag[3]), Math.max(drag[0], drag[2]), Math.max(drag[1], drag[3])].map(Math.round), small = Math.max(photo.width, photo.height) / 60;
    setDrag(null);
    if (b[2] - b[0] < Math.max(4, small) || b[3] - b[1] < Math.max(4, small)) {                       // a click: choose the plate there
      const k = photo.plates.findIndex(({ bbox: a }) => b[0] >= a[0] && b[0] <= a[2] && b[1] >= a[1] && b[1] <= a[3]);
      if (k >= 0) setSel(k);
    } else if (photo.plates[sel]) change(sel, { bbox: b }); else { edit([...photo.plates, blank(b)]); setSel(photo.plates.length); }
  };
  if (!photo) return null;
  const place = ([a, b, c, d]: number[]) => ({ left: `${Math.min(a, c) / photo.width * 100}%`, top: `${Math.min(b, d) / photo.height * 100}%`, width: `${Math.abs(c - a) / photo.width * 100}%`, height: `${Math.abs(d - b) / photo.height * 100}%` });
  const ok = photo.plates.length > 0 && photo.plates.every(full);

  return (
    <section className="plates plate-edit" onKeyDown={e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && ok) { e.preventDefault(); finish("reviewed"); } }}>
      <div className="speech-head">
        <button type="button" className="sec" onClick={() => onOpen()}><Icon name="arrow-left" /> All photos</button>
        <span className="muted">{at >= 0 ? `${at + 1} of ${queue.length}: ` : ""}{photo.name}</span>
        <button type="button" className="icon" aria-label="Previous photo" title="Previous photo" disabled={!near(-1)} onClick={() => onOpen(near(-1))}><Icon name="chevron-left" /></button>
        <button type="button" className="icon" aria-label="Next photo" title="Next photo" disabled={!near(1)} onClick={() => onOpen(near(1))}><Icon name="chevron-right" /></button>
      </div>
      <div className="plate-work">
        <div className="plate-photo"><div ref={frame} style={{ aspectRatio: `${photo.width} / ${photo.height}`, maxWidth: `calc(70vh * ${photo.width / photo.height})` }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)}>
          {url && <img src={url} alt={photo.name} draggable={false} />}
          {photo.plates.map((x, k) => <span key={k} className={`plate-box${k === sel ? " on" : ""}`} style={place(k === sel && drag ? drag : x.bbox)}>{photo.plates.length > 1 && <i>{k + 1}</i>}</span>)}
          {drag && !photo.plates[sel] && <span className="plate-box on" style={place(drag)} />}
        </div></div>
        <div className="plate-side">
          {!photo.plates.length && <p className="muted">{photo.status === "skipped" ? "Marked as: no plate." : "No text yet."} Draw a box around the plate, or click Add a plate.</p>}
          {photo.plates.map((x, k) => <fieldset key={k} className={`${k === sel ? "on" : ""}${photo.status === "auto" && !x.number.trim() ? " plate-red" : ""}`} onFocus={() => setSel(k)}>
            <legend>{photo.plates.length > 1 ? `Plate ${k + 1}` : "Plate"}</legend>
            {photo.status === "auto" && !x.number.trim() && <p className="plate-say">Cannot read the number. Please write it.</p>}
            <label className="fld"><span>Khmer text</span><input lang="km" list="plateKhmer" maxLength={100} spellCheck={false} autoComplete="off" value={x.khmer} onChange={e => change(k, { khmer: e.target.value })} /></label>
            <label className="fld"><span>Number</span><input className="plate-number" maxLength={100} spellCheck={false} autoComplete="off" value={x.number} onChange={e => change(k, { number: e.target.value.toUpperCase() })} /></label>
            <label className="fld"><span>English text</span><input list="plateEnglish" maxLength={100} spellCheck={false} autoComplete="off" value={x.english} onChange={e => change(k, { english: e.target.value.toUpperCase() })} /></label>
            <label className="fld"><span>Kind of plate</span><select value={x.type || ""} onChange={e => change(k, { type: e.target.value || undefined })}>
              <option value="">{`By its words: ${TYPES[guess(x) as keyof typeof TYPES]?.name ?? "not known"}`}</option>{KINDS.map(([id, t]) => <option key={id} value={id}>{t.name}, {t.km}</option>)}</select></label>
            <div className="plate-row"><label className="pick"><input type="checkbox" checked={x.uncertain} onChange={e => change(k, { uncertain: e.target.checked })} /> Hard to read</label>
              <button type="button" className="icon" aria-label={`Remove plate ${k + 1}`} title="Remove this plate" onClick={() => { edit(photo.plates.filter((_, i) => i !== k)); setSel(0); }}><Icon name="trash" /></button></div>
          </fieldset>)}
          <button type="button" className="sec" onClick={() => { edit([...photo.plates, blank()]); setSel(photo.plates.length); }}><Icon name="plus" /> Add a plate</button>
          <div className="plate-done">
            <button type="button" id="plateReviewed" disabled={!ok} title="Ctrl+Enter" onClick={() => finish("reviewed")}><Icon name="check" /> Reviewed, next</button>
            <button type="button" className="sec" onClick={() => finish("skipped")}>No plate</button>
          </div>
          <p className="muted">Write what is on the plate, and use - for the dot. Drag on the photo to draw the box again. Ctrl+Enter: reviewed, next.</p>
        </div>
      </div>
      <datalist id="plateKhmer">{WORDS.map(([k]) => <option key={k} value={k} />)}</datalist>
      <datalist id="plateEnglish">{WORDS.filter(([, e]) => e).map(([, e]) => <option key={e} value={e} />)}</datalist>
    </section>
  );
}
