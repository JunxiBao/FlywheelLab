import test from 'node:test'
import assert from 'node:assert/strict'
import { markerTracker, VisionError } from '../src/vision'

const width = 128
const center = { x: 64, y: 64 }
const point = (angle: number) => ({
  x: center.x + 46 * Math.cos(angle),
  y: center.y + 46 * Math.sin(angle),
})

function image(angle?: number, distractor = false) {
  const pixels = new Uint8ClampedArray(width * width * 4)
  function draw(a: number, radius: number) {
    const p = point(a)
    for (let y = 0; y < width; y++)
      for (let x = 0; x < width; x++) {
        if ((x + 0.5 - p.x) ** 2 + (y + 0.5 - p.y) ** 2 < radius ** 2)
          pixels.set([252, 44, 67, 255], (y * width + x) * 4)
      }
  }
  if (angle !== undefined) draw(angle, 4)
  if (distractor) draw(angle === undefined ? 2 : angle + 2, 5)
  return pixels
}

test('tracks both directions across full turns with a second colored object and variable timestamps', () => {
  for (const direction of [-1, 1]) {
    const detect = markerTracker(width, width, center, { x: 109, y: 63 })
    for (let frame = 0; frame < 100; frame++) {
      const t = frame / 30 + (frame % 2) * 0.003
      const angle = direction * (t + t ** 2)
      const result = detect(image(angle, true), t)
      assert.ok(result && result.quality > 0 && result.quality <= 1)
      const target = point(angle)
      assert.ok(Math.hypot(result.x - target.x, result.y - target.y) < 0.5)
    }
  }
})

test('missing frames return no coordinates and tracking recovers after a gap', () => {
  const detect = markerTracker(width, width, center, point(0))
  assert.ok(detect(image(0), 0))
  assert.ok(detect(image(0.1), 0.1))
  assert.equal(detect(image(), 0.2), null)
  assert.equal(detect(image(undefined, true), 0.3), null)
  assert.ok(detect(image(0.4), 0.4))
})

test('rejects calibration on an unmarked region', () => {
  const detect = markerTracker(width, width, center, point(0))
  assert.throws(() => detect(image(1), 0), VisionError)
})

test('rescues motion-blurred markers during fast angular acceleration', () => {
  const w = 160
  const c = { x: 80, y: 80 }
  const r = 55
  const blurred = (angle: number, omega: number, exposure: number) => {
    const pixels = new Uint8ClampedArray(w * w * 4)
    const subs = 33
    for (let y = 0; y < w; y++)
      for (let x = 0; x < w; x++) {
        let hit = 0
        for (let s = 0; s < subs; s++) {
          const a = angle + (s / (subs - 1) - 0.5) * omega * exposure
          const mx = c.x + r * Math.cos(a)
          const my = c.y + r * Math.sin(a)
          if ((x + 0.5 - mx) ** 2 + (y + 0.5 - my) ** 2 < 4.2 ** 2) hit++
        }
        const f = hit / subs
        const i = 4 * (y * w + x)
        pixels[i] = 140 * (1 - f) + 250 * f
        pixels[i + 1] = 140 * (1 - f) + 50 * f
        pixels[i + 2] = 140 * (1 - f) + 70 * f
        pixels[i + 3] = 255
      }
    return pixels
  }
  const detect = markerTracker(w, w, c, { x: c.x + r, y: c.y })
  let tracked = 0
  for (let i = 0; i < 60; i++) {
    const t = i / 60
    const omega = 2 + 45 * t
    const angle = 2 * t + 0.5 * 45 * t * t
    const res = detect(blurred(angle, omega, 0.014), t)
    if (res) {
      tracked++
      const got = Math.atan2(res.y - c.y, res.x - c.x)
      const angErr = Math.abs(Math.atan2(Math.sin(got - angle), Math.cos(got - angle)))
      assert.ok(angErr < 0.025)
    }
  }
  assert.equal(tracked, 60)
})

