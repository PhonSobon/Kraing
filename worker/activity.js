/** The activity log: who did what, when and how much. Never what a file is called or what is in it. Of a package, the name it was given. */
import { address, now } from './auth.js'

/** action: [what the Activity page says, what `amount` counts]. */
export const ACTIONS = {
  login: ['Signed in'], 'login.failed': ['Wrong password'], logout: ['Signed out'], 'password.change': ['Changed own password'], 'user.rename': ['Changed own user name'],
  'user.create': ['Added a user'], 'user.update': ['Changed a user'], 'user.delete': ['Deleted a user'],
  'ai.connect': ['Connected an AI app'], 'ai.disconnect': ['Disconnected an AI app'],
  'ai.open': ['Claude opened a page', 'page'], 'ai.draft': ['Claude drafted a page', 'page'], 'ai.speech': ['Claude corrected clips', 'clip'], 'ai.plate': ['Claude read license plates', 'photo'],
  'hand.upload': ['Added pages', 'page'], 'hand.save': ['Corrected a page', 'page'], 'hand.review': ['Reviewed a page', 'page'],
  'hand.export': ['Exported lines', 'line'], 'hand.push': ['Pushed lines to Hugging Face', 'line'],
  'speech.upload': ['Added recordings', 'recording'], 'speech.text': ['Wrote the text of clips', 'clip'], 'speech.export': ['Exported clips', 'clip'],
  'speech.push': ['Pushed clips to Hugging Face', 'clip'],
  'plate.upload': ['Added plate photos', 'photo'], 'plate.save': ['Corrected plates', 'photo'], 'plate.review': ['Reviewed plates', 'photo'],
  'plate.export': ['Exported plates', 'plate'], 'plate.push': ['Pushed plates to Hugging Face', 'plate'],
  'package.send': ['Sent a package', 'page'], 'package.get': ['Received a package', 'page'], 'package.return': ['Sent a package back', 'page'],
  'package.finish': ['Received the finished package', 'page'], 'package.delete': ['Removed a package'],
  'work.save': ['Saved a work file', 'item'], 'work.open': ['Opened a work file', 'item'],
}
/** What a browser may report: the work happens there. */
export const REPORTED = Object.keys(ACTIONS).filter((a) => /^(hand|speech|plate|work)\./.test(a))
const REPEAT = 10 * 60e3      // the same action within 10 minutes adds to the last line of the log
const OPEN = ['login', 'login.failed', 'logout']

export async function log(db, request, user, action, { detail = '', amount = 0, ok = true } = {}) {
  const at = now(), last = await db.prepare('SELECT * FROM activity WHERE username = ? ORDER BY id DESC LIMIT 1').bind(user.username).first()
  if (last && last.action === action && last.detail === detail && !!last.ok === ok && Date.now() - Date.parse(last.at) < REPEAT && action !== 'login' && action !== 'logout')
    return db.prepare('UPDATE activity SET at = ?, amount = amount + ?, count = count + 1 WHERE id = ?').bind(at, amount, last.id).run()
  return db.prepare('INSERT INTO activity (at, username, role, action, detail, amount, ok, ip) VALUES (?,?,?,?,?,?,?,?)')
    .bind(at, user.username, user.role, action, detail.slice(0, 200), amount, ok ? 1 : 0, address(request)).run()
}

const units = (n, unit) => (n && unit ? `${n} ${unit}${n === 1 ? '' : 's'}` : '')
const out = (a) => ({
  id: a.id, at: a.at, username: a.username, role: a.role, action: a.action, label: ACTIONS[a.action]?.[0] ?? a.action,
  detail: [units(a.amount, ACTIONS[a.action]?.[1]), a.detail].filter(Boolean).join(', '), ok: !!a.ok, ip: a.ip, count: a.count,
})
const instant = (text) => { const t = Date.parse(text || ''); return Number.isNaN(t) ? '' : new Date(t).toISOString().slice(0, 19) + 'Z' }

