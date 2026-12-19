export type Sample = { t: number; x: number; y: number; quality: number }

export type Motion = {
  points: { t: number; theta: number; omega: number; localOmega: number; residual: number }[]
  theta0: number
  omega0: number
  alpha: number
  alphaSE: number | null
  rmse: number
  r2: number
  warnings: string[]
  issues: string[]
}

function mean(values: number[]) {
  let sum = 0
  for (let i = 0; i < values.length; i++) sum += values[i]
  return sum / values.length
}

function sumSquares(values: number[]) {
  let sum = 0
  for (let i = 0; i < values.length; i++) sum += values[i] * values[i]
  return sum
}

function rSquared(values: number[], residuals: number[]) {
  const average = mean(values)
  let total = 0
  for (let i = 0; i < values.length; i++) {
    const d = values[i] - average
    total += d * d
  }
  // Constant observations give no evidence for the fitted trend.
  return total > 0 ? 1 - sumSquares(residuals) / total : 0
}

// Exact in-place Householder QR solver for the 3-column quadratic Vandermonde system
// b0 + b1 * u + b2 * u² ≈ y. Avoids squaring the design matrix's condition number.
function solveQuadraticQR(u: Float64Array, y: Float64Array, n: number) {
  if (n < 3) return null
  const c0 = new Float64Array(n)
  const c1 = new Float64Array(n)
  const c2 = new Float64Array(n)
  const rhs = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const ui = u[i]
    c0[i] = 1
    c1[i] = ui
    c2[i] = ui * ui
    rhs[i] = y[i]
  }
  const cols = [c0, c1, c2]
  const r00 = [0, 0, 0]
  const r01 = [0, 0, 0]
  const r02 = [0, 0, 0]
  const R = [r00, r01, r02]

  for (let k = 0; k < 3; k++) {
    const col = cols[k]
    let normSq = 0
    for (let i = k; i < n; i++) normSq += col[i] * col[i]
    const norm = Math.sqrt(normSq)
    if (!(norm > 1e-15)) return null
    const x0 = col[k]
    const rkk = x0 >= 0 ? -norm : norm
    const v0 = x0 - rkk
    col[k] = v0
    const beta = -1 / (rkk * v0)
    R[k][k] = rkk

    for (let j = k + 1; j < 3; j++) {
      const target = cols[j]
      let dot = 0
      for (let i = k; i < n; i++) dot += col[i] * target[i]
      const s = beta * dot
      for (let i = k; i < n; i++) target[i] -= s * col[i]
      R[k][j] = target[k]
    }

    let dot = 0
    for (let i = k; i < n; i++) dot += col[i] * rhs[i]
    const s = beta * dot
    for (let i = k; i < n; i++) rhs[i] -= s * col[i]
  }

  const r22 = Math.abs(R[2][2])
  if (!(r22 > 1e-15) || !(Math.abs(R[1][1]) > 1e-15) || !(Math.abs(R[0][0]) > 1e-15)) return null
  const b2 = rhs[2] / R[2][2]
  const b1 = (rhs[1] - R[1][2] * b2) / R[1][1]
  const b0 = (rhs[0] - R[0][1] * b1 - R[0][2] * b2) / R[0][0]
  if (!Number.isFinite(b0) || !Number.isFinite(b1) || !Number.isFinite(b2)) return null
  return { b0, b1, b2, r22 }
}

const localU = new Float64Array(7)
const localY = new Float64Array(7)

// Derivative of a local quadratic at the actual sample time (including at either endpoint),
// solved via Householder QR to remain well-conditioned on non-uniform time grids.
function localSlope(times: number[], angles: number[], i: number) {
  const l = Math.max(0, Math.min(i - 3, times.length - 7))
  const r = Math.min(l + 7, times.length)
  const width = times[r - 1] - times[l]
  if (!(width > 0)) return 0
  const m = r - l
  const ti = times[i]
  const ai = angles[i]
  for (let k = 0; k < m; k++) {
    localU[k] = (times[l + k] - ti) / width
    localY[k] = angles[l + k] - ai
  }
  const sol = solveQuadraticQR(localU, localY, m)
  // For an effectively singular time grid only the secant is resolved.
  if (!sol) return (angles[r - 1] - angles[l]) / width
  return sol.b1 / width
}

