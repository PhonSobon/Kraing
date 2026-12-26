/** Cuts the lines out of a page, in a background thread. It runs the same Python program (cropping.py) as the first
 * version of Kraing, so the images are the same, pixel by pixel. The first use loads about 14 MB; the browser keeps it. */
import CROPPING from './cropping.py'

const HERE = `
import io
from PIL import Image, ImageOps
from pyodide.ffi import to_js
from cropping import LineCutter, cut_lines

last = {"key": None, "cutter": None}      # brushing over ink asks for the same page again and again

def upright(photo):
    return ImageOps.exif_transpose(Image.open(io.BytesIO(photo.to_bytes()))).convert("RGB")

def packed(img, kind, **more):
    buf = io.BytesIO()
    img.save(buf, kind, **more)
    return to_js(buf.getvalue())

def look(key, photo, lines):
    """What the review screen shows for each line: the image, its place, and the area ink can be brought back from."""
    key = (key, str([l["bbox"] for l in lines]))
    if last["key"] != key:
        last.update(key=None, cutter=LineCutter(upright(photo), [l["bbox"] for l in lines]))
        last["key"] = key
    out = []
    for i, l in enumerate(lines):
        crop, place = last["cutter"].cut(i, plain=l.get("plain", False), marks=l.get("marks") or ())
        a, b = place, place if l.get("plain") else last["cutter"].view(i)
        crop.thumbnail((1600, 1600))
        out.append([packed(crop, "JPEG", quality=88), place, [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])]])
    return to_js(out)

def cut(photo, lines):
    """The line images of the dataset. Every line takes part in the cut, also lines without text."""
    return to_js([c and packed(c, "PNG") if l["text"].strip() else None for c, l in zip(cut_lines(upright(photo), lines), lines)])

def warm():
    return True

def frames(photo):
    """The pages of a TIFF scan, which browsers cannot show."""
    img, out = Image.open(io.BytesIO(photo.to_bytes())), []
    for n in range(getattr(img, "n_frames", 1)):
        img.seek(n)
        if img.width * img.height > 120_000_000:
            raise ValueError("the image is too large")
        out.append(packed(ImageOps.exif_transpose(img).convert("RGB"), "PNG"))
    return to_js(out)
`

let ready = null
async function start(base) {
  const { loadPyodide } = await import(/* the version is in the address */ base + 'pyodide.mjs')
  const py = await loadPyodide({ indexURL: base })
  await py.loadPackage(['numpy', 'opencv-python', 'pillow'], { messageCallback() {}, checkIntegrity: true })
  py.FS.writeFile('/home/pyodide/cropping.py', CROPPING)
  py.runPython(HERE)
  return py
}
self.onmessage = async ({ data: { id, base, what, args } }) => {
  try {
    ready ??= start(base).catch((e) => { ready = null; throw e })
    const py = await ready, given = args.map((a) => (Array.isArray(a) ? py.toPy(a) : a))
    const result = py.globals.get(what)(...given)
    self.postMessage({ id, result })
  } catch (e) {
    console.error(e)
    self.postMessage({ id, error: ready ? 'The lines of this page cannot be cut' : 'The program that cuts the lines could not be loaded. Check your internet connection' })
  }
}
