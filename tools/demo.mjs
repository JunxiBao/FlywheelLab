// Deterministic educational footage. The metal is lit from the lab, the holes and screws rotate.
import { createCanvas } from '@napi-rs/canvas'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
const w = 1280,
  h = 640,
  canvas = createCanvas(w, h),
  ctx = canvas.getContext('2d')
const still = createCanvas(w, h),
  g = still.getContext('2d')
const tau = 2 * Math.PI
function circle(c, x, y, r, col, width = 0) {
  c.beginPath()
  c.arc(x, y, r, 0, tau)
  if (width) {
    c.strokeStyle = col
    c.lineWidth = width
    c.stroke()
  } else {
    c.fillStyle = col
    c.fill()
  }
}
function metal(c, r, colors, offset = 0) {
  const fill = c.createConicGradient(offset, 0, 0)
  colors.forEach((col, i) => fill.addColorStop(i / (colors.length - 1), col))
  circle(c, 0, 0, r, fill)
}
const velvet = [
  '#252933',
  '#575b62',
  '#b2b4bb',
  '#686976',
  '#262836',
  '#484957',
  '#222531',
  '#6a6c75',
  '#b3b6bb',
  '#414656',
  '#252933',
]
const edge = [
  '#848692',
  '#e4e8ef',
  '#737784',
  '#464854',
  '#cfd5e2',
  '#454755',
  '#d3d3dc',
  '#626470',
  '#848692',
]
const bg = g.createRadialGradient(530, 240, 10, 640, 316, 650)
bg.addColorStop(0, '#414451')
bg.addColorStop(0.6, '#252731')
bg.addColorStop(1, '#111217')
g.fillStyle = bg
g.fillRect(0, 0, w, h)
g.translate(640, 320)
for (let x = -640; x <= 640; x += 40)
  for (let y = -320; y <= 320; y += 40) {
    g.fillStyle = '#eaeaff1c'
    g.fillRect(x, y, 2, 2)
    if (!(x % 200 || y % 200)) {
      g.fillRect(x - 6, y, 14, 1)
      g.fillRect(x, y - 6, 1, 14)
    }
  }
g.shadowColor = '#000e'
g.shadowOffsetY = 13
g.shadowBlur = 36
circle(g, 0, 7, 274, '#08080a')
g.shadowColor = 'transparent'
metal(g, 273, edge)
metal(g, 270, velvet)
metal(g, 265, edge)
metal(g, 262, velvet, -0.1)
circle(g, 0, 0, 262, '#4247595b')
for (const r of [254, 249, 189, 185, 178, 172, 88, 83, 74]) {
  circle(g, 0, 1, r, '#ffffff57', 2)
  circle(g, 0, 0, r, '#11121a', 2)
}
circle(g, 0, 0, 170, '#0d101b96')
metal(g, 76, edge, 0.4)
metal(g, 73, velvet, -0.6)
circle(g, 0, 0, 71, '#17192488')
metal(g, 46, edge, -0.5)
circle(g, 0, 0, 42, '#18191f')
metal(g, 37, velvet)
metal(g, 33, edge)
let seed = 42
function rand() {
  seed = (seed * 16807) % 2147483647
  return seed / 2147483647
}
for (let i = 40; i < 268; i += 0.65)
  circle(g, 0, 0, i, rand() > 0.5 ? '#0000001b' : '#ffffff17', rand() + 0.2)
const s = g.getImageData(-0, 0, w, h)
for (let j = 0; j < s.data.length; j += 4) {
  let d = (rand() - 0.5) * 12
  for (let k = 0; k < 3; k++) s.data[j + k] += d
}
g.putImageData(s, 0, 0)
const args = process.argv.slice(2)
const file = args[0] || 'public/flywheel.mp4'
const ff = spawn(
  'ffmpeg',
  [
    '-loglevel',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    '-s',
    w + 'x' + h,
    '-r',
    '60',
    '-i',
    'pipe:0',
    '-an',
    '-c:v',
    'libx264',
    '-crf',
    '16',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    file,
  ],
  { stdio: ['pipe', 'inherit', 'inherit'] },
)
const tmax = 3
for (let i = 0; i <= 60 * tmax; i++) {
  const t = i / 60,
    theta = Math.PI / 5 + (args[1] === 'cw' ? -1 : 1) * (1.8 * t + 2.4 * t * t)
  ctx.drawImage(still, 0, 0)
  ctx.save()
  ctx.translate(640, 320)
  ctx.rotate(-theta)
  for (let k = 0; k < 8; k++) {
    ctx.save()
    ctx.rotate((k * tau) / 8)
    ctx.translate(132, 0)
    ctx.rotate(theta - (k * tau) / 8)
    circle(ctx, 0, 1, 29, '#ffffff4f')
    circle(ctx, 0, 0, 29, '#151720')
    const shade = ctx.createLinearGradient(0, -25, 0, 25)
    shade.addColorStop(0, '#06070a')
    shade.addColorStop(0.65, '#1a1b24')
    shade.addColorStop(0.92, '#292c36')
    shade.addColorStop(1, '#484a55')
    circle(ctx, 0, 0, 27, shade)
    ctx.restore()
  }
  for (let k = 0; k < 6; k++) {
    ctx.save()
    ctx.rotate((k * tau) / 6)
    ctx.translate(59, 0)
    circle(ctx, 0, 1, 9, '#17171e')
    metal(ctx, 8, edge)
    ctx.fillStyle = '#171920'
    ctx.beginPath()
    for (let b = 0; b < 6; b++) ctx.lineTo(5 * Math.cos((tau * b) / 6), 5 * Math.sin((tau * b) / 6))
    ctx.fill()
    ctx.restore()
  }
  for (let k = 0; k < 120; k++) {
    ctx.save()
    ctx.rotate((k * tau) / 120)
    ctx.fillStyle = k % 5 ? '#ffffff45' : '#ffffffe6'
    ctx.fillRect(259, 0, k % 5 ? -5 : -10, 1.7)
    ctx.restore()
  }
  ctx.fillStyle = '#181920'
  ctx.fillRect(12, -5, 22, 10)
  if (!(args[1] === 'lost' && i >= 40 && i < 56)) {
    circle(ctx, 219, 0, 18, '#0a1116')
    circle(ctx, 219, 0, 16, '#7bffcd')
    circle(ctx, 219, 0, 14, '#23fab7')
  }
  ctx.restore()
  if (!i && !args[0]) writeFileSync('public/flywheel.webp', canvas.toBuffer('image/webp', 90))
  if (!ff.stdin.write(canvas.data())) await once(ff.stdin, 'drain')
}
ff.stdin.end()
process.exitCode = (await once(ff, 'exit'))[0]
