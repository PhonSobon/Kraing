/** Datasets for Hugging Face: Parquet files and a README, made and sent by this browser.
 * The token stays in this browser and goes to Hugging Face only. */
import { commit, createRepo, datasetInfo, downloadFile, listFiles, whoAmI } from '@huggingface/hub'
import { parquetMetadata } from 'hyparquet'
import { ByteWriter, ParquetWriter } from 'hyparquet-writer'
import { info, Problem } from './db.js'

export const MARK = 'khmer-hw-annotator'        // tag on datasets this tool made; it never overwrites any other
const PARTS = { train: 'train', val: 'validation', test: 'test' }
const SHARD = 150e6, ROWS = 100                 // bytes per Parquet file; rows per group, so that the dataset viewer can page
const STATS = ['<!-- numbers: written by the tool on every push -->', '<!-- end of numbers -->']

const explain = (e) => {
  if (e instanceof Problem) return e
  const code = e?.statusCode
  return new Problem(code === 401 ? 'Hugging Face did not accept your token. Paste a new token key'
    : code === 403 ? 'Your Hugging Face token cannot write there. Use a token with write access to this account.'
    : code === 429 ? 'Hugging Face is limiting requests. Wait a few minutes and push again.'
    : code ? `Hugging Face answered with error ${code}: ${String(e.message).replace(/hf_\w+/g, 'hf_***').slice(0, 300)}` : 'Could not reach Hugging Face. Check your internet connection.')
}

// ---------- the token ----------
export async function status() {
  const accessToken = await info.get('hub-token')
  if (!accessToken) return { signed_in: false, reason: 'Paste your Hugging Face token key. You do this once in this browser.' }
  try {
    const me = await whoAmI({ accessToken })
    return { signed_in: true, name: me.name, role: me.auth?.accessToken?.role }
  } catch (e) { return { signed_in: false, reason: explain(e).message } }
}
export async function saveToken(token) {
  token = String(token).trim()
  if (!/^hf_[A-Za-z0-9]{10,200}$/.test(token)) throw new Problem('This is not a Hugging Face token. A token starts with hf_ and has no spaces.')
  let me
  try { me = await whoAmI({ accessToken: token }) } catch (e) { throw explain(e) }
  if (me.auth?.accessToken?.role === 'read') throw new Problem('This token can only read. Make a token of the type Write, then paste it here.')
  await info.set('hub-token', token)
}

