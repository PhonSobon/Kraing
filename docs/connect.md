# Connect Claude, Hugging Face and more

You can use Kraing without connecting anything. Connect only what you need:

| Connect | You need it to | Cost |
|---|---|---|
| [Your own AI](#your-own-claude-code-or-chatgpt) | Let your own Claude Code or ChatGPT draft pages in Kraing | Your own plan |
| [Claude](#1-claude-reads-handwriting) | Let Kraing itself draft many pages. Administrator only | A paid Claude plan. The free plan does not work |
| [Hugging Face](#2-hugging-face-keeps-your-datasets) | Load datasets, or push your finished data | Free account |
| [Cloudflare](#3-cloudflare-opens-kraing-to-your-team) | Let your team open Kraing from anywhere | Free, but you need a domain name |

Speech needs no account. Its model, kiri-asr, runs on your own computer and is downloaded once (about 265 MB).

## Your own Claude Code or ChatGPT

Every person can connect their own AI and use their own plan. It can open pages and save drafts. It cannot mark a page as reviewed,
delete, export or push. Kraing never sees your Claude or ChatGPT password, and they never see your Kraing password.

For Claude Code, open **Handwriting**, **Connect Claude Code** in Kraing to copy the steps with your own address.

**Claude Code**

```
claude mcp add --transport http --scope user kraing https://kraing.example.com/mcp
claude mcp login kraing
```

Your browser opens. Sign in to Kraing and click **Allow**.

**ChatGPT.** Open [chatgpt.com/plugins](https://chatgpt.com/plugins), click the plus, then **Add custom MCP server**. Paste
`https://kraing.example.com/mcp`, choose **OAuth**, and click **Allow** when Kraing asks. ChatGPT needs the internet address, not
`localhost`. If you do not see this choice, your plan or your workspace does not allow it.

**Codex**

```
codex mcp add kraing --url https://kraing.example.com/mcp
```

Your browser opens. Sign in to Kraing and click **Allow**.

Then ask, for example: "Draft the next 5 pages in Kraing". The drafts are under **Review pages**.

To stop, click **Disconnect** on the same page of Kraing. A new password or a deactivated account also ends the connection.

The AI you connect gets the photos of the pages it opens. Ask the project manager first if the photos are private.

## 1. Claude reads handwriting

Claude finds every line on a page and writes a first text. People then correct it.

Kraing uses the Claude account of the computer it runs on. Claude plans are personal, so only the administrator can run these drafts.
Other people [connect their own AI](#your-own-claude-code-or-chatgpt).

### Connect it

1. **Install Claude Code.** On Windows, open PowerShell and run:

   ```powershell
   irm https://claude.ai/install.ps1 | iex
   ```

   On macOS or Linux:

   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   ```

2. **Open a new terminal and sign in.** Your browser opens. Choose the account with your paid plan.

   ```
   claude auth login
   ```

3. **Check it.**

   ```
   claude auth status --text
   ```

4. **Close Kraing and start it again** with `start.bat`, so that it finds Claude.

### Use it

1. In Kraing, open **Handwriting** and upload your pages.
2. For one page, open it and click **Run draft page**, or press `Ctrl+K`.
3. For many pages, click **Run draft pages** and choose how many.
4. Correct the text, then click **Mark as reviewed**.

Only the administrator can run drafts. Pages you have worked on are not changed by **Run draft pages**.
When your plan's limit is reached, the run waits and continues by itself. Keep Kraing open.

### On a server with Docker

A server has no browser to sign in with, so it uses a token:

1. On your own computer, run `claude setup-token` and sign in. It prints a token that works for one year.
2. On the server, write it in `.env`: `CLAUDE_CODE_OAUTH_TOKEN=your-token`
3. Run `docker compose up -d`.

The token works like a password. Never share it or put it on GitHub.

### Privacy

To read a page, Kraing sends the photo of that page to Claude. Audio is not sent: speech stays on your computer.

## 2. Hugging Face keeps your datasets

1. Make an account at [huggingface.co](https://huggingface.co).
2. Make a token of the type **Write** at [huggingface.co/settings/tokens](https://huggingface.co/settings/tokens).
3. Give the token to Kraing:
   - **Handwriting:** click **Push to Hugging Face** and paste it under **Token key**. Kraing checks it and remembers it.
   - **Speech:** paste it when you push or load a dataset. To use one token every time, write `HF_TOKEN=hf_your_token` in `.env`
     and start Kraing again.

Loading a public dataset needs no token.

## 3. Cloudflare opens Kraing to your team

Double-click `share.bat` and write your address, for example `kraing.example.com`. The full steps are in [deploy.md](deploy.md).

## Let Claude help you with Kraing itself

Claude Code can also explain, fix or extend this application. Open a terminal in the Kraing folder and run `claude`. Then ask in your
own words, in Khmer or English. For example:

- "Kraing does not start. Find out why."
- "Explain how a page goes from upload to Hugging Face."
- "Add a new tool to Kraing. Read the README first."
- "Run all tests and tell me what fails."

Make a backup with `backup.bat` before you ask for a change.

## When something does not work

| You see | Do this |
|---|---|
| `claude` is not recognized | Open a new terminal. If it still happens, install Claude Code again |
| "Claude Code CLI not found" | Install Claude Code, then start Kraing again |
| "Claude Code is not signed in" | Run `claude auth login`, then run the draft again |
| "Your Claude plan's usage limit is reached" | Wait. **Run draft pages** continues by itself |
| Claude Code gives another error | Run `claude update`, then `claude doctor` |
| "Connect the app to Kraing again" | Your sign-in ended. Run `claude mcp login kraing`, or connect again in ChatGPT |
| Codex says its model is not supported | Update Codex: `npm install -g @openai/codex@latest` |
| "This token can only read" | Make a new Hugging Face token of the type **Write** |
| "Hugging Face did not accept your token" | The token was deleted or is wrong. Paste a new one |
| "This tool is not running" | Close the Kraing window and double-click `start.bat` |
| "Port 3000 is in use" | Kraing is probably open already. Go to http://localhost:3000 |
| You forgot the administrator password | It is the line `ADMIN_PASSWORD` in the file `.env` |

Still stuck? [Open an issue on GitHub](https://github.com/PhonSobon/Kraing/issues). Write what you clicked and copy the message you
saw. Never paste a password, a token or your `.env` file there.

More guides: [how to use speech](user-guide.md), [how to use handwriting](../tools/handwriting/README.md), [put it on the internet](deploy.md).
