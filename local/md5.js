/** MD5, only to put a page in the same part (train, validation, test) of the dataset as the first version of Kraing did. */
const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21], K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0)
export function md5(text) {
  const raw = new TextEncoder().encode(text), size = ((raw.length + 8) >> 6) * 64 + 64, b = new Uint8Array(size), d = new DataView(b.buffer)
  b.set(raw); b[raw.length] = 128; d.setUint32(size - 8, raw.length * 8, true)
  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476]
  for (let p = 0; p < size; p += 64) {
    let [A, B, C, D] = [a0, b0, c0, d0]
    for (let i = 0; i < 64; i++) {
      const r = i >> 4
      let f = r === 0 ? (B & C) | (~B & D) : r === 1 ? (D & B) | (~D & C) : r === 2 ? B ^ C ^ D : C ^ (B | ~D)
      const g = [i, 5 * i + 1, 3 * i + 5, 7 * i][r] % 16, s = S[r * 4 + (i % 4)]
      f = (f + A + K[i] + d.getUint32(p + g * 4, true)) | 0
      A = D; D = C; C = B; B = (B + ((f << s) | (f >>> (32 - s)))) | 0
    }
    a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0
  }
  const out = new DataView(new ArrayBuffer(16)); [a0, b0, c0, d0].forEach((v, i) => out.setInt32(i * 4, v, true))
  return [...new Uint8Array(out.buffer)].map((v) => v.toString(16).padStart(2, '0')).join('')
}
/** train, val or test (80/10/10): always the same for the same name. */
export function splitOf(name) {
  const h = Number(BigInt('0x' + md5(name)) % 10000n) / 10000
  return h < 0.1 ? 'test' : h < 0.2 ? 'val' : 'train'
}
