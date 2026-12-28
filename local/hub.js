/** Datasets for Hugging Face, made and sent by this browser. The token stays in this browser and goes to Hugging Face only.
 *
 * Every push adds to the dataset: the new rows go to the end of the last file, data/train-00000.parquet, until it has FULL
 * bytes; then data/train-00001.parquet begins. Nothing in the dataset is ever deleted.
 * kraing.json in the dataset says which pages or clips each file holds, so that nothing is pushed twice. */
import { commit, createRepo, datasetInfo, downloadFile, listFiles, whoAmI } from '@huggingface/hub'
import { parquetMetadataAsync } from 'hyparquet'
import { ByteWriter, ParquetWriter } from 'hyparquet-writer'
import { info, Problem, sha256 } from './db.js'

export const MARK = 'khmer-hw-annotator'        // tag on datasets this tool made
const INDEX = 'kraing.json'
export const FULL = 250e6                       // bytes of one Parquet file
const ROWS = 100                                // rows per group, so that the dataset viewer can page
const STATS = ['<!-- numbers: written by the tool on every push -->', '<!-- end of numbers -->']

const explain = (e) => {
  if (e instanceof Problem) return e
  const code = e?.statusCode
  return new Problem(code === 401 ? 'Hugging Face did not accept your token. Paste a new token'
    : code === 403 ? 'Your Hugging Face token cannot write there. Use a token with write access to this account.'
    : code === 412 || code === 409 ? 'Somebody else changed this dataset at the same moment. Your work is still here. Push again.'
    : code === 429 ? 'Hugging Face is limiting requests. Wait a few minutes and push again.'
    : code ? `Hugging Face answered with error ${code}: ${String(e.message).replace(/hf_\w+/g, 'hf_***').slice(0, 300)}` : 'Could not reach Hugging Face. Check your internet connection.')
}

