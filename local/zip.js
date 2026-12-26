/** Reading and writing ZIP files in the browser, a part at a time: a file of 1 GB is never in memory as a whole. */
import { Problem } from './db.js'

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0 })
export function crc32(bytes, crc = 0) {
  crc = ~crc
  for (let i = 0; i < bytes.length; i++) crc = TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8)
  return ~crc >>> 0
}
const damaged = () => new Problem('the ZIP is damaged')
const view = async (blob, from, to) => { if (from < 0 || from > blob.size) throw damaged(); return new DataView(await blob.slice(from, to).arrayBuffer()) }

function nameOf(bytes, utf8) {
  // many programs write Khmer names as UTF-8 without saying so
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return new TextDecoder(utf8 ? 'utf-8' : 'windows-1252').decode(bytes) }
}

/** The files in a ZIP: [{ name, size, locked, blob(count) }]. count(bytes) is called while a file is unpacked. */
export async function readZip(file) {
  const tail = await view(file, Math.max(0, file.size - 65557), file.size)
  let e = tail.byteLength - 22
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--
  if (e < 0) throw damaged()
  let many = tail.getUint16(e + 10, true), size = tail.getUint32(e + 12, true), start = tail.getUint32(e + 16, true)
  if (many === 0xffff || size === 0xffffffff || start === 0xffffffff) {                  // ZIP64
    if (e < 20 || tail.getUint32(e - 20, true) !== 0x07064b50) throw damaged()
    const at = Number(tail.getBigUint64(e - 12, true)), big = await view(file, at, at + 56)
    if (big.byteLength < 56 || big.getUint32(0, true) !== 0x06064b50) throw damaged()
    many = Number(big.getBigUint64(32, true)); size = Number(big.getBigUint64(40, true)); start = Number(big.getBigUint64(48, true))
  }
  if (start + size > file.size || size > 100e6) throw damaged()
  const d = await view(file, start, start + size), out = []
  for (let p = 0; out.length < many; ) {
    if (p + 46 > d.byteLength || d.getUint32(p, true) !== 0x02014b50) throw damaged()
    const flags = d.getUint16(p + 8, true), method = d.getUint16(p + 10, true), n = d.getUint16(p + 28, true), x = d.getUint16(p + 30, true), c = d.getUint16(p + 32, true)
    let packed = d.getUint32(p + 20, true), full = d.getUint32(p + 24, true), offset = d.getUint32(p + 42, true)
    if (p + 46 + n + x > d.byteLength) throw damaged()
    const name = nameOf(new Uint8Array(d.buffer, p + 46, n), flags & 0x800)
    for (let q = p + 46 + n; q + 4 <= p + 46 + n + x; q += 4 + d.getUint16(q + 2, true)) {
      if (d.getUint16(q, true) !== 1) continue
      let at = q + 4
      const next = () => { if (at + 8 > d.byteLength) throw damaged(); at += 8; return Number(d.getBigUint64(at - 8, true)) }
      if (full === 0xffffffff) full = next()
      if (packed === 0xffffffff) packed = next()
      if (offset === 0xffffffff) offset = next()
    }
    p += 46 + n + x + c
    out.push({ name, size: full, locked: !!(flags & 1), folder: name.endsWith('/'), blob: (count) => unpack(file, offset, packed, method, count) })
  }
  return out
}

async function unpack(file, offset, packed, method, count = () => {}) {
  const head = await view(file, offset, offset + 30)
  if (head.byteLength < 30 || head.getUint32(0, true) !== 0x04034b50) throw damaged()
  const from = offset + 30 + head.getUint16(26, true) + head.getUint16(28, true), raw = file.slice(from, from + packed)
  if (raw.size !== packed) throw damaged()
  if (method === 0) { count(raw.size); return raw }
  if (method !== 8) throw new Problem('cannot be unpacked')
  // counts what really comes out: the sizes written in a ZIP can be false
  const meter = new TransformStream({ transform(chunk, to) { count(chunk.length); to.enqueue(chunk) } })
  try { return await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw')).pipeThrough(meter)).blob() } catch (e) { throw e instanceof Problem ? e : new Problem('cannot be unpacked') }
}

/** Makes a ZIP. The files are not packed smaller: photos and sound are packed already. */
export class ZipWriter {
  constructor() { this.parts = []; this.entries = []; this.at = 0 }
  async add(name, data) {
    const blob = data instanceof Blob ? data : new Blob([data]), title = new TextEncoder().encode(name)
    let crc = 0
    for (let p = 0; p < blob.size; p += 8e6) crc = crc32(new Uint8Array(await blob.slice(p, p + 8e6).arrayBuffer()), crc)
    if (this.entries.length >= 130000 || this.at + blob.size > 4e9) throw new Problem('This is more than fits in one file (4 GB). Export fewer pages at a time')
    const h = new DataView(new ArrayBuffer(30)), now = new Date()
    const day = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate(), time = (now.getHours() << 11) | (now.getMinutes() << 5)
    const common = (v, p) => { v.setUint16(p, 20, true); v.setUint16(p + 2, 0x800, true); v.setUint16(p + 6, time, true); v.setUint16(p + 8, day, true); v.setUint32(p + 10, crc, true); v.setUint32(p + 14, blob.size, true); v.setUint32(p + 18, blob.size, true); v.setUint16(p + 22, title.length, true) }
    h.setUint32(0, 0x04034b50, true); common(h, 4)
    const c = new DataView(new ArrayBuffer(46))
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); common(c, 6); c.setUint32(42, this.at, true)
    this.parts.push(h, title, blob); this.entries.push(c, title)
    this.at += 30 + title.length + blob.size
  }
  finish() {
    const size = this.entries.reduce((n, e) => n + e.byteLength, 0), e = new DataView(new ArrayBuffer(22)), many = this.entries.length / 2
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, many, true); e.setUint16(10, many, true); e.setUint32(12, size, true); e.setUint32(16, this.at, true)
    return new Blob([...this.parts, ...this.entries, e], { type: 'application/zip' })
  }
}
