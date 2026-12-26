# Kraing (ក្រាំង)

**English** | [ភាសាខ្មែរ](README.km.md)

**One application for making Khmer language data.** Its tools share one sign-in, one team and one look:

| Tool | What it does |
|---|---|
| **Speech** (សំឡេង) | Cut recordings into clips, let [kiri-asr](https://github.com/mrrtmob/kiri-asr) write a first text on your own computer, correct and review it, export WAV + JSON or push to Hugging Face. Also cleans existing Hugging Face speech datasets |
| **Handwriting** (អក្សរដៃ) | Upload photos, PDF or ZIP files, let Claude find and read every line, correct and review it, export or push to Hugging Face. See its [own guide](tools/handwriting/README.md) |

A *kraing* is a Khmer manuscript book made of one long folded sheet. Each tool here is one fold, and more can be added.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-blue)

## How to run Kraing (Windows)

**Read this first: does your team share the same work?**

- **Yes, we share it:** only one computer runs Kraing. Everyone else opens its address in a browser and installs nothing.
  See [Put it on the internet for your team](#put-it-on-the-internet-for-your-team).
- **No, I want my own copy:** follow the steps below. Your copy has its own accounts and data. Nobody else sees them.

### 1. Install the programs (only once)

Open **PowerShell** and run these lines, one at a time:

```powershell
winget install -e --id Python.Python.3.12
winget install -e --id OpenJS.NodeJS.LTS
winget install -e --id Git.Git
winget install -e --id Gyan.FFmpeg
```

Then **close PowerShell and open it again**, so that it finds the new programs.

### 2. Download Kraing (only once)

```powershell
cd ~
git clone https://github.com/PhonSobon/Kraing.git
cd Kraing
```

### 3. Start it

```powershell
.\start.bat
```

You can also double-click `start.bat` in the folder. The first start downloads and builds everything. It can take 10 minutes or
more, so keep the window open. Later starts are quick.

### 4. Sign in

1. The browser opens **http://localhost:3000**. If not, open it yourself.
2. The user name is `admin`.
3. For the password, open the file `.env` in the Kraing folder with Notepad. It is the text after `ADMIN_PASSWORD=`.
4. Choose **Speech** or **Handwriting**.

To add people, open **Administration**, **Users and roles**, **Add user**.

### Every day

| To | Do this |
|---|---|
| Start | Double-click `start.bat` |
| Stop | Close the Kraing window |
| Save a backup | Double-click `backup.bat` |
| Get the newest version | Stop Kraing, run `git pull` in the Kraing folder, then start it again |

### When it does not start

| You see | Do this |
|---|---|
| "Python was not found" | Do step 1 again, then open a new PowerShell |
| "Kraing needs node", "ffmpeg" or "git" | Install that program from step 1, then open a new PowerShell |
| "Port 3000 is in use" (or 5100, 5200) | Kraing is probably open already. Go to http://localhost:3000 |
| "could not be installed" | Check your internet connection, then start again |

More help is in [docs/connect.md](docs/connect.md#when-something-does-not-work).

**macOS or Linux:** install Python 3.12, Node.js 22, Git and FFmpeg, download Kraing as in step 2, then run
`python3 -m venv .venv && .venv/bin/python kraing.py`.

**Your own folder of handwriting photos:** set `IMAGES_DIR` in `.env` (and `HANDWRITING_WORK` for an existing `workspace` folder).

**Never share your `.env` file.** It holds your password and tokens. Git does not upload it.

### Connect Claude, Hugging Face and more

To let Claude read handwriting pages, you need a paid Claude plan. In PowerShell, on the computer that runs Kraing:

```powershell
irm https://claude.ai/install.ps1 | iex    # install Claude Code, then open a new terminal
claude auth login                          # sign in with your browser
```

Start Kraing again, open a page in **Handwriting** and click **Run draft page**. Only the administrator can do this.

**Your team:** each person connects their own Claude Code or ChatGPT under **Handwriting**, **Connect your AI**.

**[docs/connect.md](docs/connect.md)** has every step, also for macOS, Linux and servers, for Hugging Face, and help when something
does not work.

### Put it on the internet for your team

See **[docs/deploy.md](docs/deploy.md)**: from your own computer with `share.bat`, or on a server with Docker. `backup.bat` saves all the work.

### Who may do what with handwriting

Administrators and project managers can do everything. Annotators and reviewers can correct and review pages; uploading,
exporting and pushing are for managers only. **Run draft page** uses the Claude plan of the computer, so it is for the administrator
only. Everybody can connect their own AI.

### Add another tool

1. Add one entry to [`frontend/public/tools.json`](frontend/public/tools.json).
   It then shows on the tools page and in the menu, with its features inside it.
2. A tool that is a program of its own also gets a line in `rewrites()` of `frontend/next.config.ts` and in `parts` of `kraing.py`.
   It can ask `/api/auth/me` who is signed in, as [`tools/handwriting/hw_annotator/platform.py`](tools/handwriting/hw_annotator/platform.py) does.
3. Permissions are in `backend/api/auth/roles.py`.

# The speech tool

It covers two jobs:

1. **Annotate your own recordings.** Upload long recordings, cut them into short clips on a waveform, let the model draft a transcript, fix it, add speaker and recording details, and export.
2. **Clean an existing Hugging Face dataset.** Import a Khmer speech dataset (even one with a million rows, in batches of a few hundred), let the model flag clips whose text does not match the audio, review them, and push the cleaned dataset back to the Hub.

## Features

**Team work**
- Log in with your own account. Roles: **Administrator**, **Project Manager**, **Annotator** and **Reviewer**.
- Managers assign people to each task and dataset; everyone else sees only their own work.
- Every package is reviewed once: a reviewer accepts it or returns it to the annotator with a note. The task page shows who annotated and who reviewed each package.

**Annotation**
- Upload many audio or video files at once; anything FFmpeg can read is converted to 16 kHz mono.
- Waveform cut editor: fixed-length cuts (10 / 20 / 30 s), drag to crop, move boundaries (snapping to pauses), merge, skip, undo / redo, zoom.
- Work is organised in **tasks** and **packages**, with To annotate / To review / Done tabs, annotator tracking and duration statistics.
- Dialogue support: cut a package into speaker turns, with a role per segment, speaker details (age group, gender, native speaker) and recording details (accent, domain, speech style, background sound, code switching …).
- **Local speech recognition** drafts the text: [kiri-asr](https://github.com/mrrtmob/kiri-asr) runs on your CPU, for Khmer (also mixed with English) or English only.
- **Normalized text** for training, made automatically: Khmer word segmentation with [khmercut](https://github.com/seanghay/khmercut), Khmer digits written 0-9, zero-width spaces removed. You can correct it by hand.
- Autosave: close the browser and continue later.

**Dataset cleaning**
- Import any Hugging Face audio dataset with a transcript column (public, private or gated).
- **Batches for big datasets:** each batch reads only its own rows from the Hub, so a million-row dataset never has to be downloaded in full.
  The Hub's own parquet copy of a split bigger than about 5 GB is only partial; the tool then reads the repo's parquet files instead, or warns which rows cannot be reached. Each batch remembers the dataset's commit, and the tool warns if the dataset changed between batches.
- Automatic checks: character error rate (CER) of the local ASR against the dataset text, plus audio and text problems (silence, clipping, duplicates, digits, Latin letters, speaking rate …). Each clip is marked *passed*, *needs review* or *likely bad*.
- Fast review: text and ASR output side by side with the differences highlighted, keyboard shortcuts, trim, cut a clip in two, join parts, reject with a reason.

**Output**
- ZIP with `wavs/` + `metadata.json`.
- Push to the Hugging Face Hub as parquet, to your own repo or as a pull request. **Many tasks or batches can be pushed to the same repo**: each one writes its own files, and the dataset card keeps a table of everything pushed.

## Run the parts yourself (for developers)

`start.bat` does all of this for you. The speech tool has two parts, each in its own folder: a **Flask API** (Python, `backend/`) that stores everything in
**PostgreSQL**, and a **Next.js web app** (`frontend/`) that the browser opens. You can run it **with Docker**
(easiest: one command) or **with Python and Node.js** directly (best while developing).

**1. Settings** (both ways). Copy `.env.example` to `.env`, then set `POSTGRES_PASSWORD` (and the same password in
`DATABASE_URL`), `ADMIN_PASSWORD` and a `SECRET_KEY`:

```bash
git clone https://github.com/PhonSobon/Kraing.git
cd Kraing
cp .env.example .env            # Windows PowerShell: Copy-Item .env.example .env
```

### Option A: run with Docker

**Requirements:** [Docker](https://docs.docker.com/get-docker/) (Docker Desktop on Windows / macOS).

```bash
docker compose up -d --build    # PostgreSQL + API + web app
```

Open **http://localhost:3000** and sign in as the administrator of `.env`.

```bash
docker compose logs -f backend  # see what the API is doing
docker compose down             # stop (your data stays in Docker volumes)
```

- The database, the uploaded audio (`/data`) and the downloaded model (`/hf-cache`) are kept in Docker volumes
  (`pgdata`, `appdata`, `hfcache`), so they survive `docker compose down` and rebuilds. `docker compose down -v`
  deletes them.
- The speech model (about 265 MB) is downloaded the first time you transcribe.
- Handwriting drafts in Docker need `CLAUDE_CODE_OAUTH_TOKEN` in `.env` (see [docs/deploy.md](docs/deploy.md)). Reviewing works without it.
- Another port for the web app: `WEB_PORT=8080` in `.env`.
- **PostgreSQL already installed on your computer** (port 5432)? Use it instead of the `db` container, with the
  same data as the Python run: in `.env` set `COMPOSE_PROFILES=` (empty),
  `DOCKER_DATABASE_URL=postgresql://user:password@host.docker.internal:5432/dbname` and `DOCKER_DATA_DIR=./data`.
  Run either the Docker backend or `python app.py`, not both at once: background jobs live in one process.

### Option B: run with Python and Node.js

**Requirements:** Python 3.10 or newer, [Node.js](https://nodejs.org/) 20 or newer, PostgreSQL 14 or newer (or
Docker for the database only), and [FFmpeg](https://ffmpeg.org/download.html) on your `PATH`. No GPU is needed.

**2. PostgreSQL.** Either start only the database container of `docker-compose.yml` (it uses the `POSTGRES_*` values
of `.env`):

```bash
docker compose up -d db
```

or use your own server: create a database and a user, and put them in `DATABASE_URL`, for example
`postgresql://khmer_asr:secret@localhost:5432/khmer_asr`. The tables are created at the first start.

**3. The API** (port 5100):

```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate    macOS / Linux: source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

**4. The web app** (port 3000), in a second terminal:

```bash
cd frontend
npm install
npm run dev                     # for a team: npm run build && npm start
```

Open **http://localhost:3000** and sign in as the administrator of `.env`.

**Coming from an earlier version** (data in JSON files in `data/`)? Copy it into the database once — users, tasks,
segments and dataset reviews; the audio files stay where they are:

```bash
cd backend
flask --app app import-json
```

### The speech model

kiri-asr is downloaded from Hugging Face (about 265 MB) the first time you transcribe, and works offline after that. The version is fixed in
`backend/api/config.py`, so results do not change by themselves. English only is a second download, the first time you choose it.

## Users and roles

There is no sign-up: everyone signs in with an account the administrator made. The administrator comes from `ADMIN_USERNAME` (default `admin`) and `ADMIN_PASSWORD` in `.env`; it is created at start-up and its password can only be changed there (then restart). The administrator adds the other users under **Administration → Users and roles** with a **default password**; managers, annotators, reviewers and viewers must choose their own password the first time they sign in. **Administration → Activity** shows every user's status (online, never signed in, still on the default password, deactivated), who worked today and who did not, and the full activity log. The **Team** tab of **Speech → Progress** (administrators) shows what each user produced in a period (all time, today, 7 / 30 days or chosen dates): hours annotated, packages completed and in progress, how many times their packages were returned (errors) and how many were accepted, the reviews they made, and the dataset clips they accepted or rejected. Every password must be **8 to 12 characters** with an upper-case letter, a lower-case letter, a number and a special character (such as `! @ # $ %`), no spaces, and must not contain the user name.

| Role | What it can do |
|---|---|
| **Administrator** | Everything, and manages users and roles |
| **Project Manager** | Upload & Crop, make tasks, import Hugging Face datasets, assign people, export ZIPs, push to the Hub; can also annotate and review |
| **Annotator** | Annotates the packages of the tasks they are a member of; reviews the clips of the datasets they are assigned to |
| **Reviewer** | Reviews completed packages: **accepts** them or **returns** them to the annotator with a note; may fix the text |

Annotators and reviewers see only the tasks and datasets a manager added them to (the **Members** button). Every package goes through one review:

```
Todo (annotator) --Complete--> Review --Accept--> Done
        ^                        |
        +---- Return + note -----+
```

Nobody can review a package they annotated themselves (except the administrator). An accepted package can no longer be changed by its annotator. When you push a task to the Hub you choose **accepted** packages or all **completed** ones.

Inspection and acceptance used to be two separate steps with two roles (Quality Inspector, Acceptor). They are one review now: at start-up, users who had the Acceptor role become Reviewers (and are signed out once), task members listed as acceptors become reviewers, and a package that had passed the old inspection but was never accepted waits for the review again. Accepted packages and the review history are kept.

## How to use it

### Annotate your own recordings

1. **Upload & Crop:** add audio files, cut them (for example every 20 s) and fix the cuts on the waveform.
2. Tick the files that are ready and **push them to a task**. Open the task and press **Members** to choose its annotators and reviewers.
3. **Annotators:** press **Recognize all** to draft every transcript, then go through the packages. Fix the text, split dialogue into speaker turns, fill in the speaker and recording details, and press **Complete**.
4. **Reviewers** open the **Review** tab: **Accept**, or **Return to annotator** with a note.
5. **Export task ZIP**, or **Push to Hugging Face** (accepted packages).

### Clean a Hugging Face dataset

1. **Dataset Cleaning** (project manager): enter a dataset id such as `seanghay/khmer_mpwt_speech` and click **Load**.
2. Choose the split, the audio and text columns, and for a big dataset the **rows per batch** (for example 200) and how many batches to create.
3. The clips are imported and checked by the ASR. Open a batch and press **Members** to choose its reviewers. **Accept passing clips** in one click, then review the rest, worst first.
4. **Push to Hugging Face.** Every batch goes to the same repo and together they form one dataset.

The **[user guide](docs/user-guide.md)** explains every page, the quality checks, the output formats and all keyboard shortcuts.

## Output

A task ZIP holds one folder per recording with `wavs/` and a `metadata.json` like this:

```json
{
  "id": "news_0001",
  "file": "wavs/news_0001.wav",
  "start": 0.0, "end": 8.0, "duration": 8.0,
  "role": "Narrator",
  "text": "សូមគោរពជូនលោកប្រធានការិយាល័យ ១២",
  "text_normalized": "សូម គោរព ជូន លោក ប្រធាន ការិយាល័យ 12"
}
```

On the Hugging Face Hub, each task or batch is stored as `data/<split>-<task or rows>-*.parquet` with an `audio` column the dataset viewer can play. See [Output formats](docs/user-guide.md#output-formats) for every column.

## Configuration

Settings are environment variables, read from `.env` in the project root (see [.env.example](.env.example));
variables set in the real environment win over the file. `.env` is not committed.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | SQLite file `data/app.db` | The database: `postgresql://user:password@host:5432/dbname`. Without it a SQLite file is used (fine for one person trying the tool) |
| `ASR_MODEL` | `kiritts/kiri-asr-medium` | The speech model: another kiri-asr model as a Hugging Face repo id or a folder |
| `IMAGES_DIR` / `HANDWRITING_WORK` | `data/handwriting` / `data/handwriting_work` | Handwriting: the photos, and the reviewed text |
| `ASR_DATA_DIR` | `data/` | Where the audio files and dataset clips are stored (everything else is in the database) |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / (none, required) | The administrator: made at start-up and kept in step with these values (its password cannot be changed in the app) |
| `SECRET_KEY` | made once in `data/secret_key` | Signs the login cookies. Set the same value on every server behind a load balancer |
| `SESSION_COOKIE_SECURE` | `0` | `1` when the tool is served over HTTPS |
| `HF_TOKEN` | the login from `hf auth login` | Hugging Face token (a token typed in the app is used instead) |
| `CER_PASS` / `CER_BAD` | `0.10` / `0.50` | Dataset cleaning: CER limits for *passed* / *likely bad* |
| `HOST` / `PORT` | `127.0.0.1` / `5100` | Where the API listens |
| `WEB_URL` | (none) | The web app's address; opening the API's `/` in a browser goes there |
| `FLASK_DEBUG` | `0` | `1` turns on the Flask debugger (only on your own computer) |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` / `POSTGRES_PORT` | | Used by `docker-compose.yml` to create the database container |
| `WEB_PORT` | `3000` | The port of the web app on your computer |
| `DOCKER_ASR_MODEL` | (empty) | Docker: `ASR_MODEL` inside the container (a Hugging Face repo id) |

The web app has its own `frontend/.env.local` (see [frontend/.env.example](frontend/.env.example)): `API_URL`, where the Flask API
listens (default `http://127.0.0.1:5100`). The browser only talks to the web app, which forwards `/api/*` to Flask,
so the login cookie stays on one address.

In Docker, `docker-compose.yml` sets `DATABASE_URL` (the `db` container), `HOST`, `PORT` and `ASR_DATA_DIR` (`/data`)
itself, and the web app is built with `API_URL=http://backend:5100`.

### Security

Every page and API call needs a login. Passwords are stored as salted hashes in the database; after 5 wrong passwords a user name has to wait a minute. Changing a password or deactivating a user logs them out everywhere.

To let a team use it, run the web app with `npm run build && npm start`, put it behind HTTPS (for example a reverse proxy such as nginx or Caddy) with `SESSION_COOKIE_SECURE=1`, and keep the Flask API on `127.0.0.1` so only the web app reaches it. Run the API as **one** process: background jobs (imports, checks, pushes) live in its memory. Never turn on `FLASK_DEBUG=1` when other people can reach the server: the debugger can run any code. Hugging Face tokens typed into the app are used for that request only and are not saved.

## Project structure

The code is organised by feature: each backend package holds its logic and its HTTP routes; the web app has one
page per screen and shared components.

```
start.bat, kraing.py        Start all tools together
tools/handwriting/          The handwriting tool (FastAPI), with its own guide and tests
tests/                      All parts together in a real browser
.env.example                Settings template (copy to .env), used by both Python and Docker
docker-compose.yml          Docker: PostgreSQL + backend + frontend (or only `db`)
backend/                    Flask JSON API (Python)
├── app.py                  Entry point of the API (python app.py)
├── requirements.txt        Python packages (requirements-dev.txt adds pytest)
├── Dockerfile              Backend image (gunicorn, one process; ONNX Runtime on the CPU)
├── api/                    The application package
│   ├── __init__.py         create_app(): config, database, login check, blueprints
│   ├── config.py           Settings (environment variables / .env)
│   ├── pages.py            / of the API (points to the web app)
│   ├── core/               Shared: database (db.py: tables), JSON-import of old data (legacy.py), audio,
│   │                       text normalization, background jobs, Hugging Face Hub (parquet), ZIP export
│   ├── auth/               Users and roles
│   │   ├── roles.py        Roles and their permissions (change what a role may do here)
│   │   ├── users.py        Accounts (hashed passwords)
│   │   ├── guard.py        Logged-in user, permission checks, wrong-password limit
│   │   ├── activity.py     Activity log and user status
│   │   └── routes.py       /api/auth/* (sign in, password), /api/users and /api/activity (admin)
│   ├── asr/                kiri-asr: model loader, /transcribe
│   ├── annotation/         Workflow 1: Upload & Crop, tasks, packages
│   │   ├── audios.py, tasks.py  Audio and tasks, members, access
│   │   ├── review.py       Package review: annotating -> review -> accepted
│   │   ├── access.py       Access checks shared by the routes
│   │   └── routes/         audios, media, tasks, export
│   └── cleaning/           Workflow 2: Hugging Face dataset cleaning
│       ├── datasets.py     Imported batches, review, members
│       ├── quality.py      CER and audio / text checks
│       └── routes.py
└── tests/                  pytest (SQLite per test, or TEST_DATABASE_URL=postgresql://...; ASR and Hub mocked)
frontend/                   Next.js web app (TypeScript, App Router)
├── Dockerfile              Frontend image (standalone Next.js server)
├── next.config.ts          Forwards /api/* to Flask (API_URL) and /handwriting to its tool (HANDWRITING_URL)
└── src/
    ├── app/                login/, and behind the login (app)/: tools/, tasks/, tasks/[id]/, upload/,
    │                       datasets/, datasets/[id]/, users/
    ├── components/         Shell (menu, header), session (user, permissions), notify, dialogs,
    │                       CutEditorPanel, task/ (package view, review bar)
    ├── lib/                api client, types, review stages, task store, cut-editor.ts (the waveform editor)
    └── styles/             CSS
docs/                       User guide and API reference
postman/                    Postman collection of the API
data/                       Created at runtime by the Python run, not in git (audio files, dataset clips)
```

The [HTTP API](docs/api.md) can also be used from scripts.

## Contributing

Contributions are welcome: bug reports, Khmer text-normalization rules, new quality checks, translations of the interface, and documentation. See **[CONTRIBUTING.md](CONTRIBUTING.md)**.

```bash
cd backend
pip install -r requirements-dev.txt
python -m pytest                                   # SQLite
TEST_DATABASE_URL=postgresql://... python -m pytest  # on PostgreSQL (an empty test database: its tables are dropped)
cd ../tools/handwriting && python -m pytest          # the handwriting tool
cd ../../frontend && npm run typecheck && npm run build
cd .. && python -m pytest tests                    # everything together (stop Kraing first)
```

## About the speech model

[kiri-asr](https://github.com/mrrtmob/kiri-asr) by KiriTTS runs on the CPU with ONNX Runtime and gives word times, which the editor uses.
Its code is Apache-2.0. **The model, [kiritts/kiri-asr-medium](https://huggingface.co/kiritts/kiri-asr-medium), is CC BY-NC 4.0: a Community
Edition for personal use and research, not for commercial use.** For commercial use, ask [KiriTTS](https://kiritts.com).

## References

- ONNX Runtime: https://onnxruntime.ai/
- khmercut (Khmer word segmentation, by Seanghay Yath): https://github.com/seanghay/khmercut

**Libraries:** [Flask](https://flask.palletsprojects.com/) · [ONNX Runtime](https://onnxruntime.ai/) · [huggingface_hub](https://github.com/huggingface/huggingface_hub) · [PyArrow](https://arrow.apache.org/docs/python/) · [pydub](https://github.com/jiaaro/pydub) · [soundfile](https://github.com/bastibe/python-soundfile) · [soxr](https://github.com/dofuuz/python-soxr) · [NumPy](https://numpy.org/) · [PyYAML](https://pyyaml.org/) · [khmercut](https://github.com/seanghay/khmercut)

**Fonts** (SIL Open Font License): Kantumruy Pro, Moul, Noto Serif Khmer

## Author

**Phon Sobon** · [@PhonSobon](https://github.com/PhonSobon) · [phon.sobon02@gmail.com](mailto:phon.sobon02@gmail.com)

## Acknowledgements

Thanks to **KiriTTS** for kiri-asr, and to **Seanghay Yath** for khmercut and Khmer speech datasets.

## License

[MIT](LICENSE) © 2026 Phon Sobon. The speech model is published by KiriTTS under CC BY-NC 4.0 (non-commercial).
