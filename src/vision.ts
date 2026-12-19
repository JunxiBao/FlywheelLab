import type { Point } from './video'

export class VisionError extends Error {}

type Color = { u: number; v: number; chroma: number; bgU: number; bgV: number }
type Blob = Point & { area: number; quality: number }

const SQRT_075 = Math.sqrt(0.75)
const BUCKETS = 64
const INV_TWO_PI = 1 / (2 * Math.PI)
const BG_SAMPLES = 120
const BG_COS = new Float64Array(BG_SAMPLES)
const BG_SIN = new Float64Array(BG_SAMPLES)
for (let i = 0; i < BG_SAMPLES; i++) {
  const a = (2 * Math.PI * i) / BG_SAMPLES
  BG_COS[i] = Math.cos(a)
  BG_SIN[i] = Math.sin(a)
}

function wrapAngle(diff: number) {
  return Math.atan2(Math.sin(diff), Math.cos(diff))
}

// Estimate the wheel's median opponent color along the marker's orbit so warm wooden
// or tinted wheels do not masquerade as colored markers.
function ringBackground(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  center: Point,
  radius: number,
) {
  const us = new Float32Array(BG_SAMPLES)
  const vs = new Float32Array(BG_SAMPLES)
  let n = 0
  for (let i = 0; i < BG_SAMPLES; i++) {
    const x = Math.floor(center.x + radius * BG_COS[i])
    const y = Math.floor(center.y + radius * BG_SIN[i])
    if (x >= 0 && x < width && y >= 0 && y < height) {
      const p = (y * width + x) << 2
      const r = pixels[p]
      const g = pixels[p + 1]
      const b = pixels[p + 2]
      us[n] = r - 0.5 * (g + b)
      vs[n] = (g - b) * SQRT_075
      n++
    }
  }
  if (n < 8) return { u: 0, v: 0 }
  const su = us.subarray(0, n).sort()
  const sv = vs.subarray(0, n).sort()
  const mid = n >> 1
  return { u: su[mid], v: sv[mid] }
}

// Project RGB onto the opponent plane perpendicular to grey, relative to the orbit's
// median background color. First locate the strongest contrasting core pixel near the click,
// then robustly average its color-consistent neighborhood.
function calibrate(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  center: Point,
  marker: Point,
  radius: number,
): Color {
  const bg = ringBackground(pixels, width, height, center, radius)
  const reach = Math.max(8, Math.round(radius * 0.075))
  const y0 = Math.max(0, Math.floor(marker.y) - reach)
  const y1 = Math.min(height, Math.ceil(marker.y + reach))
  const x0 = Math.max(0, Math.floor(marker.x) - reach)
  const x1 = Math.min(width, Math.ceil(marker.x + reach))
  const distScale = Math.max(4, reach * 0.65)
  let best = 0
  let peakX = 0
  let peakY = 0
  let peakU = 0
  let peakV = 0
  let peakContrast = 0
  let peakRaw = 0

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) << 2
      const r = pixels[i]
      const g = pixels[i + 1]
      const b = pixels[i + 2]
      const u = r - 0.5 * (g + b)
      const v = (g - b) * SQRT_075
      const du = u - bg.u
      const dv = v - bg.v
      const contrast = Math.hypot(du, dv)
      if (contrast < 24) continue
      const rawChroma = Math.hypot(u, v)
      if (Math.max(contrast, rawChroma) < 36) continue
      const distance = Math.hypot(x + 0.5 - marker.x, y + 0.5 - marker.y)
      const score = contrast / (1 + (distance / distScale) ** 2)
      if (score > best) {
        best = score
        peakX = x
        peakY = y
        peakU = du / contrast
        peakV = dv / contrast
        peakContrast = contrast
        peakRaw = rawChroma
      }
    }
  }
  if (peakContrast < 26 || Math.max(peakContrast, peakRaw) < 38) {
    throw new VisionError('起始帧的标记颜色不明显，请在起始帧点选鲜艳的彩色标记。')
  }

  // Robust contrast-weighted neighborhood average suppresses single-pixel compression/sensor noise.
  const patch = Math.max(2, Math.min(8, Math.round(reach * 0.5)))
  const py0 = Math.max(0, peakY - patch)
  const py1 = Math.min(height - 1, peakY + patch)
  const px0 = Math.max(0, peakX - patch)
  const px1 = Math.min(width - 1, peakX + patch)
  const minPatchContrast = peakContrast * 0.45
  let sumW = 0
  let sumU = 0
  let sumV = 0
  let sumC = 0
  for (let y = py0; y <= py1; y++) {
    for (let x = px0; x <= px1; x++) {
      const i = (y * width + x) << 2
      const r = pixels[i]
      const g = pixels[i + 1]
      const b = pixels[i + 2]
      const du = r - 0.5 * (g + b) - bg.u
      const dv = (g - b) * SQRT_075 - bg.v
      const dot = du * peakU + dv * peakV
      if (dot >= minPatchContrast && Math.abs(du * peakV - dv * peakU) < dot * 0.404) {
        const c = Math.hypot(du, dv)
        const w = c * c
        sumW += w
        sumU += w * (du / c)
        sumV += w * (dv / c)
        sumC += w * c
      }
    }
  }
  if (sumW > 0) {
    const hu = sumU / sumW
    const hv = sumV / sumW
    const hNorm = Math.hypot(hu, hv)
    const meanContrast = sumC / sumW
    if (hNorm > 1e-6 && meanContrast >= 26) {
      return { u: hu / hNorm, v: hv / hNorm, chroma: meanContrast, bgU: bg.u, bgV: bg.v }
    }
  }
  return { u: peakU, v: peakV, chroma: peakContrast, bgU: bg.u, bgV: bg.v }
}

