/** The handwriting pages of this browser: photos, lines and their status. The rules of the old server, kept as they were. */
import { STATUSES } from './tool-list.js'
import { changed, dropped, info, inside, natural, Problem, sha256 } from './db.js'
import { fetchFile } from './sync.js'

export const FOLDERS = ['math_science', 'not_handwriting']
const MAX_LINES = 1000, MAX_TEXT = 5000, MAX_MARKS = 500, MAX_POINTS = 5000, MAX_BRUSH = 1000
const gone = () => new Problem('This page is not in this browser', 404)
export const conflict = () => new Problem('This page was changed somewhere else since you opened it.', 409)

const between = (v, low, high) => Math.min(Math.max(v, low), high)
const whole = (v) => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(); return Math.trunc(v) }
const sorted = (a, b) => (a <= b ? [a, b] : [b, a])

function cleanMarks(raw, n, width, height) {
  const bad = new Problem(`the ink changes of line ${n} are not valid`)
  if (!Array.isArray(raw) || raw.length > MAX_MARKS) throw bad
  return raw.map((m) => {
    try {
      const r = whole(m.r), points = m.points.map(([x, y]) => [between(whole(x), 0, width), between(whole(y), 0, height)])
      if (typeof m.erase !== 'boolean' || r < 1 || r > MAX_BRUSH || !points.length || points.length > MAX_POINTS) throw bad
      return { erase: m.erase, r, points }
    } catch { throw bad }
  })
}
/** Checks lines: whole boxes inside the page, one line of valid text each. */
export function cleanLines(raw, width, height) {
  if (!Array.isArray(raw) || raw.length > MAX_LINES) throw new Problem(`lines must be a list of at most ${MAX_LINES}`)
  return raw.map((l, k) => {
    const n = k + 1
    let box
    try { if (l.bbox.length !== 4) throw 0; box = l.bbox.map(whole) } catch { throw new Problem(`line ${n} needs bbox [x1, y1, x2, y2] and text`) }
    const text = l.text ?? ''
    if (typeof text !== 'string' || text.length > MAX_TEXT) throw new Problem(`the text of line ${n} must be at most ${MAX_TEXT} characters`)
    if (!text.isWellFormed()) throw new Problem(`the text of line ${n} is not valid Unicode`)
    const [x1, x2] = sorted(between(box[0], 0, width), between(box[2], 0, width)), [y1, y2] = sorted(between(box[1], 0, height), between(box[3], 0, height))
    if (x2 - x1 < 2 || y2 - y1 < 2) throw new Problem(`the box of line ${n} is empty or outside the page`)
    const out = { bbox: [x1, y1, x2, y2], text: text.replace(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/g, ' '), uncertain: !!l.uncertain, plain: !!l.plain }
    const marks = cleanMarks(l.marks || [], n, width, height)
    return marks.length ? { ...out, marks } : out
  })
}

// ---------- reading ----------
/** A page as the screen gets it. */
const shown = ({ hash, moved, added, sync, ...page }) => ({ ...page, image: page.id })
const all = () => inside(['pages'], 'readonly', (s, get) => get(s.pages.getAll()))
export const pages = async () => (await all()).filter((p) => !p.moved).sort((a, b) => natural(a.id, b.id))
export const summary = async () => (await pages()).map((p) => ({ id: p.id, status: p.status }))
export const removed = async () => (await all()).filter((p) => p.moved).sort((a, b) => natural(a.id, b.id)).map((p) => ({ id: p.id, folder: p.moved }))
export async function load(id) {
  const p = await inside(['pages'], 'readonly', (s, get) => get(s.pages.get(id)))
  if (!p) throw gone()
  return shown(p)
}
export async function photo(id) {
  const [p, page] = await inside(['photos', 'pages'], 'readonly', async (s, get) => [await get(s.photos.get(id)), await get(s.pages.get(id))])
  if (p) return p.blob
  if (!page) throw gone()
  const blob = await fetchFile(page.hash)                      // added in another browser: it comes when it is needed
  await inside(['photos', 'pages'], 'readwrite', async (s, get) => { if ((await get(s.pages.get(id)))?.hash === page.hash) s.photos.put({ id, blob }) })
  return blob
}
/** All pages by the hash of the photo, which is the same in every browser. */
export const byHash = async () => new Map((await all()).map((p) => [p.hash, p]))
const plain = (text) => text.replaceAll('\u200b', '').toLowerCase().split(/\s+/).filter(Boolean).join(' ')
export async function search(text) {
  const want = plain(text)
  return want ? (await pages()).filter((p) => p.lines.some((l) => plain(l.text).includes(want))).map((p) => p.id) : []
}

