/** Kraing on Cloudflare: sign-in, accounts, the activity log, and the door for a person's own Claude Code.
 *
 * The work of a person is in their browser and in their own Store (store.js), so that it is the same in every browser. Only
 * that person can fetch it. A package for another person waits in a Parcel (packages.js) until it is received. What a
 * person's Claude Code opens comes from the browser, passes through (relay.js) and is not kept. */
import { INSTRUCTIONS, TOOLS, VERSIONS } from '../local/tool-list.js'
import { entries, log, overview, REPORTED } from './activity.js'
import * as auth from './auth.js'
import * as connect from './connect.js'
import * as packages from './packages.js'
import { CLOSED } from './relay.js'
import * as store from './store.js'

export { Parcel } from './parcel.js'
export { Relay } from './relay.js'
export { Store } from './store.js'

const { Refused } = auth
const MAX_BODY = 2_000_000
const ROLES = {
  admin: ['Administrator', 'Adds the accounts and sees the activity of everybody.'],
  manager: ['Project Manager', 'Prepares the pages and recordings, gives packages to the others, exports and pushes the datasets.'],
  annotator: ['Annotator', 'Gets packages, writes the text and sends them back.'],
  inspector: ['Reviewer', 'Gets packages, corrects the text and marks the pages as reviewed.'],
}
const HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin', 'X-Robots-Tag': 'noindex, nofollow',
}
// The browser itself pushes to Hugging Face, which keeps large files at the other addresses.
const HUB = 'https://huggingface.co https://*.huggingface.co https://*.hf.co https://*.amazonaws.com'
const CSP = (scripts) => [`default-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'${scripts}`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data: blob:`,
  `media-src 'self' blob:`, `connect-src 'self' blob: ${HUB}`, `worker-src 'self' blob:`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`].join('; ')

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } })
const profile = (u) => ({
  username: u.username, home: u.home ?? u.username, name: u.name, role: u.role, role_label: ROLES[u.role][0], active: !!u.active, must_change: !!u.must_change,
  permissions: [...(u.role === 'admin' ? ['users.manage'] : []), ...(packages.maySend(u) ? ['packages.send'] : [])], space: u.space ?? 0, created: u.created, last_login: u.last_login, last_seen: u.last_seen,
})
const nameOf = (v) => (typeof v === 'string' ? v : '').trim().toLowerCase().slice(0, 32)
const relay = (env, user) => env.RELAY.get(env.RELAY.idFromName(String(user.id)))
const closePages = (env, user) => relay(env, user).fetch('https://relay/close').catch(() => {})

async function body(request) {
  if (Number(request.headers.get('content-length') || 0) > MAX_BODY) throw new Refused(413, 'The request is too large')
  const text = await request.text()
  if (text.length > MAX_BODY) throw new Refused(413, 'The request is too large')
  return text
}
async function object(request) {
  let data
  try { data = JSON.parse(await body(request)) } catch (e) { if (e instanceof Refused) throw e }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Refused(400, 'Send an object')
  return data
}
async function newName(db, v) {
  const username = nameOf(v)
  if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(username)) throw new Refused(400, 'A user name has 2 to 32 letters a-z, digits, dots, _ or -')
  if (await db.prepare('SELECT 1 FROM users WHERE username = ?').bind(username).first()) throw new Refused(400, 'This user name exists already')
  return username
}
async function account(db, username) {
  const user = await db.prepare('SELECT * FROM users WHERE username = ?').bind(nameOf(decodeURIComponent(username))).first()
  if (!user) throw new Refused(404, 'User not found')
  return user
}
const role = (v) => { if (!Object.hasOwn(ROLES, v)) throw new Refused(400, 'Choose a role'); return v }
const fullName = (v, other) => (typeof v === 'string' ? v.trim().slice(0, 200) : '') || other

