import { z } from 'zod'
import { forces, inertia, motion, regression } from './physics'

const pos = z.number().positive()
const zero = z.number().nonnegative()
const pt = z.object({ x: z.number(), y: z.number() })
const samples = z.array(
  pt.extend({ quality: zero, t: z.number(), dx: z.number().optional(), dy: z.number().optional() }),
)
const component = z.object({ name: z.string(), m: zero, ro: zero, ri: zero, d: zero })
const setup = z.object({ m: zero, r: zero, g: zero, ip: zero, rp: zero })
const trace = z.object({
  rim: pos.optional(),
  whole: z.boolean().optional(),
  center: pt,
  marker: pt.nullable(),
  auto: samples,
  manual: samples,
  slow: pos,
  start: z.number(),
  end: z.number(),
})
const row = setup.extend({
  id: z.string(),
  name: z.string(),
  date: z.string(),
  alpha: z.number(),
  note: z.string(),
  excluded: z.string(),
  method: z.enum(['自动', '手动', '录入', '模拟']),
  trace: trace.optional(),
})
export const schema = z.object({
  version: z.literal(1),
  parts: z.array(component).min(1),
  setup,
  rows: z.array(row),
})
export type Lab = z.infer<typeof schema>
export type Trial = z.infer<typeof row>
export type Setup = z.infer<typeof setup>
export type Part = z.infer<typeof component>
export type Trace = z.infer<typeof trace>
export type Update = (patch: Partial<Lab>) => void
export const defaults: Lab = {
  version: 1,
  parts: [
    { name: '圆环形飞轮', m: 0, ro: 0, ri: 0, d: 0 },
    { name: '旋转轴', m: 0, ro: 0, ri: 0, d: 0 },
  ],
  setup: { m: 0, r: 0, g: 9.81, ip: 0, rp: 0 },
  rows: [],
}
export const demoSetup = { m: 0.1, r: 0.01, g: 9.81, ip: 0, rp: 0 }
export const demoRows: Trial[] = Array.from({ length: 15 }, (_, i) => {
  const m = 0.06 + 0.02 * Math.floor(i / 3),
    g = 9.81,
    r = 0.01
  const alpha = (m * g * r - 0.00087) / (0.00185 + m * r * r) + [-0.014, 0.022, -0.008][i % 3]
  return {
    ...demoSetup,
    m,
    alpha,
    name: '模拟试次 ' + (i + 1),
    id: 'sim-' + i,
    date: '',
    method: '模拟',
    excluded: '',
    note: '合成数值',
  }
})
export function partI(p: Part) {
  return p.m > 0 && p.ro > 0 && p.ri <= p.ro ? inertia(p.m, p.ro, p.ri, p.d) : NaN
}
export function calc(s: Setup, alpha: number) {
  if (!(s.m > 0 && s.r > 0 && s.g > 0 && isFinite(alpha)) || (s.ip > 0 && !s.rp)) return null
  const f = forces(s.m, s.r, s.g, alpha, s.ip > 0 ? s.ip / s.rp ** 2 : 0)
  return f.T > 0 && f.a < s.g && Number.isFinite(f.tau) ? f : null
}
export function summarize(rows: Trial[]) {
  const groups = new Map<number, number>()
  const pts = rows.flatMap((r) => {
    const f = calc(r, r.alpha)
    if (!f || r.excluded) return []
    const grams = +(r.m * 1000).toFixed(6)
    groups.set(grams, (groups.get(grams) ?? 0) + 1)
    return [{ x: Math.abs(r.alpha), y: f.tau }]
  })
  const masses = Array.from(groups.entries()).sort((a, b) => a[0] - b[0])
  const done = masses.filter((m) => m[1] >= 3).length
  let fit
  try {
    if (masses.length >= 2) fit = regression(pts)
  } catch {}
  return { masses, done, pts, fit }
}
export function fmt(n?: number, dp = 4) {
  if (n == null || !Number.isFinite(n)) return '—'
  return n !== 0 && (Math.abs(n) < 0.0001 || Math.abs(n) >= 1e6)
    ? n.toExponential(3)
    : String(+n.toFixed(dp))
}
export function saveFile(name: string, content: string, type = 'text/csv;charset=utf-8') {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([content], { type }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
}
function csv(name: string, rows: (string | number | undefined)[][]) {
  const escape = (v: string | number | undefined) => {
    let s = String(v ?? '')
    if (typeof v === 'string' && /^[\s]*[=+@-]/.test(v)) s = "'" + s
    return '"' + s.replaceAll('"', '""') + '"'
  }
  saveFile(name + '.csv', '\uFEFF' + rows.map((row) => row.map(escape).join(',')).join('\r\n'))
}
export function saveTrials(rows: Trial[]) {
  const { fit } = summarize(rows)
  csv(rows[0]?.method === '模拟' ? '模拟实验' : '飞轮实验记录', [
    [
      '日期',
      '视频或试次',
      '来源',
      '悬挂质量 kg',
      '线轴半径 m',
      'g m/s²',
      '滑轮 I kg·m²',
      '滑轮 R m',
      'α rad/s²',
      'a m/s²',
      '驱动端 T N',
      'τ N·m',
      '排除原因',
      '备注',
      '拟合残差 N·m',
    ],
    ...rows.map((r) => {
      const f = calc(r, r.alpha)
      return [
        r.date,
        r.name,
        r.method,
        r.m,
        r.r,
        r.g,
        r.ip,
        r.rp,
        r.alpha,
        f?.a,
        f?.T,
        f?.tau,
        r.excluded || (!f ? '参数无效' : ''),
        r.note,
        fit && f && !r.excluded ? f.tau - fit.intercept - fit.slope * Math.abs(r.alpha) : undefined,
      ]
    }),
    ...(fit
      ? [
          [],
          ['I kg·m²', 'τf N·m', 'R²', 'SE(I)', 'SE(τf)'],
          [fit.slope, fit.intercept, fit.r2, fit.seSlope, fit.seIntercept],
        ]
      : []),
  ])
}
export function saveTrace(name: string, t: Trace) {
  const rows: (number | string | undefined)[][] = [
    [
      '文件',
      '方法',
      '视频时间 s',
      '相对实际时间 s',
      'x px',
      'y px',
      '置信度',
      'θ rad',
      '拟合 ω rad/s',
      '拟合 α rad/s²',
      '残差 rad',
      '慢放倍数',
      '中心 x',
      '中心 y',
      '区间起点 s',
      '区间终点 s',
      '局部 ω rad/s',
      '轮心偏移 x px',
      '轮心偏移 y px',
      '轮缘半径 px',
    ],
  ]
  for (const [method, points] of [
    ['自动', t.auto],
    ['手动', t.manual],
  ] as const) {
    const sorted = [...points].sort((a, b) => a.t - b.t)
    let result
    try {
      result = motion(sorted, t.center, t.slow)
    } catch {}
    const byTime = new Map(result?.points.map((p) => [p.t, p]))
    for (const p of sorted) {
      const time = (p.t - sorted[0].t) / t.slow,
        q = byTime.get(time)
      rows.push([
        name,
        method === '自动' && t.whole ? '整轮纹理' : method,
        p.t,
        time,
        p.quality ? p.x : undefined,
        p.quality ? p.y : undefined,
        p.quality,
        q?.theta,
        q?.omega,
        result?.alpha,
        q?.residual,
        t.slow,
        t.center.x,
        t.center.y,
        t.start,
        t.end,
        q?.localOmega,
        p.dx,
        p.dy,
        t.rim,
      ])
    }
  }
  csv(name + '-逐帧', rows)
}
