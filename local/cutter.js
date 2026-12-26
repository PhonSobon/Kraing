/** Asks the background threads (cutter-worker.js) to cut lines. */
import { Problem } from './db.js'

const WORKER = __CUTTER__, BASE = __PYODIDE__          // written by scripts/build.mjs
class Thread {
  constructor() {
    this.worker = new Worker(WORKER, { type: 'module' }); this.calls = new Map(); this.next = 1
    this.worker.onmessage = ({ data }) => { const c = this.calls.get(data.id); this.calls.delete(data.id); data.error ? c.fail(new Problem(data.error)) : c.ok(data.result) }
    this.worker.onerror = () => { for (const c of this.calls.values()) c.fail(new Problem('The program that cuts the lines could not be loaded')); this.calls.clear(); if (first === this) first = null }
  }
  ask(what, ...args) { return new Promise((ok, fail) => { const id = this.next++; this.calls.set(id, { ok, fail }); this.worker.postMessage({ id, base: new URL(BASE, location.href).href, what, args }) }) }
}
let first = null
const one = () => (first ??= new Thread())
const bytes = async (blob) => new Uint8Array(await blob.arrayBuffer())

export const look = async (key, photo, lines) => one().ask('look', key, await bytes(photo), lines)
/** Loads the program before it is needed: 14 MB on the first visit. */
export const warm = () => one().ask('warm').catch(() => {})
export const frames = async (photo) => one().ask('frames', await bytes(photo))

/** Cuts many pages, some at the same time. `each(page, images)` gets them in the order of `pages`. */
export async function cutAll(pages, photoOf, each) {
  const many = Math.min(pages.length, Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2))))
  const threads = [one(), ...Array.from({ length: many - 1 }, () => new Thread())], waiting = []
  let next = 0, stop = false
  const start = (t) => { if (stop || next >= pages.length) return null; const p = pages[next++]; const work = photoOf(p).then(bytes).then((b) => t.ask('cut', b, p.lines)); work.catch(() => {}); return { p, t, work } }
  try {
    for (const t of threads) { const j = start(t); if (j) waiting.push(j) }
    while (waiting.length) {
      const j = waiting.shift(), images = await j.work, more = start(j.t)
      if (more) waiting.push(more)
      await each(j.p, images)
    }
  } finally { stop = true; for (const t of threads.slice(1)) t.worker.terminate() }
}