/** [method, path, who may ask, what it does]. "first": also with a first password that is not changed yet. */
const ROUTES = [
  ['GET', '/api/auth/me', 'all', async ({ user }) => ({ user: user && profile(user) })],
  ['POST', '/api/auth/salt', 'all', async ({ db, request }) => {
    await auth.limit(db, `salt:${auth.address(request)}`, 60, 900)
    return { salt: await auth.saltFor(db, nameOf((await object(request)).username)) }
  }],
  ['POST', '/api/auth/login', 'all', async ({ db, request }) => {
    const data = await object(request), username = nameOf(data.username), ip = auth.address(request)
    await auth.limit(db, `login:${ip}`, 40, 900)
    await auth.limit(db, `login:${username}:${ip}`, 8, 600)
    await auth.limit(db, `login-all:${username}`, 60, 3600)          // many computers cannot share the guessing
    const user = await db.prepare('SELECT * FROM users WHERE username = ?').bind(username).first()
    const good = await auth.matches(user || { password_salt: '', password_hash: '0'.repeat(64) }, String(data.key))
    if (!user || !good || !user.active) {
      if (user) await log(db, request, user, 'login.failed', { ok: false })
      throw new Refused(401, 'Wrong user name or password (or the account is deactivated)')
    }
    await auth.forget(db, `login:${username}:${ip}`)
    await auth.giveBack(db, [`login:${ip}`, `login-all:${username}`, `salt:${ip}`])
    const cookie = await auth.startSession(db, request, user.id)
    await log(db, request, user, 'login')
    return json({ user: profile(user) }, 200, { 'Set-Cookie': cookie })
  }],
  ['POST', '/api/auth/logout', 'all', async ({ db, request, user }) => {
    if (user) await log(db, request, user, 'logout')
    return json({ ok: true }, 200, { 'Set-Cookie': await auth.endSession(db, request) })
  }],
  ['POST', '/api/auth/password', 'first', async ({ db, request, user, env }) => {
    const data = await object(request)
    await auth.limit(db, `password:${user.id}`, 10, 900)
    if (!(await auth.matches(user, String(data.current)))) throw new Refused(400, 'The current password is wrong')
    const steps = [], rename = data.username !== undefined && nameOf(data.username) !== user.username
    if (rename) {
      if (user.role !== 'admin') throw new Refused(403, 'Only an administrator can change a user name')
      const username = await newName(db, data.username)
      steps.push(db.prepare('UPDATE users SET username = ? WHERE id = ?').bind(username, user.id),
        db.prepare('UPDATE activity SET username = ? WHERE username = ?').bind(username, user.username))      // the log stays with the person
    }
    if (data.key || user.must_change) {
      const { salt, hash } = await auth.secret(data)
      steps.push(db.prepare('UPDATE users SET password_salt = ?, password_hash = ?, must_change = 0 WHERE id = ?').bind(salt, hash, user.id), ...(await auth.endAll(db, user.id, request)))
    }
    if (steps.length) await db.batch(steps)
    const now = rename ? { ...user, username: nameOf(data.username) } : user
    if (rename) await log(db, request, now, 'user.rename', { detail: `${user.username} is now ${now.username}` })
    if (data.key) { await log(db, request, now, 'password.change'); await closePages(env, user) }
    return { ok: true }
  }],

  ['GET', '/api/users', 'admin', async ({ db }) => ({
    users: (await db.prepare("SELECT * FROM users ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'manager' THEN 1 WHEN 'annotator' THEN 2 ELSE 3 END, username").all()).results.map(profile),
    roles: Object.entries(ROLES).map(([id, [label, description]]) => ({ id, label, description })),
  })],
  ['POST', '/api/users', 'admin', async ({ db, request, user }) => {
    const data = await object(request), username = await newName(db, data.username)
    const { salt, hash } = await auth.secret(data)
    const made = await db.prepare('INSERT INTO users (username, name, role, password_salt, password_hash, created, home) VALUES (?,?,?,?,?,?,lower(hex(randomblob(8)))) RETURNING *')
      .bind(username, fullName(data.name, username), role(data.role), salt, hash, auth.now()).first()
    await log(db, request, user, 'user.create', { detail: `${username}, ${ROLES[made.role][0]}` })
    return json(profile(made), 201)
  }],
  ['PATCH', '/api/users/:id', 'admin', async ({ db, request, user, id, env }) => {
    const data = await object(request), u = await account(db, id), what = []
    if (u.id === user.id && (data.active === false || (data.role ?? 'admin') !== 'admin')) throw new Refused(400, 'You cannot deactivate yourself or take away your own administrator role')
    if (u.id === user.id && data.key) throw new Refused(400, 'Change your own password in the menu of your account')
    const next = { name: fullName(data.name, u.name), role: role(data.role ?? u.role), active: typeof data.active === 'boolean' ? Number(data.active) : u.active }
    if (next.name !== u.name) what.push('name')
    if (next.role !== u.role) what.push(ROLES[next.role][0])
    if (next.active !== u.active) what.push(next.active ? 'activated' : 'deactivated')
    const steps = [db.prepare('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?').bind(next.name, next.role, next.active, u.id)]
    if (data.key) {
      const { salt, hash } = await auth.secret(data)
      steps.push(db.prepare('UPDATE users SET password_salt = ?, password_hash = ?, must_change = 1 WHERE id = ?').bind(salt, hash, u.id))
      what.push('new first password')
    }
    const out = data.key || !next.active
    if (out) steps.push(...(await auth.endAll(db, u.id)))
    await db.batch(steps)
    if (out) await closePages(env, u)
    if (what.length) await log(db, request, user, 'user.update', { detail: `${u.username}: ${what.join(', ')}` })
    return profile(await account(db, u.username))
  }],
  ['DELETE', '/api/users/:id', 'admin', async ({ db, request, user, id, env }) => {
    const u = await account(db, id)
    if (u.id === user.id) throw new Refused(400, 'You cannot delete yourself')
    await packages.forgetUser(db, env, u.id)
    await store.clear(env, u)
    await db.prepare('DELETE FROM users WHERE id = ?').bind(u.id).run()
    await closePages(env, u)
    await log(db, request, user, 'user.delete', { detail: u.username })
    return { ok: true }
  }],

  ['GET', '/api/activity', 'admin', ({ db, url }) => entries(db, url.searchParams)],
  ['GET', '/api/activity/overview', 'admin', ({ db, url }) => overview(db, url.searchParams)],
  // The work happens in the browser, so the browser says how much was done. It cannot say anything else.
  ['POST', '/api/activity', 'user', async ({ db, request, user }) => {
    const { action, amount } = await object(request)
    if (!REPORTED.includes(action) || !Number.isInteger(amount) || amount < 1 || amount > 1e6) throw new Refused(400, 'Unknown action')
    await log(db, request, user, action, { amount })
    return { ok: true }
  }],

  ['GET', '/api/packages', 'user', ({ db, user }) => packages.list(db, user)],
  ['POST', '/api/packages', 'user', async ({ db, request, user }) => json(await packages.create(db, user, await object(request)), 201)],
  ['PATCH', '/api/packages/:id', 'user', async ({ db, env, request, user, id }) => packages.change(db, env, request, user, id, await object(request))],
  ['DELETE', '/api/packages/:id', 'user', ({ db, env, request, user, id }) => packages.remove(db, env, request, user, id)],
  ['POST', '/api/packages/:id/file', 'user', async ({ db, env, request, user, id }) => packages.begin(db, env, user, id, await object(request))],
  ['PUT', '/api/packages/:id/file/:n', 'user', ({ db, env, request, user, id, n }) => packages.put(db, env, user, request, id, n)],
  ['GET', '/api/packages/:id/file/:n', 'user', ({ db, env, user, id, n }) => packages.get(db, env, user, id, n)],

  // the person's own work; there is no way to ask for the work of somebody else
  ['GET', '/api/store', 'user', ({ env, user, url }) => store.since(env, user, url.searchParams)],
  ['POST', '/api/store', 'user', async ({ db, env, request, user }) => store.save(db, env, user, await object(request))],
  ['PUT', '/api/store/file/:id/:n', 'user', ({ db, env, request, user, id, n }) => store.putFile(db, env, user, request, id, n)],
  ['GET', '/api/store/file/:id/:n', 'user', ({ env, user, id, n }) => store.getFile(env, user, id, n)],

  ['GET', '/api/connect', 'user', async ({ db, user }) => ({ connections: await connect.mine(db, user) })],
  ['GET', '/api/connect/request', 'user', async ({ db, url }) => {
    const [app, at] = await connect.wanted(db, url.origin, Object.fromEntries(url.searchParams))
    return { app, local: at === 'local' }
  }],
  ['POST', '/api/connect/allow', 'user', async ({ db, url, request, user }) => connect.allow(db, url.origin, user, await object(request))],
  ['DELETE', '/api/connect/:id', 'user', async ({ db, request, user, id }) => { await connect.disconnect(db, request, user, id); return { ok: true } }],
  ['GET', '/api/relay', 'user', ({ env, user, request }) => {
    if (request.headers.get('upgrade') !== 'websocket') throw new Refused(426, 'This address is for the pages of Kraing')
    return relay(env, user).fetch(request)
  }],
].map(([method, path, who, run]) => ({ method, who, run, test: new RegExp(`^${path.replace(/:\w+/g, '([^/]+)')}$`) }))

