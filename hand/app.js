/** The review screen of the handwriting pages. Everything it shows and saves is in this browser (local/). */
import { onChange, useAccount } from "../local/db.js";
import { addFile, local, onStep, photoUrl, setUser, thumbUrl } from "../local/hand-api.js";
import { warm } from "../local/cutter.js";
import { onRelay, startRelay } from "../local/relay.js";
import { onSync, startSync, syncNow } from "../local/sync.js";

const $ = (id) => document.getElementById(id);
const canvas = $("canvas"), ctx = canvas.getContext("2d");
const HANDLE = 9;
const COLORS = { pen: "#20308A", line: "#1D7A66", check: "#C27C00", erase: "#B3261E" };
const MENU_LINK = { upload: "btnUpload", draft: "btnClaude", moved: "btnRemoved", export: "btnExport", push: "btnHub" };
const STATUS_NAME = { todo: "Not started", auto: "To review", reviewed: "Reviewed", skipped: "Skipped", error: "Failed" };

let items = [];          // [{id, status, n}] where n is the page number people see
let current = null;      // image id
let ann = null;          // annotation being edited; stays the same object until another page opens
let img = new Image();
let scale = 1, fitMode = true;
let selected = -1, drag = null;
let edits = 0, savedEdits = 0;   // unsaved while they differ
let undoStack = [];
let opening = 0;                 // number of the latest open() call; older ones give up
let saving = Promise.resolve();  // saves run one after another
let warnedReview = null;         // page whose unchecked lines were already pointed out
let clean = { key: "", images: [], places: [], views: [] };  // line images from the server, as export writes them
const enc = (id) => id.split("/").map(encodeURIComponent).join("/");
const fmt = (n) => n.toLocaleString("en-US");
const plural = (n, word) => `${fmt(n)} ${word}${n === 1 ? "" : "s"}`;
const item = (id) => items.find((i) => i.id === id);
const isDirty = () => edits !== savedEdits;

function touch() { edits++; renderDirty(); if (ann?.status === "todo") sayHere(); }
function renderDirty() { $("unsaved").textContent = isDirty() ? "Unsaved changes" : ""; }

function toast(msg, { bad = false, ms = 2600 } = {}) {
  const t = $("toast");
  t.textContent = msg;
  t.className = "show" + (bad ? " bad" : "");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.className = bad ? "bad" : ""), bad ? Math.max(ms, 6000) : ms);
}
const complain = (e) => toast(e.message, { bad: true });

/** "api/…" is answered by this browser, "/api/…" by the website (who is signed in). */
async function api(method, url, body) {
  if (!url.startsWith("/")) return local(method, url, body);
  let r;
  try { r = await fetch(url, { method }); } catch { throw new Error("Kraing is not answering. Check your internet connection. Your pages are safe in this browser."); }
  if (r.status === 401) location.href = "/login";
  if (!r.ok) throw new Error(`Kraing answered with error ${r.status}`);
  return r.json();
}

// ---------- page list & progress ----------
async function loadList() {
  const data = await api("GET", "api/images");
  items = data.items.map((it, k) => ({ ...it, n: k + 1 }));
  renderProgress();
  renderList();
  renderClaude();
}

function renderProgress() {
  const c = { todo: 0, auto: 0, reviewed: 0, skipped: 0, error: 0 };
  for (const it of items) c[it.status]++;
  const strip = $("strip");
  strip.replaceChildren();
  for (const s of ["reviewed", "auto", "error", "skipped", "todo"]) {
    if (!c[s]) continue;
    const seg = document.createElement("span");
    seg.className = s;
    seg.style.flex = `${c[s]} 0 0`;
    seg.title = `${STATUS_NAME[s]}: ${fmt(c[s])}`;
    strip.append(seg);
  }
  strip.setAttribute("aria-label", `${c.reviewed} of ${items.length} pages reviewed`);
  $("progressText").innerHTML = `<b>${fmt(c.reviewed)}</b> of ${plural(items.length, "page")} reviewed, <b>${fmt(c.auto)}</b> to review` +
    (c.error ? `, <b>${fmt(c.error)}</b> failed` : "");

  const f = $("filter"), keep = f.value;
  f.replaceChildren(new Option(`All pages (${fmt(items.length)})`, ""),
    ...["auto", "todo", "reviewed", "skipped", "error"].map((s) => new Option(`${STATUS_NAME[s]} (${fmt(c[s])})`, s)));
  f.value = keep;
}

let textHits = { q: "", ids: new Set() };  // pages whose text contains the words in the search box
function searchText() {
  clearTimeout(searchText._t);
  const q = $("search").value.trim().toLowerCase();
  if (!q || /^\d+$/.test(q)) return;  // a number is a page number
  searchText._t = setTimeout(async () => {
    try {
      const r = await api("GET", "api/search?q=" + encodeURIComponent(q));
      if (q !== $("search").value.trim().toLowerCase()) return;
      textHits = { q, ids: new Set(r.ids) };
      renderList();
    } catch (e) { complain(e); }
  }, 300);
}

function visible() {
  const f = $("filter").value, q = $("search").value.trim().toLowerCase();
  return items.filter((it) => (!f || it.status === f || it.id === current) &&
    (!q || String(it.n) === q || it.id.toLowerCase().includes(q) || (textHits.q === q && textHits.ids.has(it.id))));
}

function renderList() {
  const ol = $("list"), list = visible();
  const frag = document.createDocumentFragment();
  for (const it of list) {
    const li = document.createElement("li"), b = document.createElement("button");
    const mark = document.createElement("span"), num = document.createElement("span"), name = document.createElement("span");
    mark.className = "mark " + it.status;
    num.className = "num";
    num.textContent = it.n;
    name.className = "name";
    name.textContent = it.id.split("/").pop().replace(/\.\w+$/, "");
    b.append(mark, num, name);
    b.title = `${it.id}: ${STATUS_NAME[it.status]}`;
    b.setAttribute("aria-label", `Page ${it.n}, ${STATUS_NAME[it.status]}`);
    b.dataset.id = it.id;
    if (it.id === current) b.setAttribute("aria-current", "true");
    b.onclick = () => { $("queue").classList.remove("open"); syncQueue(); open(it.id); };
    li.append(b);
    frag.append(li);
  }
  ol.replaceChildren(frag);
  $("listEmpty").hidden = list.length > 0;
  $("listEmpty").textContent = $("search").value.trim() ? "No page matches this search." : items.length ? "No pages here." : "No pages yet. Click Upload to add photos, or to open your work file.";
  ol.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
}

function setStatus(id, status) {
  const it = item(id);
  if (it) it.status = status;
  renderProgress();
}

// ---------- open & save ----------
async function open(id) {
  const ticket = ++opening;
  try {
    let next;
    do {                               // again if something was typed while the page was loading: it may be this same page
      if (isDirty()) await save();
      next = await api("GET", "api/annotation/" + enc(id));
      if (ticket !== opening) return;  // another page was chosen meanwhile
    } while (isDirty());
    show(id, next);
  } catch (e) { complain(e); }
}

function show(id, next) {
  current = id;
  ann = next;
  selected = -1;
  drag = null;
  savedEdits = edits;
  undoStack = [];
  $("pageName").textContent = `Page ${item(id)?.n ?? ""}`;
  $("pageName").title = id;
  canvas.width = canvas.height = 0;
  img = new Image();
  const mine = img;
  img.onload = () => {
    if (mine !== img) return;
    if (fitMode) fit();
    draw();
    ann.lines.forEach((_, i) => refreshCrop(i));
  };
  img.onerror = () => { if (mine === img) toast("The photo of this page cannot be shown.", { bad: true }); };
  photoUrl(id).then((url) => { if (mine === img) img.src = url; }, img.onerror);
  $("lines").scrollTop = 0;
  sayHere();
  renderAll();
  renderList();
  history.replaceState(null, "", "#" + encodeURIComponent(id));
}

