/** Packages: a manager gives pages or recordings to another person, who sends them back when they are done.
 *
 *   sending -> waiting -> working -> returned -> finished
 *
 * The files are here only while they are "waiting" or "returned", and only the person they are for can fetch them. */
import { log } from './activity.js'
import { now, Refused } from './auth.js'
import { KEEP, PART } from './parcel.js'

const LARGEST = 500e6, ALL = 4.7e9                               // the free plan has room for 5 GB
const SENDERS = ['admin', 'manager']
export const maySend = (user) => SENDERS.includes(user.role)
const parcel = (env, id) => env.PARCEL.get(env.PARCEL.idFromName(id))
export const clear = (env, id) => parcel(env, id).fetch('https://parcel/clear')
const amountOf = (v) => { if (!Number.isInteger(v) || v < 0 || v > 1e6) throw new Refused(400, 'The number is not valid'); return v }
const old = (p) => ['waiting', 'returned'].includes(p.state) && Date.now() - Date.parse(p.updated) > KEEP

async function find(db, user, id) {
  const p = await db.prepare('SELECT p.*, f.username AS from_name, t.username AS to_name FROM packages p JOIN users f ON f.id = p.from_id JOIN users t ON t.id = p.to_id WHERE p.id = ?').bind(id).first()
  if (!p || (![p.from_id, p.to_id].includes(user.id) && user.role !== 'admin')) throw new Refused(404, 'This package does not exist any more')
  return { ...p, sender: p.from_id === user.id, receiver: p.to_id === user.id }
}
const wrong = () => new Refused(409, 'This package has changed. Load the page again')
/** Moves a package on, if it is still where we think it is. */
async function move(db, p, from, to, more = {}) {
  const set = { state: to, updated: now(), ...more }, keys = Object.keys(set)
  const r = await db.prepare(`UPDATE packages SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND state IN (${from.map(() => '?').join(', ')}) RETURNING id`).bind(...Object.values(set), p.id, ...from).first()
  if (!r) throw wrong()
}

export async function list(db, user) {
  const rows = (await db.prepare(`SELECT p.*, f.username AS f_user, f.name AS f_name, t.username AS t_user, t.name AS t_name
    FROM packages p JOIN users f ON f.id = p.from_id JOIN users t ON t.id = p.to_id
    WHERE p.from_id = ?1 OR ((p.to_id = ?1 OR ?2) AND p.state != 'sending') ORDER BY p.created DESC, p.id LIMIT 500`).bind(user.id, user.role === 'admin' ? 1 : 0).all()).results
  const people = maySend(user) ? (await db.prepare('SELECT username, name, role FROM users WHERE active = 1 AND id != ? ORDER BY username').bind(user.id).all()).results : []
  return {
    people, packages: rows.map((p) => ({
      id: p.id, name: p.name, kind: p.kind, amount: p.amount, done: p.done, state: p.state, created: p.created, updated: p.updated, expired: old(p),
      from: { username: p.f_user, name: p.f_name }, to: { username: p.t_user, name: p.t_name }, sent: p.from_id === user.id, mine: p.to_id === user.id,
    })),
  }
}

