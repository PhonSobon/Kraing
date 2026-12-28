import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connectApp, HOME, kraing, KEY, SALT, VERIFIER } from './setup.mjs'

const NEW = { salt: '12'.repeat(16), key: '34'.repeat(32) }

test('sign in, sign out and wrong passwords', async () => {
  const k = await kraing(), b = await k.browser()
  assert.equal((await b('POST', '/api/auth/salt', { username: 'Dara' })).json.salt, SALT)
  const fake = (await b('POST', '/api/auth/salt', { username: 'nobody' })).json.salt
  assert.match(fake, /^[0-9a-f]{32}$/)
  assert.equal((await b('POST', '/api/auth/salt', { username: 'nobody' })).json.salt, fake)
  assert.equal((await b('GET', '/api/auth/me')).json.user, null)
  const bad = await b('POST', '/api/auth/login', { username: 'dara', key: 'x' }), none = await b('POST', '/api/auth/login', { username: 'nobody', key: KEY })
  assert.equal(bad.status, 401)
  assert.equal(bad.text, none.text)                                  // nobody can test who has an account
  const good = await b('POST', '/api/auth/login', { username: 'dara', key: KEY })
  assert.match(good.headers.get('set-cookie'), /^__Host-kraing=.*HttpOnly; SameSite=Lax; Secure$/)
  assert.equal((await b('GET', '/api/auth/me')).json.user.username, 'dara')
  await b('POST', '/api/auth/logout', {})
  assert.equal((await b('GET', '/api/auth/me')).json.user, null)
  for (let n = 0; n < 70; n++) await k.browser('dara')               // good ones are not counted
  for (let n = 0; n < 8; n++) await b('POST', '/api/auth/login', { username: 'sok', key: 'x' })
  assert.equal((await b('POST', '/api/auth/login', { username: 'sok', key: KEY })).status, 429)
  assert.ok(!JSON.stringify(k.sql('SELECT * FROM users')).includes(KEY))
})

test('other websites and strangers get nothing', async () => {
  const k = await kraing(), dara = await k.browser('dara'), stranger = await k.browser()
  assert.equal((await dara('POST', '/api/activity', { action: 'hand.review', amount: 1 }, { origin: 'https://evil.test' })).status, 403)
  assert.equal((await dara('GET', '/api/relay', undefined, { upgrade: 'websocket' })).status, 403)
  assert.equal((await dara('GET', '/api/relay', undefined, { upgrade: 'websocket', origin: 'https://evil.test' })).status, 403)
  for (const p of ['/api/users', '/api/activity', '/api/activity/overview']) {
    assert.equal((await stranger('GET', p)).status, 401)
    assert.equal((await dara('GET', p)).status, 403)
  }
  assert.equal((await stranger('POST', '/api/activity', { action: 'hand.review', amount: 1 })).status, 401)
  assert.equal((await stranger('GET', '/api/relay')).status, 401)
  assert.equal((await dara('GET', '/api/nothing')).status, 404)
  const page = await stranger('GET', '/handwriting')
  assert.match(page.headers.get('content-security-policy'), /script-src 'self' 'wasm-unsafe-eval';/)
  assert.equal(page.headers.get('x-frame-options'), 'DENY')
})

test('accounts', async () => {
  const k = await kraing(), admin = await k.browser('admin')
  assert.equal((await admin('POST', '/api/users', { username: 'x', role: 'annotator', ...NEW })).status, 400)
  assert.equal((await admin('POST', '/api/users', { username: 'dara', role: 'annotator', ...NEW })).status, 400)
  assert.equal((await admin('POST', '/api/users', { username: 'lina', role: 'boss', ...NEW })).status, 400)
  assert.equal((await admin('POST', '/api/users', { username: 'lina', role: 'annotator', salt: 'x', key: 'y' })).status, 400)
  assert.equal((await admin('POST', '/api/users', { username: 'Lina', name: 'Lina K', role: 'annotator', ...NEW })).json.must_change, true)
  const lina = await k.browser('lina', NEW.key)
  assert.equal((await lina('GET', '/api/connect')).status, 403)      // first the own password
  assert.equal((await lina('POST', '/api/auth/password', { current: 'no', salt: SALT, key: KEY })).status, 400)
  assert.equal((await lina('POST', '/api/auth/password', { current: NEW.key, salt: SALT, key: KEY })).status, 200)
  assert.equal((await lina('GET', '/api/connect')).status, 200)
  assert.equal((await admin('PATCH', '/api/users/lina', { active: false })).json.active, false)
  assert.equal((await lina('GET', '/api/auth/me')).json.user, null)  // signed out at once
  assert.ok(k.calls.some(([, what]) => what === 'close'))
  assert.equal((await admin('PATCH', '/api/users/admin', { role: 'annotator' })).status, 400)
  assert.equal((await admin('PATCH', '/api/users/admin', { active: false })).status, 400)
  assert.equal((await admin('DELETE', '/api/users/admin')).status, 400)
  assert.equal((await admin('DELETE', '/api/users/lina')).status, 200)
  assert.equal((await admin('GET', '/api/users')).json.users.length, 4)
})

