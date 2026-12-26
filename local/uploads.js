/** Adding files to the handwriting pages: photos as they are, PDFs as one photo per page, ZIPs unpacked, and work files. */
import { changed, natural, Problem, report } from './db.js'
import { Adder } from './pages.js'
import { MAX_PIXELS, upright } from './photo.js'
import { openPages, workOf } from './work.js'
import { readZip } from './zip.js'

const PHOTO = /\.(jpe?g|png|webp|bmp)$/i, SCAN = /\.tiff?$/i
const MAX_UNPACKED = 6e9, MAX_PAGES = 5000, PDF_DPI = 300, PDF_EDGE = 3500
const IGNORED = ['not_handwriting', 'math_science', '_duplicates']       // folders for photos that were sorted out
class Full extends Problem {}

export function cleanName(name) {
  const stem = name.split(/[/\\]/).pop().replace(/\.\w{1,5}$/, '').replace(/[<>:"|?*\x00-\x1f\x7f]/g, '_').slice(0, 40).replace(/^[. ]+|[. ]+$/g, '')
  return !stem || IGNORED.includes(stem.toLowerCase()) || !stem.isWellFormed() ? `upload_${stem.toWellFormed()}`.replace(/_+$/, '') : stem
}

let pdfjs = null
async function openPdf(blob) {
  pdfjs ??= import(new URL(__PDFJS__ + 'pdf.min.mjs', location.href).href).then((m) => { m.GlobalWorkerOptions.workerSrc = __PDFJS__ + 'pdf.worker.min.mjs'; return m }).catch(() => { pdfjs = null; throw new Problem('the PDF reader could not be loaded. Check your internet connection') })
  const lib = await pdfjs
  try { return await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), cMapUrl: __PDFJS__ + 'cmaps/', cMapPacked: true, standardFontDataUrl: __PDFJS__ + 'standard_fonts/', wasmUrl: __PDFJS__ + 'wasm/', iccUrl: __PDFJS__ + 'iccs/', isEvalSupported: false }).promise } catch (e) {
    throw new Problem(e?.name === 'PasswordException' ? 'the PDF needs a password. Save a copy without it first' : 'the PDF is damaged')
  }
}

/** Adds the pages of one file -> { added: [ids], duplicates, updated, problems }. progress(pages so far) */
export async function addFile(file, name, progress = () => {}) {
  const adder = await Adder.start(), out = { added: [], duplicates: 0, updated: 0, problems: [] }
  let folder = null, unpacked = 0

  const keep = async (blob, stem, ext, group) => {
    if (out.added.length >= MAX_PAGES) throw new Full(`Only the first ${MAX_PAGES} pages were added. Split the file and upload the rest`)
    const img = await upright(blob), size = { width: img.width, height: img.height }
    img.close()
    if (folder === null) {                                   // a new folder of its own for each PDF or ZIP
      folder = group ? `uploads/${group}` : 'uploads'
      const used = [...adder.ids.keys()]
      for (let n = 2; group && used.some((id) => id.startsWith(folder.toLowerCase() + '/')); n++) folder = `uploads/${group} (${n})`
    }
    const page = await adder.add(`${folder}/${stem}${ext}`, blob, size)
    if (page) { out.added.push(page.id); progress(out.added.length) } else out.duplicates++
  }
  const add = async (blob, shown, group, prefix = '', depth = 0) => {
    const ext = (/\.\w+$/.exec(shown)?.[0] || '').toLowerCase()
    if (ext === '.zip') {
      if (depth > 1) throw new Problem('too many ZIP files inside each other')
      await zip(blob, shown, group, depth)
    } else if (ext === '.pdf') {
      const pdf = await openPdf(blob)
      try {
        for (let n = 1; n <= pdf.numPages; n++) {
          let photo
          try {
            const page = await pdf.getPage(n), one = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: Math.min(PDF_DPI / 72, PDF_EDGE / Math.max(one.width, one.height)) })
            const canvas = document.createElement('canvas')
            canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height)
            await page.render({ canvas, viewport, background: 'white' }).promise
            photo = await new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('empty'))), 'image/jpeg', 0.95))
            page.cleanup(); canvas.width = 0
          } catch (e) { console.warn(e); out.problems.push(`${shown}: page ${n} cannot be read`); continue }
          await keep(photo, `${prefix}page_${String(n).padStart(3, '0')}`, '.jpg', group)
        }
      } finally { pdf.destroy?.() }
    } else if (SCAN.test(ext)) {
      const { frames } = await import('./cutter.js'), list = await frames(blob).catch(() => { throw new Problem('the image is damaged or not an image') })
      for (const [k, png] of list.entries()) await keep(new Blob([png], { type: 'image/png' }), cleanName(shown) + (list.length > 1 ? `_page_${String(k + 1).padStart(3, '0')}` : ''), '.png', group)
    } else if (PHOTO.test(ext)) await keep(blob.type ? blob : new Blob([blob], { type: `image/${ext === '.jpg' ? 'jpeg' : ext.slice(1)}` }), cleanName(shown), ext, group)
    else throw new Problem(/^\.hei[cf]$/.test(ext) ? 'iPhone HEIC photos cannot be read. Save them as JPG first' : 'only images (JPG, PNG, WEBP, BMP, TIFF), PDF and ZIP can be added')
  }
  const zip = async (blob, shown, group, depth) => {
    const entries = (await readZip(blob)).filter((e) => !e.folder), work = depth ? null : await workOf(entries)
    if (work) {
      if (work.kind !== 'handwriting') throw new Problem('this is a work file of Speech. Open it there')
      const r = await openPages(work, entries, progress)
      out.added.push(...r.added); out.duplicates += r.same; out.updated += r.updated; out.problems.push(...r.problems); out.work = true
      return
    }
    let other = 0, sorted = 0
    for (const e of entries.sort((a, b) => natural(a.name, b.name))) {
      const parts = e.name.split(/[/\\]/), last = parts.pop()
      if (parts.includes('__MACOSX') || last.startsWith('.')) continue
      if (parts.some((p) => IGNORED.includes(p))) { sorted++; continue }
      if (!PHOTO.test(last) && !SCAN.test(last) && !/\.(pdf|zip|hei[cf])$/i.test(last)) { other++; continue }
      if (e.locked) throw new Problem('the ZIP needs a password. Make one without it first')
      try {
        const inner = await e.blob((n) => { unpacked += n; if (unpacked > MAX_UNPACKED) throw new Full('The ZIP is too large when unpacked. Split it into smaller ZIP files') })
        await add(inner, last, group, `${cleanName(last)}_`, depth + 1)
      } catch (err) { if (err instanceof Full) throw err; out.problems.push(`${last}: ${err instanceof Problem ? err.message : 'cannot be opened'}`) }
    }
    if (other) out.problems.push(`${shown}: ${other} file(s) that are not images, PDF or ZIP were left out`)
    if (sorted) out.problems.push(`${shown}: ${sorted} file(s) in ${IGNORED.join(', ')} were left out`)
  }

  const shown = name.split(/[/\\]/).pop()
  try { await add(file, shown, /\.(pdf|zip)$/i.test(shown) ? cleanName(shown) : null) } catch (e) {
    if (!(e instanceof Problem)) console.error(e)
    out.problems.push(e instanceof Problem ? (e instanceof Full ? e.message : `${shown}: ${e.message}`) : `${shown}: cannot be opened`)
  }
  changed('pages')
  if (!out.work) report('hand.upload', out.added.length)
  return out
}
export { MAX_PIXELS }
