import { rotationTracker } from './rotation'
import type { Point, Sample } from './video'
import { VisionError } from './vision'

type Feature = Point & {
  mass: number
  area: number
  u: number
  v: number
  du: number
  dv: number
  l: number
}
type Color = { u: number; v: number; l: number }

const SQRT_075 = Math.sqrt(0.75)
const BG_SAMPLES = 160
const BG_COS = new Float64Array(BG_SAMPLES)
const BG_SIN = new Float64Array(BG_SAMPLES)
for (let j = 0; j < BG_SAMPLES; j++) {
  const t = (j * Math.PI * 2) / BG_SAMPLES
  BG_COS[j] = Math.cos(t)
  BG_SIN[j] = Math.sin(t)
}

const bgU = new Float32Array(BG_SAMPLES)
const bgV = new Float32Array(BG_SAMPLES)
const bgL = new Float32Array(BG_SAMPLES)

function background(img: Uint8ClampedArray, w: number, h: number, c: Point, orbit: number): Color {
  let n = 0
  for (let j = 0; j < BG_SAMPLES; j++) {
    const x = Math.floor(c.x + orbit * BG_COS[j])
    const y = Math.floor(c.y + orbit * BG_SIN[j])
    if (x >= 0 && x < w && y >= 0 && y < h) {
      const i = (y * w + x) << 2
      const r = img[i]
      const g = img[i + 1]
      const b = img[i + 2]
      bgU[n] = r - 0.5 * (g + b)
      bgV[n] = SQRT_075 * (g - b)
      bgL[n] = 0.25 * (r + 2 * g + b)
      n++
    }
  }
  if (!n) return { u: 0, v: 0, l: 0 }
  const su = bgU.subarray(0, n).sort()
  const sv = bgV.subarray(0, n).sort()
  const sl = bgL.subarray(0, n).sort()
  const mid = n >> 1
  return { u: su[mid], v: sv[mid], l: sl[mid] }
}

type Scratch = { values: Float32Array; queue: Int32Array }

