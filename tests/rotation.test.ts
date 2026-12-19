import assert from 'node:assert/strict'
import test from 'node:test'
import { rotationTracker } from '../src/rotation'
import { motion, type Sample } from '../src/physics'

const width = 240,
  center = { x: 120, y: 120 },
  marker = { x: 196, y: 120 }
function frame(a: number, dx = 0, dy = 0, occlude = false) {
  const pixels = new Uint8ClampedArray(width * width * 4)
  for (let y = 0; y < width; y++)
    for (let x = 0; x < width; x++) {
      const u = x + 0.5 - center.x - dx,
        v = center.y + dy - y - 0.5
      const t = Math.atan2(v, u) - a,
        r = Math.hypot(u, v)
      const inside = r < 100 && (r > 67 || Math.cos(5 * t) > 0.91 || r < 26)
      const patch = r > 78 && r < 90 && Math.cos(t) > 0.994
      const value = occlude && x < 50 ? 90 : patch ? 92 : inside ? 186 : 70
      const idx = 4 * (y * width + x)
      pixels[idx] = pixels[idx + 1] = pixels[idx + 2] = value
      pixels[idx + 3] = 255
    }
  return pixels
}
test('texture registration follows achromatic spokes through pauses, camera movement and occlusion', () => {
  for (const sign of [1, -1]) {
    const detect = rotationTracker(width, width, center, 100, marker)
    const samples: Sample[] = []
    for (let i = 0; i < 80; i++) {
      const t = i / 60,
        angle = sign * Math.min(7, Math.max(0, (i - 10) * 0.12))
      const p = detect(frame(angle, Math.round(3 * Math.sin(i / 15)), 1, i > 20 && i < 45), t)
      assert.ok(p, 'could not resolve angle at ' + i)
      assert.ok(Math.abs(Math.hypot(p.x - center.x, p.y - center.y) - 76) < 1e-6)
      samples.push({ ...p, t })
    }
    const calc = motion(samples, center, 1)
    assert.ok(Math.abs(calc.points.at(-1)!.theta - sign * 7) < 0.04)
    assert.ok(Math.abs(calc.points[32].localOmega - sign * 7.2) < 0.5)
    assert.ok(Math.abs(calc.points[76].localOmega) < 0.25)
  }
})
test('texture registration rejects a featureless frame', () => {
  const detect = rotationTracker(width, width, center, 100, marker)
  assert.throws(() => detect(new Uint8ClampedArray(4 * width * width), 0), /明暗细节/)
})

test('opponent chroma disambiguates opposite-hue markers across large initial steps', () => {
  const dualHueFrame = (angle: number) => {
    const pixels = new Uint8ClampedArray(width * width * 4)
    for (let y = 0; y < width; y++)
      for (let x = 0; x < width; x++) {
        const dx = x + 0.5 - center.x
        const dy = center.y - y - 0.5
        const dist = Math.hypot(dx, dy)
        const t = Math.atan2(dy, dx) - angle
        let R = 40,
          G = 40,
          B = 40
        if (dist < 100) {
          R = G = B = 180
          if (dist > 70 && dist < 92 && Math.cos(t) > 0.96) {
            R = 230
            G = 70
            B = 70
          } else if (dist > 70 && dist < 92 && Math.cos(t - Math.PI) > 0.96) {
            R = 70
            G = 70
            B = 230
          }
        }
        const i = 4 * (y * width + x)
        pixels[i] = R
        pixels[i + 1] = G
        pixels[i + 2] = B
        pixels[i + 3] = 255
      }
    return pixels
  }
  const detect = rotationTracker(width, width, center, 100, { x: 200, y: 120 })
  const p0 = detect(dualHueFrame(0), 0)
  const p1 = detect(dualHueFrame(2.4), 1 / 60)
  assert.ok(p0 && p1)
  const th0 = Math.atan2(center.y - p0.y, p0.x - center.x)
  const th1 = Math.atan2(center.y - p1.y, p1.x - center.x)
  const diff = Math.atan2(Math.sin(th1 - th0), Math.cos(th1 - th0))
  assert.ok(Math.abs(diff - 2.4) < 0.01)
})

