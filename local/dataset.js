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
/** Makes the Parquet files. The next call gets the same files if no page changed. */
export async function prepare(progress) {
  const { Builder } = await import('./hub.js'), list = await reviewed(), key = JSON.stringify(list.map((p) => [p.id, p.rev]))
  if (last.key === key) return last.made
  if (!list.length) throw new Problem('There are no reviewed lines yet. Mark at least one page as reviewed first.')
  last = { key: '', made: null }
  const b = new Builder('image', ['text', 'page'])
  let unsure = 0, done = 0
  await cutAll(list, (p) => pages.photo(p.id), async (p, images) => {
    const page = (await sha256(p.id)).slice(0, 16), split = splitOf(p.id)
    for (const [i, l] of p.lines.entries()) {
      if (!l.text.trim() || !images[i]) continue
      await b.add({ split, group: page, bytes: images[i], path: `${page}_${String(i + 1).padStart(3, '0')}.png`, text: l.text.trim(), page })
      unsure += !!l.uncertain
    }
    progress(++done, list.length)
  })
  last = { key, made: b.finish(unsure) }
  return last.made
}
export { plural }
