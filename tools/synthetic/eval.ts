import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { markerTracker } from '../../src/vision.ts'
import { rotationTracker } from '../../src/rotation.ts'
import { hybridTracker } from '../../src/hybrid.ts'
import { detectRim } from '../../src/rim.ts'
import { motion } from '../../src/physics.ts'

const dir = new URL('./videos', import.meta.url).pathname
const only = process.argv.slice(2)
const names = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.replace('.json', ''))
  .filter((n) => !only.length || only.some((o) => n.startsWith(o)))
  .sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1)))

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const deg = (r: number) => (r * 180) / Math.PI

function stats(errs: number[]) {
  if (!errs.length) return 'n/a'
  const s = [...errs].sort((a, b) => a - b)
  const mean = s.reduce((a, b) => a + b, 0) / s.length
  return `mean ${mean.toFixed(2)}° p95 ${s[Math.floor(s.length * 0.95)].toFixed(2)}° max ${s[s.length - 1].toFixed(2)}°`
}

for (const name of names) {
  const meta = JSON.parse(fs.readFileSync(`${dir}/${name}.json`, 'utf8'))
  const { W, H, n, fps } = meta
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', `${dir}/${name}.mp4`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], {
    maxBuffer: 1 << 30,
  })
  const size = W * H * 4
  const frames = Array.from({ length: n }, (_, i) => new Uint8ClampedArray(raw.buffer, raw.byteOffset + i * size, size))
  const c = { x: meta.center[0], y: meta.center[1] }
  const click = { x: meta.click[0], y: meta.click[1] }
  const truth: number[] = meta.truth
  const out: string[] = []

  const rim = detectRim(frames[0], W, H)
  out.push(`  detectRim: ${rim ? `c=(${rim.x.toFixed(1)},${rim.y.toFixed(1)}) r=${rim.r.toFixed(1)} (true ${meta.R})` : 'NONE'}`)

  const evaluate = (label: string, run: (p: Uint8ClampedArray, t: number) => { x: number; y: number; quality?: number } | null, usesShake = false) => {
    let res: ({ x: number; y: number } | null)[]
    try {
      const tr = run
      res = frames.map((f, i) => tr(f, i / fps))
    } catch (e) {
      out.push(`  ${label}: THROW ${(e as Error).message}`)
      return
    }
    const valid = res.filter(Boolean).length
    const first = res.findIndex(Boolean)
    if (first < 0) {
      out.push(`  ${label}: 0 valid`)
      return
    }
    const ang = (p: { x: number; y: number }) => Math.atan2(p.y - c.y, p.x - c.x)
    const errs: number[] = []
    const samples: any[] = []
    for (let i = 0; i < n; i++) {
      const p = res[i]
      samples.push(p ? { t: i / fps, x: p.x, y: p.y, quality: 1 } : { t: i / fps, x: 0, y: 0, quality: 0 })
      if (!p) continue
      const e = Math.abs(wrap(ang(p) - ang(res[first]!) - (truth[i] - truth[first])))
      errs.push(deg(e))
    }
    let fit = ''
    try {
      const m = motion(samples, c, 1)
      fit = ` | fit α=${m.alpha.toFixed(3)} (true ${meta.alpha ?? 'n/a'}) R²=${m.r2.toFixed(4)}`
    } catch (e) {
      fit = ` | fit failed`
    }
    out.push(`  ${label}: valid ${valid}/${n}; ${stats(errs)}${fit}`)
  }

  evaluate('RT  (rotationTracker, click)', rotationTracker(W, H, c, meta.R, click))
  evaluate('HY  (hybrid, click)', hybridTracker(W, H, c, meta.R, click))
  if (rim) evaluate('HY* (hybrid detected)', hybridTracker(W, H, { x: rim.x, y: rim.y }, rim.r, click))
  if (meta.hasMarker) evaluate('MT  (markerTracker,  click)', markerTracker(W, H, c, click))
  if (false) evaluate('RT* (detected rim+center)', rotationTracker(W, H, { x: rim.x, y: rim.y }, rim.r, click))
  console.log(name + '\n' + out.join('\n'))
}
