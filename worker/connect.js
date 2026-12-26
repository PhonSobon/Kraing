/** Connecting a person's own AI (Claude Code, ChatGPT) to Kraing: OAuth 2.1 as the MCP specification asks for it.
 *
 *   1. The app finds the addresses below at /.well-known/..., and registers itself (POST /oauth/register).
 *   2. It opens /allow in the browser. The person signs in to Kraing and clicks Allow.
 *   3. The app changes the code it got for tokens (POST /oauth/token) and sends one with every request to /mcp.
 *
 * Kraing never sees the person's Claude or ChatGPT account, and the app never sees the Kraing password. A token is not a
 * sign-in: /api/ does not accept it. Only hashes of tokens are stored. A new password, a deactivated account or
 * Disconnect ends them. */
import { log } from './activity.js'
import { limit, address, now, random, Refused, same, seconds, sha256 } from './auth.js'

const SCOPE = 'kraing'
const CODE = 120, ACCESS = 3600, REFRESH = 30 * 86400
const AGAIN = 60       // two windows of one app may renew with the same token at the same time; later it is a stolen one
const HOSTS = { 'chatgpt.com': 'ChatGPT', 'claude.ai': 'Claude', 'claude.com': 'Claude' }   // apps on the web that may connect
const LOCAL = ['localhost', '127.0.0.1', '[::1]']                                            // programs on the person's computer
const encoder = new TextEncoder()
const base64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const text = (v) => (typeof v === 'string' ? v : '')

export class OAuthError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status }
}