function renderAll() { renderLines(); renderState(); renderDirty(); draw(); }

// Saves the page that is open now, even if another page opens before the server answers.
function save(status) {
  const id = current, page = ann;
  if (!page) return Promise.resolve();
  const run = async () => {
    const mark = edits;
    const old = page.status;
    let want = status || old;
    if (!status && ["todo", "error"].includes(old) && page.lines.length) want = "auto";
    const body = { status: want, lines: page.lines, rev: page.rev };
    let saved;
    try {
      saved = await api("PUT", "api/annotation/" + enc(id), body);
    } catch (e) {
      if (e.status !== 409) throw e;
      if (!confirm("This page was changed meanwhile, by your Claude or in another tab.\n\nOK: keep what is on the screen. Cancel: load the other version.")) {
        const other = await api("GET", "api/annotation/" + enc(id));
        setStatus(id, other.status);
        if (page === ann) show(id, other);
        throw new Error("Loaded the other version of this page.");
      }
      saved = await api("PUT", "api/annotation/" + enc(id), { ...body, rev: undefined });
    }
    // Keep `page.lines`: the text fields on screen write into those objects.
    Object.assign(page, { status: saved.status, rev: saved.rev, error: saved.error, note: saved.note, reviewed_by: saved.reviewed_by });
    setStatus(id, saved.status);
    if (page === ann) {
      savedEdits = mark;
      renderState();
      renderDirty();
    }
    renderList();
  };
  saving = saving.catch(() => {}).then(run);
  return saving;
}

async function go(step) {
  const list = visible();
  const k = list.findIndex((i) => i.id === current);
  const id = k < 0 ? list[0]?.id : list[k + step]?.id;
  if (id) await open(id);
  else toast(step > 0 ? "This is the last page in the list." : "This is the first page in the list.");
}

async function finish(status, message) {
  if (!ann) return;
  if (status === "reviewed") {
    if (!ann.lines.some((l) => l.text.trim())) return toast("Add the text of at least one line first, or skip this page.", { bad: true });
    const left = ann.lines.findIndex((l) => l.uncertain || !l.text.trim());
    if (left >= 0 && warnedReview !== current) {
      warnedReview = current;
      select(left, true);
      const n = ann.lines.filter((l) => l.uncertain || !l.text.trim()).length;
      return toast(`${plural(n, "line")} still need${n === 1 ? "s" : ""} checking or text. Press Mark as reviewed again to accept the page as it is.`, { ms: 6000 });
    }
  }
  const list = visible(), k = list.findIndex((i) => i.id === current);
  const next = list.slice(k + 1)[0]?.id, was = current;
  try {
    await save(status);
    warnedReview = null;
    const left = items.some((it) => ["todo", "auto", "error"].includes(it.status));
    toast(message + (next ? "" : left ? " This was the last page in the list." : " Every page is done. Now click Push to Hugging Face."), next ? {} : { ms: 6000 });
    if (next && current === was) await open(next);
  } catch (e) { complain(e); }
}

// ---------- undo ----------
const snapshot = () => JSON.stringify(ann.lines);
function remember(before) {
  undoStack.push(before);
  if (undoStack.length > 50) undoStack.shift();
  $("btnUndo").disabled = false;
}
function undo() {
  if (!undoStack.length) return;
  ann.lines = JSON.parse(undoStack.pop());
  selected = -1;
  touch();
  renderAll();
}

// ---------- the person's own Claude Code ----------
// open_page does not take the page that a person works on. A page that is only shown, without any line, is free for Claude.
const sayHere = () => api("POST", "api/here", { image: ann?.lines.length || isDirty() ? current : null }).catch(() => {});
setInterval(sayHere, 20000);

// Claude saved a draft, or another tab changed something: show it in the list, and on the screen if nothing is unsaved.
let refreshing = null;
onChange((what) => {
  if (what !== "pages") return;
  clearTimeout(refreshing);
  refreshing = setTimeout(() => showDrafted().catch(complain), 300);
});
async function showDrafted() {
  const top = $("list").scrollTop;
  await loadList();
  $("list").scrollTop = top;
  if (!current && items.length) return open(items[0].id);
  if (ink || !ann || isDirty()) return;
  if (!item(current)) {
    const next = items.find((i) => i.status === "auto") || items[0];
    if (next) return open(next.id);
    if ($("hubDialog").open) $("hubDialog").addEventListener("close", () => location.reload(), { once: true });      // the last page went to Hugging Face
    else location.reload();
    return;
  }
  const now = await api("GET", "api/annotation/" + enc(current));
  if (now.rev > ann.rev && now.image === current && !isDirty()) show(current, now);
}

let connected = null, relayOn = false, words = "", run = null;      // run: { ids: Set of the pages that wait for Claude, all }
onRelay((on) => { relayOn = on; renderClaude(); });
async function lookClaude() {
  try { connected = (await api("GET", "/api/connect")).connections.length > 0; } catch { return; }      // no internet: keep what was known
  renderClaude();
}
const isTodo = (it) => it.status === "todo";
const drafted = () => Math.min(run.all, run.ids.size - items.filter((it) => isTodo(it) && run.ids.has(it.id)).length);
function renderClaude() {
  const done = run ? drafted() : 0, over = !!run && done >= run.all;
  $("claudeChip").hidden = connected === null;
  $("claudeChip").classList.toggle("on", !!connected);
  $("claudeChipText").textContent = !connected ? "Connect Claude" : run && !over ? `Claude: ${fmt(done)} of ${fmt(run.all)}` : "Claude connected";
  $("claudeChip").title = connected ? "Your Claude Code is connected to Kraing" : "Your Claude Code is not connected yet";
  if (over && !run.told) { run.told = true; if (!$("claudeDialog").open) toast(`Claude is done: ${plural(run.all, "page")} to review.`, { ms: 6000 }); }
  if (!$("claudeDialog").open) return;
  $("claudeState").textContent = connected === null ? "Checking the connection…" : !connected ? "Your Claude Code is not connected yet."
    : over ? `Done: ${plural(run.all, "page")} drafted. Now review ${run.all === 1 ? "it" : "them"}.` : run ? `${fmt(done)} of ${plural(run.all, "page")} drafted.`
    : !relayOn ? "This page is connecting…" : "✓ Your Claude Code is connected.";
  $("claudeState").classList.toggle("fail", connected === false);
  $("claudeSay").hidden = !connected || over;
  $("claudeConnect").hidden = connected !== false;
  $("claudeRun").hidden = !connected || over;
  $("claudeRun").textContent = run ? "Open Claude again" : "Run";
  $("claudeReview").hidden = !over;
}
/** `ids`: the pages Claude may read; `say(n)`: the words for n of them. */
function askClaude(ids, say) {
  const many = $("claudeMany");
  run = null;
  $("claudeManyRow").hidden = ids.length === 1;
  $("claudeOf").textContent = `of ${plural(ids.length, "new page")}`;
  many.max = ids.length; many.value = Math.min(ids.length, 20);
  const count = () => Math.max(1, Math.min(ids.length, Math.round(+many.value) || 1));
  const write = () => {
    words = say(count());
    $("claudeText").textContent = words;
    $("claudeRun").href = "claude-cli://open?q=" + encodeURIComponent(words);      // starts Claude Code with these words
  };
  many.oninput = write;
  many.onchange = () => { many.value = count(); };
  write();
  const start = () => { if (!run && ids.every((id) => item(id)?.status === "todo")) run = { ids: new Set(ids), all: count() }; $("claudeManyRow").hidden = true; renderClaude(); };
  $("claudeRun").onclick = start;
  $("claudeCopy").onclick = () => navigator.clipboard.writeText(words).then(() => { start(); $("claudeCopy").textContent = "Copied"; setTimeout(() => ($("claudeCopy").textContent = "Copy"), 2000); }, complain);
  if (!$("claudeDialog").open) ask($("claudeDialog"));
  renderClaude();
  lookClaude();
}
$("claudeReview").onclick = () => {
  $("claudeDialog").close();
  $("filter").value = "auto";
  renderList();
  const first = items.find((it) => it.status === "auto" && run?.ids.has(it.id)) || items.find((it) => it.status === "auto");
  if (first) open(first.id);
};
window.addEventListener("focus", lookClaude);
lookClaude();
$("btnClaude").onclick = () => {
  if (run && drafted() < run.all) { ask($("claudeDialog")); return renderClaude(); }      // still working: show how far it is
  const ids = items.filter(isTodo).map((it) => it.id);
  if (!ids.length) return toast(items.length ? "Claude has read every page already." : "Upload pages first.");
  askClaude(ids, (n) => (n === 1 ? "Draft the next page in Kraing" : `Draft the next ${n} pages in Kraing, one after another, without asking me in between`));
};
async function draftPage() {
  if (!ann) return;
  try { if (isDirty()) await save(); } catch (e) { return complain(e); }
  const again = ann.lines.length > 0, id = current;
  askClaude([id], () => (again ? `Draft the page "${id}" in Kraing again and replace its lines` : `Draft the page "${id}" in Kraing`));
}
onStep((text) => { $("job").hidden = !text; $("jobText").textContent = text; });

