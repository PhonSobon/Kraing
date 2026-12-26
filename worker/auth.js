/** Passwords, sessions and limits.
 *
 * The slow part of protecting a password (600,000 rounds of PBKDF2) runs in the person's browser (local/password.js),
 * because the free plan allows 10 ms of computing per request. The server gets the resulting key and stores only a hash
 * of it, so a stolen database holds neither passwords nor keys that sign in. */

// With "__Host-" browsers accept the cookie only over HTTPS and only from this exact address.
const cookieName = (request) => (new URL(request.url).protocol === 'https:' ? '__Host-kraing' : 'kraing_local')
const DAYS = 14
const encoder = new TextEncoder()

export class Refused extends Error {
  constructor(status, message) { super(message); this.status = status }
}
export const now = () => new Date().toISOString().slice(0, 19) + 'Z'
export const seconds = () => Math.floor(Date.now() / 1000)
export const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
export const random = (length) => hex(crypto.getRandomValues(new Uint8Array(length)))
export const sha256 = async (text) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
export function same(a, b) {
  let difference = a.length ^ b.length
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return difference === 0
}

/** What is stored for a new password: {salt, key} come from the browser. */
export async function secret({ salt, key }) {
  if (!/^[0-9a-f]{32}$/.test(salt) || !/^[0-9a-f]{64}$/.test(key)) throw new Refused(400, 'The password is not valid')
  return { salt, hash: await sha256(`${salt}:${key}`) }
}
export const matches = async (user, key) => same(await sha256(`${user.password_salt}:${key}`), user.password_hash)

/** The salt of an account. An unknown name gets a made-up one that never changes, so nobody can test who has an account. */
export async function saltFor(db, username) {
  const [user, meta] = await db.batch([
    db.prepare('SELECT password_salt FROM users WHERE username = ?').bind(username),
    db.prepare("SELECT value FROM meta WHERE key = 'salt_secret'"),
  ])
  const invented = (await sha256(`${meta.results[0].value}:${username}`)).slice(0, 32)
  return user.results[0]?.password_salt ?? invented
}

const cookieOf = (request) => new RegExp(`(?:^|;\\s*)${cookieName(request)}=([^;]+)`).exec(request.headers.get('cookie') || '')?.[1] || ''
const cookie = (request, value, age) =>
  `${cookieName(request)}=${value}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Lax${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`

export async function startSession(db, request, userId) {
  const token = random(32)
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE until < ?').bind(seconds()),
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').bind(await sha256(token), userId, seconds() + DAYS * 86400),
    db.prepare('UPDATE users SET last_login = ?1, last_seen = ?1 WHERE id = ?2').bind(now(), userId),
  ])
  return cookie(request, token, DAYS * 86400)
}
export async function endSession(db, request) {
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(cookieOf(request))).run()
  return cookie(request, '', 0)
}
/** Statements that end every sign-in and every connected app of a user, except the browser of `keep`. */
export const endAll = async (db, userId, keep) => [
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(userId, keep ? await sha256(cookieOf(keep)) : ''),
  db.prepare('DELETE FROM connections WHERE user_id = ?').bind(userId),
  db.prepare('DELETE FROM codes WHERE user_id = ?').bind(userId),
]

export async function currentUser(db, request) {
  const token = cookieOf(request)
  if (!token) return null
  const user = await db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.until > ? AND u.active = 1')
    .bind(await sha256(token), seconds()).first()
  if (user && Date.now() - Date.parse(user.last_seen || 0) > 60e3) await db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').bind(now(), user.id).run()
  return user
}

/** Allows `times` calls per `period` seconds for one key. */
export async function limit(db, key, times, period) {
  const moment = seconds()
  const row = await db.prepare(
    `INSERT INTO limits VALUES (?1, 1, ?2) ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN resets_at <= ?3 THEN 1 ELSE count + 1 END,
       resets_at = CASE WHEN resets_at <= ?3 THEN ?2 ELSE resets_at END
     RETURNING count, resets_at`).bind(key, moment + period, moment).first()
  if (Math.random() < 0.02) await db.prepare('DELETE FROM limits WHERE resets_at <= ?').bind(moment).run()
  if (row.count > times) {
    const minutes = Math.ceil((row.resets_at - moment) / 60)
    throw new Refused(429, `Too many tries. Wait ${minutes} minute${minutes === 1 ? '' : 's'}, then try again`)
  }
}
/** A good try is not counted: a whole office can sign in from one address. */
export const giveBack = (db, keys) => db.batch(keys.map((k) => db.prepare('UPDATE limits SET count = max(0, count - 1) WHERE key = ?').bind(k)))
export const forget = (db, key) => db.prepare('DELETE FROM limits WHERE key = ?').bind(key).run()

/** Where a request comes from. One home or server owns a whole IPv6 block (/64), so the block counts as one. */
export function address(request) {
  const ip = request.headers.get('cf-connecting-ip') || 'local'
  if (!ip.includes(':')) return ip
  const [start, end] = ip.split('::')
  const groups = start.split(':').filter(Boolean), tail = (end || '').split(':').filter(Boolean)
  if (end !== undefined) while (groups.length + tail.length < 8) groups.push('0')
  return groups.concat(tail).slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')
}