test('a new user name', async () => {
  const k = await kraing(), admin = await k.browser('admin'), dara = await k.browser('dara'), change = (b, data) => b('POST', '/api/auth/password', { current: KEY, ...data })
  const home = (await admin('GET', '/api/auth/me')).json.user.home
  assert.equal((await change(dara, { username: 'boss' })).status, 403)
  assert.equal((await change(admin, { username: 'dara' })).status, 400)
  assert.equal((await change(admin, { username: 'a b' })).status, 400)
  assert.equal((await admin('POST', '/api/auth/password', { current: 'no', username: 'boss' })).status, 400)
  assert.equal((await change(admin, { username: 'Boss' })).status, 200)
  const me = (await admin('GET', '/api/auth/me')).json.user
  assert.deepEqual([me.username, me.home, me.role], ['boss', home, 'admin'])           // still signed in, and the work is still found
  await k.browser('boss')
  await assert.rejects(k.browser('admin'))
  assert.ok((await admin('GET', '/api/activity?username=boss')).json.entries.some((e) => e.detail === 'admin is now boss'))
  await admin('POST', '/api/users', { username: 'admin', role: 'annotator', ...NEW })
  assert.notEqual((await admin('GET', '/api/users')).json.users.find((u) => u.username === 'admin').home, home)      // never the work of somebody else
})

test('the activity log', async () => {
  const k = await kraing(), admin = await k.browser('admin'), dara = await k.browser('dara')
  for (const n of [1, 1, 3]) await dara('POST', '/api/activity', { action: 'hand.review', amount: n, detail: 'secret.jpg' })
  for (const bad of [{ action: 'login', amount: 1 }, { action: 'hand.review', amount: 0 }, { action: 'hand.review', amount: 'x' }, { action: 'x' }, { action: 'ai.draft', amount: 1 }])
    assert.equal((await dara('POST', '/api/activity', bad)).status, 400)
  await dara('POST', '/api/activity', { action: 'hand.export', amount: 240 })
  const log = (await admin('GET', '/api/activity?username=dara')).json
  assert.deepEqual(log.entries.map((e) => [e.action, e.detail, e.count]), [['hand.export', '240 lines', 1], ['hand.review', '5 pages', 3], ['login', '', 1]])
  assert.ok(!JSON.stringify(k.sql('SELECT * FROM activity')).includes('secret'))
  assert.equal((await admin('GET', '/api/activity?action=hand.export')).json.total, 1)
  assert.equal((await admin('GET', '/api/activity?until=2020-01-01T00:00:00Z')).json.total, 0)
  assert.equal((await admin('GET', '/api/activity?per=1&page=2')).json.entries.length, 1)
  const o = (await admin('GET', '/api/activity/overview?today=' + new Date(Date.now() - 3600e3).toISOString())).json, d = o.users.find((u) => u.username === 'dara')
  assert.deepEqual([d.status, d.actions_today, d.reviewed_today, o.totals.active_today], ['online', 4, 5, 1])
})

