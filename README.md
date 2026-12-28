# Kraing (ក្រាំង)

**English** | [ភាសាខ្មែរ](README.km.md)

A website for making Khmer language data: **https://kraing.sobon-phon.me**

| Tool | What it does |
|---|---|
| **Handwriting** (អក្សរដៃ) | Upload photos, PDF or ZIP. Your own Claude Code finds and reads every line. You correct it, then export it or push it to Hugging Face |
| **Speech** (សំឡេង) | Upload recordings. Kraing cuts them into clips in the pauses. You listen and write the text, then export or push |
| **License plates** (ស្លាកលេខ) | Upload photos of Cambodian plates. Your own Claude Code reads the Khmer text, the number and the English text. You check them, then export or push |

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## Where your work is

**Your photos, recordings and text are saved in your account.** Sign in in another browser or on another computer and you see the same pages
and the same reviewed work. Only you see them; other people see only what you send them in a package. The website stores:

- your pages, recordings and texts, until you remove them or push them to Hugging Face,
- the accounts (a hash of the password key, never the password),
- which Claude Code is connected,
- the activity log: who did what, when, how many and from which IP address. No file names and no text,
- the list of packages, and the files of a package while it waits for the other person: 14 days at most.

Good to know:

- At the top you see **Saved online**. While it says **Saving online**, keep the page open. Without internet you can go on working; it is sent later.
- If you change the same page in two browsers at the same time, a reviewed page wins; otherwise the one changed last stays.
- After a push to Hugging Face, finished work is removed from Kraing, in every browser. The free space is about 5 GB for everybody together.
- The person who runs the website on Cloudflare can technically read what is stored there.
- For a copy of your own: **Export**, then **A work file**.

## Start

1. Open the website and sign in with the user name and first password your administrator gave you. Then choose your own password.
2. Choose **Handwriting**, **Speech** or **License plates** and upload your files.

### Let Claude read the handwriting and the plates

You need [Claude Code](https://claude.com/claude-code) and a paid Claude plan. Do this once:

```
claude mcp add --transport http --scope user kraing https://kraing.sobon-phon.me/mcp
claude mcp login kraing
```

Your browser opens. Click **Allow**. Then **keep Kraing open in the browser** and ask Claude Code:

```
Draft the next 5 pages in Kraing
Read the next 20 license plate photos in Kraing
```

The button **Run Claude** writes this for you.

Claude can open pages, save drafts and correct typing mistakes in the text of clips. It cannot mark a page or a plate as reviewed, delete, export or push.
Claude cannot listen to sound, so in Speech people write the text. More help: [docs/connect.md](docs/connect.md).

### Check license plates

1. Open **License plates**, drop photos or a ZIP, and click **Run Claude**.
2. Under **To review**, open a photo. Correct the text; drag on the photo to draw the box again. **Ctrl+Enter** marks it as reviewed and opens the next one.
3. The dot or line in a number is always written `-`, for example `2A-8268`. **Check** (yellow) means that Claude was not sure. **Cannot read** (red) means that you must write the number.

Kraing knows the kinds of plates in Cambodia: province, personalised (កម្ពុជា), police, military (RCAF), state (រដ្ឋ), election committee (NEC), embassy (CD, CMD), United Nations (ONU), international organisation (OI), NGO (ONG), right-hand drive, royal and old plates. It finds the kind from the words; you can change it, and show only one kind.

Packages and work files are not there for license plates yet.

### Work as annotator and reviewer

An administrator or a project manager gives work to other people with **packages**, in Handwriting and in Speech:

1. Open **Packages**, click **New package**, choose the person and the pages or recordings, and click **Send package**.
2. The other person signs in, opens **Packages** and clicks **Receive**. They do the work and click **Send back**. You see how far they are.
3. Click **Receive the work**. The finished work is in your account, ready to export or push.

The files wait on the website only until the other person has received them, and are deleted then. Without packages, a work file does the same:
**Export**, **A work file**, send the ZIP, and the other person opens it under **Upload**.

If both have the same page of a work file, the version that was changed last stays. For a package, Kraing asks you.

### What you get

| From | Files |
|---|---|
| Handwriting, **Export** | `lines/images/*.png` with `lines/labels.jsonl`, `pages.jsonl`, `paddle_det/Label.txt` |
| License plates, **Export** | `images/*.jpg` (each plate), `photos/` and `metadata.jsonl` with `text`, `type`, `number`, `khmer`, `english` and the box |
| Speech, **Export** | `<recording>/wavs/*.wav` (16 kHz, mono) and `<recording>/metadata.json` |
| **Push to Hugging Face** | Adds your finished work to the dataset you name: `data/train-00000.parquet` until it has 250 MB, then `train-00001.parquet`, and so on. Then removes it from Kraing, to free the space |

A push never deletes anything in the dataset and never adds the same page or clip twice. Everything goes into `train`. The ZIP export marks each page and recording as train, validation or test (80/10/10).

## Administrator

An administrator can change their own user name and password in the menu at the top right.

**Administration** has **Users and roles** (add people, give a new first password, deactivate) and **Activity** (who did what, with a file for Excel).
The numbers for uploads, reviews and exports are reported by each person's browser.

## For developers

```
npm ci
npm run build
npm run db:local
npm run admin -- --local      (reads ADMIN_USERNAME and ADMIN_PASSWORD from .env)
npm run dev                   http://localhost:8040
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the parts and the tests, and [docs/deploy.md](docs/deploy.md) to put your own Kraing on Cloudflare's free plan.
The earlier version, which ran on a laptop and kept the work of a team together, is in the branch `laptop`.

## License

[MIT](LICENSE). The fonts have their own [open licenses](frontend/public/fonts).
