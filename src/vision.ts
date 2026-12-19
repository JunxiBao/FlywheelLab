import type { Point } from './video'

export class VisionError extends Error {}

type Color = { u: number; v: number; chroma: number; bgU: number; bgV: number }
type Blob = Point & { area: number; quality: number; meanDu: number; meanDv: number }

const SQRT_075 = Math.sqrt(0.75)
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
  const rMin2 = (0.72 * initialRadius) ** 2
  const rMax2 = (1.28 * initialRadius) ** 2
  // Generous upper area cap so fast-spinning motion-blurred arcs (up to ~140°) are never rejected.
  const maxArea = Math.max(256, initialRadius * initialRadius * 0.75)

  // Precompute all annulus pixel indices once. Always scanning the full annulus ensures
  // long motion-blurred arcs are never sliced at an artificial sector boundary.
  const yLo = Math.max(0, Math.floor(center.y - 1.28 * initialRadius - 1))
  const yHi = Math.min(height - 1, Math.ceil(center.y + 1.28 * initialRadius + 1))
  const xLo = Math.max(0, Math.floor(center.x - 1.28 * initialRadius - 1))
  const xHi = Math.min(width - 1, Math.ceil(center.x + 1.28 * initialRadius + 1))
  const ringBuf = new Int32Array((yHi - yLo + 1) * (xHi - xLo + 1))
  let count = 0
  for (let y = yLo; y <= yHi; y++) {
    const dy = y + 0.5 - center.y
    const dy2 = dy * dy
    const row = y * width
    for (let x = xLo; x <= xHi; x++) {
      const dx = x + 0.5 - center.x
      const radial = dx * dx + dy2
      if (radial >= rMin2 && radial <= rMax2) ringBuf[count++] = row + x
    }
  }
  const ring = ringBuf.subarray(0, count)

  const mask = new Float32Array(width * height)
  const queue = new Int32Array(count)
  let seedColor: Color | undefined
  let color: Color | undefined
  let baseline = 0
  let missed = 0
  let last: { angle: number; t: number; velocity?: number; accel: number; dt: number; seen: number } | undefined

  function markAnnulus(pixels: Uint8ClampedArray, c: Color, threshold: number, hueSlope: number) {
    const cu = c.u
    const cv = c.v
    const bgU = c.bgU
    const bgV = c.bgV
    const rampFloor = threshold * 0.85
    const invRamp = 1 / Math.max(1, c.chroma - rampFloor)
    const clippedSlope = Math.max(hueSlope, 0.95)
    for (let k = 0; k < count; k++) {
      const index = ring[k]
      const i = index << 2
      const r = pixels[i]
      const g = pixels[i + 1]
      const bl = pixels[i + 2]
      const du = r - 0.5 * (g + bl) - bgU
      const dv = (g - bl) * SQRT_075 - bgV
      const proj = du * cu + dv * cv
      if (proj < threshold) continue
      const cross = Math.abs(du * cv - dv * cu)
      // Allow wider hue tolerance only for channel-clipped bright cores (e.g. red LED/sticker
      // clipping R=255 into orange-yellow) that still have strong chromatic projection.
      const clipped = (r >= 242 || g >= 242 || bl >= 242) && proj >= threshold * 1.15
      if (cross < proj * (clipped ? clippedSlope : hueSlope)) {
        // Keep dynamic range above 1.0 unclipped up to 3.0 so the bright marker core
        // dominates over dimmer motion-blur tails instead of flattening to a plateau.
        const w = (proj - rampFloor) * invRamp
        const boost = clipped ? 1.35 : 1
        const val = w * boost
        mask[index] = val >= 3 ? 3 : val <= 0.05 ? 0.05 : val
      }
    }
  }

  function extractBest(
    pixels: Uint8ClampedArray,
    c: Color,
    predicted: number,
    maxDeviation: number,
    maxRadialError: number,
    requireUnambiguous = false,
  ): Blob | null {
    let best: Blob | undefined
    let bestScore = 0
    let secondScore = 0
    const cx = center.x
    const cy = center.y
    const bgU = c.bgU
    const bgV = c.bgV

    for (let k = 0; k < count; k++) {
      const seed = ring[k]
      if (mask[seed] <= 0) continue
      // Eight-connected component. Negating marks enqueued pixels, zero marks visited.
      let weight = 0
      let angleWeight = 0
      let cosSum = 0
      let sinSum = 0
      let radSum = 0
      let duSum = 0
      let dvSum = 0
      let area = 1
      queue[0] = seed
      mask[seed] = -mask[seed]
      for (let j = 0; j < area; j++) {
        const idx = queue[j]
        const value = -mask[idx]
        mask[idx] = 0
        const y = (idx / width) | 0
        const x = idx - y * width
        const dx = x + 0.5 - cx
        const dy = y + 0.5 - cy
        const dist = Math.hypot(dx, dy)
        if (dist > 1e-6) {
          weight += value > 1 ? 1 : value
          // Cubic unclipped chroma weighting locks onto the bright physical marker head
          // under asymmetric comet-tail motion blur while staying exact on symmetric blobs.
          const aw = value * value * value
          angleWeight += aw
          cosSum += aw * (dx / dist)
          sinSum += aw * (dy / dist)
          radSum += aw * dist
          const pi = idx << 2
          const r = pixels[pi]
          const g = pixels[pi + 1]
          const b = pixels[pi + 2]
          duSum += aw * (r - 0.5 * (g + b) - bgU)
          dvSum += aw * ((g - b) * SQRT_075 - bgV)
        }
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
      if (area < 4 || area > maxArea || weight <= 0 || angleWeight <= 0) continue
      // Circular mean angle and mean orbit radius stay unbiased even for 90°–140° motion-blurred arcs
      // where a Cartesian centroid would pull significantly inward toward the axle.
      const resultant = Math.hypot(cosSum, sinSum) / angleWeight
      if (resultant < 0.22) continue
      const meanAngle = Math.atan2(sinSum, cosSum)
      const meanRadius = radSum / angleWeight
      const x = cx + meanRadius * Math.cos(meanAngle)
      const y = cy + meanRadius * Math.sin(meanAngle)
      const radialError = Math.abs(meanRadius / trackedRadius - 1)
      if (radialError > maxRadialError) continue
      // Allow up to 16× area growth under tangential motion blur, while still rejecting tiny specks (< 1/5).
      if (baseline && (area < baseline * 0.2 || area > baseline * 16)) continue
      const sizePenalty = baseline
        ? area >= baseline
          ? 0.12 * Math.log(area / baseline)
          : 0.35 * Math.log(baseline / area)
        : 0
      const quality = Math.min(1, Math.min(1, weight / area) ** 0.5 * Math.exp(-2 * radialError - sizePenalty))
      let score = quality
      if (!last) {
        const distance = Math.hypot(marker.x - x, marker.y - y)
        if (distance > Math.max(12, initialRadius * 0.16)) continue
        score *= Math.sqrt(Math.min(area, 400)) / (1 + distance / Math.max(8, initialRadius * 0.04))
      } else {
        const deviation = Math.abs(wrapAngle(meanAngle - predicted))
        if (last.velocity !== undefined && deviation > maxDeviation) continue
        if (requireUnambiguous && quality < 0.4) continue
        score /= 1 + deviation * 3.2
      }
      if (score > bestScore) {
        secondScore = bestScore
        bestScore = score
        best = {
          x,
          y,
          area,
          quality,
          meanDu: duSum / angleWeight,
          meanDv: dvSum / angleWeight,
        }
      } else if (score > secondScore) {
        secondScore = score
      }
    }
    if (!best) return null
    if (requireUnambiguous && secondScore > bestScore * 0.45) return null
    return best
  }

  return (pixels: Uint8ClampedArray, t: number): Blob | null => {
    if (!color) {
      seedColor = calibrate(pixels, width, height, center, marker, initialRadius)
      color = { ...seedColor }
    }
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

    // Tight angular gating on normal & short-gap frames so same-hue distractors during occlusion are rejected;
    // allow unambiguous global re-acquisition after 3+ consecutive misses (e.g., sharp reversal).
    const globalMode = missed >= 3
    markAnnulus(pixels, color, primaryThreshold, 0.445)
    let best = extractBest(pixels, color, predicted, 1.25, 0.18, false)

    // Unambiguous global recovery if local gate missed after a gap/reversal.
    if (!best && last && globalMode) {
      markAnnulus(pixels, color, primaryThreshold, 0.445)
      best = extractBest(pixels, color, predicted, Math.PI, 0.18, true)
    }

    // Motion-blur rescue pass: when very fast rotation smears chroma below the primary threshold,
    // lower the chroma floor inside a tighter hue/radial/angular acceptance gate.
    if (!best && last && last.velocity !== undefined && dt > 0) {
      const rescueThreshold = Math.max(14, color.chroma * 0.14)
      if (rescueThreshold < primaryThreshold) {
        markAnnulus(pixels, color, rescueThreshold, 0.364)
        best = extractBest(pixels, color, predicted, globalMode ? Math.PI : 0.85, 0.14, globalMode)
      }
    }

    if (!best) {
      if (!last) throw new VisionError('起始帧未找到独立彩色标记，请放大标记或重新定位。')
      missed++
      return null
    }
    const wasMissed = missed
    missed = 0
    if (!baseline) {
      baseline = best.area
      // Lock subsequent radial gating onto the marker's true detected orbit radius.
      trackedRadius = Math.hypot(best.x - center.x, best.y - center.y)
    }
    const angle = Math.atan2(best.y - center.y, best.x - center.x)
    const predDev = last ? Math.abs(wrapAngle(angle - predicted)) : 0

    // Gently adapt marker hue/chroma to follow exposure/lighting drift (e.g., red LED clipping
    // toward orange-yellow), strictly bounded within ±65° of the initial frame-0 seed hue so
    // differently colored distractors can never hijack the tracker.
    if (seedColor && best.quality > 0.45 && (wasMissed === 0 || predDev < 0.75)) {
      const bNorm = Math.hypot(best.meanDu, best.meanDv)
      if (bNorm > 24) {
        const bu = best.meanDu / bNorm
        const bv = best.meanDv / bNorm
        const nu = 0.88 * color.u + 0.12 * bu
        const nv = 0.88 * color.v + 0.12 * bv
        const nNorm = Math.hypot(nu, nv)
        if (nNorm > 1e-6) {
          const candU = nu / nNorm
          const candV = nv / nNorm
          // cos(65°) ≈ 0.4226
          if (candU * seedColor.u + candV * seedColor.v >= 0.4226) {
            color.u = candU
            color.v = candV
          }
        }
        color.chroma = Math.max(seedColor.chroma * 0.55, Math.min(seedColor.chroma * 1.4, 0.92 * color.chroma + 0.08 * bNorm))
      }
    }

    let velocity: number | undefined
    let accel = last?.accel ?? 0
    if (last && dt > 0) {
      const gapRatio = last.dt > 0 ? dt / last.dt : 1
      const abruptJump = last.velocity !== undefined && predDev > 0.95
      if (wasMissed >= 2 || gapRatio > 2.6 || abruptJump) {
        // Reset velocity after multi-frame gaps or abrupt reversals to prevent 2π aliasing loops.
        velocity = undefined
        accel = 0
      } else {
        const priorV = last.velocity ?? 0
        const delta = wrapAngle(angle - last.angle - priorV * dt)
        velocity = priorV + delta / dt
        if (last.velocity !== undefined) {
          const instAccel = Math.max(-250, Math.min(250, (velocity - last.velocity) / dt))
          accel = last.seen <= 2 ? instAccel * 0.5 : 0.65 * accel + 0.35 * instAccel
        }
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