async function api(request, env, url) {
  const db = env.DB, outside = request.headers.get('origin')
  // A page of another website cannot leave out its Origin, and a WebSocket always has one
  if ((outside !== null || !['GET', 'HEAD'].includes(request.method) || request.headers.has('upgrade')) && outside !== url.origin)
    throw new Refused(403, 'Requests from other websites are not allowed')
  const user = await auth.currentUser(db, request)
  for (const r of ROUTES) {
    const m = r.method === request.method && r.test.exec(url.pathname)
    if (!m) continue
    if (r.who !== 'all' && !user) throw new Refused(401, 'Please sign in')
    if (['user', 'admin'].includes(r.who) && user.must_change) throw new Refused(403, 'Choose your own password first')
    if (r.who === 'admin' && user.role !== 'admin') throw new Refused(403, 'Only an administrator can do this')
    const answer = await r.run({ db, env, request, url, user, id: m[1], n: m[2] })
    return answer instanceof Response ? answer : json(answer)
  }
  throw new Refused(404, 'Not found')
}

// ---------- the person's own Claude Code ----------
const rpcError = (id, code, message) => json({ jsonrpc: '2.0', id, error: { code, message } })
// The tools that change or open something: [the action in the log, how much]
const LOGGED = { open_page: 'ai.open', save_draft: 'ai.draft', correct_clips: 'ai.speech', save_plates: 'ai.plate' }

