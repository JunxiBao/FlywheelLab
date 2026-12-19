import test from 'node:test'
import assert from 'node:assert/strict'
import { hybridTracker } from '../src/hybrid'
import { rotationTracker } from '../src/rotation'

const W = 260
const c = { x: 130, y: 130 }
const R = 100

// Six-spoke wooden wheel with windows through which a static orange object and the table show,
// plus one red marker on the rim. Six-fold symmetry + non-rigid colorful background content is exactly
// what makes texture-only registration jump by 60 degrees.
function frame(theta: number, shakeX = 0, shakeY = 0) {
  const px = new Uint8ClampedArray(W * W * 4)
  const mx = c.x + shakeX + 0.84 * R * Math.cos(theta)
  const my = c.y + shakeY + 0.84 * R * Math.sin(theta)
  for (let y = 0; y < W; y++)
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - c.x - shakeX
      const dy = y + 0.5 - c.y - shakeY
      const d = Math.hypot(dx, dy)
      let col = [214, 192, 160]
      // static orange fruit behind the wheel (does not move with the wheel or the camera shake)
      if ((x - 150) ** 2 + (y - 80) ** 2 < 46 ** 2) col = [235, 130, 40]
      if (d < R) {
        const phi = Math.atan2(dy, dx) - theta
        const sector = ((((phi * 6) / (2 * Math.PI)) % 1) + 1) % 1
        const window = d > 0.24 * R && d < 0.82 * R && sector > 0.28 && sector < 0.72
        if (!window) col = d > 0.88 * R ? [170, 125, 80] : [196, 150, 100]
      }
      if ((x + 0.5 - mx) ** 2 + (y + 0.5 - my) ** 2 < 8 ** 2) col = [205, 20, 20]
      const i = (y * W + x) << 2
      px[i] = col[0]
      px[i + 1] = col[1]
      px[i + 2] = col[2]
      px[i + 3] = 255
    }
  return px
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

test('hybrid tracker keeps a symmetric wheel locked despite a static colorful object behind the spokes', () => {
  const start = -0.8
  const click = { x: c.x + 0.84 * R * Math.cos(start), y: c.y + 0.84 * R * Math.sin(start) }
  const hybrid = hybridTracker(W, W, c, R, click)
  const texture = rotationTracker(W, W, c, R, click)
  let worstHybrid = 0
  let worstTexture = 0
  for (let i = 0; i < 70; i++) {
    const t = i / 30
    const theta = start + 0.5 * 5 * t * t * 1.3 // up to ~9 rad/s
    const jx = Math.round(2 * Math.sin(i * 2.3))
    const jy = Math.round(2 * Math.cos(i * 1.7))
    const px = frame(theta, jx, jy)
    const h = hybrid(px, t)
    const r = texture(px, t)
    assert.ok(h, `frame ${i} hybrid should track`)
    const err = (p: { x: number; y: number }) => Math.abs(wrap(Math.atan2(p.y - c.y, p.x - c.x) - theta))
    worstHybrid = Math.max(worstHybrid, err(h))
    if (r) worstTexture = Math.max(worstTexture, err(r))
  }
  assert.ok(worstHybrid < 0.07, `hybrid worst error ${worstHybrid.toFixed(3)} rad`)
  // Informational: texture-only registration may alias here; the hybrid must never do so.
  void worstTexture
})

test('hybrid tracker starts exactly on the user click and works without any colored marker', () => {
  const px0 = new Uint8ClampedArray(W * W * 4)
  for (let y = 0; y < W; y++)
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - c.x
      const dy = y + 0.5 - c.y
      const d = Math.hypot(dx, dy)
      const phi = Math.atan2(dy, dx)
      const v = d < R ? 120 + 90 * Math.sin(3 * phi) * (d > 30 ? 1 : 0) + 40 * Math.cos(5 * phi + d / 9) : 30
      const i = (y * W + x) << 2
      px0[i] = px0[i + 1] = px0[i + 2] = Math.max(0, Math.min(255, v))
      px0[i + 3] = 255
    }
  const click = { x: c.x + 60, y: c.y }
  const hybrid = hybridTracker(W, W, c, R, click)
  const first = hybrid(px0, 0)!
  assert.ok(Math.hypot(first.x - click.x, first.y - click.y) < 1e-6)
})
