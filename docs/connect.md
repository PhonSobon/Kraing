# Connect Claude Code and Hugging Face

## Claude Code

You need [Claude Code](https://claude.com/claude-code) and a paid Claude plan. Every person connects their own.

```
claude mcp add --transport http --scope user kraing https://kraing.sobon-phon.me/mcp
claude mcp login kraing
```

Your browser opens. Sign in to Kraing and click **Allow**. Kraing never sees your Claude password, and Claude never sees your Kraing password.

**Keep a page of Kraing open in your browser while Claude works.** The photos are there, and Claude reads them through that page.

You can ask, for example:

- Upload pages, click **Run Claude**, choose how many pages, click **Run**, and press **Enter** in the Claude Code window. Or write it yourself:
- `Draft the next 5 pages in Kraing`
- `Draft the page uploads/1.jpg in Kraing`
- `Correct the typing mistakes in my recording in Kraing`

To stop, open **Claude Code**, **Connect Claude Code** in Kraing and click **Disconnect**. A new password also disconnects it.

| You see | Do this |
|---|---|
| "open Kraing in the browser first" | Open Kraing in the browser where your pages are, and sign in as the same person |
| "Needs authentication" | Run `claude mcp login kraing` again |
| "Somebody changed this page meanwhile" | Ask Claude to open the page again |
| Claude reads another person's pages | It cannot. Each person's Claude sees only that person's open browser |

ChatGPT may also work with the same address (`/mcp`), but this was not tested.

## Hugging Face

1. Make a free account at [huggingface.co](https://huggingface.co).
2. Make a token of the type **Write** at [huggingface.co/settings/tokens](https://huggingface.co/settings/tokens).
3. In Kraing, click **Push to Hugging Face** and paste the token.
4. Write the dataset name, for example `your-name/khmer-handwriting`. Use the same name every time: new work is added to it.

The token is saved in your browser and is sent to Hugging Face only. New datasets are private unless you choose public.
Kraing adds only to datasets with the same columns, and refuses all others. In the README of a dataset it changes only the numbers, so you can write your own words there.
