/** What the handwriting page (hand/app.js) asks for. These addresses were a server on a laptop; now the browser answers. */
import { info, Problem, report, saveFile } from './db.js'
import { look } from './cutter.js'
import * as dataset from './dataset.js'
import { soon } from './packages.js'
import * as pages from './pages.js'
import { jpeg, upright } from './photo.js'
import { addFile } from './uploads.js'
import { savePages, workName } from './work.js'

let me = null, step = () => {}
export const setUser = (user) => { me = user }
/** f(text) is called while a long job runs, and f("") at its end. */
export const onStep = (f) => { step = f }
const counting = (what) => (n, all) => step(`${what}: ${n} of ${all}`)
let busy = false
async function alone(work) {
  if (busy) throw new Problem('An export or push is already running', 409)
  busy = true
  try { return await work() } finally { busy = false; step('') }
}
const cutting = async (work) => { step('Getting ready to cut the lines…'); return work() }

const urls = new Map()        // photos on the screen
export async function photoUrl(id) {
  if (!urls.has(id)) { if (urls.size > 5) { const [old, url] = urls.entries().next().value; URL.revokeObjectURL(url); urls.delete(old) } urls.set(id, URL.createObjectURL(await pages.photo(id))) }
  return urls.get(id)
}
export async function thumbUrl(id) {
  const img = await upright(await pages.photo(id)), k = Math.min(1, 240 / Math.max(img.width, img.height))
  try { return URL.createObjectURL(await jpeg(img, [0, 0, img.width, img.height], [Math.max(1, Math.round(img.width * k)), Math.max(1, Math.round(img.height * k))], 0.8)) } finally { img.close() }
}
const around = async () => (await import('./hub.js'))

const ROUTES = {
  'GET api/images': async () => ({ items: await pages.summary() }),
  'GET api/search': async (_, q) => ({ ids: await pages.search(q.get('q')) }),
  'GET api/annotation': (id) => pages.load(id),
  'PUT api/annotation': async (id, _, body) => {
    const before = await pages.load(id), page = await pages.save(id, body, me.username)
    soon()
    if (page.status === 'reviewed' && before.status !== 'reviewed') report('hand.review')
    else if (JSON.stringify(before.lines) !== JSON.stringify(page.lines)) report('hand.save')
    return page
  },
  'POST api/here': async (_, q, body) => { await pages.sayHere(body.image) },
  'POST api/crops': async (id, _, body) => {
    const page = await pages.load(id), lines = pages.cleanLines(body.lines, page.width, page.height), found = await look(id, await pages.photo(id), lines)
    return { crops: found.map(([jpg]) => URL.createObjectURL(new Blob([jpg], { type: 'image/jpeg' }))), places: found.map((f) => f[1]), views: found.map((f) => f[2]) }
  },
  'POST api/move-out': (id, _, body) => pages.moveOut(id, body.folder),
  'POST api/bring-back': (id) => pages.bringBack(id),
  'GET api/removed': async () => ({ items: await pages.removed() }),
  'POST api/export': (_, q) => alone(async () => {
    const r = await cutting(() => dataset.exportZip(q.get('include_auto') === 'true', counting('Cutting lines, page')))
    if (r) saveFile(r.blob, r.name)
    return r ? { pages: r.pages, lines: r.lines, name: r.name } : { lines: 0 }
  }),
  'POST api/work': () => alone(async () => { const name = workName('handwriting'); saveFile(await savePages(counting('Saving page')), name); return { name } }),
  'GET api/hub': async () => ({ ...(await (await around()).status()), ready: await dataset.ready(), repo: await info.get('hub-hand') }),
  'POST api/hub/token': async (_, q, body) => { await (await around()).saveToken(body.token); return {} },
  'POST api/hub/check': (_, q, body) => alone(async () => {
    const hub = await around(), d = await cutting(() => dataset.prepare(hub.checkName(body.repo_id), counting('Cutting lines, page')))
    return { lines: d.lines, pages: d.added, files: d.files.map((f) => f.path), bytes: d.bytes, notes: d.notes, readme: hub.card(d, d.dataset.readme) }
  }),
  'POST api/hub/push': (_, q, body) => alone(async () => {
    const hub = await around(), repo = hub.checkName(body.repo_id)
    const d = await cutting(() => dataset.prepare(repo, counting('Cutting lines, page')))
    step('Sending to Hugging Face…')
    const r = await hub.push(d, { isPrivate: body.private !== false, confirmed: body.confirm_public === true })
    await info.set('hub-hand', repo)
    if (r.lines) report('hand.push', r.lines)
    return { ...r, pages: d.added, removed: body.keep === true ? 0 : await pages.forget(d.done) }
  }),
}
export async function local(method, url, body) {
  const u = new URL(url, 'https://x/'), path = u.pathname.slice(1), name = Object.keys(ROUTES).filter((r) => { const [m, p] = r.split(' '); return m === method && (path === p || path.startsWith(p + '/')) }).sort((a, b) => b.length - a.length)[0]
  if (!name) throw new Problem('Not found', 404)
  const id = decodeURIComponent(path.slice(name.length - method.length))
  return ROUTES[name](id, u.searchParams, body)
}
export { addFile, info }
