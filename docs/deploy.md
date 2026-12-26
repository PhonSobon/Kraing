# Put Kraing on Cloudflare

Kraing runs on Cloudflare's free plan: one Worker, one small D1 database (accounts, connections, activity) and one Durable Object that
passes requests from Claude Code to the person's browser.

You need Node.js 24, a Cloudflare account and a domain on it.

1. `npm ci`, then `npx wrangler login`
2. `npx wrangler d1 create kraing`, and write the `database_id` it shows into `wrangler.jsonc`
3. In `wrangler.jsonc`, write your own address as `pattern` (keep `/*`) and your domain as `zone_name`. The address needs a DNS record with the
   orange cloud in your Cloudflare zone; for a new address add `AAAA`, your name, `100::`
4. `npm run db`
5. Write `ADMIN_USERNAME` and `ADMIN_PASSWORD` into a file `.env`, then `npm run admin`. Run it again to give the administrator a new password; add `-- --first` to make them choose their own at the next sign-in
6. `npm run deploy`

For a new version: `git pull`, `npm ci`, `npm run db`, `npm run deploy`.

A copy of the accounts: `npx wrangler d1 export kraing --remote --output accounts.sql`. Keep this file secret.

The free plan allows 100,000 requests a day. If that is used up, the website answers again the next day; work in the browsers is not affected.
