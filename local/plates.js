/** The license plates of this browser: photos, and for each plate its place, its number and the words on it.
 * Claude writes a draft (tools.js), a person checks it; only checked photos are pushed. */
import { changed, dropped, info, inside, natural, plural, Problem, report, sha256, today } from './db.js'
import { splitOf } from './md5.js'
import { jpeg, upright } from './photo.js'
import { textOf, TYPES as KINDS, typeOf } from './plate-types.js'
import { fetchFile } from './sync.js'
import { readZip, ZipWriter } from './zip.js'

export const STATUSES = ['todo', 'auto', 'reviewed', 'skipped']
export const TYPES = /\.(jpe?g|png|webp|bmp)$/i
const MAX_PLATES = 50, MAX_TEXT = 100, MAX_PHOTOS = 5000, MAX_UNPACKED = 6e9
const gone = () => new Problem('This photo is not in this browser', 404)

export { textOf }
const words = (v, what) => {
  if (v !== undefined && v !== null && typeof v !== 'string') throw new Problem(`${what} must be text`)
  const text = (v ?? '').replace(/[\s\u200b]+/g, ' ').trim()
  if (text.length > MAX_TEXT || !text.isWellFormed()) throw new Problem(`${what} is not valid, or longer than ${MAX_TEXT} characters`)
  return text
}
/** 2a·8268 -> 2A-8268: the dot or line of a plate is always written "-". */
export const cleanNumber = (v) => words(v, 'the number').toUpperCase().replace(/\s*[-‐‑‒–—−·•∙.]+\s*/g, '-').replace(/^-|-$/g, '')
/** Checks plates: a whole box inside the photo, and text. */
export function cleanPlates(raw, width, height) {
  if (!Array.isArray(raw) || raw.length > MAX_PLATES) throw new Problem(`plates must be a list of at most ${MAX_PLATES}`)
  return raw.map((p, k) => {
    const b = p?.bbox, bad = new Problem(`the box of plate ${k + 1} is empty or outside the photo`)
    if (!Array.isArray(b) || b.length !== 4 || !b.every(Number.isFinite)) throw bad
    const side = (i, max) => [b[i], b[i + 2]].map((v) => Math.min(Math.max(Math.round(v), 0), max)).sort((x, y) => x - y), [x1, x2] = side(0, width), [y1, y2] = side(1, height)
    if (x2 - x1 < 4 || y2 - y1 < 4) throw bad
    return { bbox: [x1, y1, x2, y2], number: cleanNumber(p.number), khmer: words(p.khmer, 'the Khmer text'), english: words(p.english, 'the English text').toUpperCase(), uncertain: p.uncertain === true, ...(Object.hasOwn(KINDS, p.type ?? '') && { type: p.type }) }
  })
}

// ---------- reading ----------
const all = () => inside(['plates'], 'readonly', (s, get) => get(s.plates.getAll()))
export const list = async () => (await all()).sort((a, b) => natural(a.name, b.name))
export async function load(id) {
  const p = await inside(['plates'], 'readonly', (s, get) => get(s.plates.get(id)))
  if (!p) throw gone()
  return p
}
export async function photo(id) {
  const kept = await inside(['platephotos'], 'readonly', (s, get) => get(s.platephotos.get(id)))
  if (kept) return kept.blob
  await load(id)
  const blob = await fetchFile(id)                             // added in another browser: it comes when it is needed
  await inside(['plates', 'platephotos'], 'readwrite', async (s, get) => { if (await get(s.plates.get(id))) s.platephotos.put({ id, blob }) })
  return blob
}

// ---------- saving ----------
/** Changes one photo. With `rev`, refuses if it changed since that revision. `edit(photo)` returns what is new. */
export const update = (id, rev, edit) => inside(['plates'], 'readwrite', async (s, get) => {
  const p = await get(s.plates.get(id))
  if (!p) throw gone()
  if (rev !== null && p.rev !== rev) throw new Problem('This photo was changed somewhere else since you opened it.', 409)
  const next = { ...p, ...edit(p), id, rev: p.rev + 1, updated_at: new Date().toISOString() }
  s.plates.put(next)
  return next
}).then((p) => { changed('plates'); return p })
/** A person saved the photo.
 * @param {string} id @param {number} rev @param {{ status: string, plates: any[] }} work @param {string} who */
