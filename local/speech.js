/** The recordings of this browser: the sound, the cuts and the text. People listen and write; there is no speech model. */
import { changed, dropped, info, inside, natural, Problem, sha256 } from './db.js'
import { fetchFile } from './sync.js'

export const RATE = 16000, PEAKS = 200          // samples a second of a clip; waveform points a second
export const TYPES = /\.(wav|mp3|m4a|aac|flac|ogg|oga|opus|webm|mp4)$/i
const LONGEST = 3 * 3600

/** Mono sound at 16 kHz. */
export async function decode(blob) {
  let sound
  try { sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await blob.arrayBuffer()) } catch { throw new Problem('This recording cannot be read. Save it as WAV or MP3 first') }
  const out = new Float32Array(sound.length), many = sound.numberOfChannels
  for (let c = 0; c < many; c++) { const d = sound.getChannelData(c); for (let i = 0; i < d.length; i++) out[i] += d[i] / many }
  return out
}
/** Lowest and highest value of each 1/200 second, as int8 pairs. */
export function peaksOf(sound) {
  const step = RATE / PEAKS, out = new Int8Array(2 * Math.ceil(sound.length / step))
  for (let p = 0, k = 0; p < sound.length; p += step) {
    let low = 0, high = 0
    for (let i = p, e = Math.min(p + step, sound.length); i < e; i++) { if (sound[i] < low) low = sound[i]; if (sound[i] > high) high = sound[i] }
    out[k++] = Math.max(-127, Math.round(low * 127)); out[k++] = Math.min(127, Math.round(high * 127))
  }
  return out
}
/** Cuts in the pauses: clips of about 2 to `longest` seconds. Pauses are quiet compared with the recording itself. */
export function cutAtPauses(peaks, duration, longest = 12) {
  const many = peaks.length / 2, loud = new Float32Array(many)
  for (let i = 0; i < many; i++) loud[i] = peaks[2 * i + 1] - peaks[2 * i]
  // the middle of 50 ms, so that one click is not speech
  const smooth = loud.map((_, i) => { let s = 0, c = 0; for (let k = Math.max(0, i - 5); k <= Math.min(many - 1, i + 5); k++) { s += loud[k]; c++ } return s / c })
  const order = Float32Array.from(smooth).sort(), quiet = order[Math.floor(many * 0.05)] ?? 0, voice = order[Math.floor(many * 0.9)] ?? 0
  const level = Math.max(quiet + (voice - quiet) * 0.12, 1.5), pauses = []
  for (let i = 0; i < many; ) { if (smooth[i] >= level) { i++; continue } let e = i; while (e < many && smooth[e] < level) e++; if (e - i >= 0.25 * PEAKS) pauses.push([(i + e) / 2 / PEAKS, (e - i) / PEAKS]); i = e }
  const cuts = [0]
  for (let from = 0; duration - from > longest; ) {
    const near = pauses.filter(([t]) => t > from + 2 && t <= from + longest)
    let at
    if (near.length) at = near.reduce((a, b) => (b[1] * (0.5 + (b[0] - from) / longest) > a[1] * (0.5 + (a[0] - from) / longest) ? b : a))[0]
    else { at = from + longest; for (let i = Math.floor((from + longest * 0.6) * PEAKS), best = Infinity; i < (from + longest) * PEAKS && i < many; i++) if (smooth[i] < best) { best = smooth[i]; at = i / PEAKS } }
    at = Math.round(at * 1000) / 1000
    if (duration - at < 0.5) break
    cuts.push(at); from = at
  }
  return cuts.map((start, k) => ({ id: k + 1, start, end: cuts[k + 1] ?? Math.round(duration * 1000) / 1000, text: '', deleted: false }))
}

export const clips = (r) => r.segments.filter((s) => !s.deleted)
export const load = async (id) => {
  const r = await inside(['recordings'], 'readonly', (s, get) => get(s.recordings.get(id)))
  if (!r) throw new Problem('This recording is not in this browser', 404)
  return r
}
export async function sound(id) {
  const a = await inside(['audio'], 'readonly', (s, get) => get(s.audio.get(id)))
  if (a) return a.blob
  await load(id)
  const blob = await fetchFile(id)                             // added in another browser: it comes when it is needed
  await inside(['audio'], 'readwrite', async (s) => { s.audio.put({ id, blob }) })
  return blob
}
/** A recording with its waveform, which is not kept online. */
export async function loadWave(id) {
  const r = await load(id)
  if (r.peaks) return r
  const peaks = peaksOf(await decode(await sound(id)))
  await inside(['recordings'], 'readwrite', async (s, get) => { const now = await get(s.recordings.get(id)); if (now) s.recordings.put({ ...now, peaks }) })
  return { ...r, peaks }
}
export const list = async () => (await inside(['recordings'], 'readonly', (s, get) => get(s.recordings.getAll()))).sort((a, b) => natural(a.name, b.name))
  .map((r) => ({ id: r.id, name: r.name, duration: r.duration, clips: clips(r).length, written: clips(r).filter((s) => s.text.trim()).length }))

