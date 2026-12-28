import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { parquetMetadataAsync, parquetReadObjects } from 'hyparquet'
import { Builder, card, checkName, Dataset } from '../local/hub.js'
import { md5, splitOf } from '../local/md5.js'
import { keyOf } from '../local/password.js'
import { cleanLines } from '../local/pages.js'
import { cleanNumber, cleanPlates, textOf } from '../local/plates.js'
import { guess, textOf as textOfPlate, typeOf, TYPES as KINDS } from '../local/plate-types.js'
import { resizedSize, scaleBox } from '../local/photo.js'
import { cutAtPauses, PEAKS, safeName, wav } from '../local/speech.js'
import { cleanName } from '../local/uploads.js'
import { readZip, ZipWriter } from '../local/zip.js'

test('lines are checked', () => {
  const [l] = cleanLines([{ bbox: [90.7, -5, 10, 40], text: 'ក\nខ', marks: [{ erase: true, r: 3, points: [[1, 2], [999, 5]] }] }], 100, 50)
  assert.deepEqual(l, { bbox: [10, 0, 90, 40], text: 'ក ខ', uncertain: false, plain: false, marks: [{ erase: true, r: 3, points: [[1, 2], [100, 5]] }] })
  for (const bad of [null, [{}], [{ bbox: [0, 0, 1, 1] }], [{ bbox: [0, 0, 9] }], [{ bbox: ['a', 0, 9, 9] }], [{ bbox: [0, 0, 9, 9], text: 5 }], [{ bbox: [0, 0, 9, 9], text: '\ud800' }], [{ bbox: [0, 0, 9, 9], marks: [{ erase: 1, r: 1, points: [[1, 1]] }] }]])
    assert.throws(() => cleanLines(bad, 100, 50))
})
test('plates are checked', () => {
  for (const [raw, clean] of [['2a·8268', '2A-8268'], ['2A 8268', '2A 8268'], [' 1ag – 7479 ', '1AG-7479'], ['VIP.8888', 'VIP-8888'], ['-', ''], [undefined, '']]) assert.equal(cleanNumber(raw), clean)
  const [p] = cleanPlates([{ bbox: [90.6, -5, 10, 400], number: '2a.8268', khmer: ' ភ្នំពេញ\n', english: 'phnom  penh', more: 1 }], 100, 50)
  assert.deepEqual(p, { bbox: [10, 0, 91, 50], number: '2A-8268', khmer: 'ភ្នំពេញ', english: 'PHNOM PENH', uncertain: false })
  assert.equal(textOf(p), 'ភ្នំពេញ\n2A-8268\nPHNOM PENH')
  for (const bad of [null, [null], [{}], [{ bbox: [0, 0, 1, 1] }], [{ bbox: [0, 0, 'a', 9] }], [{ bbox: [0, 0, 9, 9], number: 5 }], [{ bbox: [0, 0, 9, 9], khmer: 'x'.repeat(101) }], [{ bbox: [0, 0, 9, 9], english: '\ud800' }]])
    assert.throws(() => cleanPlates(bad, 100, 50))
})
test('the kinds of plates in Cambodia', () => {
  const kinds = [['ភ្នំពេញ', '2A-8268', 'PHNOM PENH', 'civil'], ['ប.មានជ័យ', '1G-0049', '', 'civil'], ['', '1J-1809', 'SVAY RIENG', 'civil'], ['', '1AG-7479', '', 'civil'], ['កម្ពុជា', 'CD-88', 'CAMBODIA', 'special'],
    ['នគរបាល', '2-3304', 'POLICE', 'police'], ['ខេមរភូមិន្ទ 02', '2-1934', 'RCAF', 'military'], ['ខ.ម', '0808', '', 'military'], ['', 'ខម0-5482', '', 'military'], ['', '2-9990', 'RCAF', 'military'],
    ['រដ្ឋ 25', '3-0213', 'STATE', 'state'], ['គជប 05', '3-0012', 'NEC', 'nec'], ['', '690', 'CD 83', 'diplomatic'], ['', 'CD14-741', '', 'diplomatic'], ['', 'CMD01-1', '', 'diplomatic'], ['', '2-001', 'ONU 01', 'un'], ['', 'ONU01-1', '', 'un'],
    ['', '2876', 'OI', 'international'], ['', 'OI 7485', '', 'international'], ['', '2-849', 'ONG 200', 'ngo'], ['', '4-673', 'NGO 011', 'ngo'], ['ចង្កូតស្តាំ', 'KCH-6608', '', 'right_hand'], ['ភព 1', 'គ1025', '', 'old'], ['រវ', '123', '', 'royal'],
    ['', '9-4322', '', ''], ['', 'GENIUS', '', ''], ['', '', '', '']]
  for (const [khmer, number, english, kind] of kinds) { assert.equal(guess({ khmer, number, english }), kind, `${khmer} ${number} ${english}`); assert.ok(!kind || KINDS[kind]) }
  assert.equal(typeOf({ number: '9-4322', type: 'police' }), 'police')
  assert.equal(textOfPlate({ khmer: '', number: '690', english: 'CD 83' }), 'CD 83\n690'); assert.equal(textOfPlate({ khmer: 'ភព 1', number: 'គ1025', english: '' }), 'គ1025\nភព 1')
  assert.equal(cleanPlates([{ bbox: [0, 0, 9, 9], type: 'police' }], 9, 9)[0].type, 'police'); assert.ok(!('type' in cleanPlates([{ bbox: [0, 0, 9, 9], type: 'toString' }], 9, 9)[0]))
})
test('a dataset of plates says so', async () => {
  const b = new Builder(new Dataset('me/p', 'image', ['text', 'number', 'khmer', 'english', 'photo'], 'plate'))
  await b.add({ group: 'a', digest: 'b', bytes: new Uint8Array(9), path: 'a.jpg', text: 'ភ្នំពេញ\n2A-1', number: '2A-1', khmer: 'ភ្នំពេញ', english: '', photo: 'a' })
  const d = await b.finish(), page = card(d)
  assert.ok(page.includes('Cambodian License Plates') && page.includes('Photos: **1**') && page.includes('| Split | Plates |') && !page.includes('Handwriting'))
  assert.equal((await rowsOf(d.files[0]))[0].number, '2A-1')
})
test('sizes and boxes for Claude', () => {
  assert.deepEqual(resizedSize(1000, 800), [1000, 800])
  const [w, h] = resizedSize(3024, 4032)
  assert.ok(h <= 1568 && w <= 1568 && Math.ceil(w / 28) * Math.ceil(h / 28) <= 1568 && Math.abs(w / h - 0.75) < 0.002)
  assert.deepEqual(scaleBox([50, 60, 10, -5], [100, 100], [200, 400]), [20, 0, 100, 240])
})
test('pages stay in the same part of the dataset', () => {
  for (const t of ['', 'a', '1.jpg', 'uploads/ខ្មែរ/' + 'x'.repeat(80)]) assert.equal(md5(t), createHash('md5').update(t).digest('hex'))
  const many = Array.from({ length: 2000 }, (_, i) => splitOf(`${i}.jpg`)), of = (s) => many.filter((x) => x === s).length / 2000
  assert.ok(Math.abs(of('train') - 0.8) < 0.04 && Math.abs(of('val') - 0.1) < 0.03)
})
test('ZIP files', async () => {
  const z = new ZipWriter()
  await z.add('ខ្មែរ/1.txt', 'សួស្តី'); await z.add('empty', '')
  const file = z.finish(), list = await readZip(file)
  assert.deepEqual(list.map((e) => [e.name, e.size]), [['ខ្មែរ/1.txt', 18], ['empty', 0]])
  assert.equal(await (await list[0].blob()).text(), 'សួស្តី')
  for (const bad of [new Blob(['x']), file.slice(0, 40), new Blob([file.slice(30)])]) await assert.rejects(async () => { for (const e of await readZip(bad)) await e.blob() })
})
test('names', () => {
  assert.equal(cleanName('a/b\\ខ្មែរ:1.jpg'), 'ខ្មែរ_1'); assert.equal(cleanName('...pdf'), 'upload'); assert.equal(cleanName('math_science.zip'), 'upload_math_science')
  assert.equal(safeName('My talk (1).mp3', 'x'), 'My_talk_1'); assert.equal(safeName('សំឡេង.wav', 'x'), 'សំឡេង')
  assert.equal(checkName(' me/my-data '), 'me/my-data')
  for (const bad of ['me', 'me/a b', 'me/a--b', '../x', 'me/x.git']) assert.throws(() => checkName(bad))
})
test('recordings are cut in the pauses', () => {
  const duration = 60, peaks = new Int8Array(2 * duration * PEAKS)
  for (let i = 0; i < duration * PEAKS; i++) if (i % (5 * PEAKS) < 4 * PEAKS) { peaks[2 * i] = -60; peaks[2 * i + 1] = 60 }        // 4 s of speech, 1 s of silence
  const clips = cutAtPauses(peaks, duration)
  assert.equal(clips[0].start, 0); assert.equal(clips.at(-1).end, 60)
  clips.forEach((c, k) => { assert.ok(c.end - c.start <= 12.01); if (k) { assert.equal(c.start, clips[k - 1].end); assert.ok(c.start % 5 > 4, String(c.start)) } })
  assert.ok(cutAtPauses(new Int8Array(2 * 30 * PEAKS).fill(50), 30).every((c) => c.end - c.start <= 12.01))        // no pause at all
  const w = wav(new Float32Array(16000).fill(0.5), 0.25, 0.75)
  assert.equal(w.length, 44 + 16000)
})
const ROW = (k, size = 10) => ({ group: 'p' + k, digest: 'd' + k, bytes: new Uint8Array(size).fill(k), path: `${k}.png`, text: k ? 'ខ្មែរ' + k : 'abc', page: 'p' + k })
/** The dataset as the next push finds it. */
async function next(d) {
  const o = new Dataset('me/x', 'image', ['text', 'page']), { path, blob } = d.files.at(-1), meta = await parquetMetadataAsync(buffer(blob)), end = blob.size - 8 - meta.metadata_length
  o.found = { sha: 'a' }; o.files = d.index; o.last = { n: Number(path.slice(11, 16)), path, size: blob.size, read: async () => ({ meta, end, bytes: blob.slice(0, end) }) }
  for (const f of Object.values(o.files)) for (const g of f.groups) o.held.set(...g.split(':'))
  return o
}
const buffer = (blob) => ({ byteLength: blob.size, slice: (a, b) => blob.slice(a, b).arrayBuffer() })
const rowsOf = async (f) => parquetReadObjects({ file: buffer(f.blob), utf8: false })
test('every push adds to the last file until it is full', async () => {
  let dataset = new Dataset('me/x', 'image', ['text', 'page']), d
  for (const [first, last] of [[0, 9], [10, 39], [40, 41]]) {
    const b = new Builder(dataset, 1e6)
    for (let k = first; k <= last; k++) { await b.add(ROW(k)); await b.add({ ...ROW(k), path: 'second' }) }
    d = await b.finish()
    assert.deepEqual(d.files.map((f) => f.path), ['data/train-00000.parquet'])
    assert.equal(d.all, 2 * (last + 1)); assert.equal(d.lines, 2 * (last - first + 1)); assert.equal(d.pages, last + 1)
    dataset = await next(d)
  }
  const rows = await rowsOf(d.files[0])
  assert.deepEqual(rows.map((r) => r.page), Array.from({ length: 84 }, (_, i) => 'p' + (i >> 1)))
  assert.deepEqual([...rows[80].image.bytes], Array(10).fill(40)); assert.equal(rows[83].text, 'ខ្មែរ41')
  assert.deepEqual([dataset.has('p3', 'd3'), dataset.has('p3', 'x'), dataset.has('p99', 'x')], ['same', 'changed', 'new'])
  // the file gets full: the next pages go to the next files, and no page is cut in two
  const b = new Builder(dataset, 30000)
  for (let k = 50; k < 60; k++) { await b.add(ROW(k, 8000)); await b.add(ROW(k, 8000)) }
  d = await b.finish()
  assert.deepEqual(d.files.map((f) => f.path), [0, 1, 2, 3, 4].map((n) => `data/train-0000${n}.parquet`))
  assert.equal(d.files.reduce((a, f) => a + f.rows, 0), 104); assert.equal(d.all, 104)
  assert.equal(new Set(d.files.flatMap((f) => d.index[f.path].groups)).size, 52)
  assert.equal((await rowsOf(d.files[0])).length, d.files[0].rows)
  // a full last file is not touched
  const full = await next(d); full.last.read = undefined
  const c = new Builder(full, 30000); await c.add(ROW(70))
  assert.deepEqual((await c.finish()).files.map((f) => [f.path, f.rows]), [['data/train-00005.parquet', 1]])
})
test('the README keeps the words of the person', async () => {
  const b = new Builder(new Dataset('me/x', 'image', ['text', 'page']))
  for (const k of [0, 1, 1]) await b.add(ROW(k))
  const d = await b.finish(1), first = card(d)
  assert.equal(d.notes.length, 3)
  assert.match(first, /size_categories:\n- n<1K\nconfigs:\n- config_name: default\n {2}data_files:\n {2}- split: train\n {4}path: data\/train-\*\n---/)
  assert.ok(first.includes('Pages: **2**') && first.includes('| `train` | 3 |'))
  const mine = first.replace('## Use', '## My own words\n\n## Use').replace('pretty_name: Khmer Handwriting Lines', 'pretty_name: Mine\nlicense: mit\ndataset_info:\n  splits:\n  - name: train')
  const later = card({ ...d, all: 5000, splits: { train: 5000 }, pages: null }, mine)
  assert.ok(later.includes('My own words') && later.includes('license: mit') && later.includes('1K<n<10K') && !later.includes('dataset_info') && !later.includes('Pages: **') && later.match(/size_categories/g).length === 1)
})
test('the key of a password', async () => assert.equal((await keyOf('Chief#Key12', 'cd'.repeat(16))).length, 64))
