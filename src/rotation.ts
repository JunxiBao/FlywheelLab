import type { Point } from './video'
import { VisionError } from './vision'

// Circular cross-correlation in polar coordinates via radix-2 FFT with exact
// continuous trigonometric peak refinement. Fixed-anchor registration prevents
// accumulation of frame-to-frame drift while opponent chroma resolves opposite hues.
const N = 512
const HALF = N >> 1
const RAD = (Math.PI * 2) / N
const SQRT_075 = Math.sqrt(0.75)
const RINGS = [0.34, 0.43, 0.51, 0.59, 0.65, 0.76, 0.81, 0.85, 0.89, 0.93]
const RADIAL_STEPS = [-2, -1, 0, 1, 2]
const BANDS = RINGS.length * 3

// Precomputed unit circle and FFT tables (shared across instances, read-only).
const COS = new Float64Array(N)
const SIN = new Float64Array(N)
for (let j = 0; j < N; j++) {
  COS[j] = Math.cos(RAD * j)
  SIN[j] = Math.sin(RAD * j)
}

const BIT_REV = new Uint16Array(N)
for (let i = 0; i < N; i++) {
  let x = i
  let r = 0
  for (let b = 0; b < 9; b++) {
    r = (r << 1) | (x & 1)
    x >>= 1
  }
  BIT_REV[i] = r
}

// Smooth frequency-domain bandpass masks:
// - Luminance suppresses low-order stationary lighting gradients (k = 0..5) and Nyquist noise.
// - Opponent chroma (U, V) removes DC white-balance tint while preserving fundamental hue harmonics.
const LUM_FILTER = new Float64Array(HALF + 1)
const CHROMA_FILTER = new Float64Array(HALF + 1)
for (let k = 1; k <= HALF; k++) {
  const lp = 1 / (1 + (k / 140) ** 4)
  LUM_FILTER[k] = (1 - Math.exp(-((k / 6.5) ** 2))) * lp
  CHROMA_FILTER[k] = (1 - 0.45 * Math.exp(-((k / 1.8) ** 2))) * lp
}

const SETTLE_RAYS = 120
const SETTLE_U = new Float64Array(SETTLE_RAYS)
const SETTLE_V = new Float64Array(SETTLE_RAYS)
for (let k = 0; k < SETTLE_RAYS; k++) {
  const a = (2 * Math.PI * k) / SETTLE_RAYS
  SETTLE_U[k] = Math.cos(a)
  SETTLE_V[k] = Math.sin(a)
}

// In-place radix-2 Cooley-Tukey FFT (inverse = false for forward, true for inverse with 1/N scaling).
function fft(re: Float64Array, im: Float64Array, inverse: boolean) {
  for (let i = 0; i < N; i++) {
    const j = BIT_REV[i]
    if (j > i) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }
  const sign = inverse ? 1 : -1
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1
    const step = N / len
    for (let i = 0; i < N; i += len) {
      for (let j = 0, tw = 0; j < half; j++, tw += step) {
        const wr = COS[tw]
        const wi = sign * SIN[tw]
        const u = i + j
        const v = u + half
        const vr = re[v] * wr - im[v] * wi
        const vi = re[v] * wi + im[v] * wr
        re[v] = re[u] - vr
        im[v] = im[u] - vi
        re[u] += vr
        im[u] += vi
      }
    }
  }
  if (inverse) {
    const inv = 1 / N
    for (let i = 0; i < N; i++) {
      re[i] *= inv
      im[i] *= inv
    }
  }
}

type BandSpec = {
  re: Float64Array
  im: Float64Array
  weight: number
}
type Signature = BandSpec[]

function sampleLumBilinear(p: Uint8ClampedArray, width: number, height: number, fx: number, fy: number) {
  if (fx < 0 || fy < 0 || fx >= width - 1 || fy >= height - 1) return -1
  const ix = fx | 0
  const iy = fy | 0
  const ax = fx - ix
  const ay = fy - iy
  const w00 = (1 - ax) * (1 - ay)
  const w10 = ax * (1 - ay)
  const w01 = (1 - ax) * ay
  const w11 = ax * ay
  const i00 = (iy * width + ix) << 2
  const i10 = i00 + 4
  const i01 = i00 + (width << 2)
  const i11 = i01 + 4
  const l00 = p[i00] + 2 * p[i00 + 1] + p[i00 + 2]
  const l10 = p[i10] + 2 * p[i10 + 1] + p[i10 + 2]
  const l01 = p[i01] + 2 * p[i01 + 1] + p[i01 + 2]
  const l11 = p[i11] + 2 * p[i11 + 1] + p[i11 + 2]
  return 0.25 * (w00 * l00 + w10 * l10 + w01 * l01 + w11 * l11)
}

