/** The work of one account: its pages, recordings and texts, the same in every browser where the person signs in.
 *
 * One Store per account. Every change gets the next number (`ver`), so a browser asks for "all after number 812". A browser
 * says which number its change is based on; if somebody was faster, it is refused and the browser gets the newer one first. */
import { Refused } from './auth.js'
import { PART } from './parcel.js'

const LARGEST = 700e6, EACH = 2e9, ALL = 4.7e9                 // the free plan has room for 5 GB
const KINDS = ['page', 'rec', 'plate', 'note'], KEY = /^[\w./-]{1,120}$/, FILE = /^[0-9a-f]{16,64}$/
const DAY = 86400e3

export class Store {
  constructor(state) { this.storage = state.storage }

  async fetch(request) {
    const url = new URL(request.url), [, what, key, n] = url.pathname.split('/'), sql = this.storage.sql, rows = (q, ...a) => sql.exec(q, ...a).toArray()
    if (what === 'clear') { await this.storage.deleteAll(); return new Response() }
    sql.exec(`CREATE TABLE IF NOT EXISTS items (kind TEXT NOT NULL, key TEXT NOT NULL, ver INTEGER NOT NULL, author TEXT NOT NULL, data TEXT, PRIMARY KEY (kind, key))`)
    sql.exec('CREATE INDEX IF NOT EXISTS items_ver ON items (ver)')
    sql.exec('CREATE TABLE IF NOT EXISTS files (key TEXT NOT NULL, n INTEGER NOT NULL, size INTEGER NOT NULL, at INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (key, n))')
    sql.exec('CREATE TABLE IF NOT EXISTS sums (name TEXT PRIMARY KEY, value INTEGER NOT NULL)')
    if (what === 'file' && request.method === 'PUT') {
      const data = await request.arrayBuffer()
      this.storage.transactionSync(() => {
        const old = rows('SELECT size FROM files WHERE key = ? AND n = ?', key, Number(n))[0]?.size ?? 0
        this.used(rows, data.byteLength - old)
        sql.exec('INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?)', key, Number(n), data.byteLength, Date.now(), data)
      })
      return new Response()
    }
    if (what === 'file') {
      const [part] = rows('SELECT data FROM files WHERE key = ? AND n = ?', key, Number(n))
      return part ? new Response(part.data, { headers: { 'X-Parts': String(rows('SELECT count(*) AS n FROM files WHERE key = ?', key)[0].n) } }) : new Response(null, { status: 404 })
    }
    if (request.method === 'GET') return Response.json(this.since(rows, Number(url.searchParams.get('since')), url.searchParams.get('me')))
    const data = await request.json()
    return Response.json(this.storage.transactionSync(() => this.take(rows, data)))
  }

  /** How many bytes the files have; `more` is added first. Kept as a number: Cloudflare counts every row that is read, and
   * counting thousands of files at every save used up the free amount of a day. */
  used(rows, more = 0) {
    let now = rows("SELECT value FROM sums WHERE name = 'used'")[0]?.value
    if (now === undefined) { now = rows('SELECT coalesce(sum(size), 0) AS s FROM files')[0].s; rows("INSERT INTO sums VALUES ('used', ?)", now) }
    if (more) rows("UPDATE sums SET value = ? WHERE name = 'used'", now + more)
    return now + more
  }
  /** Once a day: files whose page never came, because the browser was closed in between. */
  tidy(rows) {
    if (Date.now() - (rows("SELECT value FROM sums WHERE name = 'tidy'")[0]?.value ?? 0) < DAY) return
    rows("DELETE FROM files WHERE at < ? AND key NOT IN (SELECT key FROM items WHERE data IS NOT NULL AND kind != 'note')", Date.now() - DAY)
    rows("DELETE FROM sums WHERE name = 'used'")                       // counted again
    rows("INSERT OR REPLACE INTO sums VALUES ('tidy', ?)", Date.now())
  }
  /** Changes after `since`, about 1 MB at a time. Of what this browser sent itself, only the number. */
  since(rows, since, me) {
    const list = rows('SELECT kind, key, ver, author, length(data) AS size FROM items WHERE ver > ? ORDER BY ver LIMIT 300', since), items = []
    let next = since, size = 0
    for (const { kind, key, ver, author, size: s } of list) {
      if (items.length && size + s > 5e5) break
      next = ver
      if (author === me) { items.push({ kind, key, ver, own: true }); continue }
      size += s ?? 0
      items.push({ kind, key, ver, data: JSON.parse(rows('SELECT data FROM items WHERE kind = ? AND key = ?', kind, key)[0].data) })
    }
    return { items, next, more: rows('SELECT 1 FROM items WHERE ver > ? LIMIT 1', next).length > 0 }
  }
  take(rows, { me, items, gone }) {
    let ver = rows('SELECT coalesce(max(ver), 0) AS v FROM items')[0].v
    const now = (kind, key) => rows('SELECT ver, data IS NULL AS gone FROM items WHERE kind = ? AND key = ?', kind, key)[0]
    for (const { kind, key, base } of gone) {
      const old = now(kind, key)
      if (!old || old.gone || old.ver !== base) continue                // changed somewhere else meanwhile: it stays
      rows('UPDATE items SET data = NULL, ver = ?, author = ? WHERE kind = ? AND key = ?', ++ver, me, kind, key)
      if (kind !== 'note') { this.used(rows, -rows('SELECT coalesce(sum(size), 0) AS s FROM files WHERE key = ?', key)[0].s); rows('DELETE FROM files WHERE key = ?', key) }
    }
    const answers = items.map(({ kind, key, base, data, size }) => {
      const old = now(kind, key)
      if (old && !old.gone && old.ver !== base) return { newer: true }
      if (kind !== 'note' && rows('SELECT coalesce(sum(size), 0) AS s FROM files WHERE key = ?', key)[0].s !== size && !(size === null && old && !old.gone)) return { file: true }
      rows('INSERT OR REPLACE INTO items VALUES (?, ?, ?, ?, ?)', kind, key, ++ver, me, JSON.stringify(data))
      return { ver }
    })
    this.tidy(rows)
    return { answers, used: this.used(rows) }
  }
}