export function markerTracker(width: number, height: number, center: Point, marker: Point) {
  const initialRadius = Math.hypot(marker.x - center.x, marker.y - center.y)
  let trackedRadius = initialRadius
  const rMin2 = (0.76 * initialRadius) ** 2
  const rMax2 = (1.24 * initialRadius) ** 2
  const maxArea = Math.max(64, initialRadius * initialRadius * 0.16)

  // Partition annulus pixels into contiguous angular buckets for fast prediction-gated ROI search.
  const bucketCounts = new Int32Array(BUCKETS)
  const yLo = Math.max(0, Math.floor(center.y - 1.24 * initialRadius - 1))
  const yHi = Math.min(height - 1, Math.ceil(center.y + 1.24 * initialRadius + 1))
  const xLo = Math.max(0, Math.floor(center.x - 1.24 * initialRadius - 1))
  const xHi = Math.min(width - 1, Math.ceil(center.x + 1.24 * initialRadius + 1))
  let count = 0

  for (let y = yLo; y <= yHi; y++) {
    const dy = y + 0.5 - center.y
    const dy2 = dy * dy
    for (let x = xLo; x <= xHi; x++) {
      const dx = x + 0.5 - center.x
      const radial = dx * dx + dy2
      if (radial >= rMin2 && radial <= rMax2) {
        const b = Math.floor((Math.atan2(dy, dx) + Math.PI) * INV_TWO_PI * BUCKETS) & (BUCKETS - 1)
        bucketCounts[b]++
        count++
      }
    }
  }

  const bucketStart = new Int32Array(BUCKETS + 1)
  for (let b = 0; b < BUCKETS; b++) bucketStart[b + 1] = bucketStart[b] + bucketCounts[b]
  const cursor = bucketStart.slice(0, BUCKETS)
  const ring = new Int32Array(count)
  for (let y = yLo; y <= yHi; y++) {
    const dy = y + 0.5 - center.y
    const dy2 = dy * dy
    const row = y * width
    for (let x = xLo; x <= xHi; x++) {
      const dx = x + 0.5 - center.x
      const radial = dx * dx + dy2
      if (radial >= rMin2 && radial <= rMax2) {
        const b = Math.floor((Math.atan2(dy, dx) + Math.PI) * INV_TWO_PI * BUCKETS) & (BUCKETS - 1)
        ring[cursor[b]++] = row + x
      }
    }
  }

  const mask = new Float32Array(width * height)
  const queue = new Int32Array(count)
  const bucketActive = new Uint8Array(BUCKETS)
  let color: Color | undefined
  let baseline = 0
  let last: { angle: number; t: number; velocity?: number; accel: number; dt: number; seen: number } | undefined

  function markBucketList(
    pixels: Uint8ClampedArray,
    buckets: number[],
    c: Color,
    threshold: number,
    hueSlope: number,
  ) {
    const cu = c.u
    const cv = c.v
    const bgU = c.bgU
    const bgV = c.bgV
    const rampFloor = threshold * 0.85
    const invRamp = 1 / Math.max(1, c.chroma - rampFloor)
    for (let bi = 0; bi < buckets.length; bi++) {
      const b = buckets[bi]
      const end = bucketStart[b + 1]
      for (let k = bucketStart[b]; k < end; k++) {
        const index = ring[k]
        const i = index << 2
        const r = pixels[i]
        const g = pixels[i + 1]
        const bl = pixels[i + 2]
        const du = r - 0.5 * (g + bl) - bgU
        const dv = (g - bl) * SQRT_075 - bgV
        const proj = du * cu + dv * cv
        if (proj >= threshold && Math.abs(du * cv - dv * cu) < proj * hueSlope) {
          const w = (proj - rampFloor) * invRamp
          mask[index] = w >= 1 ? 1 : w <= 0.05 ? 0.05 : w
        }
      }
    }
  }

  function extractBest(
    buckets: number[],
    predicted: number,
    maxDeviation: number,
    maxRadialError: number,
    maxSizeLog: number,
  ): { blob: Blob; score: number } | null {
    let best: Blob | undefined
    let bestScore = 0
    for (let bi = 0; bi < buckets.length; bi++) {
      const b = buckets[bi]
      const end = bucketStart[b + 1]
      for (let k = bucketStart[b]; k < end; k++) {
        const seed = ring[k]
        if (mask[seed] <= 0) continue
        // Eight-connected component. Negating marks enqueued pixels, zero marks visited.
        let weight = 0
        let wx = 0
        let wy = 0
        let area = 1
        queue[0] = seed
        mask[seed] = -mask[seed]
        for (let j = 0; j < area; j++) {
          const idx = queue[j]
          const value = -mask[idx]
          mask[idx] = 0
          const y = (idx / width) | 0
          const x = idx - y * width
          weight += value
          wx += (x + 0.5) * value
          wy += (y + 0.5) * value
          const ny0 = y > 0 ? y - 1 : 0
          const ny1 = y + 1 < height ? y + 1 : height - 1
          const nx0 = x > 0 ? x - 1 : 0
          const nx1 = x + 1 < width ? x + 1 : width - 1
          for (let ny = ny0; ny <= ny1; ny++) {
            const row = ny * width
            for (let nx = nx0; nx <= nx1; nx++) {
              const next = row + nx
              if (mask[next] > 0) {
                mask[next] = -mask[next]
                queue[area++] = next
              }
            }
          }
        }
        if (area < 4 || area > maxArea) continue
        const x = wx / weight
        const y = wy / weight
        const radialError = Math.abs(Math.hypot(x - center.x, y - center.y) / trackedRadius - 1)
        const sizeError = baseline ? Math.abs(Math.log(area / baseline)) : 0
        if (radialError > maxRadialError || sizeError > maxSizeLog) continue
        const quality = Math.min(1, (weight / area) ** 0.5 * Math.exp(-2 * radialError - 0.35 * sizeError))
        let score = quality
        if (!last) {
          const distance = Math.hypot(marker.x - x, marker.y - y)
          if (distance > Math.max(12, initialRadius * 0.16)) continue
          // Favor substantial marker blobs over tiny edge specks when the user clicks slightly off-center.
          score *= Math.sqrt(Math.min(area, 400)) / (1 + distance / Math.max(8, initialRadius * 0.04))
        } else {
          const deviation = Math.abs(wrapAngle(Math.atan2(y - center.y, x - center.x) - predicted))
          if (last.velocity !== undefined && deviation > maxDeviation) continue
          score /= 1 + deviation * 4
        }
        if (score > bestScore) {
          best = { x, y, area, quality }
          bestScore = score
        }
      }
    }
    return best ? { blob: best, score: bestScore } : null
  }

  const allBuckets = Array.from({ length: BUCKETS }, (_, i) => i)

  function sectorBuckets(centerAngle: number, halfWidthRad: number) {
    if (halfWidthRad >= Math.PI - 0.05) return allBuckets
    const norm = (((centerAngle + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
    const centerBucket = Math.floor(norm * INV_TWO_PI * BUCKETS) & (BUCKETS - 1)
    const span = Math.min(BUCKETS >> 1, Math.ceil(halfWidthRad * INV_TWO_PI * BUCKETS) + 1)
    const list: number[] = []
    bucketActive.fill(0)
    for (let d = -span; d <= span; d++) {
      const b = (centerBucket + d + BUCKETS) & (BUCKETS - 1)
      if (!bucketActive[b]) {
        bucketActive[b] = 1
        list.push(b)
      }
    }
    return list
  }

  return (pixels: Uint8ClampedArray, t: number): Blob | null => {
    color ??= calibrate(pixels, width, height, center, marker, initialRadius)
    const primaryThreshold = Math.max(22, color.chroma * 0.3)

    let predicted = 0
    let dt = 0
    if (last) {
      dt = t - last.t
      const gapRatio = last.dt > 0 ? dt / last.dt : 1
      const accelGain = last.seen >= 3 && gapRatio <= 2.5 ? 0.5 : 0
      const accelTerm = Math.max(-0.5, Math.min(0.5, accelGain * last.accel * dt * dt))
      predicted = last.angle + dt * (last.velocity ?? 0) + accelTerm
    }

    let best: Blob | undefined
    let sector: number[] | null = null
    if (last && last.velocity !== undefined && dt > 0) {
      const gateRad = Math.min(Math.PI, Math.max(0.55, Math.abs(last.velocity * dt) * 1.5 + 0.35))
      sector = sectorBuckets(predicted, gateRad)
      markBucketList(pixels, sector, color, primaryThreshold, 0.445)
      const hit = extractBest(sector, predicted, 1.25, 0.18, Math.log(5))
      if (hit) best = hit.blob
      if (!best && sector.length < BUCKETS) {
        const rest: number[] = []
        for (let b = 0; b < BUCKETS; b++) if (!bucketActive[b]) rest.push(b)
        markBucketList(pixels, rest, color, primaryThreshold, 0.445)
        const fallbackHit = extractBest(rest, predicted, 1.25, 0.18, Math.log(5))
        if (fallbackHit) best = fallbackHit.blob
      }
    } else {
      markBucketList(pixels, allBuckets, color, primaryThreshold, 0.445)
      const hit = extractBest(allBuckets, predicted, 1.25, 0.18, Math.log(5))
      if (hit) best = hit.blob
    }

    // Motion-blur rescue pass: when fast rotation smears chroma below the primary threshold,
    // search only the tight kinematic gate with a stricter hue/radial/angular acceptance test.
    if (!best && last && last.velocity !== undefined && dt > 0) {
      const rescueThreshold = Math.max(14, color.chroma * 0.14)
      if (rescueThreshold < primaryThreshold) {
        const rescueGate = Math.min(0.65, Math.max(0.32, Math.abs(last.velocity * dt) * 0.8 + 0.22))
        const rescueSector = sectorBuckets(predicted, rescueGate)
        markBucketList(pixels, rescueSector, color, rescueThreshold, 0.364)
        const hit = extractBest(rescueSector, predicted, 0.65, 0.13, Math.log(6))
        if (hit) best = hit.blob
      }
    }

    if (!best) {
      if (!last) throw new VisionError('起始帧未找到独立彩色标记，请放大标记或重新定位。')
      return null
    }
    if (!baseline) {
      baseline = best.area
      // Lock subsequent radial gating onto the marker's true detected orbit radius.
      trackedRadius = Math.hypot(best.x - center.x, best.y - center.y)
    }
    const angle = Math.atan2(best.y - center.y, best.x - center.x)
    let velocity: number | undefined
    let accel = last?.accel ?? 0
    if (last && dt > 0) {
      const priorV = last.velocity ?? 0
      const delta = wrapAngle(angle - last.angle - priorV * dt)
      velocity = priorV + delta / dt
      if (last.velocity !== undefined) {
        const instAccel = Math.max(-250, Math.min(250, (velocity - last.velocity) / dt))
        accel = last.seen <= 2 ? instAccel * 0.5 : 0.65 * accel + 0.35 * instAccel
      }
    }
    last = {
      angle,
      t,
      velocity,
      accel,
      dt: dt > 0 ? dt : (last?.dt ?? 0),
      seen: (last?.seen ?? 0) + 1,
    }
    return best
  }
}
