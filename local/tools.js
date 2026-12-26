/** The work a person's own AI asked for (tool-list.js), done in this browser. */
import { changed, inside, Problem } from './db.js'
import * as pages from './pages.js'
import { base64, jpeg, resizedSize, scaleBox, STANDARD, upright } from './photo.js'
import * as speech from './speech.js'
import { MAX_LIST, STATUSES } from './tool-list.js'

const KEPT = 600e3        // a page that open_page chose is not given again for so long
const STATUS_TEXT = { todo: 'not started', auto: 'drafted, a person must review it', reviewed: 'reviewed by a person', skipped: 'skipped: nothing to read', error: 'a draft failed' }
const kept = new Map()
const say = (text) => ({ type: 'text', text })
const data = (value) => say(JSON.stringify(value))
const picture = async (blob) => ({ type: 'image', mimeType: 'image/jpeg', data: await base64(blob) })
const number = (v, low, high, normal) => (Number.isInteger(v) ? Math.min(Math.max(v, low), high) : normal)
function checkBox(raw) {
  if (!Array.isArray(raw) || raw.length !== 4 || !raw.every((v) => typeof v === 'number' && Math.abs(v) < 1e6)) throw new Problem('a box is [x1, y1, x2, y2] in pixels')
  return raw
}

async function show(id) {
  const page = await pages.load(id), size = [page.width, page.height], seen = resizedSize(...size)
  const img = await upright(await pages.photo(id))
  try {
    return [await picture(await jpeg(img, [0, 0, img.width, img.height], seen)), data({
      page: id, rev: page.rev, status: STATUS_TEXT[page.status], photo: { width: seen[0], height: seen[1] },
      lines: page.lines.map((l) => ({ box: scaleBox(l.bbox, size, seen), text: l.text, uncertain: !!l.uncertain })),
    })]
  } finally { img.close() }
}

