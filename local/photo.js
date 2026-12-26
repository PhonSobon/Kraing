/** Photos: upright, and at the size Claude sees. */
import { Problem } from './db.js'

export const STANDARD = [1568, 1568]
export const MAX_PIXELS = 120e6

/** The size Claude resizes an image to (Anthropic's guide on vision coordinates). */
export function resizedSize(width, height, [edge, tokens] = STANDARD) {
  const fits = (w, h) => Math.ceil(w / 28) * 28 <= edge && Math.ceil(h / 28) * 28 <= edge && Math.ceil(w / 28) * Math.ceil(h / 28) <= tokens
  if (fits(width, height)) return [width, height]
  if (height > width) return resizedSize(height, width, [edge, tokens]).reverse()
  const aspect = width / height
  let low = 1, high = width
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2)
    if (fits(mid, Math.max(Math.round(mid / aspect), 1))) low = mid; else high = mid
  }
  return [low, Math.max(Math.round(low / aspect), 1)]
}
/** A box of the photo at one size, on the photo at another size: ordered and inside. */
export function scaleBox(box, [sw, sh], [ow, oh]) {
  const xs = [box[0], box[2]].map((v) => Math.min(Math.max(v, 0), sw)).sort((a, b) => a - b), ys = [box[1], box[3]].map((v) => Math.min(Math.max(v, 0), sh)).sort((a, b) => a - b)
  return [(xs[0] * ow) / sw, (ys[0] * oh) / sh, (xs[1] * ow) / sw, (ys[1] * oh) / sh].map(Math.round)
}
/** The photo, turned as the camera held it. */
export async function upright(blob) {
  let img
  try { img = await createImageBitmap(blob, { imageOrientation: 'from-image' }) } catch { throw new Problem('the image is damaged or not an image') }
  if (img.width * img.height > MAX_PIXELS) { img.close(); throw new Problem('the image is too large') }
  return img
}
/** A part of an image at a size, as a JPEG. */
export async function jpeg(img, [x, y, w, h], [tw, th], quality = 0.88) {
  // in steps of one half: a large photo made small at once loses thin strokes
  let from = img, area = [x, y, w, h]
  while (area[2] > tw * 2 && area[3] > th * 2) {
    const c = new OffscreenCanvas(Math.round(area[2] / 2), Math.round(area[3] / 2))
    c.getContext('2d').drawImage(from, ...area, 0, 0, c.width, c.height)
    from = c; area = [0, 0, c.width, c.height]
  }
  const canvas = new OffscreenCanvas(tw, th), g = canvas.getContext('2d')
  g.fillStyle = 'white'; g.fillRect(0, 0, tw, th)
  g.imageSmoothingQuality = 'high'
  g.drawImage(from, ...area, 0, 0, tw, th)
  return canvas.convertToBlob({ type: 'image/jpeg', quality })
}
export const base64 = (blob) => new Promise((ok, fail) => {
  const r = new FileReader()
  r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => fail(r.error)
  r.readAsDataURL(blob)
})