test('calibrates and tracks a red marker on a warm wooden wheel despite off-center click and orange background', () => {
  const w = 220
  const c = { x: 110, y: 110 }
  const r = 82
  const render = (angle: number) => {
    const pixels = new Uint8ClampedArray(w * w * 4)
    const mx = c.x + r * Math.cos(angle)
    const my = c.y + r * Math.sin(angle)
    for (let y = 0; y < w; y++)
      for (let x = 0; x < w; x++) {
        const d = Math.hypot(x + 0.5 - c.x, y + 0.5 - c.y)
        let R = 40,
          G = 38,
          B = 36
        if (d < 92 && d > 68) {
          // Warm plywood rim (high raw chroma ~68!)
          R = 195
          G = 152
          B = 104
        } else if ((x + 0.5 - c.x) ** 2 + (y + 0.5 - (c.y - 52)) ** 2 < 24 ** 2) {
          // Orange object behind wheel
          R = 230
          G = 125
          B = 34
        }
        if ((x + 0.5 - mx) ** 2 + (y + 0.5 - my) ** 2 < 7 ** 2) {
          R = 185
          G = 18
          B = 14
        }
        const i = 4 * (y * w + x)
        pixels[i] = R
        pixels[i + 1] = G
        pixels[i + 2] = B
        pixels[i + 3] = 255
      }
    return pixels
  }
  // Click 10px off-center onto adjacent wood next to the red dot
  const startAngle = (5 * Math.PI) / 6
  const startPt = { x: c.x + r * Math.cos(startAngle) + 10, y: c.y + r * Math.sin(startAngle) }
  const detect = markerTracker(w, w, c, startPt)
  for (let i = 0; i < 30; i++) {
    const t = i / 60
    const a = startAngle + 2 * t + 4 * t * t
    const res = detect(render(a), t)
    assert.ok(res)
    const tx = c.x + r * Math.cos(a)
    const ty = c.y + r * Math.sin(a)
    assert.ok(Math.hypot(res.x - tx, res.y - ty) < 1.2)
  }
  // Clicking plain wood far from the red dot must still throw VisionError
  const plainWood = markerTracker(w, w, c, { x: c.x + r, y: c.y })
  assert.throws(() => plainWood(render(startAngle), 0), VisionError)
})

test('tracks long asymmetric comet-tail motion blur with clipped glowing core and recovers after reversal', () => {
  const w = 220
  const c = { x: 110, y: 110 }
  const r = 74
  const render = (angle: number, trailRad: number, glowMix = 0, blank = false) => {
    const pixels = new Uint8ClampedArray(w * w * 4)
    for (let y = 0; y < w; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x + 0.5 - c.x
        const dy = y + 0.5 - c.y
        const d = Math.hypot(dx, dy)
        const phi = Math.atan2(dy, dx)
        let R = 42,
          G = 42,
          B = 45
        if (!blank && Math.abs(d - r) < 8) {
          const diff = Math.atan2(Math.sin(phi - angle), Math.cos(phi - angle))
          const radial = Math.exp(-(((d - r) / 4.5) ** 2))
          const dir = trailRad >= 0 ? 1 : -1
          const tLen = Math.abs(trailRad)
          const along = diff * dir
          const head = Math.exp(-((diff / 0.09) ** 2))
          const tail = tLen > 0.05 && along > 0 && along < tLen ? 0.65 * (1 - along / tLen) : 0
          const mix = Math.min(1, Math.max(head, tail) * radial)
          if (mix > 0.03) {
            const hot = Math.min(1, head * glowMix)
            R = R * (1 - mix) + 254 * mix
            G = G * (1 - mix) + (48 + 140 * hot) * mix
            B = B * (1 - mix) + (40 + 45 * hot) * mix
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

  const start = 0.2
  const detect = markerTracker(w, w, c, { x: c.x + r * Math.cos(start), y: c.y + r * Math.sin(start) })
  let tracked = 0
  let postRevTracked = 0
  let cur = start
  for (let i = 0; i < 40; i++) {
    const t = i / 24
    let blank = false
    let trail = 0
    let glow = 0
    if (i < 20) {
      cur = start + 0.08 * i + 0.015 * i * i
      trail = i < 4 ? 0 : -Math.min(1.5, 0.1 * i)
      glow = Math.min(0.85, i * 0.05)
    } else if (i === 20) {
      blank = true
    } else {
      // Abrupt reversal in opposite direction
      cur -= 0.42
      trail = 0.45
      glow = 0.7
    }
    const res = detect(render(cur, trail, glow, blank), t)
    if (blank) {
      assert.equal(res, null)
      continue
    }
    if (res) {
      tracked++
      if (i > 20) postRevTracked++
      // Circular mean must preserve true orbit radius even under 85° curved blur
      const rad = Math.hypot(res.x - c.x, res.y - c.y)
      assert.ok(Math.abs(rad - r) < 3.5, `frame ${i} radius ${rad.toFixed(1)} drifted from ${r}`)
    }
  }
  assert.ok(tracked >= 34, `expected >= 34 tracked frames, got ${tracked}`)
  assert.ok(postRevTracked >= 15, `expected >= 15 post-reversal frames without loop, got ${postRevTracked}`)
})
