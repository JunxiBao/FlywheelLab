import assert from 'node:assert/strict'
import test from 'node:test'
import { forces, inertia, motion, regression, type Sample } from '../src/physics.ts'

const center = { x: 320, y: 240 }
function close(actual: number, expected: number, tolerance = 1e-10) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≠ ${expected}`)
}

function track(alpha: number, omega = 0, slow = 1): Sample[] {
  return Array.from({ length: 121 }, (_, i) => {
    // Variable frame intervals, a non-zero video start time and a non-zero starting angle.
    const t = i / 60 + (i % 2) / 1000
    const theta = 2.8 + omega * t + 0.5 * alpha * t * t
    return {
      t: 5 + slow * t,
      quality: 1,
      x: center.x + 100 * Math.cos(theta),
      y: center.y - 100 * Math.sin(theta),
    }
  })
}

for (const sign of [1, -1]) {
  test(`unwrapped ${sign > 0 ? 'CCW' : 'CW'} angle and velocity from a 4× slow-motion clip`, () => {
    const samples = track(10 * sign, 2 * sign, 4).reverse()
    const fit = motion(samples, center, 4)
    close(fit.alpha, sign * 10)
    close(fit.omega0, sign * 2)
    close(fit.theta0, 2.8)
    const end = fit.points.at(-1)!
    close(end.t, 2)
    close(end.theta, 2.8 + 24 * sign)
    close(end.omega, 22 * sign)
    for (const p of fit.points) close(p.localOmega, p.omega, 1e-8)
    close(end.residual, 0)
    close(fit.r2, 1)
    assert.deepEqual(fit.warnings, [])
    assert.deepEqual(fit.issues, [])
    assert.equal(samples[0].t, 13)
  })
}

test('lost frames keep the original clock and duplicate timestamps only count once', () => {
  const samples = track(4, 3)
  for (const i of [0, 1, 40, 41]) samples[i].quality = 0
  samples[5].quality = 0.3
  samples.push({ ...samples[6], quality: 0.2, x: 12 })
  const fit = motion(samples, center, 1)
  close(fit.points[0].t, 2 / 60)
  close(fit.theta0, 2.8)
  close(fit.omega0, 3)
  close(fit.alpha, 4)
  assert.equal(fit.points.length, 117)
  assert.match(fit.issues.join(' '), /漏帧/)
  for (const warning of ['置信度较低', '漏帧', '重复', '缺失']) {
    assert.ok(fit.warnings.some((w) => w.includes(warning)))
  }
})

test('near-half-turn steps trigger a sampling warning', () => {
  const fit = motion(track(0, 160), center, 1)
  assert.ok(fit.warnings.some((w) => w.includes('混叠')))
  assert.match(fit.issues.join(' '), /半圈/)
})

function recorded(theta: (t: number, i: number) => number, count = 121, dt = 1 / 60): Sample[] {
  return Array.from({ length: count }, (_, i) => {
    const t = i * dt, a = theta(t, i)
    return { t, quality: 1, x: center.x + 100 * Math.cos(a), y: center.y - 100 * Math.sin(a) }
  })
}

test('quadratic parameter SE uses n − 3 degrees of freedom and scales with time squared', () => {
  // This cubic contrast is orthogonal to 1, t and t². SSE = 20 × 0.01².
  const data = recorded((t, i) => 0.15 * t * t + [1, -3, 3, -1][i] * 0.01, 4, 1)
  const fit = motion(data, center, 1)
  close(fit.alpha, 0.30)
  close(fit.rmse, Math.sqrt(5) * 0.01)
  close(fit.alphaSE!, Math.sqrt(20) * 0.01)
  close(motion(data, center, 4).alphaSE!, fit.alphaSE! * 16)
  assert.match(fit.issues.join(' '), /采样/)
  assert.equal(motion(data.slice(0, 3), center, 1).alphaSE, null)
})

test('ordinary starts from rest with small angular noise are valid in either direction', () => {
  for (const sign of [-1, 1]) {
    const samples = recorded((t, i) => sign * t * t + Math.sin(i * 3) * 0.004)
    const fit = motion(samples, center, 1)
    assert.deepEqual(fit.issues, [])
    assert.equal(fit.points.length, samples.length)
  }
})

test('drive checks flag stops, reversals, coasting and systematic model error without trimming', () => {
  const cases: [(t: number) => number, RegExp][] = [
    () => 0,
    () => 1.23,
  ].map((fn) => [fn, /停转/])
  cases.push(
    [(t) => Math.min(t, 1.3) ** 2, /停转/],
    [(t) => t * (2 - t), /反向/],
    [(t) => 5 * t - t * t, /减速/],
    [(t) => 2 * t, /重物/],
    [(t) => 6 * t + t ** 3, /非匀加速/],
  )
  for (const [fn, risk] of cases) {
    const samples = recorded(fn)
    const fit = motion(samples, center, 1)
    assert.match(fit.issues.join(' '), risk)
    assert.equal(fit.points.length, samples.length)
  }
})

test('motion requires a valid time scale and three distinct usable frames', () => {
  const samples = track(5)
  assert.throws(() => motion(samples, center, 0), /慢放/)
  assert.throws(() => motion([samples[0], samples[0], samples[1]], center, 1), /3/)
  assert.throws(() => motion([samples[0], samples[1], { ...samples[2], quality: 0 }], center, 1), /3/)
})

test('annulus includes solid disk, ring and displaced axes', () => {
  close(inertia(2, 0.1, 0, 0), 0.01)
  close(inertia(2, 0.1, 0.1, 0), 0.02)
  close(inertia(2, 0.1, 0.05, 0.01), 0.0127)
})

test('drive tension uses acceleration magnitude and optional guide pulley correction', () => {
  const result = forces(0.1, 0.02, 9.8, -50)
  close(result.a, 1)
  close(result.T, 0.88)
  close(result.tau, 0.0176)
  close(forces(0.1, 0.02, 9.8, 50, 0.03).T, 0.85)
})

test('two independent sets of 5 masses × 3 trials recover inertia and friction', () => {
  const g = 9.81,
    r = 0.012,
    pulley = 0.03
  function experiment(I: number, friction: number) {
    const rows = Array.from({ length: 15 }, (_, i) => {
      const m = 0.025 * (1 + Math.floor(i / 3))
      const alpha = (m * g * r - friction) / (I + (m + pulley) * r * r)
      const measured = motion(track(alpha, (i % 3) * 0.01), center, 1)
      return { x: measured.alpha, y: forces(m, r, g, measured.alpha, pulley).tau }
    })
    return regression(rows)
  }
  const base = experiment(0.0005, 0.0008)
  const assembly = experiment(0.003, 0.001)
  close(base.slope, 0.0005)
  close(assembly.slope - base.slope, 0.0025)
  close(base.intercept, 0.0008)
  close(assembly.intercept, 0.001)
  close(assembly.r2, 1)
  assert.equal(assembly.residuals.length, 15)
})

test('OLS uses n − 2 residual degrees of freedom and signed residuals', () => {
  const fit = regression([
    { x: 1, y: 2 },
    { x: 2, y: 1 },
    { x: 3, y: 6 },
  ])
  close(fit.slope, 2)
  close(fit.intercept, -1)
  close(fit.r2, 4 / 7)
  close(fit.seSlope, Math.sqrt(3))
  close(fit.seIntercept, Math.sqrt(14))
  assert.deepEqual(fit.residuals, [1, -2, 1])
})

test('regression rejects insufficient, degenerate and non-finite inputs', () => {
  const row = { x: 0.1, y: 1 }
  assert.throws(() => regression([row, row]), /3/)
  assert.throws(() => regression([row, row, row]), /不同/)
  assert.throws(() => regression([row, row, { x: 2, y: NaN }]), /有效/)
})

test('kinematic phase unwrapping recovers exact turns across multi-frame gaps exceeding π rad', () => {
  const samples: Sample[] = Array.from({ length: 120 }, (_, i) => {
    const t = i / 60
    const theta = 35 * t + 0.5 * 20 * t * t
    const dropped = i >= 50 && i <= 54
    return {
      t,
      quality: dropped ? 0 : 1,
      x: center.x + 100 * Math.cos(theta),
      y: center.y - 100 * Math.sin(theta),
    }
  })
  const fit = motion(samples, center, 1)
  close(fit.alpha, 20, 1e-9)
  close(fit.omega0, 35, 1e-9)
  close(fit.rmse, 0, 1e-9)
  assert.ok(fit.warnings.some((w) => w.includes('漏帧')))
  assert.ok(fit.warnings.some((w) => w.includes('混叠')))
})