// ---------- dialogs ----------
function ask(dialog) {
  dialog.returnValue = "";
  dialog.showModal();
}
for (const b of document.querySelectorAll("[data-close]")) b.onclick = () => b.closest("dialog").close();
$("btnKeys").onclick = () => ask($("keysDialog"));

// ---------- menu of Kraing (only inside the platform) ----------
// The same list as the menu of the other pages: a click on a tool opens or closes the list of its features.
$("btnMenu").onclick = async () => {
  const menu = $("menuDialog");
  try {
    if (!menu.childElementCount) {
      const [tools, { user }] = await Promise.all([api("GET", "/tools.json"), api("GET", "/api/auth/me")]);
      const may = (x) => !x.perm || user.permissions.includes(x.perm);
      const link = (cls, text, href) => Object.assign(document.createElement("a"), { className: cls, textContent: text, href });
      menu.replaceChildren(link("menu-top", "All tools", "/tools"), ...tools.filter(may).map((t) => {
        const box = document.createElement("details"), name = document.createElement("summary");
        name.textContent = t.name;
        box.open = t.id === "handwriting";
        box.append(name, ...t.features.filter(may).map((f) => link("menu-item", f.label, f.href)));
        return box;
      }));
    }
    for (const a of menu.querySelectorAll("a"))
      a.toggleAttribute("aria-current", !!$("filter").value && a.search === "?show=" + $("filter").value);
    menu.showModal();
  } catch (e) { complain(e); }
};
$("menuDialog").onclick = async (e) => {
  if (e.target === $("menuDialog")) return $("menuDialog").close();  // beside the menu
  const a = e.target.closest("a");
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  $("menuDialog").close();
  try {
    if (a.pathname === "/handwriting") return await followLink(a.search);
    if (isDirty()) await save();
    location.href = a.href;
  } catch (err) { complain(err); }
};
/** ?show=reviewed shows only those pages, ?open=upload opens that window. */
async function followLink(search) {
  const link = new URLSearchParams(search), show = link.get("show"), start = MENU_LINK[link.get("open")];
  if (start) return $(start).click();
  if (!STATUS_NAME[show]) return;
  $("filter").value = show;
  $("search").value = "";
  const fits = items.filter((i) => i.status === show), first = fits[0];
  if (!first) toast(`No pages here: ${STATUS_NAME[show].toLowerCase()}.`);
  else if (item(current)?.status !== show) await open(first.id);
  renderList();
}

