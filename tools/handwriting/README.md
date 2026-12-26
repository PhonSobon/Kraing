# Khmer Handwriting Annotator

A tool for building Khmer handwriting OCR datasets with **Claude doing the first pass**.

1. **Claude auto-annotates.** For each image it finds every handwritten line and returns a bounding box plus a Khmer transcription.
2. **You review.** A local web page shows the image with the boxes. You drag and resize the boxes, fix the text, and mark the image *Reviewed*.
3. **Export or push.** You get training files on your computer, or push the reviewed lines to a Hugging Face dataset.

```
images/ ──► Claude (auto) ──► web review (you) ──► export/
                                                    ├─ pages.jsonl          boxes + text per page
                                                    ├─ lines/labels.jsonl   line crops (same format as HW_Test_300)
                                                    └─ paddle_det/Label.txt PaddleOCR detection labels
```

## Two ways to use Claude

| Engine | Flag | Login | Cost | Speed |
|---|---|---|---|---|
| **Claude Code** (default) | `--engine claude_code` | Your Claude **Pro/Max** login (`claude` CLI) | Included in your plan, within its usage limits | about 10 s for a short note, 40 s for a full notebook page, 1 at a time |
| **Claude API** | `--engine api` | `ant auth login` (or set `ANTHROPIC_API_KEY`) | Billed per image to your Claude Console organization | Several images in parallel |

A Claude Pro subscription doesn't include Claude API access. The API is billed separately through console.anthropic.com. Use `claude_code` to stay inside your Pro plan.

The API engine uses `claude-opus-5-5` with structured JSON output. It also turns on Anthropic's server-side refusal fallback (`fallbacks: "default"`), so a declined image is retried on Anthropic's recommended fallback model instead of failing.

## Setup

```powershell
git clone <this repo>
cd Khmer-HW-Annotator
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
```

- **Claude Code engine:** the `claude` command must work, and you must be logged in (run `claude` once and use `/login`).
- **API engine:** run `ant auth login` (browser sign-in to the Claude Console) or set `ANTHROPIC_API_KEY`.

## Use

```powershell
# --images is your folder of handwriting photos (searched recursively;
# subfolders named not_handwriting, math_science or _duplicates are left out)

# 1. Open the review web app (http://127.0.0.1:8765)
python -m hw_annotator serve --images "D:\data\khmer-handwriting" --work workspace

# 2. (optional) Auto-annotate many images in the background, from a second terminal
python -m hw_annotator auto --images "D:\data\khmer-handwriting" --work workspace --limit 100
python -m hw_annotator auto --images ... --engine api --workers 4      # faster, paid

# 3. Export training data (reviewed images only, unless --include-auto)
python -m hw_annotator export --images "D:\data\khmer-handwriting" --work workspace
```

In the web app, **Run draft page** drafts the page you have open, and **Run draft pages** drafts all pages that are not started, one at a time. Finished pages appear under *To review* right away, so you can review while Claude goes on. **Stop** ends it after the current page. When your Claude plan's usage limit is reached, drafting waits, tries again every 15 minutes and goes on by itself. It stops if Claude Code is signed out or if five pages in a row fail.

### Upload images, PDF and ZIP files

Click **Upload** in the web app and choose files, or drop them anywhere on the page. You see each file with its own progress and result. They are added to the folder `uploads` inside your images folder, as pages that are not started. Then click **Run draft pages**.

| File | What happens |
|---|---|
| JPG, PNG, WEBP, BMP, TIFF | added as it is; a TIFF with several pages becomes one image per page |
| PDF | each page becomes one JPG image (300 dpi, at most 3500 px on the long side) |
| ZIP | unpacked; the images, PDFs and ZIPs inside are added, other files are left out |

An image that is exactly the same as one you have, also in `math_science` or `not_handwriting`, is not added again. Files that are damaged or need a password are listed, and the rest is still added. One file can be up to 1 GB. iPhone HEIC photos must be saved as JPG first. Only the owner can upload, not reviewers.

### Pages that do not belong in the dataset

**Run draft pages** also moves math, physics and chemistry pages out, unless you clear that box (`--keep-math` for the `auto` command). Pages that have lines, or that somebody has open, are never moved by themselves. **Move out** does the same for the page you are looking at.

The photo goes to the subfolder `math_science` or `not_handwriting` beside it, and its lines to `workspace/annotations_removed`. Nothing is deleted. Click **Moved-out pages** below the page list to see them and to **Bring back** a page with its lines.

### Find text

Type a word in the search box above the page list to find every page whose saved text contains it. A number finds that page.