export const resource = (base) => ({ resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: [SCOPE], bearer_methods_supported: ['header'], resource_name: 'Kraing' })
export const server = (base) => ({
  issuer: base, authorization_endpoint: `${base}/allow`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register`,
  scopes_supported: [SCOPE], response_types_supported: ['code'], response_modes_supported: ['query'],
  grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'],
  code_challenge_methods_supported: ['S256'], authorization_response_iss_parameter_supported: true,
})

/** [kind, address without the port of a local program] of an address a code may be sent to, or null. */
function place(uri) {
  if (typeof uri !== 'string' || /[\s\\\x00-\x1f#]/.test(uri)) return null
  let u
  try { u = new URL(uri) } catch { return null }
  if (u.username || u.password) return null
  if (u.protocol === 'http:' && LOCAL.includes(u.hostname)) return ['local', u.pathname + u.search]      // the port changes every time
  if (u.protocol === 'https:' && Object.hasOwn(HOSTS, u.hostname) && !u.port) return [u.hostname, u.pathname + u.search]
  return null
}

async function signature(db, body) {
  const { value } = await db.prepare("SELECT value FROM meta WHERE key = 'sign_secret'").first()
  const key = await crypto.subtle.importKey('raw', encoder.encode(value), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return base64url(await crypto.subtle.sign('HMAC', key, encoder.encode('ai-app:' + body)))
}

/** Nothing is stored: the client_id is the registration itself, signed. */
export async function register(db, data) {
  const uris = data?.redirect_uris
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5 || !uris.every((u) => typeof u === 'string' && u.length <= 300))
    throw new OAuthError('invalid_redirect_uri', 'Send 1 to 5 redirect_uris')
  if (!uris.every(place)) throw new OAuthError('invalid_redirect_uri', "Only Claude, ChatGPT and programs on the person's own computer can connect")
  const name = text(data.client_name).replace(/[^\p{L}\p{N}_ .()-]/gu, '').slice(0, 40).trim() || 'AI app'
  const body = base64url(encoder.encode(JSON.stringify([name, uris])))
  return {
    client_id: `${body}.${await signature(db, body)}`, client_id_issued_at: seconds(), client_name: name, redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: SCOPE,
  }
}
async function client(db, id) {
  const [body, sign] = text(id).split('.')
  if (!sign || !same(await signature(db, body), sign)) throw new OAuthError('invalid_client', 'This app is not registered here. Connect it again', 401)
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))))
}

/** Checks what the app asks for -> [app name, where the code goes: a host, or "local"]. */
export async function wanted(db, base, q) {
  const [name, uris] = await client(db, q.client_id), at = place(q.redirect_uri)
  if (!at || !uris.some((u) => String(place(u)) === String(at))) throw new OAuthError('invalid_redirect_uri', 'The address of this app is not the one it registered')
  if (q.response_type !== 'code') throw new OAuthError('unsupported_response_type', 'Only response_type=code works here')
  if (q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(text(q.code_challenge))) throw new OAuthError('invalid_request', 'The app must use PKCE with S256')
  if (!['', base, `${base}/mcp`].includes(text(q.resource).replace(/\/+$/, ''))) throw new OAuthError('invalid_target', 'The app asks for another website')
  return [HOSTS[at[0]] || name, at[0]]
}

/** The person clicked Allow or Cancel -> the address of the app, with the code. */
export async function allow(db, base, user, q) {
  const [app] = await wanted(db, base, q)
  const to = new URL(q.redirect_uri)
  if (typeof q.state === 'string') to.searchParams.set('state', q.state)
  to.searchParams.set('iss', base)
  if (q.allow !== true) to.searchParams.set('error', 'access_denied')
  else {
    const code = random(32)
    await db.batch([
      db.prepare('DELETE FROM codes WHERE until < ?').bind(seconds()),
      db.prepare('INSERT INTO codes VALUES (?,?,?,?,?,?,?)').bind(await sha256(code), user.id, seconds() + CODE, app, q.client_id, q.redirect_uri, q.code_challenge),
    ])
    to.searchParams.set('code', code)
  }
  return { to: to.href }
}

async function newTokens(db, connection, first = []) {
  const access = random(32), refresh = random(32), t = seconds()
  await db.batch([
    ...first,
    db.prepare('DELETE FROM tokens WHERE until < ?').bind(t),
    db.prepare("INSERT INTO tokens VALUES (?,?,'access',?,NULL)").bind(await sha256(access), connection, t + ACCESS),
    db.prepare("INSERT INTO tokens VALUES (?,?,'refresh',?,NULL)").bind(await sha256(refresh), connection, t + REFRESH),
  ])
  return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: ACCESS, scope: SCOPE }
}
const BY_TOKEN = `SELECT c.*, t.until, t.used, u.username, u.name, u.role FROM tokens t JOIN connections c ON c.id = t.connection
  JOIN users u ON u.id = c.user_id WHERE t.hash = ? AND t.kind = ? AND t.until > ? AND u.active = 1 AND u.must_change = 0`

export async function token(db, request, f) {
  await limit(db, `token:${address(request)}`, 300, 3600)
  if (f.get('grant_type') === 'authorization_code') {
    await client(db, f.get('client_id'))
    const c = await db.prepare('DELETE FROM codes WHERE hash = ? RETURNING *').bind(await sha256(text(f.get('code')))).first()   // a code works once
    const proof = base64url(await crypto.subtle.digest('SHA-256', encoder.encode(text(f.get('code_verifier')))))
    if (!c || c.until < seconds() || c.client !== f.get('client_id') || c.uri !== f.get('redirect_uri') || !same(proof, c.challenge))
      throw new OAuthError('invalid_grant', 'This sign-in is not valid any more. Connect again')
    const user = await db.prepare('SELECT * FROM users WHERE id = ? AND active = 1 AND must_change = 0').bind(c.user_id).first()
    if (!user) throw new OAuthError('invalid_grant', 'This account cannot connect an app')
    const id = random(8)
    const answer = await newTokens(db, id, [db.prepare('INSERT INTO connections VALUES (?,?,?,?,?,?)').bind(id, user.id, c.app, await sha256(c.client), now(), now())])
    await log(db, request, user, 'ai.connect', { detail: c.app })
    return answer
  }
  if (f.get('grant_type') === 'refresh_token') {
    const hash = await sha256(text(f.get('refresh_token')))
    const c = await db.prepare(BY_TOKEN).bind(hash, 'refresh', seconds()).first()
    if (c && c.client === (await sha256(text(f.get('client_id'))))) {
      if (!c.used || seconds() - c.used <= AGAIN)
        return newTokens(db, c.id, [db.prepare('UPDATE tokens SET used = coalesce(used, ?) WHERE hash = ?').bind(seconds(), hash),
          db.prepare('UPDATE connections SET last_used = ? WHERE id = ?').bind(now(), c.id)])
      await db.prepare('DELETE FROM connections WHERE id = ?').bind(c.id).run()
    }
    throw new OAuthError('invalid_grant', 'Connect the app to Kraing again')
  }
  throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token')
}

/** Who stands behind the token of an AI app, or null. */
export async function person(db, request) {
  const value = /^bearer\s+(\S+)$/i.exec(request.headers.get('authorization') || '')?.[1]
  const c = value && await db.prepare(BY_TOKEN).bind(await sha256(value), 'access', seconds()).first()
  if (!c) return null
  if (Date.now() - Date.parse(c.last_used) > 60e3) await db.prepare('UPDATE connections SET last_used = ? WHERE id = ?').bind(now(), c.id).run()
  return { user: { id: c.user_id, username: c.username, name: c.name, role: c.role }, app: c.app }
}

export const mine = async (db, user) => (await db.prepare(
  `SELECT id, app, created, last_used FROM connections c WHERE user_id = ?
   AND EXISTS (SELECT 1 FROM tokens WHERE connection = c.id AND kind = 'refresh' AND until > ?) ORDER BY created DESC`).bind(user.id, seconds()).all()).results
export async function disconnect(db, request, user, id) {
  const c = await db.prepare('DELETE FROM connections WHERE id = ? AND user_id = ? RETURNING app').bind(id, user.id).first()
  if (!c) throw new Refused(404, 'This app is not connected')
  await log(db, request, user, 'ai.disconnect', { detail: c.app })
}