test('handles fast acceleration under sub-pixel camera shake and lighting gradients', () => {
  const shadedFrame = (a: number, ox: number, oy: number) => {
    const pixels = new Uint8ClampedArray(width * width * 4)
    for (let y = 0; y < width; y++)
      for (let x = 0; x < width; x++) {
        const u = x + 0.5 - center.x - ox
        const v = center.y + oy - y - 0.5
        const t = Math.atan2(v, u) - a
        const r = Math.hypot(u, v)
        const inside = r < 100 && (r > 67 || Math.cos(5 * t) > 0.91 || r < 26)
        const patch = r > 78 && r < 90 && Math.cos(t) > 0.994
        const shade = 1 + (0.25 * (x - 120)) / 120
        const value = Math.max(0, Math.min(255, (patch ? 92 : inside ? 186 : 60) * shade))
        const i = 4 * (y * width + x)
        pixels[i] = pixels[i + 1] = pixels[i + 2] = value
        pixels[i + 3] = 255
      }
    return pixels
  }
  const detect = rotationTracker(width, width, center, 100, marker)
  const samples: Sample[] = []
  for (let i = 0; i < 60; i++) {
    const t = i / 60
    const a = 1.0 * t + 0.5 * 25 * t * t
    const p = detect(shadedFrame(a, 2.5 * Math.sin(i * 0.23), 1.8 * Math.cos(i * 0.17)), t)
    assert.ok(p)
    samples.push({ ...p, t })
  }
  const calc = motion(samples, center, 1)
  assert.ok(Math.abs(calc.alpha - 25) < 0.08)
  assert.ok(calc.rmse < 0.005)
})

test('follows a comet-blurred colored dot on smooth brushed metal despite stationary specular sheen and reversal', () => {
  const w = 240
  const c = { x: 120, y: 120 }
  const rimR = 100
  const dotR = 67 // inside former 0.65..0.76 blind spot
  const render = (angle: number, trailRad: number, blankDot = false) => {
    const pixels = new Uint8ClampedArray(w * w * 4)
    for (let y = 0; y < w; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x + 0.5 - c.x
        const dy = c.y - (y + 0.5)
        const d = Math.hypot(dx, dy)
        const phi = Math.atan2(dy, dx)
        let R = 48,
          G = 48,
          B = 50
        if (d < rimR) {
          // Strong stationary horizontal butterfly brushed-metal sheen (does not rotate!)
          const sheen = 58 + 52 * Math.cos(2 * phi) ** 2 + 12 * Math.cos(4 * phi)
          R = G = B = Math.max(0, Math.min(255, sheen))
        }
        if (!blankDot && Math.abs(d - dotR) < 9) {
          const rawDiff = Math.atan2(Math.sin(phi - angle), Math.cos(phi - angle))
          const radialFalloff = Math.exp(-(((d - dotR) / 5.2) ** 2))
          // Bright head at rawDiff = 0; comet tail extends in +trailRad direction
          const dir = trailRad >= 0 ? 1 : -1
          const tLen = Math.abs(trailRad)
          const along = rawDiff * dir
          let intensity = Math.exp(-((rawDiff / 0.1) ** 2))
          if (tLen > 0.05 && along > 0 && along < tLen) {
            intensity = Math.max(intensity, 0.78 * (1 - along / tLen))
          }
          const mix = Math.min(1, intensity * radialFalloff)
          if (mix > 0.02) {
            R = R * (1 - mix) + 252 * mix
            G = G * (1 - mix) + 60 * mix
            B = B * (1 - mix) + 45 * mix
          }
        }
        const i = (y * w + x) << 2
        pixels[i] = R
        pixels[i + 1] = G
        pixels[i + 2] = B
        pixels[i + 3] = 255
      }
    }
    return pixels
  }

  // Test with default 12-o'clock reference point (NOT on the red dot!)
  const ref12 = { x: c.x, y: c.y - 84 }
  const detect = rotationTracker(w, w, c, rimR, ref12)
  const startAngle = 0.4
  const angles: number[] = []
  const trails: number[] = []
  // 20 frames accelerating CW with long 1.3 rad comet tail, 1 blank-dot frame, 15 frames reversing CCW
  for (let i = 0; i < 20; i++) {
    const t = i / 24
    angles.push(startAngle - 3 * t - 20 * t * t)
    trails.push(i < 5 ? 0 : Math.min(1.35, 0.12 * i))
  }
  angles.push(angles[angles.length - 1] - 0.5)
  trails.push(0)
  for (let i = 1; i <= 15; i++) {
    angles.push(angles[19] + 0.45 * i)
    trails.push(-0.4)
  }

  let validAfterReversal = 0
  for (let i = 0; i < angles.length; i++) {
    const res = detect(render(angles[i], trails[i], i === 20), i / 24)
    if (i === 20) continue
    assert.ok(res, `frame ${i} should track`)
    const got = Math.atan2(c.y - res.y, res.x - c.x) - Math.PI / 2
    const expected = angles[i] - startAngle
    const err = Math.abs(Math.atan2(Math.sin(got - expected), Math.cos(got - expected)))
    assert.ok(err < 0.16, `frame ${i} error ${err.toFixed(3)} rad too large`)
    if (i > 20) validAfterReversal++
  }
  assert.equal(validAfterReversal, 15)
})