// Segment local color contrast, not raw saturation. This removes most of the
// illuminant on a warm white wheel. Estimate all candidates before choosing one.
function features(
  img: Uint8ClampedArray,
  w: number,
  h: number,
  c: Point,
  r: number,
  orbit: number,
  seed?: Point,
  scratch?: Scratch,
): Feature[] {
  const bg = background(img, w, h, c, orbit)
  const span = Math.ceil(seed ? r * 0.17 : r * 1.02)
  const p = seed ?? c
  const x0 = Math.max(0, Math.floor(p.x) - span)
  const y0 = Math.max(0, Math.floor(p.y) - span)
  const W = Math.min(w, Math.ceil(p.x) + span) - x0
  const H = Math.min(h, Math.ceil(p.y) + span) - y0
  if (W <= 0 || H <= 0) return []

  const size = W * H
  let values: Float32Array
  let q: Int32Array
  if (scratch) {
    if (scratch.values.length < size) {
      scratch.values = new Float32Array(size)
      scratch.queue = new Int32Array(size)
    }
    values = scratch.values
    q = scratch.queue
    values.fill(0, 0, size)
  } else {
    values = new Float32Array(size)
    q = new Int32Array(size)
  }

  const band = seed ? 0.145 : 0.175
  const inner = Math.max(0, orbit - band * r) ** 2
  const outer = Math.min(r * 0.986, orbit + band * r) ** 2
  const bgUVal = bg.u
  const bgVVal = bg.v
  for (let y = 0; y < H; y++) {
    const py = y + y0
    const dy = py + 0.5 - c.y
    const dy2 = dy * dy
    const srcRow = py * w + x0
    const dstRow = y * W
    for (let x = 0; x < W; x++) {
      const dx = x + x0 + 0.5 - c.x
      const d = dx * dx + dy2
      if (d < inner || d > outer) continue
      const i = (srcRow + x) << 2
      const R = img[i]
      const G = img[i + 1]
      const B = img[i + 2]
      const u = R - 0.5 * (G + B)
      const v = SQRT_075 * (G - B)
      const sat2 = u * u + v * v
      if (sat2 <= 361) continue // sat <= 19
      const du = u - bgUVal
      const dv = v - bgVVal
      const contrast2 = du * du + dv * dv
      if (contrast2 > 256) {
        const contrast = Math.sqrt(contrast2)
        const val = (contrast - 12) / 45
        values[dstRow + x] = val > 1.5 ? 1.5 : val
      }
    }
  }

  const minArea = Math.max(5, 0.00026 * r * r)
  const maxArea = r * r * 0.063
  const minMass = 0.0002 * r * r
  const maxDim = 0.24 * r
  const result: Feature[] = []

  for (let j = 0; j < size; j++) {
    if (values[j] <= 0) continue
    let a = 1
    let s = 0
    let xs = 0
    let ys = 0
    let us = 0
    let vs = 0
    let ls = 0
    q[0] = j
    values[j] = -values[j]
    let xl = W
    let xr = 0
    let yt = H
    let yb = 0
    for (let i = 0; i < a; i++) {
      const ix = q[i]
      const y = (ix / W) | 0
      const x = ix - y * W
      const m = -values[ix]
      values[ix] = 0
      if (x < xl) xl = x
      if (x > xr) xr = x
      if (y < yt) yt = y
      if (y > yb) yb = y
      const pi = ((y + y0) * w + x + x0) << 2
      const R = img[pi]
      const G = img[pi + 1]
      const B = img[pi + 2]
      const u = R - 0.5 * (G + B)
      const v = SQRT_075 * (G - B)
      const l = 0.25 * (R + 2 * G + B)
      s += m
      xs += m * (x + 0.5 + x0)
      ys += m * (y + 0.5 + y0)
      us += m * u
      vs += m * v
      ls += m * l
      const yy0 = y > 0 ? y - 1 : 0
      const yy1 = y + 1 < H ? y + 1 : H - 1
      const xx0 = x > 0 ? x - 1 : 0
      const xx1 = x + 1 < W ? x + 1 : W - 1
      for (let yy = yy0; yy <= yy1; yy++) {
        const row = yy * W
        for (let xx = xx0; xx <= xx1; xx++) {
          const k = row + xx
          if (values[k] > 0) {
            q[a++] = k
            values[k] = -values[k]
          }
        }
      }
    }
    if (a < minArea || a > maxArea || s < minMass) continue
    const x = xs / s
    const y = ys / s
    if (!seed && (a / ((xr - xl + 1) * (yb - yt + 1)) < 0.3 || Math.max(xr - xl, yb - yt) > maxDim)) {
      continue
    }
    const mu = us / s
    const mv = vs / s
    result.push({
      x,
      y,
      area: a,
      mass: s,
      u: mu,
      v: mv,
      du: mu - bgUVal,
      dv: mv - bgVVal,
      l: ls / s,
    })
  }
  return result
}

export function suggestFeature(img: Uint8ClampedArray, w: number, h: number, c: Point, r: number) {
  // Scan outer and mid-wheel radial bands (each with its own local-radius median background).
  const scratch: Scratch = { values: new Float32Array(0), queue: new Int32Array(0) }
  const list: Feature[] = [
    ...features(img, w, h, c, r, 0.833 * r, undefined, scratch),
    ...features(img, w, h, c, r, 0.56 * r, undefined, scratch),
  ]
  // Large compact blobs with a clear margin from the rim are easiest to re-identify.
  const score = (p: Feature) => {
    const radFrac = Math.hypot(p.x - c.x, p.y - c.y) / r
    return Math.sqrt(p.mass * p.area) * Math.min(1, (1 - radFrac) * 9) * Math.min(1, radFrac * 1.25)
  }
  const best = list.sort((a, b) => score(b) - score(a))[0]
  return best ? { x: best.x, y: best.y } : null
}