// Review prompts only. Never trim or refit the selected interval on the user's behalf.
function driveIssues(
  points: Motion['points'],
  alpha: number,
  alphaSE: number | null,
  rmse: number,
  sse: number,
) {
  const first = points[0],
    last = points[points.length - 1]
  const span = last.t - first.t
  const tailStart = last.t - 0.12 * span
  let low = first.theta,
    high = first.theta,
    rise = 0,
    fall = 0
  let tailLow = last.theta,
    tailHigh = last.theta,
    tailCount = 0
  let peak = 0,
    serial = 0
  for (let i = 0; i < points.length; i++) {
    const { theta, t, residual } = points[i]
    low = Math.min(low, theta)
    high = Math.max(high, theta)
    rise = Math.max(rise, theta - low)
    fall = Math.max(fall, high - theta)
    if (t >= tailStart) {
      tailLow = Math.min(tailLow, theta)
      tailHigh = Math.max(tailHigh, theta)
      tailCount++
    }
    peak = Math.max(peak, Math.abs(residual))
    if (i) serial += residual * points[i - 1].residual
  }
  const excursion = high - low
  if (excursion < 0.025) return ['转角过小，可能停转或标记未移动，请核对重物下落区间。']
  // Require substantial angular travel in both directions, not just one noisy velocity sign.
  if (Math.min(rise, fall) > Math.max(0.12, excursion * 0.035))
    return ['区间内疑似发生反向转动或跟踪跳变，请核对重物持续下落的部分。']
  if (tailCount >= 4 && tailHigh - tailLow < 0.018 * excursion)
    return ['区间末段可能已停转，请检查重物是否触地或绳子松脱。']
  if (alpha * (last.theta - first.theta) < 0 && Math.abs(alpha) > 2 * (alphaSE ?? 0))
    return ['飞轮整体减速，请核对是否选中了重物下落后的自由滑行区间。']
  // A high R² alone can hide persistent curvature in a long, multi-turn clip.
  if (peak > 0.35 || rmse > 0.1 || (rmse > 0.025 && serial > 0.55 * sse))
    return ['角度残差较大或持续偏离，可能存在非匀加速或跟踪误差，请复核拟合区间。']
  if (Math.abs(alpha) <= Math.max(1e-9 / (span * span), 2 * (alphaSE ?? 0)))
    return ['未能分辨出明确的角加速度，请确认重物在所选区间内持续下落并拉紧绳子。']
  return []
}

export function motion(samples: Sample[], center: { x: number; y: number }, slow: number): Motion {
  if (!Number.isFinite(slow) || slow <= 0) throw new Error('慢放倍数必须大于零。')
  if (![center.x, center.y].every(Number.isFinite)) throw new Error('请标定旋转中心。')
  if (samples.some((p) => !Number.isFinite(p.t))) throw new Error('存在无效的视频时间戳。')

  const sorted = [...samples].sort((a, b) => a.t - b.t || b.quality - a.quality)
  const valid: Sample[] = []
  let missing = 0
  let duplicates = 0
  for (const p of sorted) {
    if (
      ![p.quality, p.x, p.y].every(Number.isFinite) ||
      p.quality <= 0 ||
      (p.x === center.x && p.y === center.y)
    ) {
      missing++
    } else if (valid.at(-1)?.t === p.t) {
      duplicates++
    } else {
      valid.push(p)
    }
  }
  if (valid.length < 3) throw new Error('至少需要 3 个时间不同、标记可见的有效帧。')

  const warnings: string[] = []
  const issues: string[] = []
  if (missing) warnings.push(`有 ${missing} 帧标记缺失或位置无效，已跳过，请检查跨帧转角。`)
  if (duplicates) warnings.push('存在重复时间戳，每个时刻仅保留置信度最高的一帧。')
  if (valid.some((p) => p.quality < 0.5)) warnings.push('部分帧的跟踪置信度较低，请检查标记位置。')
  if (valid.length === 3) {
    const text = '仅 3 帧恰好确定一条抛物线，建议增加采样点以评估拟合。'
    warnings.push(text)
    issues.push(text)
  } else if (valid.length < 6) {
    issues.push('时间采样过少，难以区分起转、加速和停转阶段。')
  }

  const times = valid.map((p) => (p.t - sorted[0].t) / slow)
  const gaps = times
    .slice(1)
    .map((t, i) => t - times[i])
    .sort((a, b) => a - b)
  const medianGap = gaps[Math.floor((gaps.length - 1) / 2)]
  const maxGap = gaps[gaps.length - 1]
  if (maxGap > 1.75 * medianGap) {
    const text = '帧间隔存在较大空缺，请核对是否漏帧或漏计圈数。'
    warnings.push(text)
    if (maxGap > 2.5 * medianGap) issues.push(text)
  }

  // Invert the screen y-axis, then unwrap across ±π boundaries.
  // Across dropped-frame gaps or high-speed steps, extrapolate smoothly from prior kinematics
  // so multi-frame gaps spanning > π rad do not lose full revolutions.
  const raw = valid.map((p) => Math.atan2(center.y - p.y, p.x - center.x))
  const angles = [raw[0]]
  let nearHalfTurn = false
  for (let i = 1; i < raw.length; i++) {
    let pred = 0
    const dt = times[i] - times[i - 1]
    if (i >= 3 && dt > 0) {
      const dt1 = times[i - 1] - times[i - 2]
      const dt2 = times[i - 2] - times[i - 3]
      if (dt1 > 0 && dt2 > 0) {
        const w1 = (angles[i - 1] - angles[i - 2]) / dt1
        const w2 = (angles[i - 2] - angles[i - 3]) / dt2
        if (w1 * w2 > 0 && Math.abs(w1 - w2) < Math.max(2, 0.5 * Math.abs(w1))) {
          const aEst = (w1 - w2) / (0.5 * (dt1 + dt2))
          const cand = w1 * dt + 0.5 * aEst * dt * dt
          if (dt > 1.5 * medianGap || Math.abs(cand) > 0.55 * Math.PI) {
            pred = cand
          }
        }
      }
    } else if (i === 2 && dt > 1.5 * medianGap) {
      const dt1 = times[1] - times[0]
      if (dt1 > 0) {
        const cand = ((angles[1] - angles[0]) / dt1) * dt
        if (Math.abs(cand) > 0.55 * Math.PI) pred = cand
      }
    }
    const diff = raw[i] - (angles[i - 1] + pred)
    const step = pred + Math.atan2(Math.sin(diff), Math.cos(diff))
    if (Math.abs(step) >= 0.75 * Math.PI) nearHalfTurn = true
    angles.push(angles[i - 1] + step)
  }
  if (nearHalfTurn) {
    const text = '相邻有效帧转角接近半圈，有混叠风险，请增加采样帧率。'
    warnings.push(text)
    issues.push(text)
  }

  // Fit in centered normalized time u ∈ [-1, 1] via Householder QR (~5× better condition number than [0, 1]).
  const n = times.length
  const span = times[n - 1] - times[0]
  if (!Number.isFinite(span) || span <= 0) throw new Error('无法确定有效的采样时间范围。')
  const tMid = 0.5 * (times[0] + times[n - 1])
  const halfSpan = 0.5 * span
  const uVec = new Float64Array(n)
  const yVec = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    uVec[i] = (times[i] - tMid) / halfSpan
    yVec[i] = angles[i]
  }
  const sol = solveQuadraticQR(uVec, yVec, n)
  if (!sol) throw new Error('无法确定有效的采样时间范围。')

  const alpha = (2 * sol.b2) / (halfSpan * halfSpan)
  const omegaMid = sol.b1 / halfSpan
  const omega0 = omegaMid - alpha * tMid
  const theta0 = sol.b0 - omegaMid * tMid + 0.5 * alpha * tMid * tMid
  const points = times.map((t, i) => {
    const u = uVec[i]
    const fitted = sol.b0 + u * (sol.b1 + u * sol.b2)
    return {
      t,
      theta: angles[i],
      omega: omega0 + alpha * t,
      localOmega: localSlope(times, angles, i),
      residual: angles[i] - fitted,
    }
  })
  const residuals = points.map((p) => p.residual)
  const r2 = rSquared(angles, residuals)
  const sse = sumSquares(residuals)
  const rmse = Math.sqrt(sse / n)
  // Independent equal-variance angular noise: SE(b2) = residual SD / |R22|, SE(alpha) = 2 SE(b2) / halfSpan².
  const alphaSE =
    n > 3 ? (2 * Math.sqrt(sse / (n - 3))) / (halfSpan * halfSpan * sol.r22) : null
  if (r2 < 0.95) warnings.push('角位置与匀角加速度模型吻合度偏低，请复核追踪结果和驱动区间。')
  issues.push(...driveIssues(points, alpha, alphaSE, rmse, sse))
  return { points, theta0, omega0, alpha, alphaSE, rmse, r2, warnings, issues }
}