test('an app signs in and out', async () => {
  const k = await kraing(), dara = await k.browser('dara'), out = await k.browser()
  const first = await out('POST', '/mcp', {})
  assert.equal(first.status, 401)
  assert.equal(first.headers.get('www-authenticate'), `Bearer resource_metadata="${HOME}/.well-known/oauth-protected-resource/mcp", scope="kraing"`)
  assert.equal((await out('GET', '/.well-known/oauth-protected-resource/mcp')).json.resource, `${HOME}/mcp`)
  assert.equal((await out('GET', '/.well-known/oauth-authorization-server')).json.token_endpoint, `${HOME}/oauth/token`)
  for (const uri of ['https://evil.test/cb', 'http://192.168.1.5/cb', 'https://claude.ai.evil.test/cb', 'https://claude.ai:444/cb', 'javascript:alert(1)', 'https://a@claude.ai/cb', 'http://localhost/cb#x'])
    assert.equal((await out('POST', '/oauth/register', { redirect_uris: [uri] })).status, 400, uri)

  const a = await connectApp(k.browser, dara)
  assert.deepEqual([a.to.searchParams.get('state'), a.to.searchParams.get('iss'), a.to.port], ['s1', HOME, '9999'])
  assert.equal((await a.change()).status, 400)                        // a code works once
  assert.equal((await dara('GET', '/api/connect')).json.connections[0].app, 'Claude Code')
  assert.equal((await a.ask('ping')).status, 200)
  assert.equal((await a.out('GET', '/api/auth/me', undefined, { authorization: `Bearer ${a.tokens.access_token}` })).json.user, null)   // a token is not a sign-in
  assert.ok(!JSON.stringify(k.sql('SELECT * FROM tokens')).includes(a.tokens.access_token))

  for (const change of [{ redirect_uri: 'http://localhost:1/other' }, { code_challenge_method: 'plain' }, { response_type: 'token' }, { resource: 'https://other.test/mcp' }, { client_id: a.client_id + 'x' }])
    assert.ok((await dara('POST', '/api/connect/allow', { ...a.q, ...change, allow: true })).status >= 400, JSON.stringify(change))
  assert.match((await dara('POST', '/api/connect/allow', { ...a.q, allow: false })).json.to, /error=access_denied/)
  const wrong = new URL((await dara('POST', '/api/connect/allow', { ...a.q, allow: true })).json.to).searchParams.get('code')
  assert.equal((await a.form({ grant_type: 'authorization_code', client_id: a.client_id, code: wrong, code_verifier: VERIFIER + 'x', redirect_uri: a.q.redirect_uri })).status, 400)

  const renew = (t) => a.form({ grant_type: 'refresh_token', client_id: a.client_id, refresh_token: t })
  const next = (await renew(a.tokens.refresh_token)).json
  assert.equal((await a.ask('ping', {}, next.access_token)).status, 200)
  assert.equal((await renew(a.tokens.refresh_token)).status, 200)     // two windows at the same time
  k.sql('UPDATE tokens SET used = used - 100 WHERE used IS NOT NULL')
  assert.equal((await renew(a.tokens.refresh_token)).status, 400)     // later it is a stolen one: everything ends
  assert.equal((await a.ask('ping', {}, next.access_token)).status, 401)

  const b = await connectApp(k.browser, dara), sok = await k.browser('sok'), id = (await dara('GET', '/api/connect')).json.connections[0].id
  assert.equal((await sok('DELETE', `/api/connect/${id}`)).status, 404)
  assert.equal((await dara('DELETE', `/api/connect/${id}`)).status, 200)
  assert.equal((await b.ask('ping')).status, 401)
  const c = await connectApp(k.browser, dara)
  await dara('POST', '/api/auth/password', { current: KEY, ...NEW })
  assert.equal((await c.ask('ping')).status, 401)                     // a new password ends every app
})

