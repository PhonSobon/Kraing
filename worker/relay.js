/** One per person: passes a request of their Claude Code to the Kraing page that is open in their browser, and the answer back.
 *
 * The pages and recordings are only in that browser. They go through here in memory and are never stored or logged. */
const WAIT = 90e3
export const CLOSED = 'Kraing is not open. Ask the person to open Kraing in the browser, sign in, and keep the page open. Then try again.'

export class Relay {
  constructor(state) {
    this.state = state
    this.waiting = new Map()
    this.next = 1
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  async fetch(request) {
    if (request.headers.get('upgrade') === 'websocket') {
      const [browser, here] = Object.values(new WebSocketPair())
      this.state.acceptWebSocket(here)
      here.serializeAttachment(Date.now())
      return new Response(null, { status: 101, webSocket: browser })
    }
    if (new URL(request.url).pathname === '/close') {            // the account was closed or its password changed
      for (const s of this.state.getWebSockets()) s.close(4001, 'signed out')
      return new Response()
    }
    // the page that was opened last answers; a page that does not answer at once may be asleep, so the next one is asked
    const pages = this.state.getWebSockets().filter((s) => s.readyState === 1).sort((a, b) => b.deserializeAttachment() - a.deserializeAttachment())
    const call = await request.text()
    for (const page of pages) {
      const answer = await this.ask(page, call)
      if (answer !== null) return new Response(answer)
    }
    return new Response(null, { status: 503 })
  }

  /** The protocol: "<number> <json>" to the page, "<number> +" when it starts, "<number> <json>" as the answer. */
  ask(page, call) {
    const id = String(this.next++)
    return new Promise((done) => {
      const end = (value) => { clearTimeout(entry.timer); this.waiting.delete(id); done(value) }
      const entry = { page, end, timer: setTimeout(() => end(null), 5e3), started: () => { clearTimeout(entry.timer); entry.timer = setTimeout(() => end(null), WAIT) } }
      this.waiting.set(id, entry)
      try { page.send(`${id} ${call}`) } catch { end(null) }
    })
  }

  webSocketMessage(page, message) {
    if (typeof message !== 'string') return
    const cut = message.indexOf(' '), entry = this.waiting.get(message.slice(0, cut))
    if (!entry || entry.page !== page) return
    if (message.length === cut + 2 && message.endsWith('+')) entry.started()
    else entry.end(message.slice(cut + 1))
  }
  webSocketClose(page, code) {
    for (const e of [...this.waiting.values()]) if (e.page === page) e.end(null)
    try { page.close(code === 1005 || code === 1006 ? 1000 : code) } catch { /* closed already */ }
  }
  webSocketError(page) { this.webSocketClose(page, 1000) }
}