export function rotationTracker(width: number, height: number, center: Point, r: number, marker: Point) {
  const radius = Math.hypot(marker.x - center.x, marker.y - center.y)
  const initial = Math.atan2(center.y - marker.y, marker.x - center.x)
  if (radius < 4 || r < 12) throw new VisionError('参考点太靠近轴心。')

  const ringRadii = RINGS.map((frac) => RADIAL_STEPS.map((k) => r * (frac + k * 0.012)))

  // Reusable scratch buffers to eliminate per-frame heap allocations.
  const fftRe = new Float64Array(N)
  const fftIm = new Float64Array(N)
  const rawBands = Array.from({ length: BANDS }, () => new Float64Array(N))
  const reA = new Float64Array(HALF + 1)
  const imA = new Float64Array(HALF + 1)
  const reB = new Float64Array(HALF + 1)
  const imB = new Float64Array(HALF + 1)
  const activeIdx = new Int32Array(BANDS)
  const anchorCrossRe = new Float64Array(N)
  const anchorCrossIm = new Float64Array(N)
  const lastCrossRe = new Float64Array(N)
  const lastCrossIm = new Float64Array(N)
  const anchorSpecRe = new Float64Array(HALF + 1)
  const anchorSpecIm = new Float64Array(HALF + 1)
  const settleDelta = new Float64Array(SETTLE_RAYS)
  const settleWeight = new Float64Array(SETTLE_RAYS)
  const maxSpan = Math.max(4, Math.round(r * 0.045))
  const settleProfile = new Float64Array(2 * maxSpan + 1)

  const makeSlot = (): Signature =>
    Array.from({ length: BANDS }, () => ({
      re: new Float64Array(HALF + 1),
      im: new Float64Array(HALF + 1),
      weight: 0,
    }))
  const anchorSlot = makeSlot()
  const pingSlots: [Signature, Signature] = [makeSlot(), makeSlot()]
  let pingIdx = 0

  // Follow only translation of the rim, keeping the measured radius locked.
  // Bilinear sub-pixel radial peaks + polarity lock + Huber IRLS reject spokes and occlusions.
  let dx = 0
  let dy = 0
  let rimPolarity = 0

  function settle(p: Uint8ClampedArray, learnPolarity: boolean) {
    let signedSum = 0
    let absSum = 0
    for (let pass = 0; pass < 3; pass++) {
      const span = pass === 0 ? maxSpan : pass === 1 ? Math.min(maxSpan, 3) : 2
      const invSpan = 1 / span
      let count = 0
      let passSigned = 0
      let passAbs = 0
      for (let k = 0; k < SETTLE_RAYS; k++) {
        const u = SETTLE_U[k]
        const v = SETTLE_V[k]
        const bx = center.x + dx + u * r - 0.5
        const by = center.y + dy + v * r - 0.5
        let best = 0
        let bestIdx = -1
        let bestSigned = 0
        for (let idx = 0, d = -span; d <= span; d++, idx++) {
          const lIn = sampleLumBilinear(p, width, height, bx + u * (d - 1), by + v * (d - 1))
          const lOut = sampleLumBilinear(p, width, height, bx + u * (d + 1), by + v * (d + 1))
          if (lIn < 0 || lOut < 0) {
            settleProfile[idx] = 0
            continue
          }
          const diff = lIn - lOut
          if (rimPolarity !== 0 && diff * rimPolarity <= 0) {
            settleProfile[idx] = 0
            continue
          }
          const contrast = Math.abs(diff)
          settleProfile[idx] = contrast
          const nd = d * invSpan
          // Strictly monotonic saturation eliminates flat-top dead zones on high-contrast rims.
          const peakScore = (contrast / (contrast + 75)) / (1 + 2.5 * nd * nd)
          if (peakScore > best) {
            best = peakScore
            bestIdx = idx
            bestSigned = diff
          }
        }
        const bestContrast = bestIdx >= 0 ? settleProfile[bestIdx] : 0
        const bestNorm = bestContrast < 75 ? bestContrast / 75 : 1
        if (bestNorm < 0.12 || bestIdx < 0) {
          settleWeight[k] = 0
          continue
        }
        let delta = bestIdx - span
        if (bestIdx > 0 && bestIdx < 2 * span) {
          const sL = settleProfile[bestIdx - 1]
          const sM = settleProfile[bestIdx]
          const sR = settleProfile[bestIdx + 1]
          const denom = 2 * (2 * sM - sL - sR)
          if (denom > 1e-6) delta += Math.max(-0.5, Math.min(0.5, (sR - sL) / denom))
        }
        settleDelta[k] = delta
        settleWeight[k] = bestNorm / (1 + 2.5 * (delta * invSpan) ** 2)
        if (learnPolarity) {
          passSigned += bestSigned
          passAbs += Math.abs(bestSigned)
        }
        count++
      }
      if (count < 16) break
      if (learnPolarity) {
        signedSum = passSigned
        absSum = passAbs
      }
      let stepX = 0
      let stepY = 0
      for (let irls = 0; irls < (pass === 0 ? 1 : 2); irls++) {
        let xx = 0
        let xy = 0
        let yy = 0
        let ex = 0
        let ey = 0
        for (let k = 0; k < SETTLE_RAYS; k++) {
          let w = settleWeight[k]
          if (w <= 0) continue
          const u = SETTLE_U[k]
          const v = SETTLE_V[k]
          const delta = settleDelta[k]
          if (irls > 0) {
            const res = Math.abs(delta - (u * stepX + v * stepY))
            if (res > 1.2) w *= 1.2 / res
          }
          xx += u * u * w
          yy += v * v * w
          xy += u * v * w
          ex += u * delta * w
          ey += v * delta * w
        }
        const det = xx * yy - xy * xy
        if (det < 32) {
          stepX = 0
          stepY = 0
          break
        }
        stepX = (yy * ex - xy * ey) / det
        stepY = (xx * ey - xy * ex) / det
      }
      const nextX = dx + stepX
      const nextY = dy + stepY
      if (Math.hypot(nextX, nextY) > r * 0.15) break
      dx = nextX
      dy = nextY
      if (Math.hypot(stepX, stepY) < 0.04) break
    }
    if (learnPolarity && absSum > 0 && Math.abs(signedSum) > 0.55 * absSum) {
      rimPolarity = signedSum > 0 ? 1 : -1
    }
  }

  function writeBand(dst: BandSpec, re: Float64Array, im: Float64Array, isChroma: boolean) {
    const filter = isChroma ? CHROMA_FILTER : LUM_FILTER
    const outRe = dst.re
    const outIm = dst.im
    let energy = 0
    for (let k = 1; k < HALF; k++) {
      const h = filter[k]
      const rk = re[k] * h
      const ik = im[k] * h
      outRe[k] = rk
      outIm[k] = ik
      energy += 2 * (rk * rk + ik * ik)
    }
    const rHalf = re[HALF] * filter[HALF]
    outRe[HALF] = rHalf
    outIm[HALF] = 0
    outRe[0] = 0
    outIm[0] = 0
    energy += rHalf * rHalf
    // By Parseval's theorem, spatial energy = energy / N, spatial RMS = sqrt(energy) / N.
    const spatialNorm = Math.sqrt(energy / N)
    const strength = spatialNorm / Math.sqrt(N)
    const weight = Math.min(1, Math.max(0, (strength - 1.1) / 6)) * (isChroma ? 1.15 : 1)
    if (weight <= 0.001 || spatialNorm <= 1e-9) {
      dst.weight = 0
      return
    }
    const invNorm = 1 / spatialNorm
    for (let k = 1; k <= HALF; k++) {
      outRe[k] *= invNorm
      outIm[k] *= invNorm
    }
    dst.weight = weight
  }

  function signature(p: Uint8ClampedArray, target: Signature): Signature {
    const cx = center.x + dx - 0.5
    const cy = center.y + dy - 0.5
    const wMax = width - 1
    const hMax = height - 1
    const rowStride = width << 2
    let activeCount = 0

    for (let m = 0; m < RINGS.length; m++) {
      const radii = ringRadii[m]
      const lum = rawBands[m * 3]
      const chU = rawBands[m * 3 + 1]
      const chV = rawBands[m * 3 + 2]
      let minL = 1e9,
        maxL = -1e9
      let minU = 1e9,
        maxU = -1e9
      let minV = 1e9,
        maxV = -1e9
      for (let j = 0; j < N; j++) {
        const cos = COS[j]
        const negSin = -SIN[j]
        let rSum = 0
        let gSum = 0
        let bSum = 0
        let n = 0
        for (let k = 0; k < radii.length; k++) {
          const dist = radii[k]
          const fx = cx + dist * cos
          const fy = cy + dist * negSin
          if (fx < 0 || fy < 0 || fx >= wMax || fy >= hMax) continue
          const ix = fx | 0
          const iy = fy | 0
          const ax = fx - ix
          const ay = fy - iy
          const ox = 1 - ax
          const oy = 1 - ay
          const w00 = ox * oy
          const w10 = ax * oy
          const w01 = ox * ay
          const w11 = ax * ay
          const i00 = (iy * width + ix) << 2
          const i10 = i00 + 4
          const i01 = i00 + rowStride
          const i11 = i01 + 4
          rSum += w00 * p[i00] + w10 * p[i10] + w01 * p[i01] + w11 * p[i11]
          gSum += w00 * p[i00 + 1] + w10 * p[i10 + 1] + w01 * p[i01 + 1] + w11 * p[i11 + 1]
          bSum += w00 * p[i00 + 2] + w10 * p[i10 + 2] + w01 * p[i01 + 2] + w11 * p[i11 + 2]
          n++
        }
        if (n > 0) {
          const inv = 1 / n
          const R = rSum * inv
          const G = gSum * inv
          const B = bSum * inv
          const l = (R + 2 * G + B) * 0.25
          const u = R - 0.5 * (G + B)
          const v = (G - B) * SQRT_075
          lum[j] = l
          chU[j] = u
          chV[j] = v
          if (l < minL) minL = l
          if (l > maxL) maxL = l
          if (u < minU) minU = u
          if (u > maxU) maxU = u
          if (v < minV) minV = v
          if (v > maxV) maxV = v
        } else {
          lum[j] = 0
          chU[j] = 0
          chV[j] = 0
        }
      }
      const b0 = m * 3
      if (maxL - minL > 2.2) activeIdx[activeCount++] = b0
      else target[b0].weight = 0
      if (maxU - minU > 2.2) activeIdx[activeCount++] = b0 + 1
      else target[b0 + 1].weight = 0
      if (maxV - minV > 2.2) activeIdx[activeCount++] = b0 + 2
      else target[b0 + 2].weight = 0
    }

    // Pack pairs of active real bands into one complex FFT (skips flat achromatic chroma bands).
    for (let pIdx = 0; pIdx < activeCount; pIdx += 2) {
      const bA = activeIdx[pIdx]
      const hasB = pIdx + 1 < activeCount
      const bB = hasB ? activeIdx[pIdx + 1] : -1
      const a = rawBands[bA]
      if (hasB) {
        const c = rawBands[bB]
        for (let j = 0; j < N; j++) {
          fftRe[j] = a[j]
          fftIm[j] = c[j]
        }
      } else {
        for (let j = 0; j < N; j++) {
          fftRe[j] = a[j]
          fftIm[j] = 0
        }
      }
      fft(fftRe, fftIm, false)
      reA[0] = fftRe[0]
      imA[0] = 0
      reA[HALF] = fftRe[HALF]
      imA[HALF] = 0
      if (hasB) {
        reB[0] = fftIm[0]
        imB[0] = 0
        reB[HALF] = fftIm[HALF]
        imB[HALF] = 0
        for (let k = 1; k < HALF; k++) {
          const nk = N - k
          const zrk = fftRe[k]
          const zik = fftIm[k]
          const zrn = fftRe[nk]
          const zin = fftIm[nk]
          reA[k] = 0.5 * (zrk + zrn)
          imA[k] = 0.5 * (zik - zin)
          reB[k] = 0.5 * (zik + zin)
          imB[k] = 0.5 * (zrn - zrk)
        }
        writeBand(target[bA], reA, imA, bA % 3 !== 0)
        writeBand(target[bB], reB, imB, bB % 3 !== 0)
      } else {
        for (let k = 1; k < HALF; k++) {
          reA[k] = fftRe[k]
          imA[k] = fftIm[k]
        }
        writeBand(target[bA], reA, imA, bA % 3 !== 0)
      }
    }
    return target
  }

  function hasDetail(sig: Signature) {
    let w = 0
    for (let b = 0; b < sig.length; b++) w += sig[b].weight * sig[b].weight
    return w > 0.15
  }

  // Compute full N-point circular cross-correlation via one IFFT.
  // If phaseShiftRad != 0, shifts ref forward by phaseShiftRad before correlating (exact fractional alignment).
  function correlateAll(
    ref: Signature,
    now: Signature,
    outRe: Float64Array,
    outIm: Float64Array,
    phaseShiftRad: number,
    saveHalfRe?: Float64Array,
    saveHalfIm?: Float64Array,
  ) {
    let weights = 0
    outRe.fill(0)
    outIm.fill(0)
    for (let b = 0; b < BANDS; b++) {
      const w = ref[b].weight * now[b].weight
      if (w <= 0.001) continue
      weights += w
      const ar = ref[b].re
      const ai = ref[b].im
      const cr = now[b].re
      const ci = now[b].im
      for (let k = 1; k <= HALF; k++) {
        // conj(A[k]) * C[k] = (ar - i ai)(cr + i ci)
        outRe[k] += w * (ar[k] * cr[k] + ai[k] * ci[k])
        outIm[k] += w * (ar[k] * ci[k] - ai[k] * cr[k])
      }
    }
    if (weights <= 0.15) return false
    const invW = 1 / weights
    const applyShift = phaseShiftRad !== 0
    const cw = applyShift ? Math.cos(-phaseShiftRad) : 1
    const sw = applyShift ? Math.sin(-phaseShiftRad) : 0
    let ck = 1
    let sk = 0
    outRe[0] = 0
    outIm[0] = 0
    if (saveHalfRe && saveHalfIm) {
      saveHalfRe[0] = 0
      saveHalfIm[0] = 0
    }
    for (let k = 1; k < HALF; k++) {
      let rk = outRe[k] * invW
      let ik = outIm[k] * invW
      if (applyShift) {
        const nck = ck * cw - sk * sw
        const nsk = sk * cw + ck * sw
        ck = nck
        sk = nsk
        const sr = rk * ck - ik * sk
        const si = rk * sk + ik * ck
        rk = sr
        ik = si
      }
      outRe[k] = rk
      outIm[k] = ik
      outRe[N - k] = rk
      outIm[N - k] = -ik
      if (saveHalfRe && saveHalfIm) {
        saveHalfRe[k] = rk
        saveHalfIm[k] = ik
      }
    }
    let rHalf = outRe[HALF] * invW
    if (applyShift) rHalf *= Math.cos(-HALF * phaseShiftRad)
    outRe[HALF] = rHalf
    outIm[HALF] = 0
    if (saveHalfRe && saveHalfIm) {
      saveHalfRe[HALF] = rHalf
      saveHalfIm[HALF] = 0
    }
    fft(outRe, outIm, true)
    return true
  }

  // Exact continuous peak refinement on the band-limited trigonometric interpolant of R_anchor(s).
  function refineSubBin(bin: number, corrAnchor: Float64Array) {
    const left = corrAnchor[(bin - 1 + N) & (N - 1)]
    const mid = corrAnchor[bin & (N - 1)]
    const right = corrAnchor[(bin + 1) & (N - 1)]
    const denom = 2 * (2 * mid - left - right)
    const fallback = denom > 1e-6 ? Math.max(-0.8, Math.min(0.8, (right - left) / denom)) : 0
    let s = bin + fallback
    for (let iter = 0; iter < 4; iter++) {
      const w = RAD * s
      const cw = Math.cos(w)
      const sw = Math.sin(w)
      let ck = 1
      let sk = 0
      let d1 = 0
      let d2 = 0
      for (let k = 1; k < HALF; k++) {
        const nck = ck * cw - sk * sw
        const nsk = sk * cw + ck * sw
        ck = nck
        sk = nsk
        const re = anchorSpecRe[k]
        const im = anchorSpecIm[k]
        const prodRe = re * ck - im * sk
        const prodIm = re * sk + im * ck
        const kw = k * RAD
        d1 -= kw * prodIm
        d2 -= kw * kw * prodRe
      }
      if (!(d2 < -1e-9)) return bin + fallback
      const step = Math.max(-0.45, Math.min(0.45, -d1 / d2))
      s += step
      if (Math.abs(s - bin) > 0.85) return bin + fallback
      if (Math.abs(step) < 1e-5) break
    }
    return s
  }

  let anchor: Signature | undefined
  let last: Signature | undefined
  let angleRad = 0
  let lastTime = 0
  let omega = 0
  let accel = 0
  let seen = 0

  return (pixels: Uint8ClampedArray, t: number) => {
    settle(pixels, seen === 0)
    const target = !anchor ? anchorSlot : pingSlots[pingIdx]
    const now = signature(pixels, target)
    let quality = 1
    if (!anchor || !last) {
      if (!hasDetail(now)) throw new VisionError('轮面没有足够的明暗细节，请检查轮缘或改用手动逐帧。')
      anchor = now
    } else {
      const dt = t - lastTime
      if (!(dt > 0)) return null
      const okA = correlateAll(anchor, now, anchorCrossRe, anchorCrossIm, 0, anchorSpecRe, anchorSpecIm)
      if (!okA) {
        accel *= 0.5
        return null
      }
      const okL = correlateAll(last, now, lastCrossRe, lastCrossIm, angleRad)
      const accelTerm = seen >= 3 ? Math.max(-0.45, Math.min(0.45, 0.5 * accel * dt * dt)) : 0
      const predictedRad = angleRad + omega * dt + accelTerm
      const predictedBin = predictedRad / RAD
      const estimate = Math.round(predictedBin)
      const rangeRad =
        seen < 2
          ? Math.PI
          : Math.min(1.55, Math.max(0.44, Math.abs(omega * dt) * 0.7 + Math.abs(accelTerm) + 0.12))
      const range = Math.min(HALF, Math.ceil(rangeRad / RAD))
      let best = -Infinity
      let bin = estimate
      for (let i = estimate - range; i <= estimate + range; i++) {
        const idx = ((i % N) + N) % N
        const c = okL ? 0.72 * anchorCrossRe[idx] + 0.28 * lastCrossRe[idx] : anchorCrossRe[idx]
        const distRad = Math.abs(i - predictedBin) * RAD
        const penalty = seen < 2 ? 0.018 * distRad : 0.68 * distRad * distRad
        const v = c - penalty
        if (v > best) {
          bin = i
          best = v
        }
      }
      const idx = ((bin % N) + N) % N
      const mid = anchorCrossRe[idx]
      const combined = okL ? 0.72 * mid + 0.28 * lastCrossRe[idx] : mid
      quality = Math.min(1, Math.max(0, combined))
      if (quality < 0.19 || mid < 0.085) {
        accel *= 0.5
        return null
      }
      const refinedBin = refineSubBin(bin, anchorCrossRe)
      const measuredRad = refinedBin * RAD
      const newOmega = (measuredRad - angleRad) / dt
      if (seen >= 2) {
        const instAccel = Math.max(-200, Math.min(200, (newOmega - omega) / dt))
        accel = seen === 2 ? instAccel * 0.5 : 0.65 * accel + 0.35 * instAccel
      }
      omega = newOmega
      angleRad = measuredRad
      pingIdx ^= 1
    }
    seen++
    last = now
    lastTime = t
    const theta = initial + angleRad
    return {
      x: center.x + radius * Math.cos(theta),
      y: center.y - radius * Math.sin(theta),
      dx,
      dy,
      quality,
    }
  }
}