// Downward is positive. The guide pulley's equivalent mass Ip/Rp² accounts
// for the tension difference between the hanging side and the drive side.
export function forces(m: number, r: number, g: number, alpha: number, pulley = 0) {
  const a = r * Math.abs(alpha)
  const T = m * (g - a) - pulley * a
  return { a, T, tau: r * T }
}

export function regression(data: { x: number; y: number }[]) {
  const n = data.length
  if (n < 3) throw new Error('至少需要 3 组有效实验数据才能估计拟合标准误。')
  if (data.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
    throw new Error('角加速度和力矩必须是有效数值。')
  }
  let xMean = 0
  let yMean = 0
  for (let i = 0; i < n; i++) {
    xMean += data[i].x
    yMean += data[i].y
  }
  xMean /= n
  yMean /= n
  let sxx = 0
  let sxy = 0
  let sumX2 = 0
  const ys = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    const x = data[i].x
    const y = data[i].y
    ys[i] = y
    sumX2 += x * x
    const dx = x - xMean
    sxx += dx * dx
    sxy += dx * (y - yMean)
  }
  if (!Number.isFinite(sxx) || sxx <= Number.EPSILON * Number.EPSILON * sumX2 || data.every((p) => p.x === data[0].x)) {
    throw new Error('需要不同的角加速度才能确定拟合斜率。')
  }
  const slope = sxy / sxx
  const intercept = yMean - slope * xMean
  const residuals = data.map((p) => p.y - (slope * p.x + intercept))
  const variance = sumSquares(residuals) / (n - 2)
  return {
    slope,
    intercept,
    residuals,
    r2: rSquared(ys, residuals),
    seSlope: Math.sqrt(variance / sxx),
    seIntercept: Math.sqrt(variance * (1 / n + (xMean * xMean) / sxx)),
  }
}

export function inertia(m: number, ro: number, ri: number, d: number): number {
  return m * (0.5 * (ro * ro + ri * ri) + d * d)
}
