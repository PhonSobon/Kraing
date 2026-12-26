# Put Kraing on the internet

There are two ways. Start with the first one: it is free and keeps all data on your computer.

| | From your own computer | On a server |
|---|---|---|
| Good for | A small team | A team that works at any hour |
| Works when your computer is off | No | Yes |
| Cost | A domain name | A domain name and a server |
| You need | Kraing running, and a domain at Cloudflare | Linux server with Docker, about 4 GB of memory and 20 GB of disk |

Vercel cannot run Kraing: it needs programs that keep running and a disk that keeps the files.

## Before you share

- Give each person their own account in **Users and roles**. Never share the administrator password.
- Everyone signs in with a user name and password. After 5 wrong passwords, an account waits 60 seconds.
- The speech model is for personal use and research, not for commercial use (CC BY-NC 4.0).

- Photos, audio and text stay on your computer. They pass through Cloudflare when somebody opens a page, but no copy is kept there.
  Only the static files of the website (scripts, styles, fonts) are kept.
- Photos of handwriting can show names. Give accounts only to people who may see them.
- With an address on the internet, each person can [connect their own Claude Code or ChatGPT](connect.md#your-own-claude-code-or-chatgpt).

## 1. From your own computer (Windows)

You need a domain at [Cloudflare](https://dash.cloudflare.com) and
[cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/).

1. Double-click **`share.bat`** and write the address you want, for example `kraing.example.com`.
2. Close the Kraing window, then start **`start.bat`** again. It shows the address for your team.

Kraing gets a Cloudflare tunnel of its own. Your other tunnels and addresses do not change, and no port of your network is opened.
The address works while the Kraing window is open. Turn off sleep in the Windows power settings.

To stop sharing: `.venv\Scripts\python kraing.py unshare`, then start Kraing again.

## 2. On a server (Docker)

```bash
git clone https://github.com/PhonSobon/Kraing.git && cd Kraing
cp .env.example .env && chmod 600 .env
nano .env
docker compose up -d --build
```

Fill in these lines of `.env`:

| Setting | Value |
|---|---|
| `ADMIN_PASSWORD` | 8 to 12 characters, with capital and small letters, a number and a sign |
| `POSTGRES_PASSWORD` | A long password of letters and numbers only, from `openssl rand -hex 24` |
| `COMPOSE_PROFILES` | `db,tunnel` |
| `TUNNEL_TOKEN` | From Cloudflare: **Networks**, **Tunnels**, **Create a tunnel**. Add a public hostname with the service `http://frontend:3000` |
| `CLAUDE_CODE_OAUTH_TOKEN` | Only for drafts of handwriting pages: run `claude setup-token` on your computer and copy the text |

Kraing listens only on the server itself (`127.0.0.1:3000`). The tunnel brings in your team over https.
With Nginx or Caddy instead of the tunnel, forward to that address and send `X-Forwarded-Proto` and `Host`.

- See messages: `docker compose logs -f`
- Update: `git pull && docker compose up -d --build`
- Stop: `docker compose down`. **Never add `-v`**: it deletes all the work.

## Large files

Cloudflare's free plan refuses uploads above 100 MB. Upload larger audio or ZIP files on the computer that runs Kraing, at
`http://localhost:3000`, or split them.

## Backup

**Your own computer:** double-click **`backup.bat`**, also while people work. It saves the accounts, tasks, audio and handwriting
text in `backups`. Copy that file to another disk, and keep it private. Photos in your own `IMAGES_DIR` folder are not in it.

To put a backup back, stop Kraing and copy `data` from the ZIP over the `data` folder, and `handwriting_work` over your handwriting
work folder (`HANDWRITING_WORK` in `.env`, or `data/handwriting_work`).

**A server:**

```bash
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > kraing-db.sql
docker compose exec -T backend tar cz -C /data . > kraing-audio.tgz
docker compose exec -T handwriting tar cz -C / images work > kraing-handwriting.tgz
```

## Check that it works

Open the address on a phone that is not on your network. Sign in, open a tool, and save one correction.
