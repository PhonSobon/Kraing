/** Keeps this browser and the person's Store online the same (worker/store.js).
 *
 * The work is always done on the copy in this browser, also without internet. `sync` of a page, recording or note says which
 * online version (`ver`) it had at which local revision (`rev`): another `rev` now means that it must be sent. Photos and
 * sound of another browser are fetched when somebody opens them. If both browsers changed the same page, a reviewed page
 * wins over one that is not reviewed; otherwise the one changed last stays. */
import { changed, info, inside, onWrite, Problem, sha256 } from './db.js'

const PART = 1_500_000, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))
const RECORDS = {
  page: { store: 'pages', files: 'photos', key: (p) => p.hash, out: ({ sync, rev, added, hash, ...p }) => p, same: (p) => [p.status, p.lines, p.moved ?? null] },
  rec: { store: 'recordings', files: 'audio', key: (r) => r.id, out: ({ sync, rev, added, peaks, ...r }) => r, same: (r) => [r.segments] },
  plate: { store: 'plates', files: 'platephotos', key: (p) => p.id, out: ({ sync, rev, added, ...p }) => p, same: (p) => [p.status, p.plates] },
  note: { store: 'info', key: (n) => n.key, out: ({ value, updated_at }) => ({ value, updated_at }), same: (n) => [n.value] },
}
const STORES = ['pages', 'photos', 'recordings', 'audio', 'plates', 'platephotos', 'info']
const isDirty = (x) => x.rev !== x.sync?.rev
const time = (v) => Date.parse(v || '') || 0
const listOf = (s, get, kind) => get(kind === 'note' ? s.info.getAll(IDBKeyRange.bound('note:', 'note:\uffff')) : s[RECORDS[kind].store].getAll())
const put = (s, kind, x) => (kind === 'note' ? s.info.put(x, `note:${x.key}`) : s[RECORDS[kind].store].put(x))

async function call(method, path, body, tries = 3) {
  for (let n = 1; ; n++) {
    const binary = body instanceof Blob, last = n >= tries
    let r
    try { r = await fetch('/api/store' + path, { method, headers: body && { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' }, body: body && (binary ? body : JSON.stringify(body)) }) } catch { if (last) throw new Problem('No internet. Your work is kept in this browser and sent later') }
    if (r?.ok) return r
    if (r && (last || r.status < 500 || r.status === 507)) throw new Problem((await r.json().catch(() => ({}))).error || `The website answered ${r.status}`, r.status)
    await sleep(800 * n)
  }
}
/** Runs `one(item)` for all, four at the same time. */
async function each(list, one) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(4, list.length) }, async () => { while (next < list.length) await one(list[next++]) }))
}

/** The photo or sound with this hash, from the person's Store. */
export async function fetchFile(key) {
  const first = await call('GET', `/file/${key}/0`), many = Number(first.headers.get('x-parts')), parts = [await first.blob()]
  await each(Array.from({ length: many - 1 }, (_, n) => n + 1), async (n) => { parts[n] = await (await call('GET', `/file/${key}/${n}`)).blob() })
  const blob = new Blob(parts)
  if (!(await sha256(await blob.arrayBuffer())).startsWith(key)) throw new Problem('This file did not arrive as a whole. Try again')
  return blob
}

// ---------- what the person sees ----------
let now = { state: 'busy', text: 'Checking…', why: '' }
const watchers = new Set()
const say = (state, text, why = '') => { now = { state, text, why }; watchers.forEach((f) => f(now)) }
/** Calls f({ state: "ok" | "busy" | "bad", text, why }) now and at every change. */
export const onSync = (f) => { watchers.add(f); f(now); return () => watchers.delete(f) }