/** ?username=&role=&action=&since=&until=&q=&page=&per=  since and until are moments: the browser knows the person's day. */
export async function entries(db, query) {
  const where = ['1'], args = []
  const add = (sql, ...values) => { where.push(sql); args.push(...values) }
  for (const k of ['username', 'role', 'action']) if (query.get(k)) add(`${k} = ?`, query.get(k))
  if (instant(query.get('since'))) add('at >= ?', instant(query.get('since')))
  if (instant(query.get('until'))) add('at < ?', instant(query.get('until')))
  if (query.get('q')) add("instr(lower(username || ' ' || detail), lower(?))", query.get('q').slice(0, 100))
  const number = (k, low, high, normal) => Math.min(Math.max(parseInt(query.get(k), 10) || normal, low), high)
  const per = number('per', 1, 1000, 25), from = `FROM activity WHERE ${where.join(' AND ')}`
  const total = (await db.prepare(`SELECT count(*) AS n ${from}`).bind(...args).first()).n
  const pages = Math.max(1, Math.ceil(total / per)), page = number('page', 1, pages, 1)
  const rows = await db.prepare(`SELECT * ${from} ORDER BY id DESC LIMIT ? OFFSET ?`).bind(...args, per, (page - 1) * per).all()
  return { entries: rows.results.map(out), total, page, pages }
}

/** Every user with their status and work. ?today= is the moment the person's day began. */
export async function overview(db, query) {
  const today = instant(query.get('today')) || now().slice(0, 10) + 'T00:00:00Z'
  const week = new Date(Date.parse(today) - 6 * 86400e3).toISOString().slice(0, 19) + 'Z'
  const [people, work, last] = await db.batch([
    db.prepare("SELECT * FROM users ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'manager' THEN 1 WHEN 'annotator' THEN 2 ELSE 3 END, username"),
    db.prepare(`SELECT username, action, sum(CASE WHEN at >= ?1 THEN count ELSE 0 END) AS day, sum(count) AS week,
      sum(CASE WHEN at >= ?1 THEN amount ELSE 0 END) AS amount FROM activity WHERE at >= ?2 GROUP BY username, action`).bind(today, week),
    db.prepare(`SELECT username, max(at) AS at FROM activity WHERE action NOT IN ('${OPEN.join("','")}') GROUP BY username`),
  ])
  const seen = Object.fromEntries(last.results.map((r) => [r.username, r.at]))
  const users = people.results.map((u) => {
    const mine = work.results.filter((r) => r.username === u.username), done = mine.filter((r) => !OPEN.includes(r.action))
    const sum = (list, key) => list.reduce((n, r) => n + r[key], 0)
    const online = Date.now() - Date.parse(u.last_seen || 0) < 6 * 60e3
    return {
      username: u.username, name: u.name, role: u.role, active: !!u.active, must_change: !!u.must_change, last_login: u.last_login, last_seen: u.last_seen,
      status: !u.active ? 'deactivated' : online ? 'online' : !u.last_login ? 'never' : u.must_change ? 'default_password' : 'offline',
      last_action: seen[u.username] || null, actions_today: sum(done, 'day'), actions_week: sum(done, 'week'),
      reviewed_today: sum(mine.filter((r) => r.action === 'hand.review' || r.action === 'plate.review'), 'amount'), failed_today: sum(mine.filter((r) => r.action === 'login.failed'), 'day'),
    }
  })
  const active = users.filter((u) => u.active), many = (test) => active.filter(test).length
  return {
    users, actions: Object.entries(ACTIONS).map(([id, [label]]) => ({ id, label })).sort((a, b) => (a.label < b.label ? -1 : 1)),
    totals: {
      users: active.length, online: many((u) => u.status === 'online'), active_today: many((u) => u.actions_today > 0),
      idle_today: many((u) => !u.actions_today), default_password: many((u) => u.must_change), never: many((u) => !u.last_login),
      failed_today: users.reduce((n, u) => n + u.failed_today, 0),
      by_role: Object.fromEntries(['admin', 'manager', 'annotator', 'inspector'].map((r) => [r, many((u) => u.role === r)])),
    },
  }
}
