import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { card, checkName, Builder } from '../local/hub.js'
import { md5, splitOf } from '../local/md5.js'
import { keyOf } from '../local/password.js'
import { cleanLines } from '../local/pages.js'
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
test('the README keeps the words of the person', async () => {
  const b = new Builder('image', ['text', 'page'])
  for (const [k, split] of ['train', 'train', 'test'].entries()) await b.add({ split, group: 'p' + k, bytes: new Uint8Array([k, 1]), path: `${k}.png`, text: k ? 'ខ្មែរ' : 'abc', page: 'p' + k })
  const d = b.finish(1), first = card({ ...d, repo: 'me/x' })
  assert.deepEqual(d.files.map((f) => f.path), ['data/train-00000-of-00001.parquet', 'data/test-00000-of-00001.parquet'])
  assert.equal(d.notes.length, 3)
  assert.match(first, /size_categories:\n- n<1K\nconfigs:\n- config_name: default\n {2}data_files:\n {2}- split: train\n {4}path: data\/train-\*\n {2}- split: test/)
  const mine = first.replace('## Use', '## My own words\n\n## Use').replace('pretty_name: Khmer Handwriting Lines', 'pretty_name: Mine\nlicense: mit')
  const next = card({ ...d, repo: 'me/x', lines: 5000, splits: { train: 5000 } }, mine)
  assert.ok(next.includes('My own words') && next.includes('license: mit') && next.includes('1K<n<10K') && !next.includes('split: test') && next.match(/size_categories/g).length === 1)
  await assert.rejects(b.add({ split: 'test', group: 'p0', bytes: new Uint8Array(1), path: '', text: '', page: 'p0' }))
})
test('the key of a password', async () => assert.equal((await keyOf('Chief#Key12', 'cd'.repeat(16))).length, 64))