export const save = (id, rev, { status, plates }, who) => update(id, rev, (p) => {
  const clean = cleanPlates(plates, p.width, p.height)
  if (!STATUSES.includes(status)) throw new Problem('unknown status')
  if (status === 'reviewed' && (!clean.length || clean.some((x) => !textOf(x)))) throw new Problem('Write the text of every plate first, or remove the plate')
  return { plates: clean, status, reviewed_by: status === 'reviewed' ? who : undefined }
})
/** Removes photos [{ id, rev }] from the account. One that changed meanwhile stays. -> how many */
export const forget = (photos) => inside(['plates', 'platephotos', 'info'], 'readwrite', async (s, get) => {
  let many = 0
  for (const { id, rev } of photos) { const p = await get(s.plates.get(id)); if (p?.rev === rev) { dropped(s, 'plate', id, p.sync); s.plates.delete(id); s.platephotos.delete(id); many++ } }
  return many
}).then((many) => { changed('plates', true); return many })

// ---------- adding ----------
/** A file of drafts, made by Claude outside of Kraing: one line {"photo": code, "plates": [{bbox, number, khmer, english, type, uncertain}]} for each photo.
 * Only photos that nobody has started get their draft. -> how many */
async function openDrafts(file) {
  const drafts = new Map()
  for (const [k, line] of (await file.text()).split('\n').entries()) {
    if (!line.trim()) continue
    let one
    try { one = JSON.parse(line) } catch { throw new Problem(`line ${k + 1} is damaged`) }
    if (typeof one?.photo !== 'string' || !Array.isArray(one.plates)) throw new Problem('this is not a file of plate drafts')
    drafts.set(one.photo, one.plates)
  }
  let many = 0, bad = 0
  await inside(['plates'], 'readwrite', async (s, get) => {
    for (const p of await get(s.plates.getAll())) {
      if (p.status !== 'todo' || !drafts.has(p.id)) continue
      let found
      try { found = cleanPlates(drafts.get(p.id), p.width, p.height).map((x) => ({ ...x, uncertain: x.uncertain || !x.number })) } catch { bad++; continue }
      s.plates.put({ ...p, plates: found, status: found.length ? 'auto' : 'skipped', model: 'Claude Code', rev: p.rev + 1, updated_at: new Date().toISOString() }); many++
    }
  })
  if (bad) console.warn(`${bad} drafts are not valid`)
  if (!many) throw new Problem('no photo here waits for these drafts. Add the photos first')
  return many
}
/** Adds photos and ZIP files of photos -> { added, same, drafts, problems }. The same photo is added once.
 * @param {File[]} files @param {(text: string) => void} step */
export async function add(files, step = () => {}) {
  const have = new Set((await all()).map((p) => p.id)), out = { added: 0, same: 0, problems: [], drafts: 0 }
  let unpacked = 0
  const one = async (blob, name) => {
    if (out.added >= MAX_PHOTOS) throw new Problem(`only ${MAX_PHOTOS} photos can be added at once. Add the rest after this`)
    const id = (await sha256(await blob.arrayBuffer())).slice(0, 32)      // shorter than the key of a handwriting page: the same photo can be in both tools
    if (have.has(id)) { out.same++; return }
    const img = await upright(blob), size = { width: img.width, height: img.height }
    img.close()
    await inside(['plates', 'platephotos'], 'readwrite', async (s) => {
      s.plates.put({ id, name, ...size, status: 'todo', plates: [], rev: 1, updated_at: null, added: Date.now() }); s.platephotos.put({ id, blob })
    })
    have.add(id); out.added++
  }
  const tryOne = async (name, work) => { try { await work() } catch (e) { if (!(e instanceof Problem)) console.warn(e); out.problems.push(`${name}: ${e instanceof Problem ? e.message : 'cannot be opened'}`) } }
  for (const [k, f] of files.entries()) await tryOne(f.name, async () => {
    step(`Adding ${k + 1} of ${files.length}`)
    if (/\.jsonl$/i.test(f.name)) { out.drafts += await openDrafts(f); return }
    if (!/\.zip$/i.test(f.name)) {
      if (!TYPES.test(f.name)) throw new Problem(/\.hei[cf]$/i.test(f.name) ? 'iPhone HEIC photos cannot be read. Save them as JPG first' : 'only images (JPG, PNG, WEBP, BMP) and ZIP can be added')
      return one(f, f.name)
    }
    const inner = (await readZip(f)).filter((e) => !e.folder && TYPES.test(e.name) && !/(^|[/\\])(\.|__MACOSX)/.test(e.name))
    if (!inner.length) throw new Problem('there are no images in this ZIP')
    if (inner[0].locked) throw new Problem('the ZIP needs a password. Make one without it first')
    for (const [n, e] of inner.entries()) {
      step(`Adding ${n + 1} of ${inner.length} from ${f.name}`)
      const name = e.name.split(/[/\\]/).pop()
      if (out.added >= MAX_PHOTOS || unpacked > MAX_UNPACKED) throw new Problem('the ZIP is too large. Split it and add the rest after this')
      await tryOne(name, async () => one(await e.blob((bytes) => { unpacked += bytes; if (unpacked > MAX_UNPACKED) throw new Problem('the ZIP is too large when unpacked') }), name))
    }
  })
  changed('plates', true)
  report('plate.upload', out.added)
  return out
}