const run = {
  async list_pages({ status, limit }) {
    if (status !== undefined && !STATUSES.includes(status)) throw new Problem('status must be one of ' + STATUSES.join(', '))
    const list = await pages.summary(), found = list.filter((p) => !status || p.status === status).map((p) => p.id), many = number(limit, 1, MAX_LIST, 50)
    return [data({ counts: Object.fromEntries(STATUSES.map((s) => [s, list.filter((p) => p.status === s).length])), meaning: STATUS_TEXT, pages: found.slice(0, many), more: Math.max(0, found.length - many) })]
  },
  async open_page({ page }) {
    if (page) return show(String(page))
    const here = await pages.openNow()
    for (const p of await pages.summary()) {
      if (p.status !== 'todo' || p.id === here || Date.now() - (kept.get(p.id) ?? 0) < KEPT) continue
      kept.set(p.id, Date.now())
      try { return await show(p.id) } catch (e) { console.warn('A page cannot be opened', e) }        // one damaged photo must not stop the work
    }
    return [say('No page is waiting for a draft now.')]
  },
  async zoom_page({ page, box }) {
    const img = await upright(await pages.photo(String(page)))
    try {
      const [x1, y1, x2, y2] = scaleBox(checkBox(box), resizedSize(img.width, img.height), [img.width, img.height]), w = x2 - x1, h = y2 - y1
      if (w < 8 || h < 8) throw new Problem('The box is too small or outside the photo')
      const up = Math.max(1, Math.min(3, STANDARD[0] / Math.max(w, h)))                               // small writing is easier to read when it is larger
      return [await picture(await jpeg(img, [x1, y1, w, h], resizedSize(Math.round(w * up), Math.round(h * up)))),
        say('This is only for reading. Boxes in save_draft are in the pixels of the whole photo.')]
    } finally { img.close() }
  },
  async search_pages({ text }) {
    const found = await pages.search(String(text ?? '').slice(0, 200))
    return [data({ pages: found.slice(0, MAX_LIST), more: Math.max(0, found.length - MAX_LIST) })]
  },
  async save_draft({ page, rev, lines: raw, math_science: math, replace }, app) {
    if (!Number.isInteger(rev) || !Array.isArray(raw)) throw new Problem('Send rev and lines')
    const id = String(page)
    let many = 0
    const saved = await pages.update(id, rev, (p) => {
      if (p.moved) throw new Problem('This page was moved out.')
      if (p.status === 'reviewed') throw new Problem('A person has reviewed this page, so it cannot be changed here.')
      if (p.lines.length && replace !== true) throw new Problem('This page has lines already. Send replace: true only if the person asked to replace them.')
      const size = [p.width, p.height], seen = resizedSize(...size)
      const lines = pages.cleanLines(raw.map((l, k) => {
        try { return { bbox: scaleBox(checkBox(l?.box), seen, size), text: l.text ?? '', uncertain: l.uncertain === true } } catch (e) { throw new Problem(`Line ${k + 1}: ${e.message}`) }
      }), ...size).map((l) => ({ ...l, text: l.text.trim() }))
      if (math === true && lines.length) throw new Problem('A page of math or science needs no lines. Send an empty list.')
      if (!lines.length && p.lines.length) throw new Problem('The page keeps the lines it has: you sent none.')
      many = lines.length
      return { lines, status: many ? 'auto' : 'skipped', engine: 'own_ai', model: app, error: null, reviewed_by: undefined,
        note: math === true ? `${app} thinks this page is math, physics or chemistry.` : undefined }
    })
    kept.delete(id)
    return [say(many ? `Saved ${many} lines on ${id}. A person will review them.` : `Saved: ${id} is skipped, it has nothing to read.`), data({ rev: saved.rev })]
  },

  list_recordings: async () => [data({ recordings: (await speech.list()).map((r) => ({ recording: r.id, name: r.name, clips: r.clips, with_text: r.written })) })],
  async read_clips({ recording, from, limit }) {
    const all = speech.clips(await speech.load(String(recording))), first = number(from, 1, 1e9, 1) - 1, many = number(limit, 1, MAX_LIST, 100)
    return [data({ clips: all.slice(first, first + many).map((s) => ({ id: s.id, seconds: Math.round((s.end - s.start) * 10) / 10, text: s.text })), more: Math.max(0, all.length - first - many) })]
  },
  async correct_clips({ recording, clips }) {
    if (!Array.isArray(clips)) throw new Problem('Send clips')
    let done = 0
    const left = []
    await inside(['recordings'], 'readwrite', async (s, get) => {
      const r = await get(s.recordings.get(String(recording)))
      if (!r) throw new Problem('This recording does not exist. Use list_recordings to see them.')
      for (const c of clips) {
        const seg = r.segments.find((x) => x.id === c?.id && !x.deleted), text = typeof c?.text === 'string' && c.text.isWellFormed() ? c.text.trim().slice(0, 5000) : ''
        if (!seg || !seg.text || seg.text !== c.before || !text) { left.push(c?.id); continue }        // changed meanwhile, or nothing to correct
        if (text !== seg.text) { seg.before = seg.before ?? seg.text; seg.text = text }
        done++
      }
      r.rev++; r.updated_at = new Date().toISOString()
      s.recordings.put(r)
    })
    changed('speech', true)
    return [data({ corrected: done, not_changed: left })]
  },
}

/** -> the text of an MCP tool result. "isError" comes first: the Worker looks at nothing else. */
export async function useTool(call) {
  const { tool, args, app } = JSON.parse(call)
  try {
    if (!Object.hasOwn(run, tool)) throw new Problem('This page of Kraing is older than the website. Reload it, then try again.')
    const content = await run[tool](args, String(app))
    if (tool === 'save_draft') changed('pages', true)
    return JSON.stringify({ isError: false, content })
  } catch (e) {
    const text = e?.status === 409 ? 'Somebody changed this page meanwhile. Call open_page again.' : e?.status === 404 ? 'This page does not exist. Use list_pages to see the names.'
      : e instanceof Problem ? e.message : 'This cannot be opened.'
    if (!(e instanceof Problem)) console.error(e)
    return JSON.stringify({ isError: true, content: [say(text)] })
  }
}