// ---------- the token ----------
export async function status() {
  const accessToken = await info.get('hub-token')
  if (!accessToken) return { signed_in: false, reason: 'Paste your token. You do this once in this browser.' }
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

// ---------- the dataset as it is now ----------
const buffer = (blob) => ({ byteLength: blob.size, slice: (a, b) => blob.slice(a, b).arrayBuffer() })
const footer = (blob) => parquetMetadataAsync(buffer(blob))
const text = (name) => ({ name, type: 'BYTE_ARRAY', converted_type: 'UTF8', repetition_type: 'OPTIONAL' })
const schemaOf = (kind, columns) => [{ name: 'root', num_children: 1 + columns.length }, { name: kind, num_children: 2, repetition_type: 'OPTIONAL' },
  { name: 'bytes', type: 'BYTE_ARRAY', repetition_type: 'OPTIONAL' }, text('path'), ...columns.map(text)]
const shape = (schema) => JSON.stringify(schema.map((e, i) => (i ? [e.name, e.type ?? null, e.num_children || 0, e.type ? e.repetition_type : null] : [e.num_children])))
const token = async () => { const t = await info.get('hub-token'); if (!t) throw new Problem('Paste your Hugging Face token first.'); return t }

/** What a push adds to. For a dataset that does not exist yet: an empty one. */
export class Dataset {
  /** kind: the column with the file, image or audio. sort: what it shows, "plate" for license plates. */
  constructor(name, kind, columns, sort = kind) { Object.assign(this, { name, kind, columns, sort, found: null, files: {}, last: null, readme: null, held: new Map() }) }
  static async open(repo, kind, columns, sort = kind) {
    const d = new Dataset(checkName(repo), kind, columns, sort), accessToken = await token(), target = { type: 'dataset', name: d.name }
    const file = (path) => downloadFile({ repo: target, path, accessToken, revision: d.found.sha })
    try {
      try { d.found = await datasetInfo({ name: d.name, accessToken, additionalFields: ['sha'] }) } catch (e) { if (e?.statusCode !== 404) throw e }
      if (!d.found) return d
      const sizes = new Map()
      for await (const f of listFiles({ repo: target, accessToken, recursive: true, revision: d.found.sha })) if (f.type === 'file') sizes.set(f.path, f.size)
      if (sizes.has('README.md')) d.readme = await (await file('README.md')).text()
      let index = null
      if (sizes.has(INDEX)) { try { index = JSON.parse(await (await file(INDEX)).text()) } catch (e) { if (!(e instanceof SyntaxError)) throw e } }
      const what = { image: 'handwriting', audio: 'speech', plate: 'license plates' }
      if (index?.kind && index.kind !== sort) throw new Problem(`${d.name} holds ${what[index.kind] ?? 'other data'}. Write another name for ${what[sort]}.`)
      const other = new Problem(`${d.name} already holds other data, with other columns. Nothing was uploaded. Write another name.`)
      const data = [...sizes.keys()].filter((p) => !['README.md', '.gitattributes', INDEX].includes(p))
      if (data.some((p) => !/^data\/(train|validation|test)-[\w-]+\.parquet$/.test(p))) throw other
      for (const path of data.sort()) {
        const known = index?.files?.[path]
        if (known && Number.isInteger(known.rows) && Array.isArray(known.groups)) d.files[path] = known
        else {                                  // made by an older version, or by another program
          const m = await footer(await file(path))
          if (shape(m.schema) !== shape(schemaOf(kind, columns))) throw other
          d.files[path] = { rows: Number(m.num_rows), before: Number(m.num_rows), groups: [] }
        }
        for (const g of d.files[path].groups) d.held.set(...g.split(':'))
        const n = /^data\/train-(\d{5})/.exec(path)
        if (n && !(d.last?.n > Number(n[1]))) d.last = { n: Number(n[1]), path, size: sizes.get(path) }
      }
      if (d.last && d.last.size < FULL) d.last.read = async () => {
        const whole = await file(d.last.path), meta = await footer(whole)
        if (shape(meta.schema) !== shape(schemaOf(kind, columns)) || Number(meta.num_rows) !== d.files[d.last.path].rows) throw new Problem(`${d.last.path} of ${d.name} was changed by another program. Nothing was uploaded. Write another name.`)
        const end = whole.size - 8 - meta.metadata_length
        return { meta, end, bytes: new Blob([await whole.slice(0, end).arrayBuffer()]) }
      }
      return d
    } catch (e) { throw explain(e) }
  }
  /** "new", "same" (it is there already) or "changed" (it is there, with another text) */
  has(group, digest) { return !this.held.has(group) ? 'new' : this.held.get(group) === digest ? 'same' : 'changed' }
}

const UNIT = { image: 'line', audio: 'clip', plate: 'plate' }
// ---------- the files ----------
/** Adds rows { group, digest, bytes, path, text, ... } to the end of a dataset. */
export class Builder {
  constructor(dataset, full = FULL) {
    Object.assign(this, { dataset, full, rows: [], size: 0, group: null, groups: [], made: [], files: structuredClone(dataset.files), lines: 0, noKhmer: 0, seen: new Set(), repeated: 0, base: undefined })
  }
  /** The end of the last file, if it still has space. */
  async begin() {
    this.base = (await this.dataset.last?.read?.()) ?? null
    this.n = this.dataset.last ? this.dataset.last.n + (this.base ? 0 : 1) : 0
    this.path = this.base ? this.dataset.last.path : null
    this.size = this.base?.end ?? 0
  }
  async add({ group, digest, bytes, path, ...values }) {
    if (this.base === undefined) await this.begin()
    if (group !== this.group) {                 // all lines of a page stay in one file
      if (this.rows.length && this.size >= this.full) await this.close()
      this.group = group; this.groups.push(`${group}:${digest}`)
    }
    const same = await sha256(bytes)
    if (this.seen.has(same)) this.repeated++; else this.seen.add(same)
    if (!/[\u1780-\u17ff]/.test(values.text)) this.noKhmer++
    this.rows.push({ file: { bytes, path }, ...values }); this.size += bytes.length + 200; this.lines++
  }
  async close() {
    const { kind, columns } = this.dataset, { base, rows } = this, path = this.path ?? `data/train-${String(this.n).padStart(5, '0')}.parquet`
    const types = { image: { _type: 'Image' }, audio: { _type: 'Audio' } }
    const features = { [kind]: types[kind], ...Object.fromEntries(columns.map((c) => [c, { dtype: 'string', _type: 'Value' }])) }
    const writer = new ByteWriter(), parquet = new ParquetWriter({ writer, schema: base?.meta.schema ?? schemaOf(kind, columns), codec: 'UNCOMPRESSED', statistics: false,
      kvMetadata: base?.meta.key_value_metadata ?? [{ key: 'huggingface', value: JSON.stringify({ info: { features } }) }] })
    if (base) {                                 // the old rows stay byte for byte; only the table of contents at the end is new
      parquet.row_groups = base.meta.row_groups.map((g) => ({ ...g, columns: g.columns.map((c) => ({ ...c, meta_data: { ...c.meta_data, statistics: undefined } })) }))
      parquet.num_rows = base.meta.num_rows
      writer.index = 0; writer.offset = base.end
    }
    parquet.write({ rowGroupSize: ROWS, columnData: [{ name: kind, data: rows.map((r) => r.file) }, ...columns.map((c) => ({ name: c, data: rows.map((r) => r[c]) }))] })
    parquet.finish()
    const blob = new Blob([...(base ? [base.bytes] : []), writer.getBuffer()]), old = base ? this.files[path] : { rows: 0, groups: [] }, all = old.rows + rows.length
    if (Number((await footer(blob)).num_rows) !== all) throw new Problem('The prepared files do not hold every line. Nothing was uploaded; please try again.')
    this.files[path] = { ...old, rows: all, groups: [...old.groups, ...this.groups] }
    this.made.push({ path, blob, rows: all })
    Object.assign(this, { rows: [], groups: [], size: 0, base: null, path: null, n: this.n + 1 })
  }
  async finish(unsure = 0) {
    if (this.rows.length) await this.close()
    const { kind, name, sort } = this.dataset, notes = [], one = UNIT[sort]
    if (unsure) notes.push(`${unsure} lines still have the yellow Check mark.`)
    if (this.noKhmer) notes.push(`${this.noKhmer} ${one}s have no Khmer letters, for example English or numbers only.`)
    if (this.repeated) notes.push(`${this.repeated} ${one === 'line' ? 'line images' : one + 's'} appear more than once.`)
    return { dataset: this.dataset, kind, sort, repo: name, files: this.made, index: this.files, lines: this.lines, bytes: this.made.reduce((a, f) => a + f.blob.size, 0), notes, ...totals(this.files, kind) }
  }
}
/** splits: rows of each part; pages: how many pages or recordings, or null if an older file does not say. */
function totals(files, kind) {
  const splits = {}, groups = new Set()
  for (const [path, f] of Object.entries(files)) {
    const part = /^data\/(\w+)-/.exec(path)[1]
    splits[part] = (splits[part] ?? 0) + f.rows
    for (const g of f.groups) groups.add(kind === 'image' ? g : g.split('_')[0])
  }
  return { splits, all: Object.values(splits).reduce((a, b) => a + b, 0), pages: Object.values(files).some((f) => f.before) ? null : groups.size }
}

// ---------- the README ----------
const n = (v) => v.toLocaleString('en-US')
function numbers(d) {
  const [a, b] = { image: ['Pages', 'Lines'], audio: ['Recordings', 'Clips'], plate: ['Photos', 'Plates'] }[d.sort]
  return `${STATS[0]}\n${d.pages === null ? '' : `${a}: **${n(d.pages)}**\n\n`}| Split | ${b} |\n|---|---:|\n${Object.entries(d.splits).map(([s, v]) => `| \`${s}\` | ${n(v)} |`).join('\n')}\n${STATS[1]}`
}
const PLATES = (d, first) => `---
pretty_name: Cambodian License Plates
language:
- km
- en
task_categories:
- image-to-text
tags:
- khmer
- license-plate
- ocr
- ${MARK}
---
# Cambodian License Plates

