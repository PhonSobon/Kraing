/** The password never leaves the browser: 600,000 rounds of PBKDF2 make a key from it, and the server checks the key. */
const encoder = new TextEncoder()
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
export const newSalt = () => hex(crypto.getRandomValues(new Uint8Array(16)))
export async function keyOf(password, salt) {
  const raw = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bytes = Uint8Array.from(salt.match(/../g), (h) => parseInt(h, 16))
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes, iterations: 600_000 }, raw, 256))
}
/** What the server stores a new password from. */
export async function newPassword(password) { const salt = newSalt(); return { salt, key: await keyOf(password, salt) } }