### Start with a double-click (Windows)

Write your photo folder in a file named `.env` in the project folder:

```
IMAGES_DIR=D:\data\khmer-handwriting
```

Then double-click **start.bat**. The app opens in your browser. Close its black window to stop it. With `IMAGES_DIR` set, the commands above also work without `--images`.

### Let other people review

Reviewers open a web link and sign in with a code sent to their email. The app and the photos stay on your computer, which must be on. This uses Cloudflare Tunnel with Cloudflare Access, and you need a domain name on Cloudflare.

| | You, at http://127.0.0.1:8765 | Reviewers, at the link |
|---|---|---|
| See pages, fix text and boxes, erase ink, mark as reviewed | yes | yes |
| Upload files, move pages out, run Claude, export, push to Hugging Face, token key | yes | no |

**Do the steps in this order.** Without step 1, everybody on the internet could reach the address. (Cloudflare changes its menus now and then, so names may differ a little.)

1. **Say who may sign in.** In the Cloudflare dashboard open *Zero Trust > Access controls > Applications > Create new application > Self-hosted and private*. Add a public hostname, for example `review.example.com`. Add a policy with the action *Allow* that includes the **emails** of your reviewers, and yours. Allow the *One-time PIN* login. Create it.
2. **Tell the app.** Open the application again (*Edit > Additional settings*) and copy the *Application Audience (AUD) Tag*. Add these lines to `.env`, then start the app again:
   ```
   SHARE_HOST=review.example.com
   ACCESS_TEAM=yourteam.cloudflareaccess.com
   ACCESS_AUD=the tag you copied
   ```
   The app prints `Reviewers: https://review.example.com`.
3. **Connect your computer.** Open *Networking > Tunnels > Create a tunnel*, choose Windows, and run the command it shows. In the tunnel open *Routes > Add route > Published application*, enter the same hostname, and `http://127.0.0.1:8765` as the service URL.
4. **Test it** in a private browser window: you must be asked for an email first, and an email that is not on the list must not get in.

To add or remove a reviewer, change the emails in the policy. To stop sharing, delete the three lines from `.env` and start the app again.

If two people open the same page, both see it, and **Mark as reviewed** skips pages somebody else has open. If somebody else saved the page first, the app asks before it replaces their version. The app notes who reviewed each page in `workspace/`; that is never exported or pushed.

### Push to Hugging Face

Make a token of the type **Write** at https://huggingface.co/settings/tokens. Click **Push to Hugging Face** in the web app and paste it under **Token key**. You can also write it yourself in a file named `.env` in the project folder:

```
TOKEN_KEY=hf_your_token
```

Git ignores `.env`, so the token never goes to GitHub. Without a `TOKEN_KEY`, the sign-in from `hf auth login` is used. Then push from the web app, or run:

```powershell
python -m hw_annotator push --images "D:\data\khmer-handwriting" --work workspace --repo yourname/khmer-handwriting-lines
```

- The lines are uploaded as **Parquet** files (`data/train-00000-of-00001.parquet`, …), which `datasets` and the dataset viewer read directly, with a **README** that describes the columns, the numbers, how the data was made and its limits.
- **Check first** (or `--check`) builds the same files in `workspace/hf_upload`, reads every line back and lists things to look at. It uploads nothing. Every push makes the same check before it uploads.
- Datasets are **private** unless you choose public (`--public`). Publish only handwriting you have the right to share.
- Only lines from **reviewed** pages are uploaded, as cropped images with their text. Full photos, file names and photo metadata (EXIF) stay on your computer.
- Pushing again replaces the lines and the numbers in the README with the current ones, and keeps text you wrote there.
- The tool refuses to write into a dataset it did not create, or one whose visibility differs from your choice.

Load it with `datasets.load_dataset("yourname/khmer-handwriting-lines")`. The columns are `image`, `text` and `page`.

### How line detection works

