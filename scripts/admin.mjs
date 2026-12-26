/** Adds the administrator account, or gives it a new password:  npm run admin            (the real website)
 *                                                                npm run admin -- --local (npm run dev)
 * Reads ADMIN_USERNAME and ADMIN_PASSWORD from .env. The password is not sent anywhere: only a hash of its key is stored. */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { newPassword } from '../local/password.js'
import { secret } from '../worker/auth.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const lines = existsSync(join(ROOT, '.env')) ? readFileSync(join(ROOT, '.env'), 'utf8').split(/\r?\n/) : []
const value = (k) => process.env[k] || lines.map((l) => /^\s*(\w+)\s*=\s*(.*?)\s*$/.exec(l)).find((m) => m?.[1] === k)?.[2].replace(/^(["'])(.*)\1$/, '$2')
const username = (value('ADMIN_USERNAME') || 'admin').trim().toLowerCase(), password = value('ADMIN_PASSWORD')
if (!password || !/^[a-z0-9][a-z0-9._-]{1,31}$/.test(username)) { console.error('Set ADMIN_USERNAME and ADMIN_PASSWORD in .env first'); process.exit(1) }
const { salt, hash } = await secret(await newPassword(password))
const first = process.argv.includes('--first') ? 1 : 0      // --first: this password must be changed at the first sign-in
const folder = mkdtempSync(join(tmpdir(), 'kraing-')), file = join(folder, 'admin.sql')
writeFileSync(file, `INSERT INTO users (username, name, role, must_change, password_salt, password_hash, created, home) VALUES ('${username}', 'Administrator', 'admin', ${first}, '${salt}', '${hash}', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), lower(hex(randomblob(8))))
ON CONFLICT (username) DO UPDATE SET role = 'admin', active = 1, must_change = ${first}, password_salt = excluded.password_salt, password_hash = excluded.password_hash;
DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = '${username}');
DELETE FROM connections WHERE user_id = (SELECT id FROM users WHERE username = '${username}');\n`)
const where = process.argv.includes('--local') ? ['--local', ...process.argv.slice(2).filter((a) => !['--local', '--first'].includes(a))] : ['--remote']
const r = spawnSync(process.execPath, [join(ROOT, 'node_modules/wrangler/bin/wrangler.js'), 'd1', 'execute', 'kraing', ...where, '--yes', '--file', file], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } })
rmSync(folder, { recursive: true })
console.log(r.status ? 'This did not work' : `The administrator "${username}" can sign in`)
process.exit(r.status ?? 1)
