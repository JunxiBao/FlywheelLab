import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { featureTracker, suggestFeature } from '../src/feature'
import { motion } from '../src/physics'

const w = 240
const c = { x: 120, y: 120 }
const rimR = 100

function syntheticWheel(angle: number, dx = 0, dy = 0, tintR = 0, tintB = 0) {
  const pixels = new Uint8ClampedArray(w * w * 4)
  for (let y = 0; y < w; y++)
    for (let x = 0; x < w; x++) {
      const u = x + 0.5 - c.x - dx
      const v = c.y + dy - y - 0.5
      const r = Math.hypot(u, v)
      const t = Math.atan2(v, u) - angle
      const i = 4 * (y * w + x)
      let R = 45,
        G = 45,
        B = 45
      if (r < rimR) {
        const spoke = r < 66 && Math.cos(5 * t) > 0.9
        const base = spoke ? 130 : 195
        R = base + tintR
        G = base
        B = base + tintB
        const mx = 80 * Math.cos(angle)
        const my = 80 * Math.sin(angle)
        if ((u - mx) ** 2 + (v - my) ** 2 < 7.5 ** 2) {
          R = 35 + tintR
          G = 235
          B = 180 + tintB
        }
      }
      pixels[i] = Math.max(0, Math.min(255, R))
      pixels[i + 1] = Math.max(0, Math.min(255, G))
      pixels[i + 2] = Math.max(0, Math.min(255, B))
      pixels[i + 3] = 255
    }
  return pixels
}

test('suggestFeature locates a wheel-face color blob and featureTracker follows it under drift and tint shift', () => {
  const first = syntheticWheel(0.4)
  const seed = suggestFeature(first, w, w, c, rimR)
  assert.ok(seed)
  const trueX = c.x + 80 * Math.cos(0.4)
  const trueY = c.y - 80 * Math.sin(0.4)
  assert.ok(Math.hypot(seed.x - trueX, seed.y - trueY) < 1.5)

  const detect = featureTracker(w, w, c, rimR, seed)
  const samples = []
  for (let i = 0; i < 45; i++) {
    const t = i / 60
    const a = 0.4 + 2 * t + 0.5 * 14 * t * t
    const dx = 2 * Math.sin(i * 0.2)
    const dy = 1.5 * Math.cos(i * 0.15)
    const sample = detect(syntheticWheel(a, dx, dy, i * 0.3, -i * 0.2), t)
    assert.equal(sample.status, 'observed')
    samples.push(sample)
  }
  const fit = motion(samples, c, 1)
  assert.ok(Math.abs(fit.alpha - 14) < 0.08)
  assert.ok(fit.rmse < 0.005)
})

test(
  'suggestFeature finds the mint marker on the H.264 demo frame',
  { skip: !!spawnSync('ffmpeg', ['-version']).error },
  () => {
    const frame = spawnSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        'public/flywheel.mp4',
        '-frames:v',
        '1',
        '-pix_fmt',
        'rgba',
        '-f',
        'rawvideo',
        '-',
      ],
      { maxBuffer: 4 * 1280 * 640 },
    )
    assert.equal(frame.status, 0)
    const seed = suggestFeature(new Uint8ClampedArray(frame.stdout), 1280, 640, { x: 640, y: 320 }, 273)
    assert.ok(seed && Math.hypot(seed.x - 817, seed.y - 191) < 2)
  },
)