/** -> the new recording, or null if the same file is here already */
export async function add(name, blob, work = null) {
  const id = (await sha256(await blob.arrayBuffer())).slice(0, 16)
  if (await inside(['recordings'], 'readonly', (s, get) => get(s.recordings.getKey(id)))) return null
  const pcm = await decode(blob), duration = Math.round((pcm.length / RATE) * 1000) / 1000
  if (duration > LONGEST) throw new Problem('This recording is longer than 3 hours. Split it first')
  if (duration < 0.2) throw new Problem('This recording is empty')
  const peaks = peaksOf(pcm), r = { id, name, duration, peaks, segments: work ?? cutAtPauses(peaks, duration), rev: 1, added: Date.now() }
  await inside(['recordings', 'audio'], 'readwrite', async (s) => { s.recordings.add(r); s.audio.add({ id, blob }) })
  changed('speech')
  return r
}
/** Saves the clips of the open page. A correction Claude made meanwhile in a text the person did not touch is kept. */
export function save(id, segments) {
  return inside(['recordings'], 'readwrite', async (s, get) => {
    const r = await get(s.recordings.get(id))
    if (!r) throw new Problem('This recording is not in this browser', 404)
    const old = new Map(r.segments.map((x) => [x.id, x]))
    r.segments = segments.map(({ id, start, end, text, deleted, before }) => {
      const o = old.get(id)
      if (before === undefined && typeof o?.before === 'string' && text === o.before) return { id, start, end, deleted: !!deleted, text: o.text, before: o.before }
      return { id, start, end, deleted: !!deleted, text: String(text ?? ''), ...(before === undefined ? {} : { before }) }
    })
    r.rev++; r.updated_at = new Date().toISOString()
    s.recordings.put(r)
    return r.segments
  }).then((x) => { changed('speech'); return x })
}
export const remove = (id) => inside(['recordings', 'audio', 'info'], 'readwrite', async (s, get) => { dropped(s, 'rec', id, (await get(s.recordings.get(id)))?.sync); s.recordings.delete(id); s.audio.delete(id) }).then(() => changed('speech'))

/** A clip as a WAV file: 16 kHz, 16 bits, mono. */
export function wav(pcm, start, end) {
  const part = pcm.subarray(Math.round(start * RATE), Math.round(end * RATE)), d = new DataView(new ArrayBuffer(44 + part.length * 2)), size = part.length * 2
  const word = (p, t) => [...t].forEach((c, i) => d.setUint8(p + i, c.charCodeAt(0)))
  word(0, 'RIFF'); d.setUint32(4, 36 + size, true); word(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true)
  d.setUint32(24, RATE, true); d.setUint32(28, RATE * 2, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); word(36, 'data'); d.setUint32(40, size, true)
  for (let i = 0; i < part.length; i++) d.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(part[i] * 32767))), true)
  return new Uint8Array(d.buffer)
}
export const safeName = (name, other) => name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}\p{M}_-]+/gu, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') || other
/** The clips are on Hugging Face now: a recording without other clips goes, in the others these clips are left out. done: { recording id: [clip ids] } */
export const forget = (done) => inside(['recordings', 'audio', 'info'], 'readwrite', async (s, get) => {
  let gone = 0
  for (const [id, ids] of Object.entries(done)) {
    const r = await get(s.recordings.get(id))
    if (!r) continue
    r.segments = r.segments.map((x) => (ids.includes(x.id) ? { ...x, deleted: true } : x)); r.rev++; r.updated_at = new Date().toISOString()
    if (clips(r).length) s.recordings.put(r); else { dropped(s, 'rec', id, r.sync); s.recordings.delete(id); s.audio.delete(id); gone++ }
  }
  return gone
}).then((gone) => { changed('speech', true); return gone })
/** Adds every clip with text to a dataset on Hugging Face, and removes them here afterwards.
 * @param {string} repo @param {{isPrivate: boolean, confirmed: boolean, keep: boolean}} how @param {(text: string) => void} step */
export async function push(repo, { isPrivate, confirmed, keep }, step = () => {}) {
  const hub = await import('./hub.js'), dataset = await hub.Dataset.open(repo, 'audio', ['text', 'recording']), b = new hub.Builder(dataset), done = {}
  let changedBefore = 0
  await eachClip((await list()).map((r) => r.id), async ({ recording: r, segment: s, bytes }) => {
    const group = `${r.id}_${Math.round(s.start * 1000)}`, digest = (await sha256(new TextEncoder().encode(JSON.stringify([s.end, s.text.trim()])))).slice(0, 8), is = dataset.has(group, digest)
    if (is === 'changed') return void changedBefore++
    if (is === 'new') await b.add({ group, digest, bytes, path: `${group}.wav`, text: s.text.trim(), recording: r.id });
    (done[r.id] ??= []).push(s.id)
  }, (n, all) => step(`Recording ${n} of ${all}`))
  step('Sending to Hugging Face…')
  const answer = await hub.push(await b.finish(), { isPrivate, confirmed })
  await info.set('hub-speech', dataset.name)
  if (!keep) await forget(done)
  return { ...answer, changed: changedBefore }
}
/** Every clip with text, of the chosen recordings.
 * @param {string[]} ids @param {(clip: any) => Promise<void>} each @param {(n: number, all: number) => void} progress */
export async function eachClip(ids, each, progress = () => {}) {
  const used = new Set()
  for (const [k, id] of ids.entries()) {
    const r = await load(id), wanted = r.segments.map((s, i) => [s, i + 1]).filter(([s]) => !s.deleted && s.text.trim() && s.end - s.start >= 0.1)
    progress(k + 1, ids.length)
    if (!wanted.length) continue
    let folder = safeName(r.name, 'recording')
    for (let n = 2, base = folder; used.has(folder); n++) folder = `${base}_${n}`
    used.add(folder)
    const pcm = await decode(await sound(id))
    for (const [segment, no] of wanted) await each({ recording: r, segment, folder, name: `${folder}_${String(no).padStart(4, '0')}.wav`, bytes: wav(pcm, segment.start, segment.end) })
  }
}
export { info }
