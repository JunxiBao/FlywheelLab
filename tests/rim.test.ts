import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { detectRim } from '../src/rim'

function picture(w: number, h: number, gray: (x: number, y: number) => number) {
  const pixels = new Uint8ClampedArray(4 * w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = gray(x + 0.5, y + 0.5)
      pixels.set([v, v, v, 255], (y * w + x) * 4)
    }
  return pixels
}

test('selects partially obscured outer rim over the stronger inner ring', () => {
  const frame = picture(320, 480, (x, y) => {
    const d = Math.hypot(x - 185, y - 201)
    if (x < 119 && y < 250) return 60
    return d < 78 ? 12 : d < 115 ? 220 : 160
  })
  const rim = detectRim(frame, 320, 480)
  assert.ok(rim && Math.abs(rim.r - 115) < 2)
  assert.ok(Math.hypot(rim.x - 185, rim.y - 201) < 2 && rim.quality > 0.55)
})

test('selects a smaller wheel when the user marks its approximate center', () => {
  const frame = picture(500, 300, (x, y) =>
    Math.hypot(x - 137, y - 156) < 120 || Math.hypot(x - 382, y - 126) < 75 ? 20 : 200,
  )
  const rim = detectRim(frame, 500, 300, { x: 388, y: 130 })
  assert.ok(rim && Math.hypot(rim.x - 382, rim.y - 126) < 2 && Math.abs(rim.r - 75) < 2)
})

test('does not infer a rim on blank frames or straight edges', () => {
  assert.equal(detectRim(new Uint8ClampedArray(320 * 240 * 4), 320, 240), null)
  const frame = picture(320, 240, (x, y) => (x < 130 && y > 20 ? 60 : 220))
  assert.equal(detectRim(frame, 320, 240), null)
})

test('rejects dense unstructured noise', () => {
  let seed = 113
  const frame = picture(320, 480, () => {
    seed = (seed * 16807) % 2147483647
    return (255 * seed) / 2147483647
  })
  assert.equal(detectRim(frame, 320, 480), null)
})

test(
  'identifies the outer metal edge of the H.264 demo',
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
    const rim = detectRim(new Uint8ClampedArray(frame.stdout), 1280, 640)
    assert.ok(rim && Math.hypot(rim.x - 640, rim.y - 320) < 1 && Math.abs(rim.r - 273) < 1)
  },
)

test('achieves sub-pixel accuracy on noisy multi-scale circles', () => {
  let seed = 12345
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647 - 0.5
  }
  const frame = picture(1280, 640, (x, y) => {
    const d = Math.hypot(x - 640.3, y - 319.7)
    const t = Math.max(0, Math.min(1, 273.4 + 0.5 - d))
    return Math.max(0, Math.min(255, 50 + 160 * t + rand() * 45))
  })
  const rim = detectRim(frame, 1280, 640)
  assert.ok(rim)
  assert.ok(Math.hypot(rim.x - 640.3, rim.y - 319.7) < 0.25)
  assert.ok(Math.abs(rim.r - 273.4) < 0.25)
})