Claude sees each page at up to 2576 px on the long edge (Claude's high-resolution vision size), and the prompt tells it to centre every box on one line's main consonants, from the highest vowel sign to the lowest subscript (ជើង). Coordinates are then scaled back to the original photo. On dense notebook pages, neighbouring boxes may overlap slightly, because Khmer vowels and subscripts reach into the next line. That is expected, and the line crops include them.

### How lines are cut out

Handwritten lines interlock: vowels and subscripts (ជើង) reach into the next line, so a plain rectangle repeats pieces of its neighbours. The tool cuts by pen stroke instead (`cropping.py`):

1. Find the ink, leaving out ruled lines and writing that shows through from the back.
2. Find the sloping band through each line's main consonants, also when the page was photographed at an angle.
3. Give each connected stroke to **one** line. Loose vowels and subscripts go to the line that fits best by distance, height and ink colour. A vowel or subscript that touches the next line is separated from it and given back to its own line. When it is a close call, the mark stays in both images, so that no line loses a vowel. Where strokes of two lines touch, each image keeps the stroke up to the other line's letters.
4. Grow the crop to hold the line's whole strokes, and paint other lines' strokes over with the paper colour.

The review page shows exactly the image that is exported. When two lines' strokes touch, a mark can still land on the wrong line; click **Full box** beside that line to use its plain rectangle instead.

### Web app shortcuts

| Action | How |
|---|---|
| Draw a new line box | drag on empty paper |
| Move / resize a box | drag the box / drag a corner (mouse, touch or pen) |
| Nudge the selected box | arrow keys (Shift = 10 px) |
| Resize the selected box | `Alt` + arrow keys |
| Delete selected box | `Delete` |
| Deselect | `Esc` |
| Run draft page with Claude | `Ctrl+K` |
| Save | `Ctrl+S` |
| Mark as reviewed and go to next | `Ctrl+Enter` |
| Undo a line or box change | `Ctrl+Z` or **Undo** |
| Go to the next line's text | `Enter` |
| Show all shortcuts | `?` |
| Previous / next page | `Alt+←` / `Alt+→` (when no box is selected) |

The right-hand panel shows each line's handwriting directly above its typed text. The **eraser** button beside a line opens its image: brush with **Remove** to take out ink that does not belong to the line, or with **Bring back** to restore ink the tool removed by mistake (shown in red). Undo one stroke, or reset the line, at any time. The photo itself is never changed, and export and push use the corrected image.

Lines Claude was unsure about have a yellow **Check** mark; click it once you have checked the line, or click **Check all done** to clear all marks on the page. **Mark as reviewed** points out lines that are still unchecked or empty before it accepts the page.

## Image status

`todo` (Not started) → `auto` (To review) → `reviewed` (Reviewed). Images can also be `skipped` or `error` (Failed). A page where Claude finds no handwriting is `skipped`.
The batch never overwrites a `reviewed` image.

## Data files

Each image's annotation is saved as JSON in `workspace/annotations/` (`{"image", "width", "height", "status", "lines": [{"bbox": [x1,y1,x2,y2], "text", "uncertain"}]}`). A line whose ink you changed also has `"marks"`, your brush strokes in page pixels.
Boxes are in pixels of the upright image, with phone-photo EXIF rotation already applied.
The train/val/test split (80/10/10) is assigned by page, so lines from one page never end up in both train and test.

## Project layout

```
hw_annotator/
  claude_engine.py   Claude Code + Claude API engines, prompt, JSON schema
  mcp.py             /mcp: people's own Claude Code or ChatGPT draft pages (inside Kraing)
  imaging.py         EXIF fix, resize to Claude's vision size, box rescaling
  store.py           annotation files
  autoannotate.py    batch runner
  cropping.py        cut lines by pen stroke
  export.py          training exports
  hub.py             push to Hugging Face
  uploads.py         add images, PDF and ZIP files
  server.py          FastAPI app
  access.py          sign-in check and rights of reviewers from outside
  static/            review UI (HTML/JS/CSS)
```

## Security

- The app listens on `127.0.0.1` only, and whoever opens it on this computer is the owner. The only supported way to let others in is *Let other people review* above. Do not use another tunnel or proxy, or a quick `trycloudflare.com` link.
- For a request from outside, the app itself checks the signature, audience, issuer and expiry of the Cloudflare Access sign-in, and refuses everything that is not on a short list of review functions (`access.py`). It is refused even if the Cloudflare login is missing or wrongly set up.
- Requests from other websites are refused, and only photos inside the images folder are served.
- Claude Code runs with only the Read tool, confined to a temporary folder holding the one page, because text in a photo could contain instructions. This needs a Claude Code version with `--restricted`; run `claude update` if drafting reports an unknown option.
- The Hugging Face token is kept in plain text in `.env` on this computer, which git ignores. It is sent to Hugging Face only, and the app never shows it again. If somebody else may have seen it, delete it at huggingface.co/settings/tokens.

## Tests

```powershell
pip install -r requirements-dev.txt
python -m playwright install chromium
python -m pytest
```

The tests use made-up pages, a fake Claude and a fake Hugging Face, so they cost nothing and never touch your annotations.
