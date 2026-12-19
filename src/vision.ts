import type { Point } from './video'

export class VisionError extends Error {}

type Color = { u: number; v: number; chroma: number }
type Blob = Point & { area: number; quality: number }

const SQRT_075 = Math.sqrt(0.75)
const BUCKETS = 64
const INV_TWO_PI = 1 / (2 * Math.PI)

function wrapAngle(diff: number) {
  return Math.atan2(Math.sin(diff), Math.cos(diff))
}

// Project RGB onto the opponent plane perpendicular to grey. Direction is hue, length is chroma.
// First locate the highest-scoring core pixel, then robustly average its color-consistent neighborhood.
function calibrate(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  marker: Point,
  radius: number,
): Color {
  const reach = Math.max(3, Math.round(radius * 0.035))
  const y0 = Math.max(0, Math.floor(marker.y) - reach)
  const y1 = Math.min(height, Math.ceil(marker.y + reach))
  const x0 = Math.max(0, Math.floor(marker.x) - reach)
  const x1 = Math.min(width, Math.ceil(marker.x + reach))
  let best = 0
  let peakX = 0
  let peakY = 0
  let peakU = 0
  let peakV = 0
  let peakChroma = 0

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) << 2
      const r = pixels[i]
      const g = pixels[i + 1]
      const b = pixels[i + 2]
      const u = r - 0.5 * (g + b)
      const v = (g - b) * SQRT_075
      const chroma = Math.hypot(u, v)
      if (chroma <= 1e-6) continue
      const distance = Math.hypot(x + 0.5 - marker.x, y + 0.5 - marker.y)
      const score = chroma / (1 + (distance / reach) ** 2)
      if (score > best) {
        best = score
        peakX = x
        peakY = y
        peakU = u / chroma
        peakV = v / chroma
        peakChroma = chroma
      }
    }
  }
  if (peakChroma < 40) {
    throw new VisionError('起始帧的标记颜色不明显，请在起始帧点选鲜艳的彩色标记。')
  }

  // Robust chroma-weighted neighborhood average suppresses single-pixel compression/sensor noise.
  const patch = Math.max(2, Math.min(6, reach))
  const py0 = Math.max(0, peakY - patch)
  const py1 = Math.min(height - 1, peakY + patch)
  const px0 = Math.max(0, peakX - patch)
  const px1 = Math.min(width - 1, peakX + patch)
  const minPatchChroma = peakChroma * 0.45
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
      const u = r - 0.5 * (g + b)
      const v = (g - b) * SQRT_075
      const dot = u * peakU + v * peakV
      if (dot >= minPatchChroma && Math.abs(u * peakV - v * peakU) < dot * 0.404) {
        const c = Math.hypot(u, v)
        const w = c * c
        sumW += w
        sumU += w * (u / c)
        sumV += w * (v / c)
        sumC += w * c
      }
    }
  }
  if (sumW > 0) {
    const hu = sumU / sumW
    const hv = sumV / sumW
    const hNorm = Math.hypot(hu, hv)
    const meanChroma = sumC / sumW
    if (hNorm > 1e-6 && meanChroma >= 40) {
      return { u: hu / hNorm, v: hv / hNorm, chroma: meanChroma }
    }
  }
  return { u: peakU, v: peakV, chroma: peakChroma }
}

export function markerTracker(width: number, height: number, center: Point, marker: Point) {
  const radius = Math.hypot(marker.x - center.x, marker.y - center.y)
  const rMin2 = (0.78 * radius) ** 2
  const rMax2 = (1.22 * radius) ** 2
  const maxArea = Math.max(64, radius * radius * 0.16)

  // Partition annulus pixels into contiguous angular buckets for fast prediction-gated ROI search.
  const bucketCounts = new Int32Array(BUCKETS)
  const yLo = Math.max(0, Math.floor(center.y - 1.22 * radius - 1))
  const yHi = Math.min(height - 1, Math.ceil(center.y + 1.22 * radius + 1))
  const xLo = Math.max(0, Math.floor(center.x - 1.22 * radius - 1))
  const xHi = Math.min(width - 1, Math.ceil(center.x + 1.22 * radius + 1))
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
        const u = r - 0.5 * (g + bl)
        const v = (g - bl) * SQRT_075
        const chroma = u * cu + v * cv
        if (chroma >= threshold && Math.abs(u * cv - v * cu) < chroma * hueSlope) {
          const w = (chroma - rampFloor) * invRamp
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
        const radialError = Math.abs(Math.hypot(x - center.x, y - center.y) / radius - 1)
        const sizeError = baseline ? Math.abs(Math.log(area / baseline)) : 0
        if (radialError > maxRadialError || sizeError > maxSizeLog) continue
        const quality = Math.min(1, (weight / area) ** 0.5 * Math.exp(-2 * radialError - 0.35 * sizeError))
        let score = quality
        if (!last) {
          const distance = Math.hypot(marker.x - x, marker.y - y)
          if (distance > Math.max(5, radius * 0.12)) continue
          score *= Math.min(area, 30) / (1 + distance)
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
    color ??= calibrate(pixels, width, height, marker, radius)
    const primaryThreshold = Math.max(26, color.chroma * 0.3)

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
        // Fallback to remaining buckets if the marker jumped outside the tight sector.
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
      const rescueThreshold = Math.max(16, color.chroma * 0.14)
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
    if (!baseline) baseline = best.area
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