// ---------- saving ----------
/** Changes one page. With `rev`, refuses if the page changed since that revision. `edit(page)` returns what is new. */
export function update(id, rev, edit) {
  return inside(['pages'], 'readwrite', async (s, get) => {
    const p = await get(s.pages.get(id))
    if (!p) throw gone()
    if (rev !== undefined && rev !== null && p.rev !== rev) throw conflict()
    const next = { ...p, ...edit(p), id, rev: p.rev + 1, updated_at: new Date().toISOString() }
    if (!STATUSES.includes(next.status)) throw new Problem('unknown page status')
    s.pages.put(next)
    return shown(next)
  }).then((page) => { changed('pages'); return page })
}
/** A person saved the page. */
export const save = (id, { status, lines, rev }, who) => update(id, rev, (p) => ({
  lines: cleanLines(lines ?? [], p.width, p.height), status: status ?? p.status, error: null, note: undefined, reviewed_by: (status ?? p.status) === 'reviewed' ? who : undefined,
}))
export const moveOut = async (id, folder) => {
  if (!FOLDERS.includes(folder)) throw new Problem('Choose where the page goes')
  await update(id, null, () => ({ moved: folder }))
  return { id }
}
export const bringBack = async (id) => { await update(id, null, () => ({ moved: undefined })); return { id } }

/** Removes pages [{ id, rev }] with their photos from this browser. A page that changed meanwhile stays. -> how many */
export const forget = (list) => inside(['pages', 'photos', 'info'], 'readwrite', async (s, get) => {
  let many = 0
  for (const { id, rev } of list) { const p = await get(s.pages.get(id)); if (p?.rev === rev) { dropped(s, 'page', p.hash, p.sync); s.pages.delete(id); s.photos.delete(id); many++ } }
  return many
}).then((many) => { changed('pages', true); return many })

/** Adds photos one by one, without adding the same photo twice. */
export class Adder {
  static async start() {
    const a = new Adder()
    for (const p of await all()) { a.ids.set(p.id.toLowerCase(), p); a.hashes.set(p.hash, p) }     // also moved-out pages, so that they do not come back
    return a
  }
  ids = new Map()
  hashes = new Map()
  freeName(path) {
    const [, stem, ext] = /^(.*?)(\.\w+)?$/.exec(path)
    let id = path
    for (let n = 2; this.ids.has(id.toLowerCase()); n++) id = `${stem} (${n})${ext || ''}`
    return id
  }
  /** -> the new page, or null if the same photo is here already */
  async add(path, blob, size, work = {}) {
    const hash = await sha256(await blob.arrayBuffer())
    if (this.hashes.has(hash)) return null
    const page = { status: 'todo', engine: null, model: null, error: null, lines: [], rev: 0, updated_at: null, ...work, id: this.freeName(path), ...size, hash, added: Date.now() }
    await inside(['pages', 'photos'], 'readwrite', async (s) => { s.pages.add(page); s.photos.add({ id: page.id, blob }) })
    this.ids.set(page.id.toLowerCase(), page)
    this.hashes.set(hash, page)
    return page
  }
}

// ---------- which page the person has open ----------
export const sayHere = (id) => info.set('here', { id, at: Date.now() })
export const openNow = async () => { const h = await info.get('here'); return h && Date.now() - h.at < 60e3 ? h.id : null }
