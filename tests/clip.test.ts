import assert from 'node:assert/strict'
import test from 'node:test'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { Input, BufferSource, EncodedPacketSink, MP4 } from 'mediabunny'
import { markerTracker } from '../src/vision'
import { motion, type Sample } from '../src/physics'
import { defaults, demoSetup, calc, partI, schema, summarize, type Trial } from '../src/model'

test('calibration, excluded rows, mass counts, trial fit and JSON backup', () => {
  const sampleRows: Trial[] = Array.from({ length: 15 }, (_, i) => {
    const m = 0.06 + 0.02 * Math.floor(i / 3),
      g = 9.81,
      r = 0.01
    const alpha = (m * g * r - 0.00087) / (0.00185 + m * r * r) + [-0.014, 0.022, -0.008][i % 3]
    return {
      ...demoSetup,
      m,
      alpha,
      name: '试次 ' + (i + 1),
      id: 'trial-' + i,
      date: '',
      method: '录入',
      excluded: '',
      note: '',
    }
  })
  const { fit, done, pts } = summarize(sampleRows)
  assert.ok(fit && Math.abs(fit.slope - 0.00185) < 1e-6 && Math.abs(fit.intercept - 0.00087) < 1e-5)
  assert.equal(done, 5)
  assert.equal(pts.length, 15)
  const rows = sampleRows.map((r, i) => ({ ...r, excluded: i ? '' : 'release' }))
  const back = schema.parse(JSON.parse(JSON.stringify({ ...defaults, rows })))
  assert.equal(summarize(back.rows).done, 4)
  assert.equal(summarize(back.rows).pts.length, 14)
  assert.ok(!calc({ ...demoSetup, r: 0 }, 1))
  assert.ok(!calc(demoSetup, 1200))
  assert.ok(!calc({ ...demoSetup, ip: 0.01 }, 1))
  assert.ok(Number.isNaN(partI(defaults.parts[0])))
  assert.ok(Number.isNaN(partI({ name: 'bad', ro: 0.001, ri: 0.02, m: 0.1, d: 0 })))
})
test(
  'track every decoded frame in supplied H.264 sample with real PTS',
  { skip: !!spawnSync('ffmpeg', ['-version']).error },
  async (t) => {
    const file = 'public/flywheel.mp4'
    const input = new Input({ source: new BufferSource(await readFile(file)), formats: [MP4] })
    const track = await input.getPrimaryVideoTrack()
    assert.ok(track)
    const pts: number[] = []
    for await (const p of new EncodedPacketSink(track).packets(undefined, undefined, {
      metadataOnly: true,
    }))
      pts.push(Math.round(p.timestamp * 1e6) / 1e6)
    input.dispose()
    pts.sort((a, b) => a - b)
    assert.equal(pts.length, 181)
    const ff = spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        file,
        '-vf',
        'crop=544:544:368:48',
        '-pix_fmt',
        'rgba',
        '-f',
        'rawvideo',
        '-',
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    )
    const exit = once(ff, 'close')
    const center = { x: 272, y: 272 }
    const detect = markerTracker(544, 544, center, { x: 449, y: 143 })
    const points: Sample[] = [],
      frame = new Uint8ClampedArray(544 * 544 * 4)
    let n = 0
    for await (const chunk of ff.stdout) {
      let i = 0
      while (i < chunk.length) {
        const next = Math.min(frame.length - n, chunk.length - i)
        frame.set(chunk.subarray(i, i + next), n)
        i += next
        n += next
        if (n === frame.length) {
          const time = pts[points.length],
            p = detect(frame, time)
          points.push({ t: time, x: p?.x ?? 0, y: p?.y ?? 0, quality: p?.quality ?? 0 })
          n = 0
        }
      }
    }
    assert.equal((await exit)[0], 0)
    const m = motion(points, center, 1)
    t.diagnostic(
      JSON.stringify({
        frames: m.points.length,
        omega0: m.omega0,
        alpha: m.alpha,
        errorPercent: (100 * Math.abs(m.alpha - 4.8)) / 4.8,
        r2: m.r2,
      }),
    )
    assert.equal(m.points.length, pts.length)
    assert.ok(Math.abs(m.alpha - 4.8) / 4.8 < 0.02)
    assert.ok(Math.abs(m.omega0 - 1.8) < 0.02)
    assert.ok(m.r2 > 0.999)
  },
)