export function featureTracker(w: number, h: number, c: Point, r: number, selected: Point) {
  let seed = selected
  let orbit = Math.hypot(seed.x - c.x, seed.y - c.y)
  let reference: Feature | undefined
  let estimate: ReturnType<typeof rotationTracker> | undefined
  let lastAngle = 0
  let time = 0
  let rate = 0
  let accel = 0
  let lastDx = 0
  let lastDy = 0
  let accepted = 0
  const scratch: Scratch = { values: new Float32Array(0), queue: new Int32Array(0) }

  return (pixels: Uint8ClampedArray, t: number): Sample => {
    if (!estimate) {
      const candidates = features(pixels, w, h, c, r, orbit, seed, scratch)
      const distance = (a: Feature) => Math.hypot(a.x - seed.x, a.y - seed.y)
      reference = candidates
        .filter((a) => distance(a) < Math.max(0.05 * r, 1.4 * Math.sqrt(a.area / Math.PI)))
        .sort((a, b) => distance(a) - distance(b))[0]
      if (!reference) {
        throw new VisionError('起点附近未找到可区分的色块。请选轮面上的色块或切换至手动逐帧。')
      }
      seed = { x: reference.x, y: reference.y }
      orbit = Math.hypot(seed.x - c.x, seed.y - c.y)
      estimate = rotationTracker(w, h, c, r, seed)
    }

    const ref = reference!
    const pred = estimate(pixels, t)
    const dt = t - time
    const dx = pred?.dx ?? lastDx
    const dy = pred?.dy ?? lastDy
    const missing: Sample = { t, x: 0, y: 0, quality: 0, dx, dy, status: 'missing' }

    const pivot = { x: c.x + dx, y: c.y + dy }
    let search: Point
    if (pred) {
      lastDx = dx
      lastDy = dy
      search = { x: pred.x + dx, y: pred.y + dy }
    } else if (accepted >= 2 && dt > 0 && dt < 0.12) {
      // Kinematic fallback if whole-wheel texture is transiently occluded.
      const predAngle = lastAngle + rate * dt + 0.5 * Math.max(-200, Math.min(200, accel)) * dt * dt
      search = { x: pivot.x + orbit * Math.cos(predAngle), y: pivot.y - orbit * Math.sin(predAngle) }
    } else {
      return missing
    }

    const refNorm = Math.hypot(ref.du, ref.dv) || Math.hypot(ref.u, ref.v) || 1
    const refU = ref.du || ref.u
    const refV = ref.dv || ref.v
    const accelTerm = accepted >= 3 && dt > 0 && dt < 0.08 ? 0.5 * accel * dt * dt : 0

    const list = features(pixels, w, h, pivot, r, orbit, search, scratch)
      .map((candidate) => {
        const di = Math.hypot(candidate.x - search.x, candidate.y - search.y) / r
        const direction = Math.atan2(pivot.y - candidate.y, candidate.x - pivot.x)
        const err = direction - (lastAngle + rate * dt + accelTerm)
        const jump =
          accepted >= 2 && dt > 0 && dt < 0.06 ? Math.abs(Math.atan2(Math.sin(err), Math.cos(err))) : 0
        const candNorm = Math.hypot(candidate.du, candidate.dv) || 1
        const cosine = (refU * candidate.du + refV * candidate.dv) / (refNorm * candNorm)
        const size = candidate.mass / ref.mass
        const radial = Math.abs(Math.hypot(candidate.x - pivot.x, candidate.y - pivot.y) - orbit) / r
        const likelihood = Math.exp(
          -0.22 * Math.abs(Math.log(size)) - 1.65 * (1 - cosine) - 4 * di - 2 * radial,
        )
        return { candidate, likelihood, di, cosine, size, radial, direction, jump }
      })
      .filter((p) => p.di < 0.135 && p.cosine > 0.79 && p.size > 0.085 && p.size < 4 && p.radial < 0.11)
      .sort((a, b) => b.likelihood - a.likelihood)

    if (!list.length) return missing
    const { candidate, likelihood, di, direction, jump } = list[0]
    const ambiguous = list.length > 1 && list[1].likelihood > likelihood * 0.82
    const uncertain = ambiguous || di > 0.094 || jump > 0.26 || likelihood < 0.39
    if (!uncertain) {
      if (accepted > 0 && dt > 0) {
        const newRate = Math.atan2(Math.sin(direction - lastAngle), Math.cos(direction - lastAngle)) / dt
        if (accepted >= 2) {
          const instAccel = Math.max(-200, Math.min(200, (newRate - rate) / dt))
          accel = accepted === 2 ? instAccel * 0.5 : 0.65 * accel + 0.35 * instAccel
        }
        rate = newRate
      }
      lastAngle = direction
      time = t
      accepted++
    }
    return {
      t,
      x: candidate.x - dx,
      y: candidate.y - dy,
      rawX: candidate.x,
      rawY: candidate.y,
      dx,
      dy,
      quality: Math.min(1, likelihood),
      status: uncertain ? 'uncertain' : 'observed',
    }
  }
}