const store = (env, user) => env.STORE.get(env.STORE.idFromName(user.home ?? user.username))
export const clear = (env, user) => store(env, user).fetch('https://store/clear')

export const since = async (env, user, query) => {
  const from = Number(query.get('since') || 0), me = String(query.get('me') || '').slice(0, 40)
  if (!Number.isInteger(from) || from < 0) throw new Refused(400, 'The number is not valid')
  return (await store(env, user).fetch(`https://store/?since=${from}&me=${encodeURIComponent(me)}`)).json()
}
export async function save(db, env, user, { me, items = [], gone = [] }) {
  const good = (x) => KINDS.includes(x?.kind) && typeof x.key === 'string' && (x.kind === 'note' ? KEY : FILE).test(x.key) && Number.isInteger(x.base)
  if (typeof me !== 'string' || !me || me.length > 40 || !Array.isArray(items) || !Array.isArray(gone) || items.length > 300 || gone.length > 300 || ![...items, ...gone].every(good)
    || !items.every((x) => x.data && typeof x.data === 'object' && (x.size === null || Number.isInteger(x.size)))) throw new Refused(400, 'This cannot be saved')
  const r = await store(env, user).fetch('https://store/', { method: 'POST', body: JSON.stringify({ me, items, gone }) })
  if (!r.ok) throw new Refused(503, 'This could not be saved online. Try again')
  const { answers, used } = await r.json()
  if (used !== user.space) await db.prepare('UPDATE users SET space = ? WHERE id = ?').bind(used, user.id).run()
  return { answers }
}
const place = (key, n) => { if (!FILE.test(key) || !/^\d{1,3}$/.test(n)) throw new Refused(400, 'There is no such file'); return `https://store/file/${key}/${Number(n)}` }
export async function putFile(db, env, user, request, key, n) {
  const at = place(key, n)
  if (Number(request.headers.get('content-length') || 0) > PART || (Number(n) + 1) * PART > LARGEST + PART) throw new Refused(413, 'This file is too large')
  const data = await request.arrayBuffer(), size = data.byteLength
  if (!size || size > PART) throw new Refused(400, 'The file did not arrive as a whole')
  const { used } = await db.prepare('SELECT (SELECT coalesce(sum(space), 0) FROM users) + (SELECT coalesce(sum(bytes), 0) FROM packages) AS used').first()
  if (user.space + size > EACH || used + size > ALL) throw new Refused(507, 'The online space is full. Push finished work to Hugging Face to free some')
  if (!(await store(env, user).fetch(at, { method: 'PUT', body: data })).ok) throw new Refused(503, 'This could not be saved online. Try again')
  return { ok: true }
}
export async function getFile(env, user, key, n) {
  const r = await store(env, user).fetch(place(key, n))
  if (!r.ok) throw new Refused(404, 'This file is not online')
  return new Response(r.body, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, no-store', 'X-Parts': r.headers.get('x-parts') } })
}