// ---------- upload ----------
// One row per chosen file: { file, state: "wait" | "read" | "done" | "bad", text, notes }
let uploading = false, picked = [];
const UPLOAD_LIMIT = 1e9;
const kindOf = (name) => (/\.(jpe?g|png|webp|bmp|tiff?|pdf|zip)$/i.exec(name)?.[1] || "").toLowerCase();
const sizeText = (n) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`);

function refusal(f) {
  if (!f.size || !/\.[^.]+$/.test(f.name)) return "This is a folder or an empty file. Put a folder in a ZIP file first";
  if (/^(heic|heif)$/i.test(f.name.split(".").pop())) return "iPhone HEIC photo. Save it as JPG first";
  if (!kindOf(f.name)) return "Only photos (JPG, PNG, WEBP, BMP, TIFF), PDF and ZIP can be added";
  if (f.size > UPLOAD_LIMIT) return "Larger than 1 GB. Split it into smaller files";
  return "";
}
function dropRows(rows) {
  for (const u of rows) { if (u.url) URL.revokeObjectURL(u.url); u.row?.remove(); }
  picked = picked.filter((u) => !rows.includes(u));
}
function pickFiles(files) {
  if (uploading) return;
  dropRows(picked.filter((u) => u.state === "done" || u.state === "bad"));
  for (const file of files) {
    if (picked.some((u) => u.file.name === file.name && u.file.size === file.size && u.file.lastModified === file.lastModified)) continue;
    const why = refusal(file);
    const u = { file, state: why ? "bad" : "wait", text: why || sizeText(file.size), notes: [] };
    picked.push(u);
    makeRow(u);
  }
  renderUpload();
}
function makeRow(u) {
  const el = (tag, cls, text = "") => Object.assign(document.createElement(tag), { className: cls, textContent: text });
  const kind = kindOf(u.file.name);
  u.row = el("li", "up-row");
  const pic = el("span", "up-pic", (kind || "?").toUpperCase());
  if (u.state !== "bad" && !["pdf", "zip", "tif", "tiff"].includes(kind)) {
    const img = new Image();
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.onerror = () => img.remove();
    img.src = u.url = URL.createObjectURL(u.file);
    pic.append(img);
  }
  const main = el("div", "up-main");
  u.says = el("small", "up-says");
  u.bar = el("progress", "up-bar");
  u.bar.setAttribute("aria-label", `Progress of ${u.file.name}`);
  u.list = el("ul", "up-notes");
  main.append(el("b", "up-name", u.file.name), u.says, u.bar, u.list);
  u.del = el("button", "up-x", "✕");
  u.del.type = "button";
  u.del.title = "Remove from the list";
  u.del.setAttribute("aria-label", `Remove ${u.file.name} from the list`);
  u.del.onclick = () => { dropRows([u]); renderUpload(); $("uploadFiles").focus(); };
  u.row.append(pic, main, u.del);
  $("uploadList").append(u.row);
}
function renderRow(u) {
  u.row.dataset.state = u.state;
  u.says.textContent = u.text;
  u.bar.hidden = u.state !== "read";
  u.del.hidden = uploading || u.sent;
  u.list.hidden = !u.notes.length;
  if (u.list.childElementCount !== u.notes.length)
    u.list.replaceChildren(...u.notes.map((n) => Object.assign(document.createElement("li"), { textContent: n })));
}
function renderUpload(summary = "") {
  picked.forEach(renderRow);
  const wait = picked.filter((u) => u.state === "wait");
  const size = wait.reduce((n, u) => n + u.file.size, 0);
  $("uploadList").hidden = $("uploadFoot").hidden = !picked.length;
  $("uploadDrop").classList.toggle("small", picked.length > 0);
  $("uploadDrop").hidden = uploading;
  $("uploadGo").disabled = !wait.length || uploading;
  $("uploadGo").hidden = !!summary;
  $("uploadGo").textContent = uploading ? "Adding…" : wait.length ? `Add ${plural(wait.length, "file")}` : "Add";
  $("uploadDraft").hidden = !summary || !picked.some((u) => u.added);
  $("uploadText").textContent = summary || (uploading ? "You can close this window. Keep the page open." : wait.length ? `${sizeText(size)} in all` : "");
}
$("btnUpload").onclick = () => { if (!uploading && !picked.length) renderUpload(); ask($("uploadDialog")); };
$("uploadFiles").onchange = () => { pickFiles([...$("uploadFiles").files]); $("uploadFiles").value = ""; };
$("uploadDialog").addEventListener("close", () => { if (!uploading) { dropRows(picked); renderUpload(); } });
$("uploadDraft").onclick = () => { $("uploadDialog").close(); $("btnClaude").click(); };
$("uploadForm").onsubmit = async (e) => {
  e.preventDefault();
  const todo = picked.filter((u) => u.state === "wait");
  if (uploading || !todo.length) return;
  uploading = true;
  renderUpload();
  let added = [], same = 0, updated = 0, bad = picked.filter((u) => u.state === "bad").length;
  for (const u of todo) {  // one after another: a big file must not fill the memory
    u.sent = true;
    u.state = "read";
    u.text = "Adding pages…";
    renderRow(u);
    if ($("uploadDialog").open) u.row.scrollIntoView({ block: "nearest" });
    const short = (t) => {
      if (t.startsWith(u.file.name + ": ")) t = t.slice(u.file.name.length + 2);
      return t[0].toUpperCase() + t.slice(1);
    };
    try {
      const r = await addFile(u.file, u.file.name, (n) => { u.text = `Adding pages… ${fmt(n)}`; renderRow(u); });
      u.added = r.added.length;
      added.push(...r.added);
      same += r.duplicates;
      updated += r.updated;
      u.notes = r.problems.map(short);
      u.text = [r.added.length && `${plural(r.added.length, "page")} added`, r.updated && `${plural(r.updated, "page")} updated`,
                r.duplicates && (r.added.length ? `${fmt(r.duplicates)} already there` : "You already have this")].filter(Boolean).join(", ");
      u.state = u.added || r.updated || r.duplicates ? "done" : "bad";
      if (!u.text) u.text = u.notes.length === 1 ? u.notes.pop() : "Nothing was added";
    } catch (err) { u.state = "bad"; u.text = short(err.message); }
    if (u.state === "bad" || u.notes.length) bad++;
    renderRow(u);
  }
  uploading = false;
  const text = (added.length ? `${plural(added.length, "page")} added.` : "No new pages were added.") +
    (updated ? ` ${plural(updated, "page")} updated from the work file.` : "") +
    (same ? ` ${plural(same, "page")} left out, because you already have the same image.` : "") +
    (bad ? ` ${plural(bad, "file")} had a problem.` : "");
  renderUpload(text);
  if (!$("uploadDialog").open) toast(text + (bad ? " Click Upload to see it." : ""), { bad: bad > 0, ms: 6000 });
  try {
    await loadList();
    if (current) $("pageName").textContent = `Page ${item(current)?.n ?? ""}`;
    else if (added.length) await open(added[0]);
  } catch (err) { complain(err); }
};
// files can be dropped anywhere in the app: the upload window opens with them
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
const mayDrop = () => !uploading && ($("uploadDialog").open || !document.querySelector("dialog[open]"));
window.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = mayDrop() ? "copy" : "none";
  $("uploadDrop").classList.toggle("over", mayDrop());
});
window.addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("uploadDrop").classList.remove("over"); });
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();  // or the file would replace the app in this tab
  $("uploadDrop").classList.remove("over");
  if (!mayDrop()) return;
  pickFiles([...e.dataTransfer.files]);
  if (!$("uploadDialog").open) ask($("uploadDialog"));
});

$("btnExport").onclick = () => ask($("exportDialog"));
$("exportDialog").addEventListener("close", async () => {
  const d = $("exportDialog");
  if (d.returnValue !== "ok") return;
  const scope = d.querySelector('input[name="scope"]:checked').value;
  try {
    if (isDirty()) await save();
    const r = await api("POST", scope === "work" ? "api/work" : "api/export?include_auto=" + (scope === "all"));
    if (scope === "work") toast(`Saved as ${r.name} in your downloads.`, { ms: 7000 });
    else if (r.lines) toast(`Exported ${plural(r.lines, "line")} from ${plural(r.pages, "page")}. ${r.name} is in your downloads.`, { ms: 7000 });
    else toast("Nothing to export yet: no page is marked reviewed.", { bad: true });
  } catch (e) { complain(e); }
});

// ---------- pages that do not belong in the dataset ----------
$("btnMove").onclick = () => { if (ann) ask($("moveDialog")); };
$("moveDialog").addEventListener("close", async () => {
  const d = $("moveDialog"), id = current;
  if (d.returnValue !== "ok") return;
  try {
    if (isDirty()) await save();
    const list = visible(), k = list.findIndex((i) => i.id === id);
    const next = (list[k + 1] || list[k - 1] || items.find((i) => i.id !== id))?.id;
    await api("POST", "api/move-out/" + enc(id), { folder: d.querySelector('input[name="folder"]:checked').value });
    await loadList();
    if (!next) return location.reload();  // that was the only page
    if (current === id) await open(next);
    toast("Page moved out. You can bring it back under Moved-out pages.");
  } catch (e) { complain(e); }
});

let removed = [];
$("btnRemoved").onclick = async () => {
  try {
    removed = (await api("GET", "api/removed")).items;
    $("removedNote").textContent = "";
    renderRemoved();
    ask($("removedDialog"));
  } catch (e) { complain(e); }
};
$("removedFolder").onchange = () => { $("removedNote").textContent = ""; renderRemoved(); };
function renderRemoved() {
  const list = removed.filter((r) => r.folder === $("removedFolder").value);
  const mine = (renderRemoved._n = {}), waiting = [];
  $("removedList").replaceChildren(...list.map((r) => {
    const li = document.createElement("li"), im = document.createElement("img"), b = document.createElement("button");
    const name = r.id.split("/").pop();
    waiting.push(async () => { im.src = await thumbUrl(r.id); });
    im.alt = im.title = name;
    b.className = "btn";
    b.textContent = "Bring back";
    b.setAttribute("aria-label", `Bring back ${name}`);
    b.onclick = async () => {
      b.disabled = true;
      try {
        const back = await api("POST", "api/bring-back/" + enc(r.id));
        removed = removed.filter((x) => x !== r);
        li.remove();
        await loadList();
        if (!current) await open(back.id);
        $("removedNote").textContent = `${name} is back as page ${item(back.id)?.n}.`;
      } catch (e) {
        b.disabled = false;
        $("removedNote").textContent = e.message;
      }
    };
    li.append(im, b);
    return li;
  }));
  (async () => { for (const f of waiting) { if (mine !== renderRemoved._n) return; await f().catch(() => {}); } })();  // there can be hundreds
  if (!list.length) $("removedNote").textContent = "No pages here.";
}

// ---------- Hugging Face ----------
function hubStep(id) {
  for (const s of ["hubWait", "hubSignIn", "hubForm", "hubDone"]) $(s).hidden = s !== id;
}
async function hubCheck() {
  hubStep("hubWait");
  $("hubError").hidden = true;
  try {
    if (isDirty()) await save();
    const h = await api("GET", "api/hub");
    if (!h.signed_in) {
      $("hubReason").textContent = h.reason;
      return hubStep("hubSignIn");
    }
    $("hubReady").textContent = h.ready.lines
      ? `Signed in as ${h.name}. Ready to push: ${plural(h.ready.lines, "line")} from ${plural(h.ready.pages, "reviewed page")}.`
      : `Signed in as ${h.name}. Nothing to push yet: mark at least one page as reviewed first.`;
    if (!$("hubRepo").value) $("hubRepo").value = h.repo || h.name + "/";
    $("hubPush").dataset.empty = h.ready.lines ? "" : "1";
    hubSync();
    hubStep("hubForm");
  } catch (e) {
    $("hubDialog").close();
    complain(e);
  }
}
const isPublic = () => $("hubForm").elements.vis.value === "public";
function hubSync() {
  $("hubConsentRow").hidden = !isPublic();
  $("hubPush").textContent = isPublic() ? "Publish to everyone" : "Push privately";
  $("hubCheck").disabled = !!$("hubPush").dataset.empty;
  $("hubPush").disabled = !!$("hubPush").dataset.empty || (isPublic() && !$("hubConsent").checked);
}
$("btnHub").onclick = () => {
  if (!$("hubPush").dataset.busy) {  // always start from the safe choice
    $("hubForm").elements.vis.value = "private";
    $("hubConsent").checked = false;
    $("hubChecked").hidden = true;
    hubCheck();
  }
  ask($("hubDialog"));
};
$("hubRetry").onclick = hubCheck;
$("hubChange").onclick = () => {
  $("hubReason").textContent = "Paste the token key you want to use from now on.";
  hubStep("hubSignIn");
};
$("hubTokenForm").onsubmit = async (e) => {
  e.preventDefault();
  const b = $("hubTokenSave");
  $("hubTokenError").hidden = true;
  b.disabled = true;
  b.textContent = "Checking…";
  try {
    await api("POST", "api/hub/token", { token: $("hubToken").value });
    $("hubToken").value = "";
    $("hubRepo").value = "";  // the new token may belong to another account
    await hubCheck();
  } catch (err) {
    $("hubTokenError").textContent = err.message;
    $("hubTokenError").hidden = false;
  } finally {
    b.disabled = false;
    b.textContent = "Save token";
  }
};
$("hubForm").onchange = hubSync;
$("hubCheck").onclick = async () => {
  const b = $("hubCheck"), push = $("hubPush");
  $("hubError").hidden = $("hubChecked").hidden = true;
  b.disabled = push.disabled = true;
  push.dataset.busy = "1";
  b.textContent = "Checking…";
  try {
    const r = await api("POST", "api/hub/check", { repo_id: $("hubRepo").value });
    $("hubCheckText").textContent = r.lines
      ? `Ready to add: ${plural(r.lines, "line")} from ${plural(r.pages, "page")}, into ${r.files.map((f) => f.split("/").pop()).join(" and ")} (${(r.bytes / 1e6).toFixed(1)} MB after the push).`
      : "Nothing new to add to this dataset.";
    $("hubNotes").replaceChildren(...r.notes.map((n) => Object.assign(document.createElement("li"), { textContent: n })));
    $("hubReadme").textContent = r.readme;
    $("hubChecked").hidden = false;
  } catch (err) {
    $("hubError").textContent = err.message;
    $("hubError").hidden = false;
  } finally {
    delete push.dataset.busy;
    b.textContent = "Check first";
    hubSync();
  }
};
$("hubForm").onsubmit = async (e) => {
  e.preventDefault();
  const b = $("hubPush");
  if (b.disabled) return;
  const body = { repo_id: $("hubRepo").value, private: !isPublic(), confirm_public: isPublic() && $("hubConsent").checked, keep: !$("hubRemove").checked };
  $("hubError").hidden = true;
  b.disabled = true;
  b.dataset.busy = "1";
  $("hubCheck").disabled = true;
  b.textContent = "Uploading…";
  try {
    const r = await api("POST", "api/hub/push", body);
    $("hubDoneText").textContent = `${!r.lines ? "Nothing new to add" : r.private ? "Pushed privately" : "Published"}: ${plural(r.lines, "line")} from ${plural(r.pages, "page")}. The dataset has ${plural(r.all, "line")} in ${plural(r.files, "Parquet file")} now.${r.removed ? ` ${plural(r.removed, "page")} removed from this browser.` : ""}`;
    $("hubLink").href = r.url;
    $("hubLink").textContent = r.url;
    hubStep("hubDone");
    if (!$("hubDialog").open) toast($("hubDoneText").textContent);
  } catch (err) {
    $("hubError").textContent = err.message;
    $("hubError").hidden = false;
    if (!$("hubDialog").open) complain(err);
  } finally {
    delete b.dataset.busy;
    hubSync();
  }
};

// ---------- the sheet ----------
function renderState() {
  if (!ann) return;
  const n = ann.lines.length, unsure = ann.lines.filter((l) => l.uncertain).length;
  const p = $("pageState"), b = document.createElement("b");
  b.textContent = STATUS_NAME[ann.status];
  p.replaceChildren(b, `${ann.status === "reviewed" && ann.reviewed_by ? ` by ${ann.reviewed_by}` : ""}, ${plural(n, "line")} `);
  if (unsure) {
    const s = document.createElement("span");
    s.className = "to-check";
    s.textContent = `${unsure} to check`;
    p.append(s);
  }
  if (ann.note) {
    const s = document.createElement("span");
    s.className = "also-here";
    s.textContent = ann.note + " Click Move out if that is right.";
    p.append(s);
  }
  if (ann.error) {
    const f = document.createElement("span");
    f.className = "fail";
    f.textContent = ann.error;
    p.append(f);
  }
  $("btnAuto").textContent = n ? "Run Claude again" : "Run Claude";
  $("btnAuto").hidden = n === 0;
  $("btnSort").disabled = n < 2;
  $("btnCheckAll").hidden = !unsure;
  $("btnUndo").disabled = !undoStack.length;
}

const cropKey = () => current + JSON.stringify(ann.lines.map((l) => [l.bbox, !!l.plain, l.marks || []]));

// Ask for the cleaned line images shortly after the last change to the boxes.
function requestCrops() {
  clearTimeout(requestCrops._t);
  if (!ann?.lines.length || clean.key === cropKey()) return void ($("cropNote").hidden = true);
  requestCrops._t = setTimeout(async () => {
    if (drag) return requestCrops();
    const key = cropKey(), slow = setTimeout(() => { $("cropNote").hidden = false; }, 1500);
    try {
      const r = await api("POST", "api/crops/" + enc(current), { lines: ann.lines.map((l) => ({ ...l, text: "" })) });
      const images = await Promise.all(r.crops.map(async (src) => { const im = new Image(); im.src = src; await im.decode(); URL.revokeObjectURL(src); return im; }));
      if (key !== cropKey()) return;  // changed again meanwhile; a newer request is on its way
      clean = { key, images, places: r.places, views: r.views };
      ann.lines.forEach((_, i) => refreshCrop(i));
      inkReady();
    } catch (e) {
      if (ink) $("inkNote").textContent = e.message;  // the dialog covers the toast
      else complain(e);
    } finally {
      clearTimeout(slow);
      if (ann && key === cropKey()) $("cropNote").hidden = true;       // otherwise the newer request hides it
    }
  }, 300);
}

function drawCrop(c, i) {
  const ready = clean.key === cropKey() && clean.images[i];
  c.classList.toggle("rough", !ready);
  if (ready) {
    c.width = ready.naturalWidth;
    c.height = ready.naturalHeight;
    c.getContext("2d").drawImage(ready, 0, 0);
    return;
  }
  if (!img.naturalWidth) return;
  const bbox = ann.lines[i].bbox;
  const [x1, y1, x2, y2] = bbox;
  const w = Math.max(1, x2 - x1), h = Math.max(1, y2 - y1), k = Math.min(1, 1600 / w);
  c.width = Math.max(1, Math.round(w * k));
  c.height = Math.max(1, Math.round(h * k));
  c.getContext("2d").drawImage(img, x1, y1, w, h, 0, 0, c.width, c.height);
}

function autosize(ta) {
  ta.style.height = "auto";
  ta.style.height = ta.scrollHeight + 1 + "px";
}
const autosizeAll = () => $("lines").querySelectorAll("textarea").forEach(autosize);

function renderLines() {
  if (ink && ann.lines[ink.i] !== ink.line) $("inkDialog").close();  // the lines were replaced
  const ol = $("lines");
  const frag = document.createDocumentFragment();
  ann.lines.forEach((l, i) => {
    const li = document.createElement("li");
    li.className = "line" + (i === selected ? " sel" : "");

    const no = document.createElement("div");
    no.className = "line-no";
    no.append(String(i + 1));
    if (l.uncertain) {
      const flag = document.createElement("button");
      flag.className = "flag";
      flag.textContent = "Check";
      flag.title = "Claude was unsure about this line. Click when you have checked it.";
      flag.setAttribute("aria-label", `Line ${i + 1} is checked`);
      flag.onclick = () => { remember(snapshot()); l.uncertain = false; flag.remove(); touch(); renderState(); draw(); };
      no.append(flag);
    }

    const body = document.createElement("div");
    const crop = document.createElement("canvas");
    crop.className = "crop";
    crop.setAttribute("aria-hidden", "true");
    crop.onclick = () => select(i, true);
    drawCrop(crop, i);

    const ta = document.createElement("textarea");
    ta.value = l.text;
    ta.lang = "km";
    ta.rows = 1;
    ta.maxLength = 5000;
    ta.spellcheck = false;
    ta.placeholder = "Type what this line says";
    ta.setAttribute("aria-label", `Text of line ${i + 1}`);
    ta.oninput = () => {
      if (/[\r\n]/.test(ta.value)) ta.value = ta.value.replace(/[\r\n]+/g, " ");  // pasted text
      l.text = ta.value;
      touch();
      autosize(ta);
    };
    ta.onkeydown = (e) => {
      if (e.key !== "Enter" || e.ctrlKey || e.isComposing) return;
      e.preventDefault();
      if (ann.lines[i + 1]) select(i + 1, true);
    };
    ta.onfocus = () => { if (selected !== i) select(i, false); };
    body.append(crop, ta);

    const del = document.createElement("button");
    del.className = "del";
    del.textContent = "×";
    del.title = "Delete line";
    del.setAttribute("aria-label", `Delete line ${i + 1}`);
    del.onclick = () => removeLine(i);

    const plain = document.createElement("button");
    plain.className = "plain";
    plain.textContent = "Full box";
    plain.title = "Use the full box from the photo for this line, if the cleaned image lost part of a letter";
    plain.setAttribute("aria-label", `Use the full box for line ${i + 1}`);
    plain.setAttribute("aria-pressed", String(!!l.plain));
    plain.onclick = () => {
      remember(snapshot());
      l.plain = !l.plain;
      plain.setAttribute("aria-pressed", String(l.plain));
      touch();
      refreshCrop(i);
    };

    const fix = document.createElement("button");
    fix.className = "fix";
    fix.innerHTML = ERASER;
    fix.title = "Remove ink from this image, or bring back ink that was removed by mistake";
    fix.setAttribute("aria-label", `Remove or bring back ink in line ${i + 1}`);
    fix.classList.toggle("on", !!l.marks?.length);
    fix.onclick = () => { select(i, false); openInk(i); };

    const tools = document.createElement("div");
    tools.className = "line-tools";
    tools.append(del, fix, plain);
    li.append(no, body, tools);
    frag.append(li);
  });
  ol.replaceChildren(frag);
  $("empty").hidden = ann.lines.length > 0;
  ol.hidden = ann.lines.length === 0;
  autosizeAll();
  requestCrops();
}

function select(i, focusText) {
  selected = i;
  [...$("lines").children].forEach((li, k) => li.classList.toggle("sel", k === i));
  const li = $("lines").children[i];
  if (li) {
    if (matchMedia("(min-width: 821px)").matches) li.scrollIntoView({ block: "nearest" });
    if (focusText) li.querySelector("textarea").focus();
    if (!drag) revealBox(ann.lines[i].bbox);
  }
  draw();
}

// When zoomed in, bring the selected box into view on the mat.
function revealBox([x1, y1, x2, y2]) {
  const w = $("canvasWrap");
  if (canvas.width > w.clientWidth) w.scrollLeft = canvas.offsetLeft - w.offsetLeft + x1 * scale - 40;
  if (canvas.height > w.clientHeight) w.scrollTop = ((y1 + y2) / 2) * scale - w.clientHeight / 2;
}

function refreshCrop(i) {
  const c = $("lines").children[i]?.querySelector(".crop");
  if (c) drawCrop(c, i);
  requestCrops();
}

function removeLine(i) {
  remember(snapshot());
  ann.lines.splice(i, 1);
  selected = -1;
  touch();
  renderAll();
  toast(`Deleted line ${i + 1}. Undo brings it back.`);
}

// ---------- remove ink, or bring it back ----------
const ERASER = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 20 3.6 15.1a1.5 1.5 0 0 1 0-2.1l9.4-9.4a1.5 1.5 0 0 1 2.1 0l5.3 5.3a1.5 1.5 0 0 1 0 2.1L11.5 20zM8 8.6l7.4 7.4M8 20h13"/></svg>';
const inkCanvas = $("inkCanvas");
// The line being changed: i, line, before (page, for undo), base (picture without the newest strokes),
// view (its area on the page), scale, shown (strokes already in base), stroke (being drawn), at (pointer)
let ink = null;

function openInk(i) {
  ink = { i, line: ann.lines[i], before: snapshot(), marks: JSON.stringify(ann.lines[i].marks || []),
          base: null, view: null, scale: 1, shown: 0, stroke: null, at: null };
  $("inkTitle").textContent = `Line ${i + 1}: remove or bring back ink`;
  $("inkForm").elements.brush.value = "erase";
  $("inkNote").textContent = "Preparing the image…";
  inkCanvas.width = inkCanvas.height = 1;
  inkButtons();
  $("inkDialog").showModal();
  if (clean.key === cropKey()) inkReady();
  else requestCrops();
}

function inkButtons() {
  $("inkUndo").disabled = $("inkReset").disabled = !ink?.line.marks?.length;
}
const inkErases = () => $("inkForm").elements.brush.value === "erase";
const inkRadius = () => {
  const b = ink.line.bbox;
  return Math.max(1, Math.min(1000, Math.round((b[3] - b[1]) * $("inkSize").valueAsNumber / 100)));
};

// The server's image of the line, with everything that was left out of it shown in red.
function inkReady() {
  if (!ink || clean.key !== cropKey() || !clean.images[ink.i]) return;
  const view = clean.views[ink.i], [px1, py1, px2, py2] = clean.places[ink.i];
  const vw = view[2] - view[0], vh = view[3] - view[1];
  const s = Math.min(4, 8000 / vw, Math.max($("inkWrap").clientWidth / vw, 240 / vh));
  const w = Math.round(vw * s), h = Math.round(vh * s);
  const layer = () => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c.getContext("2d", { willReadFrequently: true });
  };
  const photo = layer(), out = layer();
  photo.drawImage(img, view[0], view[1], vw, vh, 0, 0, w, h);
  out.drawImage(photo.canvas, 0, 0);
  const x1 = Math.round((px1 - view[0]) * s), y1 = Math.round((py1 - view[1]) * s);
  const x2 = Math.round((px2 - view[0]) * s), y2 = Math.round((py2 - view[1]) * s);
  out.drawImage(clean.images[ink.i], x1, y1, x2 - x1, y2 - y1);
  const a = photo.getImageData(0, 0, w, h), b = out.getImageData(0, 0, w, h), p = a.data, q = b.data;
  for (let y = 0, k = 0; y < h; y++)
    for (let x = 0; x < w; x++, k += 4) {
      if (x < x1 || x >= x2 || y < y1 || y >= y2)
        for (let c = 0; c < 3; c++) q[k + c] = 170 + p[k + c] / 3;  // outside the image: pale
      else if (Math.abs(p[k] - q[k]) + Math.abs(p[k + 1] - q[k + 1]) + Math.abs(p[k + 2] - q[k + 2]) > 60) {
        q[k] = 235; q[k + 1] = 140; q[k + 2] = 130;
      }
    }
  out.putImageData(b, 0, 0);
  Object.assign(ink, { base: out.canvas, view, scale: s, shown: ink.line.marks?.length || 0 });
  if (inkCanvas.width !== w || inkCanvas.height !== h) {
    inkCanvas.width = w;
    inkCanvas.height = h;
  }
  $("inkNote").textContent = "";
  inkDraw();
}

function inkDraw() {
  if (!ink?.base) return;
  const c = inkCanvas.getContext("2d"), s = ink.scale, [vx, vy] = ink.view;
  c.drawImage(ink.base, 0, 0);
  c.lineCap = c.lineJoin = "round";
  // strokes the server has not worked into the image yet
  for (const m of [...(ink.line.marks || []).slice(ink.shown), ...(ink.stroke ? [ink.stroke] : [])]) {
    c.strokeStyle = m.erase ? "rgba(179, 38, 30, .45)" : "rgba(29, 122, 102, .45)";
    c.lineWidth = 2 * m.r * s;
    c.beginPath();
    m.points.forEach(([x, y]) => c.lineTo((x - vx) * s, (y - vy) * s));
    c.lineTo((m.points.at(-1)[0] - vx) * s + 0.01, (m.points.at(-1)[1] - vy) * s);  // so that one point shows too
    c.stroke();
  }
  if (ink.at) {
    c.strokeStyle = inkErases() ? COLORS.erase : COLORS.line;
    c.lineWidth = 2;
    c.beginPath();
    c.arc((ink.at[0] - vx) * s, (ink.at[1] - vy) * s, inkRadius() * s, 0, 7);
    c.stroke();
  }
}

function inkPos(e) {
  const r = inkCanvas.getBoundingClientRect();
  return [Math.round((e.clientX - r.left) / ink.scale + ink.view[0]), Math.round((e.clientY - r.top) / ink.scale + ink.view[1])];
}
function inkChanged() {
  touch();
  inkButtons();
  inkDraw();
  $("inkNote").textContent = "Updating the image…";
  if (clean.key === cropKey()) inkReady();  // back to what is already shown
  else refreshCrop(ink.i);
}
inkCanvas.addEventListener("pointerdown", (e) => {
  if (!ink?.base || e.button !== 0 || ink.stroke) return;
  if ((ink.line.marks?.length || 0) >= 500) return void ($("inkNote").textContent = "This line has the most strokes it can hold. Undo some first.");
  inkCanvas.setPointerCapture(e.pointerId);
  ink.at = inkPos(e);
  ink.stroke = { erase: inkErases(), r: inkRadius(), points: [ink.at] };
  inkDraw();
});
inkCanvas.addEventListener("pointermove", (e) => {
  if (!ink?.base) return;
  ink.at = inkPos(e);
  if (ink.stroke) {
    const p = ink.stroke.points, [x, y] = p.at(-1);
    if (p.length < 5000 && Math.hypot(ink.at[0] - x, ink.at[1] - y) >= Math.max(1, ink.stroke.r / 4)) p.push(ink.at);
  }
  inkDraw();
});
inkCanvas.addEventListener("pointerup", () => {
  if (!ink?.stroke) return;
  (ink.line.marks ||= []).push(ink.stroke);
  ink.stroke = null;
  inkChanged();
});
inkCanvas.addEventListener("pointercancel", () => { if (ink) { ink.stroke = null; inkDraw(); } });
inkCanvas.addEventListener("pointerleave", () => { if (ink && !ink.stroke) { ink.at = null; inkDraw(); } });

function inkUndo() {
  if (!ink?.line.marks?.length || ink.stroke) return;
  ink.line.marks.pop();
  ink.shown = Math.min(ink.shown, ink.line.marks.length);
  inkChanged();
}
$("inkForm").onsubmit = (e) => e.preventDefault();
$("inkUndo").onclick = inkUndo;
$("inkReset").onclick = () => { ink.line.marks = []; ink.shown = 0; inkChanged(); };
$("inkDialog").addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); inkUndo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") e.preventDefault();
});
$("inkDialog").addEventListener("close", () => {
  const { i, line, before, marks } = ink;
  ink = null;
  if (ann.lines[i] !== line) return;
  if (JSON.stringify(line.marks || []) !== marks) remember(before);  // one page undo takes back the whole visit
  $("lines").children[i]?.querySelector(".fix").classList.toggle("on", !!line.marks?.length);
  refreshCrop(i);
});

// ---------- photo & boxes ----------
function fit() {
  const wrap = $("canvasWrap"), css = getComputedStyle(wrap);
  const w = wrap.clientWidth - 2 * parseFloat(css.paddingLeft), h = wrap.clientHeight - 2 * parseFloat(css.paddingTop);
  scale = Math.max(0.02, Math.min(w / img.naturalWidth, h / img.naturalHeight, 3));
  fitMode = true;
}
function zoom(f) {
  // browsers refuse canvases beyond roughly 16,000 px a side
  const max = Math.min(8, 12000 / Math.max(img.naturalWidth, img.naturalHeight, 1));
  scale = Math.max(0.05, Math.min(scale * f, max));
  fitMode = false;
  draw();
  if (selected >= 0) revealBox(ann.lines[selected].bbox);
}

function draw() {
  if (!img.naturalWidth || !ann) return;
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  $("zoomLbl").textContent = Math.round(scale * 100) + "%";
  ctx.font = "600 12px 'Kantumruy Pro', system-ui, sans-serif";
  const order = ann.lines.map((_, i) => i).filter((i) => i !== selected);
  if (selected >= 0) order.push(selected);  // on top of its neighbours
  for (const i of order) {
    const l = ann.lines[i], sel = i === selected;
    const [x1, y1, x2, y2] = l.bbox.map((v) => v * scale);
    const color = sel ? COLORS.pen : l.uncertain ? COLORS.check : COLORS.line;
    ctx.lineWidth = sel ? 3 : 1.5;
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
    // number tab left of the box, or inside it when the box touches the edge
    const label = String(i + 1), tw = ctx.measureText(label).width + 8, tx = Math.max(0, x1 - tw);
    ctx.fillRect(tx, y1, tw, 16);
    if (sel)
      for (const [hx, hy] of [[x1, y1], [x2, y1], [x1, y2], [x2, y2]])
        ctx.fillRect(hx - HANDLE / 2, hy - HANDLE / 2, HANDLE, HANDLE);
    ctx.fillStyle = "#fff";
    ctx.fillText(label, tx + 4, y1 + 12);
  }
  if (drag?.mode === "new") {
    const [x1, y1, x2, y2] = drag.box.map((v) => v * scale);
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = COLORS.pen;
    ctx.lineWidth = 2;
    ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
    ctx.setLineDash([]);
  }
}

function pos(e) {
  const r = canvas.getBoundingClientRect();
  return [(e.clientX - r.left) / scale, (e.clientY - r.top) / scale];
}
function hit([x, y]) {
  const tol = HANDLE / scale;
  if (selected >= 0) {
    const [x1, y1, x2, y2] = ann.lines[selected].bbox;
    for (const [cx, cy, c] of [[x1, y1, "nw"], [x2, y1, "ne"], [x1, y2, "sw"], [x2, y2, "se"]])
      if (Math.abs(x - cx) <= tol && Math.abs(y - cy) <= tol) return { i: selected, corner: c };
  }
  // prefer the smallest box under the pointer: on dense pages boxes overlap
  let best = null, bestArea = Infinity;
  ann.lines.forEach((l, i) => {
    const [x1, y1, x2, y2] = l.bbox;
    const a = (x2 - x1) * (y2 - y1);
    if (x >= x1 && x <= x2 && y >= y1 && y <= y2 && a < bestArea) { best = { i }; bestArea = a; }
  });
  return best;
}
const clampX = (v) => Math.max(0, Math.min(Math.round(v), ann.width));
const clampY = (v) => Math.max(0, Math.min(Math.round(v), ann.height));

canvas.addEventListener("pointerdown", (e) => {
  if (!ann || e.button !== 0 || drag) return;
  document.activeElement?.blur();  // so arrow keys move the box, not the text cursor
  const p = pos(e), h = hit(p), before = snapshot();
  if (h?.corner) drag = { mode: "resize", i: h.i, corner: h.corner, before };
  else if (h) {
    drag = { mode: "move", i: h.i, start: p, orig: [...ann.lines[h.i].bbox], before };
    select(h.i, false);
  } else {
    drag = { mode: "new", start: p, box: [p[0], p[1], p[0], p[1]], before };
    select(-1, false);
  }
  draw();
});
window.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const [x, y] = pos(e);
  if (drag.mode === "new") drag.box = [drag.start[0], drag.start[1], x, y];
  else if (drag.mode === "move") {
    const [x1, y1, x2, y2] = drag.orig, w = x2 - x1, h = y2 - y1;
    const nx = Math.max(0, Math.min(x1 + x - drag.start[0], ann.width - w));
    const ny = Math.max(0, Math.min(y1 + y - drag.start[1], ann.height - h));
    ann.lines[drag.i].bbox = [Math.round(nx), Math.round(ny), Math.round(nx + w), Math.round(ny + h)];
  } else {
    const b = ann.lines[drag.i].bbox;
    if (drag.corner.includes("w")) b[0] = clampX(x); else b[2] = clampX(x);
    if (drag.corner.includes("n")) b[1] = clampY(y); else b[3] = clampY(y);
  }
  draw();
});
function endDrag(cancelled) {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (cancelled) {
    ann.lines = JSON.parse(d.before);
    return renderAll();
  }
  if (d.mode === "new") {
    const [ax, ay, bx, by] = d.box;
    const bbox = [clampX(Math.min(ax, bx)), clampY(Math.min(ay, by)), clampX(Math.max(ax, bx)), clampY(Math.max(ay, by))];
    if (bbox[2] - bbox[0] > 4 && bbox[3] - bbox[1] > 4) {
      remember(d.before);
      ann.lines.push({ bbox, text: "", uncertain: false });
      touch();
      renderAll();
      select(ann.lines.length - 1, true);
    }
  } else {
    const l = ann.lines[d.i], [ax, ay, bx, by] = l.bbox;
    const b = [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
    // a corner dragged onto its opposite leaves a box too thin to hold writing: put it back
    l.bbox = b[2] - b[0] < 4 || b[3] - b[1] < 4 ? JSON.parse(d.before)[d.i].bbox : b;
    if (snapshot() !== d.before) { remember(d.before); touch(); }
    refreshCrop(d.i);
  }
  draw();
}
window.addEventListener("pointerup", () => endDrag(false));
window.addEventListener("pointercancel", () => endDrag(true));

function nudge(dx, dy, resize) {
  remember(snapshot());
  const b = ann.lines[selected].bbox;
  if (resize) {
    b[2] = clampX(Math.max(b[0] + 4, b[2] + dx));
    b[3] = clampY(Math.max(b[1] + 4, b[3] + dy));
  } else {
    const w = b[2] - b[0], h = b[3] - b[1];
    const nx = Math.max(0, Math.min(b[0] + dx, ann.width - w));
    const ny = Math.max(0, Math.min(b[1] + dy, ann.height - h));
    ann.lines[selected].bbox = [nx, ny, nx + w, ny + h];
  }
  touch();
  refreshCrop(selected);
  draw();
}

// ---------- buttons & keys ----------
function syncQueue() {
  const o = $("queue").classList.contains("open");
  $("btnQueue").setAttribute("aria-expanded", o);
  $("btnQueue").textContent = o ? "Hide pages" : "Show pages";
}
$("btnQueue").onclick = () => { $("queue").classList.toggle("open"); syncQueue(); renderList(); };
$("filter").onchange = renderList;
$("search").oninput = () => { renderList(); searchText(); };
$("search").onkeydown = (e) => { if (e.key === "Enter") $("list").querySelector("button")?.click(); };
$("btnPrev").onclick = () => go(-1);
$("btnNext").onclick = () => go(1);
$("btnAuto").onclick = $("btnAutoEmpty").onclick = draftPage;
$("btnUndo").onclick = undo;
$("btnCheckAll").onclick = () => {
  const n = ann.lines.filter((l) => l.uncertain).length;
  remember(snapshot());
  for (const l of ann.lines) l.uncertain = false;
  touch();
  const top = $("lines").scrollTop;
  renderAll();
  $("lines").scrollTop = top;
  toast(`${plural(n, "line")} marked as checked. Undo brings the marks back.`);
};
$("btnSave").onclick = () => save().then(() => toast("Saved."), complain);
$("btnSkip").onclick = () => finish("skipped", "Page skipped.");
$("btnReview").onclick = () => finish("reviewed", "Marked as reviewed.");
$("btnSort").onclick = () => {
  remember(snapshot());
  ann.lines.sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
  selected = -1;
  touch();
  renderAll();
};
$("zoomIn").onclick = () => zoom(1.25);
$("zoomOut").onclick = () => zoom(0.8);
$("zoomFit").onclick = () => { fit(); draw(); };
window.addEventListener("resize", () => { if (fitMode && img.naturalWidth) { fit(); draw(); } autosizeAll(); });

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
window.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]") || !ann) return;
  const typing = ["TEXTAREA", "INPUT", "SELECT"].includes(e.target.tagName);
  const key = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && key === "s") { e.preventDefault(); $("btnSave").click(); }
  else if (ctrl && key === "enter") { e.preventDefault(); if (!e.repeat) $("btnReview").click(); }
  else if (ctrl && key === "k") { e.preventDefault(); draftPage(); }
  else if (ctrl && key === "z" && !typing) { e.preventDefault(); undo(); }
  else if (ctrl) return;
  else if (e.altKey && e.key === "ArrowRight" && (typing || selected < 0)) { e.preventDefault(); go(1); }
  else if (e.altKey && e.key === "ArrowLeft" && (typing || selected < 0)) { e.preventDefault(); go(-1); }
  else if (typing) return;
  else if (e.key === "?") $("btnKeys").click();
  else if (selected >= 0 && ARROWS[e.key]) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : 2;
    nudge(ARROWS[e.key][0] * step, ARROWS[e.key][1] * step, e.altKey);
  }
  else if (selected >= 0 && (e.key === "Delete" || e.key === "Backspace")) { e.preventDefault(); removeLine(selected); }
  else if (e.key === "Escape") select(-1, false);
});
window.addEventListener("beforeunload", (e) => { if (isDirty() || uploading) { e.preventDefault(); e.returnValue = ""; } });

(async () => {
  try {
    const { user } = await api("GET", "/api/auth/me");
    if (!user || user.must_change) return void (location.href = user ? "/change-password" : "/login");
    setUser(user);
    await useAccount(user.home);
    startRelay();
    warm();
    $("progressText").textContent = "Getting your pages…";
    await startSync();
    onSync(({ state, text, why }) => { const c = $("syncChip"); c.hidden = false; c.className = "sync-chip " + state; c.textContent = text; c.title = why || "Your work is the same in every browser where you sign in"; });
    $("syncChip").onclick = () => syncNow();
    await loadList();
    // a link of the menu: ?show=reviewed shows only those pages, ?open=upload opens that window
    const link = new URLSearchParams(location.search), show = link.get("show"), start = MENU_LINK[link.get("open")];
    if (STATUS_NAME[show]) { $("filter").value = show; renderList(); }
    let wanted = "";
    try { wanted = decodeURIComponent(location.hash.slice(1)); } catch { /* damaged link */ }
    const first = item(wanted) || items.find((i) => i.status === show) || items.find((i) => i.status === "auto") || items.find((i) => i.status === "todo") || items[0];
    if (first) await open(first.id);
    if (start) $(start).click();
    else if (!first) $("btnUpload").click();
    document.fonts?.ready.then(() => { autosizeAll(); draw(); });
  } catch (e) { complain(e); }
})();
