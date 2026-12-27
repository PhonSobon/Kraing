# Put Kraing on Cloudflare

Kraing runs on Cloudflare's free plan: one Worker, one small D1 database (accounts, connections, packages, activity) and three kinds of Durable
Objects: one passes requests from Claude Code to the person's browser, one keeps the files of a package until they are received, and one
keeps the work of each account. The free plan has room for 5 GB of them; Kraing stops at 4.7 GB, and at 2 GB for one account.

You need Node.js 24, a Cloudflare account and a domain on it.

1. `npm ci`, then `npx wrangler login`
2. `npx wrangler d1 create kraing`, and write the `database_id` it shows into `wrangler.jsonc`
3. In `wrangler.jsonc`, write your own address as `pattern` (keep `/*`) and your domain as `zone_name`. The address needs a DNS record with the
   orange cloud in your Cloudflare zone; for a new address add `AAAA`, your name, `100::`
4. `npm run db`
5. Write `ADMIN_USERNAME` and `ADMIN_PASSWORD` into a file `.env`, then `npm run admin`. Run it again to give the administrator a new password; add `-- --first` to make them choose their own at the next sign-in
6. `npm run deploy`

## New versions, straight from GitHub

Cloudflare can take every new version from your own GitHub repository. Set it up once:

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/?to=/:account/workers-and-pages) open **Workers & Pages**, then **kraing**, **Settings**, **Builds**, **Connect**
2. Choose **GitHub**, your account and the repository `Kraing`
3. Branch `main`, build command `npm run build`, deploy command `npx wrangler deploy`. Turn builds of other branches off

From then on, each push to `main` puts the website online. If a version has a new file in `migrations/`, run `npm run db` first.

Without GitHub: `git pull`, `npm ci`, `npm run db`, `npm run deploy`.

A copy of the accounts: `npx wrangler d1 export kraing --remote --output accounts.sql`. Keep this file secret.

The free plan allows 100,000 requests a day. If that is used up, the website answers again the next day; work in the browsers goes on and is sent later.