// ---------- the files ----------
const text = (name) => ({ name, type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'OPTIONAL' })
/** Collects rows { split: train|val|test, group, bytes, path, text, ... } into Parquet files. kind: "image" or "audio". */
export class Builder {
  constructor(kind, columns) {
    this.kind = kind; this.columns = columns; this.open = {}; this.files = []
    this.splits = {}; this.groups = {}; this.where = new Map(); this.lines = 0; this.noKhmer = 0; this.seen = new Set(); this.repeated = 0; this.size = 0
    const types = { image: { _type: 'Image' }, audio: { _type: 'Audio' } }
    this.features = { [kind]: types[kind], ...Object.fromEntries(columns.map((c) => [c, { dtype: 'string', _type: 'Value' }])) }
    this.schema = [{ name: 'root', num_children: 1 + columns.length }, { name: kind, num_children: 2, repetition_type: 'OPTIONAL' },
      { name: 'bytes', type: 'BYTE_ARRAY', repetition_type: 'OPTIONAL' }, text('path'), ...columns.map(text)]
  }
  async add({ split, group, bytes, path, ...values }) {
    const part = PARTS[split]
    if ((this.where.get(group) ?? part) !== part) throw new Problem('The prepared files are not consistent. Nothing was uploaded; please try again.')
    if (!this.where.has(group)) { this.where.set(group, part); this.groups[part] = (this.groups[part] ?? 0) + 1 }
    const digest = String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    if (this.seen.has(digest)) this.repeated++; else this.seen.add(digest)
    if (!/[\u1780-\u17ff]/.test(values.text)) this.noKhmer++
    const o = (this.open[part] ??= { rows: [], size: 0 })
    o.rows.push({ file: { bytes, path }, ...values }); o.size += bytes.length
    this.splits[part] = (this.splits[part] ?? 0) + 1; this.lines++
    if (o.size >= SHARD) this.close(part)
  }
  close(part) {
    const { rows } = this.open[part]
    delete this.open[part]
    const writer = new ByteWriter()
    const parquet = new ParquetWriter({ writer, schema: this.schema, codec: 'UNCOMPRESSED', statistics: false, kvMetadata: [{ key: 'huggingface', value: JSON.stringify({ info: { features: this.features } }) }] })
    parquet.write({ rowGroupSize: ROWS, columnData: [{ name: this.kind, data: rows.map((r) => r.file) }, ...this.columns.map((c) => ({ name: c, data: rows.map((r) => r[c]) }))] })
    parquet.finish()
    const buffer = writer.getBuffer()
    if (Number(parquetMetadata(buffer).num_rows) !== rows.length) throw new Problem('The prepared files do not hold every line. Nothing was uploaded; please try again.')
    this.files.push({ part, blob: new Blob([buffer]) }); this.size += buffer.byteLength
  }
  finish(unsure = 0) {
    for (const part of Object.values(PARTS)) if (this.open[part]) this.close(part)
    const names = {}, files = this.files.map(({ part, blob }) => {
      const n = (names[part] = (names[part] ?? -1) + 1), of = this.files.filter((f) => f.part === part).length
      return { path: `data/${part}-${String(n).padStart(5, '0')}-of-${String(of).padStart(5, '0')}.parquet`, blob }
    })
    const one = this.kind === 'image' ? 'line' : 'clip', group = this.kind === 'image' ? 'pages' : 'recordings', missing = Object.values(PARTS).filter((p) => !this.splits[p]), notes = []
    if (unsure) notes.push(`${unsure} lines still have the yellow Check mark.`)
    if (this.noKhmer) notes.push(`${this.noKhmer} ${one}s have no Khmer letters, for example English or numbers only.`)
    if (this.repeated) notes.push(`${this.repeated} ${one === 'line' ? 'line images' : 'clips'} appear more than once.`)
    if (missing.length) notes.push(`There is no ${missing.join(' or ')} part yet. ${group[0].toUpperCase() + group.slice(1)} are shared out by chance (80/10/10), so this goes away as you add more.`)
    return { files, lines: this.lines, pages: this.where.size, splits: Object.fromEntries(Object.values(PARTS).filter((p) => this.splits[p]).map((p) => [p, this.splits[p]])), groups: this.groups, bytes: this.size, notes, kind: this.kind }
  }
}

// ---------- the README ----------
const n = (v) => v.toLocaleString('en-US')
function numbers(d) {
  const [a, b] = d.kind === 'image' ? ['Pages', 'Lines'] : ['Recordings', 'Clips']
  return `${STATS[0]}\n| Split | ${a} | ${b} |\n|---|---:|---:|\n${Object.entries(d.splits).map(([s, v]) => `| \`${s}\` | ${n(d.groups[s])} | ${n(v)} |`).join('\n')}\n| **Total** | **${n(d.pages)}** | **${n(d.lines)}** |\n${STATS[1]}`
}
const HEAD = (d) => {
  const image = d.kind === 'image', first = Object.keys(d.splits)[0]
  return image ? `---
pretty_name: Khmer Handwriting Lines
language:
- km
task_categories:
- image-to-text
tags:
- khmer
- handwriting
- ocr
- htr
- ${MARK}
---
# Khmer Handwriting Lines

Images of single handwritten Khmer lines with their transcription, for training and testing
handwriting recognition (OCR/HTR).

## Contents

${numbers(d)}

All lines of a page are in the same split, so the validation and test pages are never seen in training.

