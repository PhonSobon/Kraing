/** Export and push of the reviewed handwriting lines. */
import { plural, Problem, report, sha256, today } from './db.js'
import { cutAll } from './cutter.js'
import { splitOf } from './md5.js'
import * as pages from './pages.js'
import { ZipWriter } from './zip.js'

const SOURCE = 'MPTC/khmer-handwriting'
const withText = (p) => p.lines.some((l) => l.text.trim())
export const reviewed = async () => (await pages.pages()).filter((p) => p.status === 'reviewed' && withText(p))
export async function ready() {
  const list = await reviewed()
  return { pages: list.length, lines: list.reduce((n, p) => n + p.lines.filter((l) => l.text.trim()).length, 0) }
}

/** The line images, the text and PaddleOCR labels in one ZIP:
 *  pages.jsonl, lines/images/*.png, lines/labels.jsonl, paddle_det/Label.txt */
export async function exportZip(alsoDrafts, progress) {
  const list = (await pages.pages()).filter((p) => (p.status === 'reviewed' || (alsoDrafts && p.status === 'auto')) && withText(p)), zip = new ZipWriter()
  if (!list.length) return null
  const rows = [], labels = [], paddle = [], used = new Set()
  let done = 0
  await cutAll(list, (p) => pages.photo(p.id), async (p, images) => {
    const lines = p.lines.filter((l) => l.text.trim()), split = splitOf(p.id)
    rows.push({ file_name: p.id, width: p.width, height: p.height, split, text: lines.map((l) => l.text).join('\n'), lines: lines.map((l) => ({ bbox: l.bbox, text: l.text })) })
    paddle.push(p.id + '\t' + JSON.stringify(lines.map(({ text, bbox: [a, b, c, d] }) => ({ transcription: text, points: [[a, b], [c, b], [c, d], [a, d]] }))))
    let stem = p.id.replace(/\.\w+$/, '').replaceAll('/', '__')
    if (used.has(stem.toLowerCase())) stem += '_' + (await sha256(p.id)).slice(0, 8)            // 1.jpg and 1.png
    used.add(stem.toLowerCase())
    let k = 0
    for (const [i, l] of p.lines.entries()) {
      if (!l.text.trim()) continue
      k++
      if (!images[i]) continue
      const name = `${stem}_l${String(k).padStart(3, '0')}.png`
      await zip.add(`lines/images/${name}`, images[i])
      labels.push({ file_name: `images/${name}`, text: l.text, split, source: SOURCE })
    }
    progress(++done, list.length)
  })
  const jsonl = (a) => a.map((r) => JSON.stringify(r) + '\n').join('')
  await zip.add('pages.jsonl', jsonl(rows)); await zip.add('lines/labels.jsonl', jsonl(labels)); await zip.add('paddle_det/Label.txt', paddle.map((r) => r + '\n').join(''))
  report('hand.export', labels.length)
  return { blob: zip.finish(), name: `khmer-handwriting-${today()}.zip`, pages: list.length, lines: labels.length }
}

let last = { key: '', made: null }
/** Makes the Parquet files that a push of the reviewed pages to this dataset needs. The next call gets the same files if nothing changed.
 * `done`: the pages that are on Hugging Face after the push. */
export async function prepare(repo, progress) {
  const { Builder, Dataset } = await import('./hub.js'), list = await reviewed()
  if (!list.length) throw new Problem('There are no reviewed lines yet. Mark at least one page as reviewed first.')
  const dataset = await Dataset.open(repo, 'image', ['text', 'page']), key = JSON.stringify([dataset.name, dataset.found?.sha, list.map((p) => [p.id, p.rev])])
  if (last.key === key) return last.made
  last = { key: '', made: null }
  const b = new Builder(dataset), done = [], todo = []
  let unsure = 0, n = 0, same = 0, changed = 0
  for (const p of list) {
    p.code = p.hash.slice(0, 16)
    p.digest = (await sha256(JSON.stringify(p.lines.filter((l) => l.text.trim()).map((l) => [l.bbox, l.text.trim(), !!l.plain, l.marks ?? []])))).slice(0, 8)
    const is = dataset.has(p.code, p.digest)
    if (is === 'new') todo.push(p)
    else if (is === 'same') { same++; done.push({ id: p.id, rev: p.rev }) } else changed++
  }
  if (todo.length) await cutAll(todo, (p) => pages.photo(p.id), async (p, images) => {
    let some = false
    for (const [i, l] of p.lines.entries()) {
      if (!l.text.trim() || !images[i]) continue
      await b.add({ group: p.code, digest: p.digest, bytes: images[i], path: `${p.code}_${String(i + 1).padStart(3, '0')}.png`, text: l.text.trim(), page: p.code })
      unsure += !!l.uncertain; some = true
    }
    if (some) done.push({ id: p.id, rev: p.rev })
    progress(++n, todo.length)
  })
  const made = await b.finish(unsure)
  if (same) made.notes.push(`${plural(same, 'page')} of these ${same === 1 ? 'is' : 'are'} in the dataset already and will not be added again.`)
  if (changed) made.notes.push(`${plural(changed, 'page')} ${changed === 1 ? 'was' : 'were'} pushed before with another text. The dataset keeps the first version, and the page stays here.`)
  last = { key, made: { ...made, done, added: done.length - same } }
  return last.made
}
export { plural }