test('what an app may ask', async () => {
  const k = await kraing(), dara = await k.browser('dara'), a = await connectApp(k.browser, dara)
  const hello = (await a.ask('initialize', { protocolVersion: '2025-06-18' })).json.result
  assert.equal(hello.protocolVersion, '2025-06-18')
  assert.equal((await a.ask('initialize', { protocolVersion: '1999' })).json.result.protocolVersion, '2025-11-25')
  const tools = (await a.ask('tools/list')).json.result.tools.map((t) => t.name)
  assert.ok(tools.includes('save_draft') && tools.includes('save_plates') && !tools.some((t) => /delete|review|push|export/.test(t)))
  const closed = (await a.ask('tools/call', { name: 'open_page' })).json.result
  assert.ok(closed.isError && /open Kraing in the browser/.test(closed.content[0].text))
  k.relay.answer = '{"isError":false,"content":[{"type":"text","text":"ខ្មែរ"}]}'
  assert.equal((await a.ask('tools/call', { name: 'open_page', arguments: { page: 'a.jpg' } })).json.result.content[0].text, 'ខ្មែរ')
  assert.deepEqual(k.calls.at(-1), ['2', { tool: 'open_page', args: { page: 'a.jpg' }, app: 'Claude Code' }])      // only the person's own browser
  k.relay.answer = '{"isError":true,"content":[]}'
  await a.ask('tools/call', { name: 'save_draft', arguments: {} })
  k.relay.answer = '{"isError":false,"content":[]}'
  await a.ask('tools/call', { name: 'save_plates', arguments: { photos: [{}, {}, {}] } })
  assert.deepEqual(k.sql("SELECT amount FROM activity WHERE action = 'ai.plate'").map((r) => r.amount), [3])
  assert.equal(k.sql("SELECT * FROM activity WHERE action = 'ai.open'").length, 1)
  assert.equal(k.sql("SELECT * FROM activity WHERE action = 'ai.draft'").length, 0)
  assert.equal((await a.ask('tools/call', { name: 'delete_all' })).json.error.code, -32602)
  assert.equal((await a.ask('resources/list')).json.error.code, -32601)
  const bearer = { authorization: `Bearer ${a.tokens.access_token}` }
  assert.equal((await a.out('POST', '/mcp', '{', bearer)).json.error.code, -32700)
  assert.equal((await a.out('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, bearer)).status, 202)
  assert.equal((await a.out('GET', '/mcp', undefined, bearer)).status, 405)
  assert.equal((await a.out('POST', '/mcp', {}, { ...bearer, origin: 'https://evil.test' })).status, 403)
  assert.ok(!JSON.stringify(k.sql('SELECT * FROM activity')).includes('a.jpg'))
})

test('packages go to one person, come back, and leave nothing online', async () => {
  const k = await kraing(), maly = await k.browser('maly'), dara = await k.browser('dara'), sok = await k.browser('sok'), admin = await k.browser('admin'), P = '/api/packages'
  const make = (b, more) => b('POST', P, { name: 'First 20', kind: 'handwriting', to: 'dara', amount: 20, done: 0, ...more })
  assert.equal((await make(dara, { to: 'sok' })).status, 403)
  for (const bad of [{ to: 'maly' }, { to: 'nobody' }, { amount: 0 }, { amount: 1.5 }, { name: ' ' }, { kind: 'x' }]) assert.equal((await make(maly, bad)).status, 400)
  const file = new Uint8Array(1_500_010).map((_, i) => i % 251), parts = [file.slice(0, 1_500_000), file.slice(1_500_000)]
  const { id } = (await make(maly)).json, at = `${P}/${id}`, seen = async (b) => (await b('GET', P)).json.packages.find((p) => p.id === id)
  const send = async (b) => { assert.equal((await b('POST', `${at}/file`, { size: file.length })).status, 200); for (const n of [1, 0]) assert.equal((await b('PUT', `${at}/file/${n}`, parts[n])).status, 200) }
  assert.equal(await seen(dara), undefined)                          // not before all of it is there
  assert.equal((await maly('POST', `${at}/file`, { size: 600e6 })).status, 413)
  assert.equal((await maly('POST', `${at}/file`, { size: file.length })).status, 200)
  assert.equal((await maly('PUT', `${at}/file/0`, parts[1])).status, 400)
  assert.equal((await maly('PUT', `${at}/file/2`, parts[1])).status, 400)
  assert.equal((await maly('PUT', `${at}/file/0`, parts[0])).status, 200)
  assert.equal((await maly('PATCH', at, { step: 'sent' })).status, 400)      // a part is missing
  await send(maly)
  assert.equal((await maly('PATCH', at, { step: 'sent' })).status, 200)
  assert.deepEqual([(await seen(dara)).state, (await seen(dara)).mine, (await seen(dara)).from.username], ['waiting', true, 'maly'])
  assert.ok(k.env.PARCEL.all.get(id).alarm > Date.now())
  // nobody else
  for (const [m, p, b] of [['GET', `${at}/file/0`], ['PUT', `${at}/file/0`, parts[0]], ['PATCH', at, { step: 'received' }], ['DELETE', at], ['POST', `${at}/file`, { size: 5 }]]) assert.equal((await sok(m, p, b)).status, 404, m + p)
  assert.equal(await seen(sok), undefined)
  assert.equal((await (await k.browser())('GET', `${at}/file/0`)).status, 401)
  assert.equal((await maly('GET', `${at}/file/0`)).status, 409)
  assert.equal((await admin('GET', `${at}/file/0`)).status, 409)             // sees the list, not the files
  assert.equal((await dara('PUT', `${at}/file/0`, parts[0])).status, 409)
  assert.equal((await dara('DELETE', at)).status, 403)
  const got = await dara('GET', `${at}/file/1`)
  assert.deepEqual([got.status, got.headers.get('x-parts'), got.text.length], [200, '2', 10])
  assert.equal((await dara('PATCH', at, { step: 'received' })).status, 200)
  assert.equal(k.env.PARCEL.all.get(id).rows(), 0)
  assert.equal((await dara('GET', `${at}/file/0`)).status, 409)
  await dara('PATCH', at, { done: 7 })
  assert.deepEqual([(await seen(maly)).state, (await seen(maly)).done, (await seen(admin)).done], ['working', 7, 7])
  assert.equal((await maly('PATCH', at, { done: 20 })).status, 409)
  await send(dara)
  assert.equal((await dara('PATCH', at, { step: 'sent', done: 20 })).status, 200)
  k.sql("UPDATE packages SET updated = '2026-01-01T00:00:00Z' WHERE id = ?", id)
  assert.equal((await seen(maly)).expired, true)
  await send(dara)                                                   // so it is sent once more
  assert.equal((await dara('PATCH', at, { step: 'sent', done: 20 })).status, 200)
  assert.equal((await maly('GET', `${at}/file/1`)).status, 200)
  assert.equal((await maly('PATCH', at, { step: 'received' })).status, 200)
  assert.deepEqual([(await seen(dara)).state, k.env.PARCEL.all.get(id).rows()], ['finished', 0])
  const log = (await admin('GET', '/api/activity')).json.entries.map((e) => `${e.username} ${e.action} ${e.detail}`)
  for (const line of ['maly package.send 20 pages, First 20, to dara', 'dara package.get 20 pages, First 20, from maly', 'maly package.finish 20 pages, First 20, from dara']) assert.ok(log.includes(line), line)
  assert.equal((await maly('DELETE', at)).status, 200)
  assert.equal(await seen(dara), undefined)
  // an account that goes takes the waiting files along
  const next = (await make(maly)).json.id
  await maly('POST', `${P}/${next}/file`, { size: 3 }); await maly('PUT', `${P}/${next}/file/0`, new Uint8Array(3)); await maly('PATCH', `${P}/${next}`, { step: 'sent' })
  assert.equal(k.env.PARCEL.all.get(next).rows(), 1)
  await admin('DELETE', '/api/users/dara')
  assert.deepEqual([k.env.PARCEL.all.get(next).rows(), k.sql('SELECT * FROM packages').length], [0, 0])
})

test('the work of an account is the same everywhere, and only its person gets it', async () => {
  const k = await kraing(), dara = await k.browser('dara'), sok = await k.browser('sok'), admin = await k.browser('admin'), S = '/api/store', key = 'a1'.repeat(32)
  const save = async (b, me, items, gone = []) => (await b('POST', S, { me, items, gone })).json.answers, since = async (b, n, me) => (await b('GET', `${S}?since=${n}&me=${me}`)).json
  const page = (base, text, size = 1_500_004) => ({ kind: 'page', key, base, size, data: { id: 'a.jpg', status: 'auto', lines: [{ text }] } })
  assert.deepEqual(await save(dara, 'A', [page(0, 'one')]), [{ file: true }])                   // first the photo
  assert.equal((await dara('PUT', `${S}/file/${key}/0`, new Uint8Array(1_500_000))).status, 200)
  assert.deepEqual(await save(dara, 'A', [page(0, 'one')]), [{ file: true }])                   // all of it
  assert.equal((await dara('PUT', `${S}/file/${key}/1`, new Uint8Array(4))).status, 200)
  assert.deepEqual(await save(dara, 'A', [page(0, 'one')]), [{ ver: 1 }])
  assert.equal((await admin('GET', '/api/users')).json.users.find((u) => u.username === 'dara').space, 1_500_004)
  assert.deepEqual((await since(dara, 0, 'A')).items, [{ kind: 'page', key, ver: 1, own: true }])
  const there = await since(dara, 0, 'B')
  assert.deepEqual([there.items[0].data.lines[0].text, there.next, there.more], ['one', 1, false])
  assert.deepEqual(await save(dara, 'B', [page(1, 'two', null)]), [{ ver: 2 }])
  assert.deepEqual(await save(dara, 'A', [page(1, 'old')]), [{ newer: true }])                  // B was faster
  assert.equal((await since(dara, 1, 'A')).items[0].data.lines[0].text, 'two')
  // nobody else, not even an administrator
  for (const b of [sok, admin]) { assert.deepEqual((await since(b, 0, 'x')).items, []); assert.equal((await b('GET', `${S}/file/${key}/0`)).status, 404) }
  assert.equal((await (await k.browser())('GET', S)).status, 401)
  for (const bad of [{ items: [] }, { me: 'A', items: [{ ...page(0, 'x'), key: '../x' }] }, { me: 'A', items: [{ ...page(0, 'x'), kind: 'x' }] }, { me: 'A', items: 'x' }, { me: 'A', gone: [{ kind: 'page', key }] }]) assert.equal((await dara('POST', S, bad)).status, 400)
  for (const p of [`${S}/file/zz/0`, `${S}/file/${key}/x`]) assert.equal((await dara('GET', p)).status, 400)
  await save(dara, 'A', [], [{ kind: 'page', key, base: 1 }])                                    // deleting an old version does nothing
  assert.equal((await dara('GET', `${S}/file/${key}/0`)).status, 200)
  await save(dara, 'A', [], [{ kind: 'page', key, base: 2 }])
  assert.deepEqual((await since(dara, 2, 'B')).items, [{ kind: 'page', key, ver: 3, data: null }])
  assert.equal((await dara('GET', `${S}/file/${key}/0`)).status, 404)
  assert.equal((await admin('GET', '/api/users')).json.users.find((u) => u.username === 'dara').space, 0)
  // the space is a kept number: a save must not read all files again
  const db = k.env.STORE.all.get('dara').db, used = () => db.prepare("SELECT value FROM sums WHERE name = 'used'").get().value, real = () => db.prepare('SELECT coalesce(sum(size), 0) AS s FROM files').get().s
  for (const size of [10, 4]) await dara('PUT', `${S}/file/${key}/0`, new Uint8Array(size))
  assert.deepEqual([used(), real()], [4, 4])
  await save(dara, 'A', [page(3, 'again', 4)]); await save(dara, 'A', [], [{ kind: 'page', key, base: 4 }])
  assert.deepEqual([used(), real()], [0, 0])
  const asked = [], box = k.env.STORE.all.get('dara').parcel.storage.sql, exec = box.exec
  box.exec = (q, ...a) => { asked.push(q); return exec(q, ...a) }
  await save(dara, 'A', [{ kind: 'note', key: 'one', base: 0, size: null, data: { value: 1 } }])
  box.exec = exec
  assert.ok(asked.length && !asked.some((q) => /FROM files(?! WHERE key)/.test(q)), 'a save reads all files')
  const notes = Array.from({ length: 290 }, (_, n) => ({ kind: 'note', key: `n/${n}`, base: 0, size: null, data: { value: 'x'.repeat(4000) } }))
  await save(dara, 'A', notes)
  let at = 6, got = 0
  for (let more = true; more; ) { const r = await since(dara, at, 'B'); got += r.items.length; at = r.next; more = r.more }
  assert.equal(got, 290)
  k.sql("UPDATE users SET space = 4699999999 WHERE username = 'sok'")
  assert.equal((await dara('PUT', `${S}/file/${key}/0`, new Uint8Array(4))).status, 507)
  await admin('DELETE', '/api/users/dara')
  assert.ok(k.env.STORE.all.get('dara').empty)
})