// ---------- export and push ----------
const ready = async () => (await list()).filter((p) => p.status === 'reviewed' && p.plates.length)
/** Every plate cut out of its photo. */
async function eachPlate(photos, each, progress) {
  for (const [k, p] of photos.entries()) {
    progress(`Photo ${k + 1} of ${photos.length}`)
    const img = await upright(await photo(p.id))
    try {
      for (const [n, plate] of p.plates.entries()) {
        const [x1, y1, x2, y2] = plate.bbox, w = x2 - x1, h = y2 - y1
        await each(p, plate, n, new Uint8Array(await (await jpeg(img, [x1, y1, w, h], [w, h], 0.95)).arrayBuffer()))
      }
    } finally { img.close() }
  }
}
/** One ZIP: images/ (each plate), photos/ (as they were added) and metadata.jsonl, which `load_dataset("imagefolder")` can read.
 * @param {(text: string) => void} progress */
export async function exportZip(progress = () => {}) {
  const photos = await ready(), zip = new ZipWriter(), rows = [], used = new Set()
  if (!photos.length) throw new Problem('There are no reviewed plates yet.')
  await eachPlate(photos, async (p, plate, n, bytes) => {
    if (!n) await zip.add(`photos/${p.file = fileName(p, used)}`, await photo(p.id))
    const file_name = `images/${p.file.replace(/\.\w+$/, '')}_p${n + 1}.jpg`
    await zip.add(file_name, bytes)
    rows.push({ file_name, text: textOf(plate), type: typeOf(plate), number: plate.number, khmer: plate.khmer, english: plate.english, uncertain: plate.uncertain, photo: `photos/${p.file}`, bbox: plate.bbox, width: p.width, height: p.height, split: splitOf(p.id) })
  }, progress)
  await zip.add('metadata.jsonl', rows.map((r) => JSON.stringify(r) + '\n').join(''))
  report('plate.export', rows.length)
  return { blob: zip.finish(), name: `khmer-plates-${today()}.zip` }
}
function fileName(p, used) {
  const [, stem, ext] = /^(.*?)(\.\w+)$/s.exec(p.name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_'))
  let base = stem || 'photo'
  if (used.has(base.toLowerCase())) base += '_' + p.id.slice(0, 8)
  used.add(base.toLowerCase())
  return base + ext
}
const COLUMNS = ['text', 'type', 'number', 'khmer', 'english', 'photo']
/** Adds every reviewed plate to a dataset on Hugging Face, and removes the photos here afterwards.
 * @param {string} repo @param {{isPrivate: boolean, confirmed: boolean, keep: boolean}} how @param {(text: string) => void} step */
export async function push(repo, { isPrivate, confirmed, keep }, step = () => {}) {
  const hub = await import('./hub.js'), dataset = await hub.Dataset.open(repo, 'image', COLUMNS, 'plate'), b = new hub.Builder(dataset), done = [], todo = []
  let before = 0
  for (const p of await ready()) {
    p.digest = (await sha256(JSON.stringify(p.plates.map((x) => [x.bbox, x.number, x.khmer, x.english, typeOf(x)])))).slice(0, 8)
    const is = dataset.has(p.id, p.digest)
    if (is === 'changed') { before++; continue }
    if (is === 'new') todo.push(p)
    done.push({ id: p.id, rev: p.rev })
  }
  await eachPlate(todo, (p, plate, n, bytes) => b.add({ group: p.id, digest: p.digest, bytes, path: `${p.id}_${n + 1}.jpg`, text: textOf(plate), type: typeOf(plate), number: plate.number, khmer: plate.khmer, english: plate.english, photo: p.id }), step)
  step('Sending to Hugging Face…')
  const answer = await hub.push(await b.finish(), { isPrivate, confirmed })
  await info.set('hub-plates', dataset.name)
  if (answer.lines) report('plate.push', answer.lines)
  if (!keep) await forget(done)
  return { ...answer, changed: before }
}
export { info, plural }
