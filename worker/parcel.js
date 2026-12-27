/** One per package: keeps its file, in parts, until the other person has received it. What nobody collects is deleted. */
export const KEEP = 14 * 86400e3, PART = 1_500_000            // one row holds at most 2 MB

export class Parcel {
  constructor(state) { this.storage = state.storage }

  async fetch(request) {
    const [, what, n] = new URL(request.url).pathname.split('/'), sql = this.storage.sql
    if (what === 'clear') { await this.clear(); return new Response() }
    sql.exec('CREATE TABLE IF NOT EXISTS parts (n INTEGER PRIMARY KEY, data BLOB NOT NULL)')
    if (what === 'check') {
      const { many, last, size } = sql.exec('SELECT count(*) AS many, max(n) AS last, sum(length(data)) AS size FROM parts').one()
      return Response.json({ parts: last === many - 1 ? many : 0, size })
    }
    if (request.method === 'PUT') {
      sql.exec('INSERT OR REPLACE INTO parts VALUES (?, ?)', Number(n), await request.arrayBuffer())
      await this.storage.setAlarm(Date.now() + KEEP)
      return new Response()
    }
    const [row] = sql.exec('SELECT data FROM parts WHERE n = ?', Number(n)).toArray()
    return row ? new Response(row.data) : new Response(null, { status: 404 })
  }
  async clear() { await this.storage.deleteAlarm(); await this.storage.deleteAll() }
  alarm() { return this.clear() }
}
