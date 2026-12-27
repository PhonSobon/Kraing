/** Runs the Worker in Node, with an empty SQLite database standing in for D1 and a made-up browser behind the relay. */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { sha256 } from '../worker/auth.js'
import worker, { Parcel, Store } from '../worker/index.js'

const FOLDER = new URL('../migrations/', import.meta.url)
const SCHEMA = readdirSync(FOLDER).sort().map((f) => readFileSync(new URL(f, FOLDER), 'utf8')).join('\n')
export const KEY = 'ab'.repeat(32), SALT = 'cd'.repeat(16), HOME = 'https://kraing.test'

function d1() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys = ON')
  sqlite.exec(SCHEMA)
  const prepare = (sql, args = []) => {
    const exec = () => ({ results: sqlite.prepare(sql).all(...args).map((r) => ({ ...r })) })
    return { bind: (...a) => prepare(sql, a), exec, all: async () => exec(), run: async () => exec(), first: async () => exec().results[0] ?? null }
  }
  return {
    sqlite, prepare: (sql) => prepare(sql),
    async batch(list) {
      sqlite.exec('BEGIN')
      try { const out = list.map((s) => s.exec()); sqlite.exec('COMMIT'); return out } catch (e) { sqlite.exec('ROLLBACK'); throw e }
    },
  }
}

/** The storage of the Parcels and Stores: one small SQLite database each. */
function objects(Kind) {
  const all = new Map()
  return { all, idFromName: (n) => n, get: (id) => {
    if (!all.has(id)) {
      const make = () => new DatabaseSync(':memory:'), box = { db: make(), alarm: null }
      const exec = (q, ...a) => { const rows = box.db.prepare(q).all(...a.map((x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : x))); return { one: () => rows[0], toArray: () => rows } }
      box.parcel = new Kind({ storage: { transactionSync: (f) => f(), sql: { exec }, setAlarm: async (t) => { box.alarm = t }, deleteAlarm: async () => { box.alarm = null }, deleteAll: async () => { box.db = make(); box.empty = true } } })
      box.rows = () => box.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'parts'").get().n && box.db.prepare('SELECT count(*) AS n FROM parts').get().n
      all.set(id, box)
    }
    return { fetch: (url, init) => all.get(id).parcel.fetch(new Request(url, init)) }
  } }
}

export async function kraing() {
  const calls = [], relay = { answer: null }
  const env = {
    PARCEL: objects(Parcel), STORE: objects(Store),
    DB: d1(), ASSETS: { fetch: async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }) },
    RELAY: { idFromName: (n) => n, get: (id) => ({ fetch: async (url, init) => {
      if (String(url.url ?? url).endsWith('/close')) { calls.push([id, 'close']); return new Response() }
      calls.push([id, JSON.parse(init.body)])
      return relay.answer === null ? new Response(null, { status: 503 }) : new Response(relay.answer)
    } }) },
  }
  const hash = await sha256(`${SALT}:${KEY}`)
  for (const [name, role] of [['admin', 'admin'], ['dara', 'annotator'], ['sok', 'inspector'], ['maly', 'manager']])
    env.DB.sqlite.prepare("INSERT INTO users (username, name, role, must_change, password_salt, password_hash, created, home) VALUES (?,?,?,0,?,?,'2026-01-01T00:00:00Z',?)").run(name, name, role, SALT, hash, name)
  /** A browser: keeps its cookie, and sends its Origin. */
  const browser = async (who, key = KEY) => {
    let cookie = ''
    const call = async (method, path, body, headers = {}) => {
      const r = await worker.fetch(new Request(HOME + path, { method, headers: { cookie, ...(method !== 'GET' && !path.startsWith('/mcp') && { origin: HOME }), ...headers }, body: body === undefined ? undefined : typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body) }), env)
      const set = r.headers.get('set-cookie')
      if (set) cookie = set.split(';')[0]
      const text = await r.text()
      let json
      try { json = JSON.parse(text) } catch { /* a page */ }
      return { status: r.status, json, text, headers: r.headers }
    }
    if (who) { const r = await call('POST', '/api/auth/login', { username: who, key }); if (r.status !== 200) throw new Error(r.text) }
    return call
  }
  return { env, browser, calls, relay, sql: (q, ...a) => env.DB.sqlite.prepare(q).all(...a).map((r) => ({ ...r })) }
}

export const VERIFIER = 'v'.repeat(50), CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')
export const BACK = 'http://localhost:4567/callback'
/** The whole sign-in of an app -> { client_id, tokens, ask } */
export async function connectApp(browser, person, back = BACK) {
  const out = await browser(), client_id = (await out('POST', '/oauth/register', { client_name: 'Claude Code', redirect_uris: [back] })).json.client_id
  const q = { client_id, redirect_uri: back.replace('4567', '9999'), response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', state: 's1', resource: `${HOME}/mcp` }
  const to = new URL((await person('POST', '/api/connect/allow', { ...q, allow: true })).json.to)
  const form = (f) => out('POST', '/oauth/token', new URLSearchParams(f).toString())
  const change = () => form({ grant_type: 'authorization_code', client_id, code: to.searchParams.get('code'), code_verifier: VERIFIER, redirect_uri: q.redirect_uri })
  const tokens = (await change()).json
  const ask = async (method, params, token = tokens.access_token) => out('POST', '/mcp', { jsonrpc: '2.0', id: 7, method, params }, { authorization: `Bearer ${token}`, origin: 'https://claude.ai' })
  return { client_id, tokens, ask, form, change, to, q, out }
}