async function mcp(request, env, url) {
  const db = env.DB, origin = request.headers.get('origin')
  if (origin !== null && ![url.origin, 'https://claude.ai', 'https://claude.com', 'https://chatgpt.com'].includes(origin)) return json({ error: 'Requests from other websites are not allowed' }, 403)
  const who = await connect.person(db, request)
  if (!who) return json({ error: 'Sign in to Kraing first' }, 401, { 'WWW-Authenticate': `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource/mcp", scope="kraing"` })
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } })     // no sessions and no stream
  let m
  try { m = JSON.parse(await body(request)) } catch (e) { if (e instanceof Refused) throw e; return rpcError(null, -32700, 'This is not JSON') }
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return rpcError(null, -32600, 'Send one JSON-RPC 2.0 message')
  if (m.id === undefined || !m.method) return new Response(null, { status: 202 })                          // a notification
  const ok = (result) => json({ jsonrpc: '2.0', id: m.id, result }), params = m.params ?? {}
  if (m.method === 'initialize') return ok({
    protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0], capabilities: { tools: {} },
    serverInfo: { name: 'kraing', title: 'Kraing', version: '2.0.0' }, instructions: INSTRUCTIONS,
  })
  if (m.method === 'ping') return ok({})
  if (m.method === 'tools/list') return ok({ tools: TOOLS })
  if (m.method !== 'tools/call') return rpcError(m.id, -32601, 'Method not found')
  const args = params.arguments ?? {}
  if (!TOOLS.some((t) => t.name === params.name) || typeof args !== 'object' || Array.isArray(args)) return rpcError(m.id, -32602, 'There is no such tool')
  const answer = await relay(env, who.user).fetch('https://relay/', { method: 'POST', body: JSON.stringify({ tool: params.name, args, app: who.app }) })
  if (!answer.ok) return ok({ content: [{ type: 'text', text: CLOSED }], isError: true })
  // Written by the person's own browser. A photo is large, so the text is passed on without reading it.
  const result = await answer.text()
  const done = result.startsWith('{"isError":false') && LOGGED[params.name]
  if (done) await log(db, request, who.user, done, { detail: who.app, amount: { correct_clips: args.clips, save_plates: args.photos }[params.name]?.length ?? 1 })
  return new Response(`{"jsonrpc":"2.0","id":${JSON.stringify(m.id)},"result":${result}}`, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
}

async function answer(request, env, url) {
  const path = url.pathname
  if (path === '/mcp') return mcp(request, env, url)
  if (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp') return json(connect.resource(url.origin))
  if (path === '/.well-known/oauth-authorization-server') return json(connect.server(url.origin))
  if (path === '/oauth/register' && request.method === 'POST') return json(await connect.register(env.DB, await object(request)), 201)
  if (path === '/oauth/token' && request.method === 'POST') return json(await connect.token(env.DB, request, new URLSearchParams(await body(request))))
  if (path.startsWith('/api/') || path.startsWith('/oauth/') || path.startsWith('/.well-known/')) return api(request, env, url)
  const file = await env.ASSETS.fetch(request), page = new Response(file.body, file)
  if ((page.headers.get('content-type') || '').startsWith('text/html')) {
    page.headers.set('Cache-Control', 'public, max-age=0, must-revalidate, no-transform')      // Cloudflare adds no script of its own
    page.headers.set('Content-Security-Policy', CSP(path.startsWith('/handwriting') ? '' : " 'unsafe-inline'"))      // Next.js writes scripts into its pages
  }
  return page
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    let r
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {   // no password may travel that way
      url.protocol = 'https:'
      return Response.redirect(url.href, 308)
    }
    try { r = await answer(request, env, url) } catch (e) {
      if (e instanceof connect.OAuthError) r = json({ error: e.code, error_description: e.message }, e.status)
      else if (e instanceof Refused) r = json({ error: e.message }, e.status)
      else { console.error(e?.stack || e); r = json({ error: 'Something went wrong. Try again' }, 500) }
    }
    if (r.status === 101) return r
    r = new Response(r.body, r)
    for (const [k, v] of Object.entries(HEADERS)) r.headers.set(k, v)
    return r
  },
}
