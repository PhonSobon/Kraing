/** Builds the website into frontend/out: the pages (Next.js), the handwriting page, and the programs they load. */
import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), OUT = join(ROOT, 'frontend/out'), at = (...p) => join(ROOT, ...p)
const version = (name) => JSON.parse(readFileSync(at('node_modules', name, 'package.json'), 'utf8')).version
const PYODIDE = `/vendor/pyodide-${version('pyodide')}/`, PDFJS = `/vendor/pdfjs-${version('pdfjs-dist')}/`      // a new version, a new address

if (!process.argv.includes('--hand')) {
  const r = spawnSync(process.execPath, [at('node_modules/next/dist/bin/next'), 'build', at('frontend')], { stdio: 'inherit', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } })
  if (r.status) process.exit(r.status ?? 1)
}

// Next.js asks for "__next.a.b.txt", but on Windows it writes the folders "__next.a/b.txt"
for (const f of readdirSync(OUT, { recursive: true, withFileTypes: true })) {
  const path = join(f.parentPath, f.name), m = /^(.*[\\/])?(__next\..+)$/.exec(path.slice(OUT.length + 1))
  if (f.isFile() && m && /[\\/]/.test(m[2])) renameSync(path, join(OUT, m[1] || '', m[2].replace(/[\\/]/g, '.')))
}

// ---------- the programs that cut lines and read PDFs ----------
const py = join(OUT, PYODIDE), CACHE = at('node_modules/.cache/kraing')
mkdirSync(py, { recursive: true }); mkdirSync(CACHE, { recursive: true })
for (const f of ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json']) cpSync(at('node_modules/pyodide', f), join(py, f))
const lock = JSON.parse(readFileSync(join(py, 'pyodide-lock.json'), 'utf8')).packages
await Promise.all(['numpy', 'opencv-python', 'pillow'].map(async (name) => {
  const { file_name: file, sha256 } = lock[name], kept = join(CACHE, file), good = (b) => createHash('sha256').update(b).digest('hex') === sha256
  if (!existsSync(kept) || !good(readFileSync(kept))) {
    const data = Buffer.from(await (await fetch(`https://cdn.jsdelivr.net/pyodide/v${version('pyodide')}/full/${file}`)).arrayBuffer())
    if (!good(data)) throw new Error(`${file} is not the file it should be`)
    writeFileSync(kept + '.part', data); renameSync(kept + '.part', kept)
  }
  cpSync(kept, join(py, file))
}))
for (const f of ['build/pdf.min.mjs', 'build/pdf.worker.min.mjs']) cpSync(at('node_modules/pdfjs-dist', f), join(OUT, PDFJS, f.slice(6)))
if (existsSync(at('node_modules/pdfjs-dist/build/pdf.renderer.min.mjs'))) cpSync(at('node_modules/pdfjs-dist/build/pdf.renderer.min.mjs'), join(OUT, PDFJS, 'pdf.renderer.min.mjs'))
for (const d of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) cpSync(at('node_modules/pdfjs-dist', d), join(OUT, PDFJS, d), { recursive: true })

// ---------- the handwriting page ----------
rmSync(join(OUT, 'hand'), { recursive: true, force: true })
const options = {
  alias: { '@huggingface/hub': at('node_modules/@huggingface/hub/dist/browser/index.mjs') },
  bundle: true, format: 'esm', target: 'es2024', minify: true, sourcemap: false, metafile: true, absWorkingDir: ROOT, outdir: 'frontend/out/hand', entryNames: '[name]-[hash]', chunkNames: 'part-[hash]',
  loader: { '.py': 'text', '.ttf': 'file' }, assetNames: '[name]-[hash]', logLevel: 'warning', legalComments: 'linked',
}
const made = (r, entry) => '/' + Object.entries(r.metafile.outputs).find(([, o]) => o.entryPoint === entry)[0].slice('frontend/out/'.length)
const cutter = made(await build({ ...options, entryPoints: ['local/cutter-worker.js'] }), 'local/cutter-worker.js')
const page = await build({ ...options, entryPoints: ['hand/app.js', 'hand/style.css'], splitting: true, define: { __CUTTER__: JSON.stringify(cutter), __PYODIDE__: JSON.stringify(PYODIDE), __PDFJS__: JSON.stringify(PDFJS) } })
writeFileSync(join(OUT, 'handwriting.html'), readFileSync(at('hand/index.html'), 'utf8').replace('%STYLE%', made(page, 'hand/style.css')).replace('%APP%', made(page, 'hand/app.js')))
writeFileSync(join(OUT, '_headers'), `/_next/static/*
  Cache-Control: public, max-age=31536000, immutable
/hand/*
  Cache-Control: public, max-age=31536000, immutable
  X-Content-Type-Options: nosniff
/vendor/*
  Cache-Control: public, max-age=31536000, immutable
  X-Content-Type-Options: nosniff
`)
writeFileSync(join(OUT, 'robots.txt'), 'User-agent: *\nDisallow: /\n')
console.log('Built frontend/out')
