/** Packages: pages or recordings of this browser go to another person, and come back when they are done.
 *
 * A package is a work file (work.js). It waits on the website only until the other person has it. Two notes (db.js) say what
 * is in it, in every browser of the person: `pack-sent/<id>` { page: its content when it was sent } and
 * `pack-mine/<id>` { kind, keys, fresh, back: { page: its content when it was sent back } }. A page is known by the hash of its
 * photo, a recording by its id, and "content" is a short hash too. */
import { natural, notes, Problem, sha256 } from './db.js'
import * as pages from './pages.js'
import * as speech from './speech.js'
import { openPages, openSpeech, savePages, saveSpeech, workOf } from './work.js'
import { readZip } from './zip.js'

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))
/** One request; a lost connection or a busy server is tried again. */
async function call(method, path, body, tries = 1) {
  for (let n = 1; ; n++) {
    const binary = body instanceof Blob, last = n >= tries
    let r
    try { r = await fetch('/api/packages' + path, { method, headers: body && { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' }, body: body && (binary ? body : JSON.stringify(body)) }) } catch { if (last) throw new Problem('Kraing is not answering. Check your internet connection') }
    if (r?.ok) return r
    if (r && (last || r.status < 500 || r.status === 507)) throw new Problem((await r.json().catch(() => ({}))).error || `The website answered ${r.status}`, r.status)
    await sleep(700 * n)
  }
}
const SENT = 'pack-sent/', MINE = 'pack-mine/'
/** Runs `one(n)` for 0..many-1, four at the same time. */
async function each(many, one) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(4, many) }, async () => { while (next < many) await one(next++) }))
}
const percent = (n, all) => `${Math.floor((n / all) * 100)}%`

async function upload(id, blob, step) {
  const { part } = await (await call('POST', `/${id}/file`, { size: blob.size })).json(), many = Math.ceil(blob.size / part)
  let sent = 0
  await each(many, async (n) => { await call('PUT', `/${id}/file/${n}`, blob.slice(n * part, (n + 1) * part), 4); step(`Sending, ${percent(++sent, many)}`) })
}
async function download(id, step) {
  const first = await call('GET', `/${id}/file/0`, undefined, 4), many = Number(first.headers.get('x-parts')), parts = [await first.blob()]
  let got = 1
  await each(many - 1, async (n) => { parts[n + 1] = await (await call('GET', `/${id}/file/${n + 1}`, undefined, 4)).blob(); step(`Receiving, ${percent(++got, many)}`) })
  return new Blob(parts)
}
const saving = (step) => (n, all) => step(`Preparing ${n}${all ? ` of ${all}` : ''}`)
const pack = (kind, ids, step) => (kind === 'speech' ? saveSpeech : savePages)(saving(step), new Set(ids))
async function unpack(kind, blob, step, newer) {
  const entries = await readZip(blob), work = await workOf(entries)
  if (work?.kind !== kind) throw new Problem('This package cannot be opened')
  const out = await (kind === 'speech' ? openSpeech : openPages)({ ...work, quiet: true }, entries, (n) => step(`Saving ${n}`), newer)
  if (out.problems.length) throw new Problem(`Not everything could be saved, so the package stays online. ${out.problems[0]}`)
  return out
}
/** What is here of these pages or recordings: { key: { id, rev, is: its content, done, amount } } */
async function state(kind, keys) {
  const out = {}, all = kind === 'speech' ? null : await pages.byHash()
  for (const key of new Set(keys)) {
    const p = all ? all.get(key) : await speech.load(key).catch((e) => { if (e.status !== 404) throw e })
    if (!p) continue
    const list = all ? null : speech.clips(p), is = (await sha256(JSON.stringify(all ? [p.status, p.lines, p.moved ?? null] : p.segments))).slice(0, 16)
    out[key] = { id: p.id, rev: p.rev, is, ...(list ? { amount: list.length, done: list.filter((s) => s.text.trim()).length } : { amount: 1, done: Number(!!p.moved || ['reviewed', 'skipped'].includes(p.status)) }) }
  }
  return out
}
const total = (of) => Object.values(of).reduce((t, x) => ({ done: t.done + x.done, amount: t.amount + x.amount }), { done: 0, amount: 0 })
const contents = (of) => Object.fromEntries(Object.entries(of).map(([key, x]) => [key, x.is]))
const idsOf = (of) => Object.values(of).map((x) => x.id)

export const load = async () => (await call('GET', '', undefined, 3)).json()

/** What can still be given away: not the pages that are with somebody now. */
export async function free(kind, list) {
  const sent = await notes.all(SENT), away = new Set(list.filter((p) => p.sent && p.state !== 'finished').flatMap((p) => Object.keys(sent[p.id] || {})))
  if (kind === 'speech') return { recordings: (await speech.list()).filter((r) => !away.has(r.id)) }
  const all = [...(await pages.byHash()).values()].filter((p) => !p.moved && !away.has(p.hash)).sort((a, b) => natural(a.id, b.id)), of = (test) => all.filter(test).map((p) => p.hash)
  return { drafts: of((p) => p.status === 'auto'), empty: of((p) => !['auto', 'reviewed', 'skipped'].includes(p.status)) }
}

