// Local-only validation. No footage is copied to public/ or dist/.
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { detectRim } from '../src/rim'
import { featureTracker,suggestFeature } from '../src/feature'
import { motion } from '../src/physics'
import type {Sample} from '../src/video'
import { writeFileSync,readFileSync } from 'node:fs'
import { createCanvas, ImageData } from '@napi-rs/canvas'
const file = process.argv[2]
const stamp = execFileSync(
  'ffprobe',
  ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file],
  { encoding: 'utf8' },
)
const times = stamp
  .trim()
  .split('\n')
  .map(parseFloat)
  .filter(Number.isFinite)
  .sort((a, b) => a - b)
const height = Number(process.argv[3] ?? 960),
  width = (height * 9) / 16
const ff = spawn(
  'ffmpeg',
  [
    '-v',
    'error',
    '-i',
    file,
    '-vf',
    'scale=' + width + ':' + height,
    '-fps_mode',
    'passthrough',
    '-pix_fmt',
    'rgba',
    '-f',
    'rawvideo',
    '-',
  ],
  { stdio: ['ignore', 'pipe', 'inherit'] },
)
const exit = once(ff, 'close')
const points: (Sample & { dx?: number; dy?: number })[] = [],
  frame = new Uint8ClampedArray(width * height * 4)
const out = process.argv[4]==='-'?'':process.argv[4]
const refs=process.argv[5]?JSON.parse(readFileSync(process.argv[5],'utf8')):null
const sheet = createCanvas(3 * 480, 2 * 520),
  ctx = sheet.getContext('2d')
const chosen = process.env.FRAMES?process.env.FRAMES.split(',').map(Number):[0, 50, 130, 187, 266, 322]
ctx.fillStyle = '#10131a'
ctx.fillRect(0, 0, sheet.width, sheet.height)
let n = 0,
  detect: ReturnType<typeof featureTracker>,
  rim: NonNullable<ReturnType<typeof detectRim>>
for await (const chunk of ff.stdout) {
  let i = 0
  while (i < chunk.length) {
    const next = Math.min(frame.length - n, chunk.length - i)
    frame.set(chunk.subarray(i, i + next), n)
    i += next
    n += next
    if (n === frame.length) {
      const t = times[points.length]
      if (!points.length) {
        rim = detectRim(frame, width, height)!
        console.log('Rim:', rim)
        const seed=suggestFeature(frame,width,height,rim,rim.r)
        console.log('Initial target',seed)
        if(!seed)throw Error('Cannot detect marker')
        detect = featureTracker(width, height, rim, rim.r, seed)
      }
      const p = detect!(frame, t)
      const id = chosen.indexOf(points.length)
      if (id >= 0 && out && p) {
        const img = createCanvas(width, height)
        img.getContext('2d').putImageData(new ImageData(frame.slice(), width, height), 0, 0)
        const x = (id % 3) * 480,
          y = Math.floor(id / 3) * 520
        ctx.save()
        ctx.translate(x + 240, y + 238)
        const { x: cx, y: cy, r } = rim!
        ctx.drawImage(img, cx - r * 1.14, cy - r * 1.14, r * 2.28, r * 2.28, -230, -230, 460, 460)
        const s = 230 / (r * 1.14)
        ctx.scale(s, s)
        ctx.translate(p.dx??0, p.dy??0)
        ctx.lineWidth = 2
        ctx.strokeStyle = '#744FE7'
        ctx.beginPath()
        ctx.arc(0, 0, r, 0, 2 * Math.PI)
        ctx.stroke()
        ctx.strokeStyle = '#007F68'
        if(p.rawX!==undefined){
          const a=p.x-cx,b=p.y-cy
          ctx.strokeStyle=p.status==='observed'?'#006253':'#ab3e11'
          ctx.beginPath()
          ctx.arc(a,b,22,0,Math.PI*2)
          for(const sign of [-1,1]){ctx.moveTo(a+sign*9,b);ctx.lineTo(a+sign*30,b);ctx.moveTo(a,b+sign*9);ctx.lineTo(a,b+sign*30)}
          ctx.stroke()
          ctx.fillStyle='#006253';ctx.beginPath();ctx.arc(a,b,1.75,0,2*Math.PI);ctx.fill()
        }
        ctx.restore()
        ctx.fillStyle = '#eef3ff'
        ctx.font = '18px Menlo'
        ctx.fillText(
          'FRAME ' + String(points.length + 1).padStart(3, '0') + '       ' + t.toFixed(3) + ' s',
          x + 22,
          y + 498,
        )
      }
      points.push(p)
      n = 0
    }
  }
}
if ((await exit)[0] !== 0) throw Error('Cannot decode')
console.log('Review frames',points.map((p,i)=>p.status!=='observed'?i:null).filter(x=>x!==null))
if(refs){
 const err=points.flatMap((p,i)=>p.rawX!==undefined?[{i,d:Math.hypot(p.rawX*960/height-refs[i].x,p.rawY!*960/height-refs[i].y)}]:[]).sort((a,b)=>a.d-b.d)
 console.log('Errors',err[Math.floor(err.length*.5)],err[Math.floor(err.length*.95)],err.slice(-5))
}
const m = motion(points.map(p=>p.status==='uncertain'?{...p,quality:0}:p), rim!, 1)
if (out) {
  writeFileSync(out + '.jpg', sheet.toBuffer('image/jpeg', 94))
  const map = new Map(m.points.map((p) => [p.t, p]))
  writeFileSync(
    out + '.csv',
    '\uFEFF帧序号,时间 s,连续角位置 rad,局部角速度 rad/s,匹配分数,轮心 x px,轮心 y px,半径 px,画面宽 px,画面高 px,原图 x,原图 y,状态\n' +
      points
        .map((p, i) => {
          const q = map.get(p.t - times[0])
          return [
            i + 1,
            p.t,
            q?.theta,
            q?.localOmega,
            p.quality,
            rim!.x + (p.dx ?? 0),
            rim!.y + (p.dy ?? 0),
            rim!.r,
            width,
            height,
            p.rawX,p.rawY,p.status,
          ].join(',')
        })
        .join('\n'),
    { flag: 'wx' },
  )
}
console.log(
  'Samples:',
  points.length,
  'valid',
  m.points.length,
  'unwrapped turns',
  (m.points.at(-1)!.theta - m.points[0].theta) / Math.PI / 2,
)
const angle = (i: number) => m.points.find((x) => x.t === times[i])?.theta ?? NaN
console.log(
  'Speeds:',
  [
    [95, 110],
    [180, 210],
  ].map(([a, b]) => (angle(b) - angle(a)) / (times[b] - times[a])),
)
console.log(
  points
    .map((p, i) => (i % 10 === 0 ? i + ' ' + angle(i).toFixed(3) + ' ' + p.quality.toFixed(2) : ''))
    .filter(Boolean)
    .join(' | '),
)