| Column | Type | Meaning |
|---|---|---|
| \`image\` | image | one handwritten line, cut out of a page photo |
| \`text\` | string | what is written, in Unicode Khmer |
| \`page\` | string | code of the page the line came from |

## Use

\`\`\`python
from datasets import load_dataset

ds = load_dataset("${d.repo}")
row = ds["${first}"][0]
row["image"].show()
print(row["text"])
\`\`\`

## How it was made

1. An AI model found the lines on each page photo and drafted the text.
2. A person checked every page and corrected the boxes and the text. Only checked pages are included.
3. Each line was cut out by pen stroke. Ink of neighbouring lines was painted over with the colour of the paper.

The text is written as it stands on the page: spelling mistakes of the writer are kept.

## Limits

- Transcriptions can still contain mistakes, most likely in hard-to-read words.
- Where two lines touch, a stroke of one line can remain in the image of the other.
- The pages are mostly school notes and essays, so other kinds of writing are rare.
` : `---
pretty_name: Khmer Speech Clips
language:
- km
task_categories:
- automatic-speech-recognition
tags:
- khmer
- speech
- asr
- ${MARK}
---
# Khmer Speech Clips

Short clips of Khmer speech with their text, for training and testing speech recognition.

## Contents

${numbers(d)}

All clips of a recording are in the same split.

| Column | Type | Meaning |
|---|---|---|
| \`audio\` | audio | one clip, 16 kHz, mono |
| \`text\` | string | what is said, in Unicode Khmer |
| \`recording\` | string | code of the recording the clip came from |

## Use

\`\`\`python
from datasets import load_dataset

ds = load_dataset("${d.repo}")
print(ds["${first}"][0]["text"])
\`\`\`
`
}
/** On later pushes only the numbers and the list of splits change; the person's own words stay. */
export function card(d, old = null) {
  let page = old ?? HEAD(d)
  const a = page.indexOf(STATS[0]), b = page.indexOf(STATS[1])
  if (a >= 0 && b > a) page = page.slice(0, a) + numbers(d) + page.slice(b + STATS[1].length)
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/.exec(page)
  const head = (m ? m[1] : `tags:\n- ${MARK}`).split(/\r?\n/), keep = []
  let skip = false
  for (const line of head) { if (/^[^\s#-]/.test(line)) skip = /^(size_categories|configs)\s*:/.test(line); if (!skip) keep.push(line) }
  const size = d.lines < 1000 ? 'n<1K' : d.lines < 1e4 ? '1K<n<10K' : d.lines < 1e5 ? '10K<n<100K' : '100K<n<1M'
  keep.push('size_categories:', `- ${size}`, 'configs:', '- config_name: default', '  data_files:', ...Object.keys(d.splits).flatMap((s) => [`  - split: ${s}`, `    path: data/${s}-*`]))
  return `---\n${keep.join('\n')}\n---${m ? page.slice(m[0].length) : '\n' + page}`
}

export function checkName(repo) {
  repo = String(repo).trim()
  const part = '[A-Za-z0-9][A-Za-z0-9._-]{0,95}'
  if (!new RegExp(`^${part}/${part}$`).test(repo) || repo.includes('..') || repo.includes('--') || /(\.git|\.|-)$/.test(repo)) throw new Problem('Write the dataset name as account/name, using letters, digits, - _ and .')
  return repo
}
/** Sends the prepared files as one commit: new files go in and files that no longer exist go out together. */
export async function push(d, { repo, isPrivate = true, confirmed = false }) {
  const accessToken = await info.get('hub-token'), name = checkName(repo), target = { type: 'dataset', name }
  if (!accessToken) throw new Problem('Paste your Hugging Face token key first.')
  if (!isPrivate && !confirmed) throw new Problem('Confirm that you may publish this before making it public.')
  try {
    let found = null, old = null, paths = []
    try { found = await datasetInfo({ name, accessToken, additionalFields: ['tags'] }) } catch (e) { if (e?.statusCode !== 404) throw e }
    if (!found) await createRepo({ repo: target, accessToken, visibility: isPrivate ? 'private' : 'public' })
    else {
      if (!!found.private !== isPrivate) {
        const [now, want] = found.private ? ['private', 'public'] : ['public', 'private']
        throw new Problem(`${name} already exists and is ${now}, but you chose ${want}. Nothing was uploaded. Pick another name, or change it on huggingface.co.`)
      }
      for await (const f of listFiles({ repo: target, accessToken, recursive: true })) if (f.type === 'file') paths.push(f.path)
      if (paths.some((p) => p !== '.gitattributes') && !(found.tags ?? []).includes(MARK)) throw new Problem(`${name} already holds other data that this tool did not make. Nothing was uploaded. Pick another name.`)
      if (paths.includes('README.md')) old = await (await downloadFile({ repo: target, path: 'README.md', accessToken })).text()
    }
    const now = new Set(d.files.map((f) => f.path))
    await commit({ repo: target, accessToken, title: `${d.lines} ${d.kind === 'image' ? 'lines from' : 'clips from'} ${d.pages} ${d.kind === 'image' ? 'reviewed pages' : 'recordings'}`, operations: [
      ...paths.filter((p) => p.startsWith('data/') && !now.has(p)).map((path) => ({ operation: 'delete', path })),
      ...d.files.map((f) => ({ operation: 'addOrUpdate', path: f.path, content: f.blob })),
      { operation: 'addOrUpdate', path: 'README.md', content: new Blob([card({ ...d, repo: name }, old)]) }] })
    return { lines: d.lines, pages: d.pages, private: isPrivate, url: `https://huggingface.co/datasets/${name}` }
  } catch (e) { throw explain(e) }
}