export async function create(db, user, data) {
  if (!maySend(user)) throw new Refused(403, 'Only an administrator or a project manager can make packages')
  const name = typeof data.name === 'string' ? data.name.trim().slice(0, 80) : ''
  if (!name) throw new Refused(400, 'Give the package a name')
  if (!['handwriting', 'speech'].includes(data.kind)) throw new Refused(400, 'Choose a tool')
  if (!amountOf(data.amount)) throw new Refused(400, 'The package is empty')
  const to = await db.prepare('SELECT id FROM users WHERE username = ? AND active = 1').bind(String(data.to)).first()
  if (!to || to.id === user.id) throw new Refused(400, 'Choose the person who gets the package')
  const id = crypto.randomUUID()
  await db.prepare('INSERT INTO packages (id, name, kind, from_id, to_id, amount, done, created, updated) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(id, name, data.kind, user.id, to.id, data.amount, Math.min(amountOf(data.done ?? 0), data.amount), now(), now()).run()
  return { id }
}

/** Says how large the file is, before its parts are sent. */
export async function begin(db, env, user, id, { size }) {
  const p = await find(db, user, id), states = p.sender && p.state === 'sending' ? ['sending'] : p.receiver ? ['working', 'returned'] : []
  if (!states.includes(p.state)) throw wrong()
  if (!Number.isInteger(size) || size < 1 || size > LARGEST) throw new Refused(413, 'A package can have at most 500 MB. Make smaller packages')
  const { waits } = await db.prepare('SELECT coalesce(sum(bytes), 0) + (SELECT coalesce(sum(space), 0) FROM users) AS waits FROM packages WHERE id != ?').bind(id).first()
  if (waits + size > ALL) throw new Refused(507, 'Too many packages are waiting. Try again when the others have been received')
  await clear(env, id)
  await move(db, p, states, p.sender && p.state === 'sending' ? 'sending' : 'working', { bytes: size, parts: Math.ceil(size / PART) })
  return { part: PART }
}
export async function put(db, env, user, request, id, n) {
  const p = await find(db, user, id)
  if (!(p.sender && p.state === 'sending') && !(p.receiver && p.state === 'working')) throw wrong()
  if (!/^\d{1,4}$/.test(n) || Number(n) >= p.parts) throw new Refused(400, 'There is no such part')
  if (Number(request.headers.get('content-length') || 0) > PART) throw new Refused(413, 'The part is too large')
  const data = await request.arrayBuffer()
  if (data.byteLength !== (Number(n) === p.parts - 1 ? p.bytes - PART * (p.parts - 1) : PART)) throw new Refused(400, 'The part did not arrive as a whole')
  const r = await parcel(env, id).fetch(`https://parcel/part/${Number(n)}`, { method: 'PUT', body: data })
  if (!r.ok) throw new Refused(503, 'The part could not be kept. Try again')
  return { ok: true }
}
export async function get(db, env, user, id, n) {
  const p = await find(db, user, id)
  if (!(p.receiver && p.state === 'waiting') && !(p.sender && p.state === 'returned')) throw wrong()
  const r = /^\d{1,4}$/.test(n) && await parcel(env, id).fetch(`https://parcel/part/${Number(n)}`)
  if (!r || !r.ok) throw new Refused(404, 'The files of this package are not here any more')
  return new Response(r.body, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Parts': String(p.parts) } })
}

/** The next step: "sent" (all parts are here), "received" (the files are safe in the other browser), or how much is done. */
export async function change(db, env, request, user, id, data) {
  const p = await find(db, user, id), done = data.done === undefined ? p.done : amountOf(data.done), amount = data.amount === undefined ? p.amount : amountOf(data.amount)
  const say = (action, other) => log(db, request, user, action, { detail: `${p.name}, ${other}`, amount: p.kind === 'speech' ? 0 : amount })
  if (data.step === 'sent') {
    const there = await (await parcel(env, id).fetch('https://parcel/check')).json()
    if (!p.parts || there.parts !== p.parts || there.size !== p.bytes) throw new Refused(400, 'Some parts did not arrive. Try again')
    if (p.sender && p.state === 'sending') { await move(db, p, ['sending'], 'waiting'); await say('package.send', `to ${p.to_name}`) }
    else if (p.receiver && p.state === 'working') { await move(db, p, ['working'], 'returned', { done, amount }); await say('package.return', `to ${p.from_name}`) }
    else throw wrong()
  } else if (data.step === 'received') {
    if (!(p.receiver && p.state === 'waiting') && !(p.sender && p.state === 'returned')) throw wrong()
    await clear(env, id)                                       // first: if this fails, the same request can be sent again
    if (p.receiver && p.state === 'waiting') { await move(db, p, ['waiting'], 'working', { bytes: 0, parts: 0 }); await say('package.get', `from ${p.from_name}`) }
    else { await move(db, p, ['returned'], 'finished', { bytes: 0, parts: 0 }); await say('package.finish', `from ${p.to_name}`) }
  } else if (p.receiver && p.state === 'working') await db.prepare('UPDATE packages SET done = ?, amount = ? WHERE id = ?').bind(done, amount, id).run()
  else throw wrong()
  return { ok: true }
}
export async function remove(db, env, request, user, id) {
  const p = await find(db, user, id)
  if (!p.sender && user.role !== 'admin') throw new Refused(403, 'Only the person who made the package can remove it')
  await clear(env, id)
  await db.prepare('DELETE FROM packages WHERE id = ?').bind(id).run()
  if (p.state !== 'sending') await log(db, request, user, 'package.delete', { detail: `${p.name}, to ${p.to_name}` })
  return { ok: true }
}
/** Before an account is deleted: the files of its packages go too. */
export async function forgetUser(db, env, userId) {
  for (const { id } of (await db.prepare('SELECT id FROM packages WHERE bytes > 0 AND (from_id = ?1 OR to_id = ?1)').bind(userId).all()).results) await clear(env, id)
}