// ---------- from the Store to this browser ----------
function freeId(used, wanted) {
  const [, stem, ext] = /^(.*?)(\.\w+)?$/s.exec(wanted)
  let id = wanted
  for (let n = 2; used.has(id.toLowerCase()); n++) id = `${stem} (${n})${ext || ''}`
  used.add(id.toLowerCase())
  return id
}
/** Is the one here better than the one online, if both were changed? */
function better(kind, here, there) {
  if ((kind === 'page' || kind === 'plate') && (here.status === 'reviewed') !== (there.status === 'reviewed')) return here.status === 'reviewed'
  return time(here.updated_at) > time(there.updated_at)
}
async function pull(me) {
  for (let more = true; more; ) {
    const since = (await info.get('sync-seq')) ?? 0, r = await (await call('GET', `?since=${since}&me=${me}`)).json(), touched = new Set()
    await inside(STORES, 'readwrite', async (s, get) => {
      const have = {}, ids = new Set()
      for (const kind of new Set(r.items.map((i) => i.kind))) {
        have[kind] = new Map((await listOf(s, get, kind)).map((x) => [RECORDS[kind].key(x), x]))
        if (kind === 'page') for (const p of have.page.values()) ids.add(p.id.toLowerCase())
      }
      for (const { kind, key, ver, data, own } of r.items) {
        const how = RECORDS[kind]
        if (!how) continue
        const mine = have[kind].get(key), waits = `gone:${kind}/${key}`, note = () => { touched.add(kind); if (kind === 'rec') touched.add(`rec:${key}`) }
        if (own) {                                             // it arrived, but the answer to this browser may have been lost
          if (mine && ver > (mine.sync?.ver ?? 0)) { const x = { ...mine, sync: { ver, rev: null } }; put(s, kind, x); have[kind].set(key, x) }
          else if (!mine && (await get(s.info.get(waits))) < ver) s.info.put(ver, waits)
          continue
        }
        if (!mine) {
          if (data === null) continue
          if ((await get(s.info.get(waits))) >= ver) continue                       // was deleted here just now
          s.info.delete(waits)
          const x = { ...data, ...(kind === 'page' ? { id: freeId(ids, data.id), hash: key } : kind === 'note' ? { key } : { id: key }), rev: 1, added: Date.now(), sync: { ver, rev: 1 } }
          put(s, kind, x); have[kind].set(key, x); note()
        } else if (data === null) {
          if (isDirty(mine)) { put(s, kind, { ...mine, sync: undefined }); continue }        // changed here since then: it is sent again
          if (kind === 'note') s.info.delete(`note:${key}`); else { s[how.store].delete(mine.id); s[how.files].delete(mine.id) }
          have[kind].delete(key); note()
        } else if (ver > (mine.sync?.ver ?? 0)) {
          if (JSON.stringify(how.same(mine)) === JSON.stringify(how.same(data))) put(s, kind, { ...mine, sync: { ver, rev: mine.rev } })
          else if (isDirty(mine) && better(kind, mine, data)) put(s, kind, { ...mine, sync: { ver, rev: null } })
          else {
            const { id, hash, added, peaks } = mine
            put(s, kind, { ...data, ...(kind === 'page' ? { id, hash } : kind === 'rec' ? { id, peaks } : kind === 'plate' ? { id } : { key }), added, rev: mine.rev + 1, sync: { ver, rev: mine.rev + 1 } }); note()
          }
        }
      }
      s.info.put(r.next, 'sync-seq')
    })
    if (touched.has('page')) changed('pages', true)
    for (const t of touched) if (t.startsWith('rec:')) changed(t, true)
    if (touched.has('rec')) changed('speech', true)
    if (touched.has('plate')) changed('plates', true)
    more = r.more
  }
}