/** @param {{ name: string, kind: string, to: string, keys: string[] }} what @param {(text: string) => void} step */
export async function send({ name, kind, to, keys }, step = (/** @type {string} */ _) => {}) {
  const now = await state(kind, keys), blob = await pack(kind, idsOf(now), step), { id } = await (await call('POST', '', { name, kind, to, ...total(now) })).json()
  try {
    await upload(id, blob, step)
    await notes.set(SENT + id, contents(now))
    await call('PATCH', `/${id}`, { step: 'sent' }, 3)
  } catch (e) { await call('DELETE', `/${id}`).catch(() => {}); await notes.set(SENT + id); throw e }
}
/** The person it is for saves it in this browser; only then is it deleted online. */
export async function receive(p, step = (/** @type {string} */ _) => {}) {
  const before = (await notes.get(MINE + p.id))?.fresh ?? [], out = await unpack(p.kind, await download(p.id, step), step)
  await notes.set(MINE + p.id, { kind: p.kind, keys: [...new Set(out.keys)], fresh: [...before, ...out.fresh] })
  await call('PATCH', `/${p.id}`, { step: 'received' }, 3)
}
export async function sendBack(p, step = (/** @type {string} */ _) => {}) {
  const mine = await notes.get(MINE + p.id)
  if (!mine) throw new Problem('This package was opened in another browser and is not here yet. Try again in a minute')
  const now = await state(p.kind, mine.keys)
  if (!Object.keys(now).length) throw new Problem('The pages of this package are not in this browser any more')
  const blob = await pack(p.kind, idsOf(now), step)
  await upload(p.id, blob, step)
  await notes.set(MINE + p.id, { ...mine, back: contents(now) })
  await call('PATCH', `/${p.id}`, { step: 'sent', ...total(now), ...(p.kind === 'handwriting' && { amount: p.amount }) }, 3)
}
/** How many pages of a package were also changed here since it was sent. */
export async function changedHere(p) {
  const sent = (await notes.get(SENT + p.id)) || {}, now = await state(p.kind, Object.keys(sent))
  return Object.entries(now).filter(([key, x]) => x.is !== sent[key]).length
}
/** Takes the finished work. `theirs`: also where the page was changed here. */
export async function collect(p, theirs, step = (/** @type {string} */ _) => {}) {
  const sent = (await notes.get(SENT + p.id)) || {}
  const now = await state(p.kind, Object.keys(sent)), keyOf = (mine) => mine.hash ?? mine.id
  const out = await unpack(p.kind, await download(p.id, step), step, (mine) => (keyOf(mine) in sent ? theirs || now[keyOf(mine)]?.is === sent[keyOf(mine)] : undefined))
  await call('PATCH', `/${p.id}`, { step: 'received' }, 3)
  await notes.set(SENT + p.id)
  return out
}
export const remove = async (p) => { await call('DELETE', `/${p.id}`); await notes.set(SENT + p.id) }

/** Tells the sender how far the packages of this browser are, and removes the copies of packages the sender has back.
 * -> { package id: { done, amount } }
 * @param {any[]} list @returns {Promise<Record<string, { done: number, amount: number }>>} */
export async function refresh(list) {
  const mine = await notes.all(MINE), out = {}
  for (const [id, m] of Object.entries(mine)) {
    const p = list.find((x) => x.id === id)
    if (!p) { await notes.set(MINE + id); continue }                 // taken back by the sender: the pages stay here
    const now = await state(m.kind, m.keys)
    out[id] = total(now)
    if (p.state === 'finished') {
      const same = m.fresh.filter((x) => now[x] && now[x].is === m.back?.[x])                       // a page changed since then stays
      if (m.kind === 'speech') for (const x of same) await speech.remove(x); else if (same.length) await pages.forget(same.map((x) => ({ id: now[x].id, rev: now[x].rev })))
      await notes.set(MINE + id)
    } else if (p.state === 'working' && (p.done !== out[id].done || (m.kind === 'speech' && p.amount !== out[id].amount)))
      await call('PATCH', `/${id}`, { done: out[id].done, ...(m.kind === 'speech' && { amount: out[id].amount }) }).catch(() => {})
  }
  return out
}
let timer = 0
/** After some work was saved: tells the sender, a few seconds later. */
export function soon() {
  clearTimeout(timer)
  timer = setTimeout(async () => { if (Object.keys(await notes.all(MINE)).length) await load().then((j) => refresh(j.packages)).catch(() => {}) }, 4000)
}
