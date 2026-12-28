# Working on Kraing

| Folder | What is there |
|---|---|
| `worker/` | The Cloudflare Worker: sign-in, users, activity log, sign-in for Claude Code (OAuth 2.1), `/mcp`, and the relay to the browser |
| `local/` | Everything that works on the photos and recordings, in the browser: storage (IndexedDB), cutting, ZIP, Parquet, work files, tools for Claude |
| `hand/` | The Handwriting page |
| `frontend/` | All other pages (Next.js, exported as files) |
| `migrations/` | The database. Never change a file that was applied; add a new one |
| `scripts/` | `build.mjs` makes `frontend/out`; `admin.mjs` makes the administrator |

## Rules

- **Work goes only into the Store of its person** (`worker/store.js`). No photo, sound, text, file name or token goes into the database or the logs. A test checks this.
- The Store must not read many rows for one save: Cloudflare's free plan counts every row. A test checks this.
- A new action for the activity log needs a line in `worker/activity.js`. It may hold a number, never content.
- What Claude may do is in `local/tool-list.js` and `local/tools.js`. It never reviews, deletes, exports or pushes.
- Everything that comes from a work file, an app or another website is checked before use.
- Use plain, short words on the screen.

## Tests

```
npm test                                          Worker and browser code
npm run check                                     types
npm run build
pip install -r tests/requirements.txt
playwright install chromium
pytest tests                                      the whole app in a real browser
```

`pytest tests -k hand` runs one part. Hugging Face is replaced in the tests; nothing is sent there.
Never commit photos, recordings, work files, datasets or `.env`.