// ---------- from this browser to the Store ----------
async function upload(blob, key) {
  await each(Array.from({ length: Math.ceil(blob.size / PART) }, (_, n) => n), (n) => call('PUT', `/file/${key}/${n}`, blob.slice(n * PART, (n + 1) * PART), 4))
}
/** -> true if somebody was faster and there is something to fetch first */
async function push(me) {
  const { gone, dirty } = await inside(STORES, 'readonly', async (s, get) => {
    const range = IDBKeyRange.bound('gone:', 'gone:\uffff'), keys = await get(s.info.getAllKeys(range)), vers = await get(s.info.getAll(range)), dirty = []
    for (const kind of Object.keys(RECORDS)) for (const x of await listOf(s, get, kind)) if (isDirty(x)) dirty.push({ kind, key: RECORDS[kind].key(x), x })
    return { gone: keys.map((k, n) => { const cut = k.indexOf('/'); return { kind: k.slice(5, cut), key: k.slice(cut + 1), base: vers[n], k } }), dirty }
  })
  for (let n = 0; n < gone.length; n += 200) {
    const part = gone.slice(n, n + 200)
    await call('POST', '', { me, gone: part.map(({ k, ...g }) => g) })
    await inside(['info'], 'readwrite', async (s) => { for (const g of part) s.info.delete(g.k) })
  }
  let sent = 0, faster = false
  const size = (o) => new TextEncoder().encode(JSON.stringify(o)).length, tell = () => { if (dirty.length > 3) say('busy', `Saving online, ${sent.toLocaleString('en-US')} of ${dirty.length.toLocaleString('en-US')}`); else say('busy', 'Saving online…') }
  for (let at = 0; at < dirty.length; ) {
    tell()
    const group = []
    for (let bytes = 0; at < dirty.length && group.length < 40; at++) {
      const { kind, key, x } = dirty[at], how = RECORDS[kind], file = how.files && (await inside([how.files], 'readonly', (s, get) => get(s[how.files].get(x.id))))
      const item = { kind, key, base: x.sync?.ver ?? 0, data: how.out(x), size: file ? file.blob.size : null }, b = size(item)
      if (b > 1.6e6) { sent++; console.warn('Too large to be saved online', key); continue }
      if (group.length && bytes + b > 1.6e6) break
      bytes += b; group.push({ item, x, blob: file?.blob })
    }
    if (!group.length) continue
    const post = async (list) => {
      const { answers } = await (await call('POST', '', { me, items: list.map((g) => g.item) })).json(), done = list.filter((g, n) => { g.answer = answers[n]; return answers[n].ver })
      faster ||= answers.some((a) => a.newer)
      await inside(STORES, 'readwrite', async (s, get) => {
        for (const { item: { kind, key }, x, answer } of done) {
          const is = await get(kind === 'note' ? s.info.get(`note:${key}`) : s[RECORDS[kind].store].get(x.id))
          if (is && RECORDS[kind].key(is) === key) put(s, kind, { ...is, sync: { ver: answer.ver, rev: x.rev } })
          else s.info.put(answer.ver, `gone:${kind}/${key}`)                          // deleted here while it was on its way
        }
      })
      sent += done.length
      return list.filter((g) => g.answer.file)
    }
    const files = await post(group)
    await each(files.filter((g) => g.blob), async (g) => { await upload(g.blob, g.item.key); sent++; tell(); sent-- })
    const again = files.filter((g) => g.blob)
    if (again.length) await post(again)
  }
  return faster
}

// ---------- when ----------
let running = null, wanted = false, timer = 0, me = ''
const lock = (work) => (navigator.locks ? navigator.locks.request('kraing-sync', work) : work())       // one tab at a time
/** Brings both sides together now. Never fails: it says what is wrong and tries again later. */
export function syncNow() {
  clearTimeout(timer); timer = 0
  wanted = true
  return (running ??= (async () => {
    try {
      await lock(async () => {
        me = (await info.get('sync-me')) || crypto.randomUUID()
        await info.set('sync-me', me)
        while (wanted) {
          wanted = false
          await pull(me)
          for (let n = 0; n < 5 && (await push(me)); n++) await pull(me)
        }
      })
      if (!timer) say('ok', 'Saved online')
    } catch (e) {
      if (!(e instanceof Problem)) console.error(e)
      if (e?.status !== 401) say('bad', 'Not saved online', e instanceof Problem ? e.message : 'Something went wrong')
    } finally { running = null }
  })())
}
let started = false
/** Starts once. In a browser that is new for this account, waits until the list of the work is here. */
export async function startSync() {
  if (started) return
  started = true
  const fresh = (await info.get('sync-seq')) === undefined
  onWrite(() => { if (now.state === 'ok') say('busy', 'Saving online…'); clearTimeout(timer); timer = setTimeout(syncNow, 1200) })
  const look = () => { if (document.visibilityState === 'visible') syncNow() }
  setInterval(look, 60e3)
  for (const e of ['focus', 'online']) window.addEventListener(e, look)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') syncNow(); else look() })
  const first = syncNow()
  if (fresh) await Promise.race([first, new Promise((ok) => { const t = setInterval(async () => { if ((await info.get('sync-seq').catch(() => 0)) !== undefined) { clearInterval(t); ok() } }, 150) }), sleep(15e3)])
}
