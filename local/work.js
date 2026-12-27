/** Work files: one ZIP with the photos or recordings and everything done on them, to give to another person or to keep.
 *
 *   kraing.json   {"kraing": 1, "kind": "handwriting", "pages": [{"image", "file", "moved", "width", "height", "status", "lines", ...}]}
 *                 or {"kraing": 1, "kind": "speech", "recordings": [{"name", "file", "segments"}]}
 *   images/...  or  audio/...
 */
import { changed, inside, natural, Problem, report, sha256, today } from './db.js'
import * as pages from './pages.js'
import { upright } from './photo.js'
import * as speech from './speech.js'
import { STATUSES } from './tool-list.js'
import { ZipWriter } from './zip.js'

const KEEP = ['status', 'engine', 'model', 'error', 'note', 'reviewed_by', 'updated_at', 'lines', 'rev']
export const workName = (kind) => `kraing-${kind}-${today()}.zip`

/** @param {(n: number, all: number) => void} progress @param {Set<string> | null} only the pages of a package */
export async function savePages(progress = () => {}, only = null) {
  const all = (await inside(['pages'], 'readonly', (s, get) => get(s.pages.getAll()))).filter((p) => !only || only.has(p.id)).sort((a, b) => natural(a.id, b.id)), zip = new ZipWriter(), list = []
  if (!all.length) throw new Problem('There are no pages yet.')
  for (const [k, p] of all.entries()) {
    const file = `images/${p.moved ? p.moved + '/' : ''}${p.id}`
    await zip.add(file, await pages.photo(p.id))
    list.push({ image: p.id, file, width: p.width, height: p.height, ...(p.moved && { moved: p.moved }), ...Object.fromEntries(KEEP.filter((f) => p[f] !== undefined && p[f] !== null).map((f) => [f, p[f]])) })
    progress(k + 1, all.length)
  }
  await zip.add('kraing.json', JSON.stringify({ kraing: 1, kind: 'handwriting', pages: list }))
  if (!only) report('work.save', list.length)
  return zip.finish()
}
/** @param {(n: number, all: number) => void} progress @param {Set<string> | null} only the recordings of a package */
export async function saveSpeech(progress = () => {}, only = null) {
  const all = (await speech.list()).filter((r) => !only || only.has(r.id)), zip = new ZipWriter(), list = []
  if (!all.length) throw new Problem('There are no recordings yet.')
  for (const [k, { id }] of all.entries()) {
    const r = await speech.load(id), file = `audio/${id}${/\.\w+$/.exec(r.name)?.[0] || ''}`
    await zip.add(file, await speech.sound(id))
    list.push({ name: r.name, file, segments: r.segments, updated_at: r.updated_at })
    progress(k + 1, all.length)
  }
  await zip.add('kraing.json', JSON.stringify({ kraing: 1, kind: 'speech', recordings: list }))
  if (!only) report('work.save', list.length)
  return zip.finish()
}