Images of single Cambodian license plates with their text, for training and testing plate reading (OCR).

## Contents

${numbers(d)}

To test a model on photos it never saw, split by the column \`photo\`, not by plate.

| Column | Type | Meaning |
|---|---|---|
| \`image\` | image | one plate, cut out of a photo |
| \`text\` | string | everything on the plate, one line for each line |
| \`type\` | string | the kind of plate: civil (a province), special (personalised), police, military, state, nec, diplomatic, un, international, ngo, right_hand, royal, old, other |
| \`number\` | string | the plate number, for example 2A-8268. The dot or line is written - |
| \`khmer\` | string | the Khmer words, mostly the province, with the code beside them |
| \`english\` | string | the words in Latin letters |
| \`photo\` | string | code of the photo the plate came from |

## Use

\`\`\`python
from datasets import load_dataset

ds = load_dataset("${d.repo}")
print(ds["${first}"][0]["number"])
\`\`\`

## How it was made

An AI model found the plates and drafted the text. A person checked every photo. Only checked photos are included.
`
const HEAD = (d) => {
  const image = d.kind === 'image', first = Object.keys(d.splits)[0]
  if (d.sort === 'plate') return PLATES(d, first)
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

To test a model on pages it never saw, split by the column \`page\`, not by line.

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

To test a model on recordings it never heard, split by the column \`recording\`, not by clip.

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
  for (const line of head) { if (/^[^\s#-]/.test(line)) skip = /^(size_categories|configs|dataset_info)\s*:/.test(line); if (!skip) keep.push(line) }
  const size = d.all < 1000 ? 'n<1K' : d.all < 1e4 ? '1K<n<10K' : d.all < 1e5 ? '10K<n<100K' : '100K<n<1M'
  keep.push('size_categories:', `- ${size}`, 'configs:', '- config_name: default', '  data_files:', ...Object.keys(d.splits).flatMap((s) => [`  - split: ${s}`, `    path: data/${s}-*`]))
  return `---\n${keep.join('\n')}\n---${m ? page.slice(m[0].length) : '\n' + page}`
}

export function checkName(repo) {
  repo = String(repo).trim()
  const part = '[A-Za-z0-9][A-Za-z0-9._-]{0,95}'
  if (!new RegExp(`^${part}/${part}$`).test(repo) || repo.includes('..') || repo.includes('--') || /(\.git|\.|-)$/.test(repo)) throw new Problem('Write the dataset name as account/name, using letters, digits, - _ and .')
  return repo
}
/** Sends the prepared files as one commit, then looks whether Hugging Face really has them. */
export async function push(d, { isPrivate = true, confirmed = false }) {
  const { name, found, readme } = d.dataset, target = { type: 'dataset', name }, accessToken = await token()
  if (!isPrivate && !confirmed) throw new Problem('Confirm that you may publish this before making it public.')
  if (found && !!found.private !== isPrivate) throw new Problem(`${name} is ${found.private ? 'private' : 'public'} on Hugging Face. Choose ${found.private ? 'Private' : 'Public'} here too, or write another name. Nothing was uploaded.`)
  const answer = { lines: d.lines, all: d.all, files: Object.keys(d.index).length, private: isPrivate, url: `https://huggingface.co/datasets/${name}` }
  if (!d.files.length) return answer            // everything was there already
  try {
    if (!found) await createRepo({ repo: target, accessToken, visibility: isPrivate ? 'private' : 'public' })
    await commit({ repo: target, accessToken, ...(found && { parentCommit: found.sha }), title: `Add ${d.lines} ${UNIT[d.sort]}s`, operations: [
      ...d.files.map((f) => ({ operation: 'addOrUpdate', path: f.path, content: f.blob })),
      { operation: 'addOrUpdate', path: INDEX, content: new Blob([JSON.stringify({ kraing: 1, kind: d.sort, files: d.index })]) },
      { operation: 'addOrUpdate', path: 'README.md', content: new Blob([card(d, readme)]) }] })
    const there = new Map()
    for await (const f of listFiles({ repo: target, accessToken, recursive: true })) there.set(f.path, f.size)
    if (!d.files.every((f) => there.get(f.path) === f.blob.size)) throw new Problem('Hugging Face did not confirm the files. Your work is still in this browser. Look at the dataset, then push again.')
    return answer
  } catch (e) { throw explain(e) }
}
