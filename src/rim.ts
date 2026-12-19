type Point = { x: number; y: number }
type Rim = Point & { r: number; quality: number }

const RAYS = 160
const RAY_U = new Float64Array(RAYS)
const RAY_V = new Float64Array(RAYS)
for (let i = 0; i < RAYS; i++) {
  const a = (2 * Math.PI * i) / RAYS
  RAY_U[i] = Math.cos(a)
  RAY_V[i] = Math.sin(a)
}

/** Find an outer wheel in display pixels. Quality measures angular edge support. */
export function detectRim(pixels: Uint8ClampedArray, w: number, h: number, hint?: Point): Rim | null {
  if (Math.min(w, h) < 40 || pixels.length < w * h * 4) return null
  // Bound the voting grid. Average entire source blocks to suppress noise and aliasing.
  const scale = Math.ceil(Math.max(Math.min(w, h) / 420, Math.max(w, h) / 900))
  const W = Math.floor(w / scale)
  const H = Math.floor(h / scale)
  const size = W * H
  const minR = Math.max(10, Math.round(Math.min(W, H) * 0.12))
  const maxR = Math.floor(Math.min(W, H) * 0.54)
  const gray = new Float32Array(size)
  const tmp = new Float32Array(size)

  if (scale === 1) {
    for (let y = 0; y < H; y++) {
      let dst = y * W
      let p = y * w * 4
      for (let x = 0; x < W; x++, dst++, p += 4) {
        gray[dst] = (pixels[p] + 2 * pixels[p + 1] + pixels[p + 2]) * 0.25
      }
    }
  } else {
    const inv = 1 / (4 * scale * scale)
    for (let y = 0; y < H; y++) {
      const sy0 = scale * y
      for (let x = 0; x < W; x++) {
        const sx0 = scale * x
        let sum = 0
        for (let j = 0; j < scale; j++) {
          let p = 4 * ((sy0 + j) * w + sx0)
          for (let k = 0; k < scale; k++, p += 4) {
            sum += pixels[p] + 2 * pixels[p + 1] + pixels[p + 2]
          }
        }
        gray[y * W + x] = sum * inv
      }
    }
  }

  // Light separable binomial Gaussian smoothing suppresses sensor noise and improves gradient angles.
  const cw = scale === 1 ? 2 : 4
  const cNorm = 1 / (cw + 2)
  for (let y = 0; y < H; y++) {
    const row = y * W
    tmp[row] = gray[row]
    for (let x = 1; x < W - 1; x++) {
      tmp[row + x] = (gray[row + x - 1] + cw * gray[row + x] + gray[row + x + 1]) * cNorm
    }
    tmp[row + W - 1] = gray[row + W - 1]
  }
  for (let y = 1; y < H - 1; y++) {
    const row = y * W
    for (let x = 0; x < W; x++) {
      gray[row + x] = (tmp[row - W + x] + cw * tmp[row + x] + tmp[row + W + x]) * cNorm
    }
  }

  // Rotation-accurate Scharr operator ([3, 10, 3] / 16) for < 0.3° gradient normal error.
  const gx = new Float32Array(size)
  const gy = new Float32Array(size)
  const mag = new Float32Array(size)
  const gradGain = scale === 1 ? 0.75 : 5 / 6
  const edgeFloor = 9 * gradGain
  const normScale = 32 * gradGain
  const edgeScale = 24 * gradGain

  for (let y = 1; y < H - 1; y++) {
    const row = y * W
    for (let x = 1; x < W - 1; x++) {
      const i = row + x
      const dx =
        (10 * (gray[i + 1] - gray[i - 1]) +
          3 * (gray[i - W + 1] - gray[i - W - 1] + gray[i + W + 1] - gray[i + W - 1])) *
        0.0625
      const dy =
        (10 * (gray[i + W] - gray[i - W]) +
          3 * (gray[i + W - 1] - gray[i - W - 1] + gray[i + W + 1] - gray[i - W + 1])) *
        0.0625
      const m = Math.hypot(dx, dy)
      if (m < edgeFloor) continue
      gx[i] = dx
      gy[i] = dy
      mag[i] = m
    }
  }

  // Non-maximum suppression along the gradient normal + bounded step-2 Hough center voting.
  const votes = new Float32Array(size)
  const eps = 1e-9
  for (let y = 2; y < H - 2; y++) {
    const row = y * W
    for (let x = 2; x < W - 2; x++) {
      const i = row + x
      const m = mag[i]
      if (m === 0) continue
      const invM = 1 / m
      const ux = gx[i] * invM
      const uy = gy[i] * invM
      const nx = Math.round(ux)
      const ny = Math.round(uy)
      const m1 = mag[i + ny * W + nx]
      const m2 = mag[i - ny * W - nx]
      if (m < 0.94 * m1 || m < 0.94 * m2) continue
      const weight = m < normScale ? m / normScale : 1
      for (let sign = -1; sign <= 1; sign += 2) {
        const u = sign * ux
        const v = sign * uy
        let rLimit = maxR
        if (u > eps) rLimit = Math.min(rLimit, (W - 1 - x) / u)
        else if (u < -eps) rLimit = Math.min(rLimit, -x / u)
        if (v > eps) rLimit = Math.min(rLimit, (H - 1 - y) / v)
        else if (v < -eps) rLimit = Math.min(rLimit, -y / v)
        const rEnd = Math.floor(rLimit)
        if (rEnd < minR) continue
        let fx = x + u * minR + 0.5
        let fy = y + v * minR + 0.5
        const stepX = u * 2
        const stepY = v * 2
        for (let r = minR; r <= rEnd; r += 2) {
          const a = fx | 0
          const b = fy | 0
          votes[b * W + a] += weight
          fx += stepX
          fy += stepY
        }
      }
    }
  }

  // Separable 5×5 box filter over center votes.
  tmp.fill(0)
  for (let y = 0; y < H; y++) {
    const row = y * W
    for (let x = 2; x < W - 2; x++) {
      const k = row + x
      tmp[k] = votes[k - 2] + votes[k - 1] + votes[k] + votes[k + 1] + votes[k + 2]
    }
  }
  const scores = new Float32Array(size)
  for (let y = 2; y < H - 2; y++) {
    const row = y * W
    for (let x = 2; x < W - 2; x++) {
      const k = row + x
      scores[k] = tmp[k - 2 * W] + tmp[k - W] + tmp[k] + tmp[k + W] + tmp[k + 2 * W]
    }
  }

  const candidates: Point[] = []
  if (hint) candidates.push({ x: hint.x / scale, y: hint.y / scale })
  for (let n = 0; n < 8; n++) {
    let peak = 0
    for (let i = 0; i < size; i++) if (scores[i] > scores[peak]) peak = i
    if (!scores[peak]) break
    const x = peak % W
    const y = Math.floor(peak / W)
    candidates.push({ x: x + 0.5, y: y + 0.5 })
    const d = Math.max(5, Math.floor(minR / 2))
    for (let j = Math.max(0, y - d); j <= Math.min(H - 1, y + d); j++) {
      scores.fill(0, j * W + Math.max(0, x - d), j * W + Math.min(W, x + d + 1))
    }
  }

  function edgeFast(x: number, y: number, r: number, u: number, v: number) {
    const a = Math.floor(x + r * u)
    const b = Math.floor(y + r * v)
    if (a < 0 || b < 0 || a >= W || b >= H) return 0
    const i = b * W + a
    const normal = Math.abs(gx[i] * u + gy[i] * v)
    const tangent = Math.abs(gy[i] * u - gx[i] * v)
    return tangent < normal * 0.43 ? Math.min(1, normal / edgeScale) : 0
  }

  // Exact sub-pixel bilinear gradient evaluation at grid coordinate (px, py) where pixel (a, b) is centered at (a+0.5, b+0.5).
  // Returns unclamped aligned normal gradient magnitude (0 if tangent dominates or out of bounds).
  function edgeNormalBilinear(px: number, py: number, u: number, v: number) {
    const fx = px - 0.5
    const fy = py - 0.5
    if (fx < 0 || fy < 0 || fx >= W - 1 || fy >= H - 1) return 0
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
    const i00 = iy * W + ix
    const i10 = i00 + 1
    const i01 = i00 + W
    const i11 = i01 + 1
    const dx = w00 * gx[i00] + w10 * gx[i10] + w01 * gx[i01] + w11 * gx[i11]
    const dy = w00 * gy[i00] + w10 * gy[i10] + w01 * gy[i01] + w11 * gy[i11]
    const normal = Math.abs(dx * u + dy * v)
    const tangent = Math.abs(dy * u - dx * v)
    return tangent < normal * 0.43 ? normal : 0
  }

  function edgeBilinear(px: number, py: number, u: number, v: number) {
    const normal = edgeNormalBilinear(px, py, u, v)
    return normal > 0 ? Math.min(1, normal / edgeScale) : 0
  }

  const rayDelta = new Float64Array(RAYS)
  const rayBest = new Float64Array(RAYS)
  const profile = new Float64Array(25)

  // Fit radial residual = dx*cos(angle) + dy*sin(angle) + dr with soft-saturated sub-pixel peaks and Huber IRLS.
  function refine(x: number, y: number, r: number): Rim | null {
    let quality = 0
    const spans = [4, 2.5, 1.5, 1.5]
    for (let pass = 0; pass < spans.length; pass++) {
      const span = spans[pass]
      const steps = Math.round(span * 4) + 1 // step = 0.5
      let rawSupport = 0
      for (let k = 0; k < RAYS; k++) {
        const u = RAY_U[k]
        const v = RAY_V[k]
        let bestPeak = 0
        let bestRaw = 0
        let bestIdx = -1
        for (let idx = 0; idx < steps; idx++) {
          const d = -span + idx * 0.5
          const normal = edgeNormalBilinear(x + (r + d) * u, y + (r + d) * v, u, v)
          profile[idx] = normal
          // Strictly monotonic saturation: prevents bright adjacent bevels from stealing rays
          // while avoiding flat plateaus so sub-pixel peak localization stays unbiased.
          const peakScore = (normal / (normal + edgeScale)) / (1 + (d / span) ** 2)
          if (peakScore > bestPeak) {
            bestPeak = peakScore
            bestRaw = normal
            bestIdx = idx
          }
        }
        if (bestRaw <= 0 || bestIdx < 0) {
          rayBest[k] = 0
          rayDelta[k] = 0
          continue
        }
        let delta = -span + bestIdx * 0.5
        if (bestIdx > 0 && bestIdx < steps - 1) {
          const sL = profile[bestIdx - 1]
          const sM = profile[bestIdx]
          const sR = profile[bestIdx + 1]
          const denom = 2 * (2 * sM - sL - sR)
          if (denom > 1e-6) delta += 0.5 * Math.max(-0.5, Math.min(0.5, (sR - sL) / denom))
        }
        const capped = Math.min(1, bestRaw / edgeScale) / (1 + (delta / span) ** 2)
        rayBest[k] = capped
        rayDelta[k] = delta
        rawSupport += capped
      }
      quality = rawSupport / RAYS
      if (quality < 0.36) return null

      let dx = 0
      let dy = 0
      let dr = 0
      const irlsPasses = pass >= 2 ? 2 : 1
      for (let irls = 0; irls < irlsPasses; irls++) {
        let su = 0,
          sv = 0,
          sd = 0,
          suu = 0,
          svv = 0,
          suv = 0,
          sud = 0,
          svd = 0,
          s = 0
        for (let k = 0; k < RAYS; k++) {
          let w = rayBest[k]
          if (w <= 0) continue
          const u = RAY_U[k]
          const v = RAY_V[k]
          const delta = rayDelta[k]
          if (irls > 0) {
            const res = Math.abs(delta - (u * dx + v * dy + dr))
            if (res > 0.75) w *= 0.75 / res
          }
          s += w
          su += u * w
          sv += v * w
          sd += delta * w
          suu += u * u * w
          svv += v * v * w
          suv += u * v * w
          sud += u * delta * w
          svd += v * delta * w
        }
        if (s <= 1e-6) return null
        const a = suu - (su * su) / s
        const b = suv - (su * sv) / s
        const c = svv - (sv * sv) / s
        const e = sud - (su * sd) / s
        const f = svd - (sv * sd) / s
        const det = a * c - b * b
        if (det < 0.025 * s * s) return null
        dx = (c * e - b * f) / det
        dy = (a * f - b * e) / det
        dr = (sd - su * dx - sv * dy) / s
      }
      x += dx
      y += dy
      r += dr
      if (r < minR * 0.85 || r > maxR * 1.15) return null
    }
    if (quality < 0.49) return null
    // A search along each ray can collect coincidental peaks in noisy textures.
    // Demand stronger support than the same gradient test on nearby radii.
    let exact = 0
    let background = 0
    for (let k = 0; k < RAYS; k++) {
      const u = RAY_U[k]
      const v = RAY_V[k]
      exact += edgeBilinear(x + r * u, y + r * v, u, v)
      for (const d of [-8, -5, 5, 8]) {
        background += edgeBilinear(x + (r + d) * u, y + (r + d) * v, u, v)
      }
    }
    if (exact < 0.24 * RAYS + 0.2 * background) return null
    return { x: x * scale, y: y * scale, r: r * scale, quality }
  }

  const rims: Rim[] = []
  const support = new Float32Array(maxR + 2)
  const coarseRays = RAYS >> 1
  const dedupTol = 2 * scale
  for (const { x, y } of candidates) {
    support.fill(0)
    for (let k = 0; k < RAYS; k += 2) {
      const u = RAY_U[k]
      const v = RAY_V[k]
      for (let r = minR; r <= maxR; r++) support[r] += edgeFast(x, y, r, u, v)
    }
    for (let r = minR; r <= maxR; r++) {
      if (support[r] < coarseRays * 0.16 || support[r] < support[r - 1] || support[r] <= support[r + 1]) {
        continue
      }
      const rx = x * scale
      const ry = y * scale
      const rr = r * scale
      if (rims.some((p) => Math.hypot(p.x - rx, p.y - ry) < dedupTol && Math.abs(p.r - rr) < dedupTol)) {
        continue
      }
      const circle = refine(x, y, r)
      if (circle) rims.push(circle)
    }
  }
  const score = (p: Rim) =>
    (p.quality * Math.sqrt(p.r)) / (hint ? 1 + (4 * Math.hypot(p.x - hint.x, p.y - hint.y)) / p.r : 1)
  const best = rims.sort((a, b) => score(b) - score(a))[0]
  if (!best) return null
  // Spokes and high-contrast inner rings may be clearer than a partially hidden outer rim.
  // Ignore much weaker ghost circles barely outside the best circle's own edge width.
  return rims.reduce(
    (rim, p) =>
      p.r > rim.r &&
      Math.hypot(p.x - best.x, p.y - best.y) < 0.09 * p.r &&
      (p.r - rim.r >= 4 * scale || p.quality >= rim.quality * 0.85)
        ? p
        : rim,
    best,
  )
}