/** What kraing.json of a ZIP says, or null if the ZIP is not a work file. */
export async function workOf(entries) {
  const e = entries.find((x) => x.name === 'kraing.json')
  if (!e || e.locked) return null
  let data
  try { data = JSON.parse(await (await e.blob()).text()) } catch { throw new Problem('this work file is damaged') }
  const list = data?.kind === 'speech' ? data.recordings : data?.pages
  if (data?.kraing !== 1 || !['speech', 'handwriting'].includes(data.kind) || !Array.isArray(list)) throw new Problem('this work file was made by a newer version of Kraing')
  return data
}
const text = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : null)
const moment = (v) => { const t = Date.parse(v || ''); return Number.isNaN(t) ? 0 : t }
/** The work on a page as the file has it, checked: a work file comes from another computer. */
function checked(p, width, height) {
  return {
    status: STATUSES.includes(p.status) ? p.status : 'auto', lines: pages.cleanLines(p.lines ?? [], width, height), engine: text(p.engine), model: text(p.model), error: text(p.error),
    note: text(p.note) ?? undefined, reviewed_by: text(p.reviewed_by) ?? undefined, updated_at: moment(p.updated_at) ? new Date(moment(p.updated_at)).toISOString() : null, moved: pages.FOLDERS.includes(p.moved) ? p.moved : undefined,
  }
}
const cleanPath = (v) => String(v).split(/[/\\]+/).map((s) => s.replace(/[<>:"|?*\x00-\x1f\x7f]/g, '_')).filter((s) => s && !/^\.+$/.test(s)).join('/').slice(-300)

/** -> { added, updated, same, problems, keys, fresh }: `keys` are all pages (by hash), `fresh` the new ones. A page both have: the one changed last stays.
 * A package that comes back brings `newer(page here)`: true takes the one of the package, false keeps the one here.
 * @param {(n: number) => void} progress @param {((mine: any) => boolean | undefined) | null} newer */
export async function openPages(data, entries, progress = () => {}, newer = null) {
  const files = new Map(entries.map((e) => [e.name, e])), adder = await pages.Adder.start(), out = { added: [], updated: 0, same: 0, problems: [], keys: [], fresh: [] }
  for (const p of data.pages) {
    const name = cleanPath(p?.image || p?.file || 'page')
    try {
      const entry = files.get(p.file)
      if (!entry) throw new Problem('the photo is missing in the work file')
      if (!/\.(jpe?g|png|webp|bmp)$/i.test(name)) throw new Problem('this kind of photo cannot be opened')
      const photo = await entry.blob()
      let [width, height] = [p.width, p.height]
      if (!(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0)) { const img = await upright(photo); width = img.width; height = img.height; img.close() }
      const work = checked(p, width, height), page = await adder.add(name, photo, { width, height }, work)
      if (page) { out.added.push(page.id); out.keys.push(page.hash); out.fresh.push(page.hash) }
      else {
        const mine = adder.hashes.get(await sha256(await photo.arrayBuffer()))
        out.keys.push(mine.hash)
        if (newer?.(mine) ?? moment(work.updated_at) > moment(mine.updated_at)) {
          await inside(['pages'], 'readwrite', async (s, get) => { const now = await get(s.pages.get(mine.id)); if (now) s.pages.put({ ...now, ...work, rev: now.rev + 1 }) })
          out.updated++
        } else out.same++
      }
    } catch (e) { out.problems.push(`${name}: ${e instanceof Problem ? e.message : 'cannot be opened'}`) }
    progress(out.added.length + out.updated + out.same)
  }
  changed('pages')
  if (!data.quiet) report('work.open', out.added.length + out.updated + out.same)
  return out
}
/** @param {(n: number) => void} progress @param {((mine: any) => boolean | undefined) | null} newer */
export async function openSpeech(data, entries, progress = () => {}, newer = null) {
  const files = new Map(entries.map((e) => [e.name, e])), out = { added: [], updated: 0, same: 0, problems: [], keys: [], fresh: [] }
  for (const r of data.recordings) {
    const name = cleanPath(r?.name || 'recording')
    try {
      const entry = files.get(r.file)
      if (!entry) throw new Problem('the sound is missing in the work file')
      const number = (v) => (typeof v === 'number' && v >= 0 && v < 1e6 ? v : NaN)
      const segments = (Array.isArray(r.segments) ? r.segments : []).slice(0, 50000).map((s, k) => ({ id: k + 1, start: number(s.start), end: number(s.end), text: text(s.text, 5000) ?? '', deleted: s.deleted === true })).filter((s) => s.end > s.start)
      const blob = await entry.blob(), made = await speech.add(name, blob, segments.length ? segments : null)
      if (made) { out.added.push(made.id); out.keys.push(made.id); out.fresh.push(made.id); continue }
      const id = (await sha256(await blob.arrayBuffer())).slice(0, 16)
      out.keys.push(id)
      const taken = await inside(['recordings'], 'readwrite', async (s, get) => {
        const mine = await get(s.recordings.get(id))
        if (!mine || !segments.length || !(newer?.(mine) ?? moment(r.updated_at) > moment(mine.updated_at))) return false
        s.recordings.put({ ...mine, segments, rev: mine.rev + 1, updated_at: new Date(moment(r.updated_at) || Date.now()).toISOString() })
        return true
      })
      if (taken) { out.updated++; changed('speech') } else out.same++
    } catch (e) { out.problems.push(`${name}: ${e instanceof Problem ? e.message : 'cannot be opened'}`) }
    progress(out.added.length + out.updated + out.same)
  }
  if (!data.quiet) report('work.open', out.added.length + out.updated + out.same)
  return out
}
