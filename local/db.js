/** Where this browser keeps the work: IndexedDB, one database for each account. sync.js brings it to the other browsers of the person. */
export class Problem extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}
const STORES = ['pages', 'photos', 'recordings', 'audio', 'plates', 'platephotos', 'info']
let opened = null

export function useAccount(home) {
  opened ??= new Promise((ok, fail) => {
    const r = indexedDB.open('kraing-' + home, 2)          // 2: license plates
    r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, s === 'info' ? undefined : { keyPath: 'id' }) }
    r.onsuccess = () => {
      r.result.onversionchange = () => { r.result.close(); opened = null }
      navigator.storage?.persist?.().catch(() => {})       // asks the browser not to clear the work when the disk is full
      ok(r.result)
    }
    r.onerror = () => fail(new Problem('This browser does not let Kraing save here. Do not use a private window'))
  })
  return opened
}

/** Runs `work(stores, get)` in one transaction: all of it is saved, or nothing. get(request) waits for an answer. */
export async function inside(names, mode, work) {
  const db = await opened
  if (!db) throw new Problem('Sign in to Kraing first')
  return new Promise((ok, fail) => {
    const t = db.transaction(names, mode), stores = Object.fromEntries(names.map((n) => [n, t.objectStore(n)]))
    let result, why = null
    t.oncomplete = () => ok(result)
    t.onabort = () => fail(why || (t.error?.name === 'QuotaExceededError'
      ? new Problem('This computer has no more space for Kraing. Free some space, or export and remove finished work') : new Problem(`The browser could not save: ${t.error?.message || 'unknown reason'}`)))
    const get = (request) => new Promise((done, bad) => { request.onsuccess = () => done(request.result); request.onerror = () => bad(request.error) })
    work(stores, get).then((r) => { result = r }, (e) => { why = e; try { t.abort() } catch { fail(e) } })
  })
}
/** Remembers inside a transaction that something online must be deleted too. Needs the store "info". */
export const dropped = (s, kind, key, sync) => { if (sync?.ver) s.info.put(sync.ver, `gone:${kind}/${key}`) }
/** Small things that every browser of the person knows. A name has letters, digits, - and /. */
export const notes = {
  async all(prefix) {
    const list = await inside(['info'], 'readonly', (s, get) => get(s.info.getAll(IDBKeyRange.bound(`note:${prefix}`, `note:${prefix}\uffff`))))
    return Object.fromEntries(list.map((n) => [n.key.slice(prefix.length), n.value]))
  },
  get: async (name) => (await info.get(`note:${name}`))?.value,
  set: (name, value) => inside(['info'], 'readwrite', async (s, get) => {
    const old = await get(s.info.get(`note:${name}`))
    if (value !== undefined) s.info.put({ key: name, value, rev: (old?.rev ?? 0) + 1, sync: old?.sync, updated_at: new Date().toISOString() }, `note:${name}`)
    else if (old) { s.info.delete(`note:${name}`); dropped(s, 'note', name, old.sync) }
  }).then(() => changed('notes')),
}
export const info = {
  get: (key) => inside(['info'], 'readonly', (s, get) => get(s.info.get(key))),
  set: (key, value) => inside(['info'], 'readwrite', (s, get) => get(value === undefined ? s.info.delete(key) : s.info.put(value, key))),
}

// ---------- telling the other open pages of Kraing ----------
const channel = typeof window !== 'undefined' ? new BroadcastChannel('kraing') : null
const listeners = new Set()
channel?.addEventListener('message', (e) => listeners.forEach((f) => f(e.data)))
/** Something changed: `what` is "pages", "speech" or "plates". Also heard in this page when `here` is true. */
export function changed(what, here = false) { channel?.postMessage(what); if (here) listeners.forEach((f) => f(what)); writers.forEach((f) => f()) }
const writers = new Set()
/** f() after every change this page of Kraing has made. */
export const onWrite = (f) => { writers.add(f) }
export const onChange = (f) => { listeners.add(f); return () => listeners.delete(f) }

/** Tells the activity log how much was done. Only the kind of work and a number leave the browser. */
export function report(action, amount = 1) {
  if (amount > 0) fetch('/api/activity', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, amount }) }).catch(() => {})
}
export const sha256 = async (data) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data))].map((b) => b.toString(16).padStart(2, '0')).join('')
export const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare
export const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`
export function saveFile(blob, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob); a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60e3)
}
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
