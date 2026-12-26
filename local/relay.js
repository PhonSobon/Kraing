/** Keeps this page connected, so that the person's own Claude Code can work with what is in this browser. */
import { useTool } from './tools.js'

let socket = null, wait = 1000, timer = null, online = false
const listeners = new Set()
const tell = (now) => { if (now !== online) { online = now; listeners.forEach((f) => f(now)) } }
/** Calls f(true or false) now and at every change. */
export const onRelay = (f) => { listeners.add(f); f(online); return () => listeners.delete(f) }

export function startRelay() {
  if (socket) return
  const s = (socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/relay`))
  let beat, heard = Date.now()
  s.onopen = () => {
    wait = 1000; tell(true); heard = Date.now()
    beat = setInterval(() => { if (Date.now() - heard > 100e3) return s.close(); s.send('ping') }, 40e3)      // the network can go away without a word
  }
  s.onmessage = async ({ data }) => {
    heard = Date.now()
    if (data === 'pong') return
    const cut = data.indexOf(' '), id = data.slice(0, cut)
    s.send(`${id} +`)
    const answer = await useTool(data.slice(cut + 1))
    if (s.readyState === 1) s.send(`${id} ${answer}`)
  }
  s.onclose = (e) => {
    clearInterval(beat); socket = null; tell(false)
    if (e.code === 4001) return void fetch('/api/auth/me').then((r) => r.json()).then((j) => (j.user ? startRelay() : (location.href = '/login'))).catch(() => {})
    clearTimeout(timer)
    timer = setTimeout(startRelay, wait)
    wait = Math.min(wait * 2, 60e3)
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { wait = 1000; if (!socket) startRelay() })
  setInterval(() => { if (document.visibilityState === 'visible') fetch('/api/auth/me').catch(() => {}) }, 4 * 60e3)     // "Online" on the Activity page
}
