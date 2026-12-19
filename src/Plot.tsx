import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Download } from 'lucide-react'

type Point = { x: number; y: number }
type Series = { name: string; color: string; data: Point[]; kind: 'line' | 'dots' | 'area' }
type PlotProps = {
  title: string
  xLabel: string
  yLabel: string
  series: Series[]
  cursor?: number
  height?: number
  onSeek?: (x: number) => void
}

const paper = '#ffffff',
  grid = '#eceef0',
  ink = '#1f1f1f',
  muted = '#5f6368'
const defaultHeight = 211,
  top = 13
const font = "'Google Sans Flex', 'Google Sans', 'Inter Variable', 'PingFang SC', -apple-system, sans-serif"
const digits = "'IBM Plex Mono', ui-monospace, monospace"

function axis(values: number[], n: number, margin: number) {
  let min = Infinity,
    max = -Infinity
  for (const v of values) {
    min = Math.min(min, v)
    max = Math.max(max, v)
  }
  if (!values.length) {
    min = 0
    max = 1
  }
  const pad = min === max ? Math.abs(min) * 0.05 || 1 : (max - min) * margin
  const lo = min - pad,
    hi = max + pad
  const ideal = (hi - lo) / n
  const unit = 10 ** Math.floor(Math.log10(ideal))
  const step = ([1, 2, 2.5, 5, 10].find((k) => k * unit >= ideal * 0.9) || 10) * unit
  const ticks: { value: number; label: string }[] = []
  const start = Math.ceil(lo / step)
  for (let i = 0; i <= n + 2; i++) {
    const value = Number(((start + i) * step).toPrecision(12))
    if (value > hi || !Number.isFinite(value)) break
    const label =
      value && (Math.abs(value) < 1e-4 || Math.abs(value) >= 1e5)
        ? value.toExponential().replace('e+', 'e')
        : String(value)
    ticks.push({ value, label })
  }
  const labelWidth = Math.max(1, ...ticks.map((t) => t.label.length)) * 6.6
  return { min, max, lo, hi, ticks, labelWidth }
}

async function exportPlot(svg: SVGSVGElement, title: string, series: Series[], height: number) {
  const copy = svg.cloneNode(true) as SVGSVGElement
  copy.querySelector('[data-overlay]')?.remove()
  const width = copy.viewBox.baseVal.width
  const scale = Math.max(2, 1200 / width)
  copy.setAttribute('width', String(width * scale))
  copy.setAttribute('height', String(height * scale))
  const contents = new XMLSerializer().serializeToString(copy)
  const url = URL.createObjectURL(new Blob([contents], { type: 'image/svg+xml' }))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')!
    ctx.font = '12px ' + font
    let x = 15,
      y = 48
    const legend = series.map((s) => {
      const w = ctx.measureText(s.name).width + 33
      if (x > 15 && x + w > width) {
        x = 15
        y += 19
      }
      const item = { ...s, x, y }
      x += w
      return item
    })
    canvas.width = Math.ceil(width * scale)
    canvas.height = Math.ceil((height + y + 18) * scale)
    ctx.scale(scale, scale)
    ctx.fillStyle = paper
    ctx.fillRect(0, 0, width + 1, height + y + 19)
    ctx.fillStyle = ink
    ctx.font = '600 15px ' + font
    ctx.fillText(title, 15, 26, width - 30)
    ctx.font = '12px ' + font
    for (const s of legend) {
      ctx.fillStyle = s.color
      ctx.fillRect(s.x, s.y - 6, 11, 3)
      ctx.fillStyle = muted
      ctx.fillText(s.name, s.x + 16, s.y, width - s.x - 27)
    }
    ctx.drawImage(img, 0, y + 10, width, height)
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!png) throw new Error('PNG')
    const link = document.createElement('a')
    link.download = title.replace(/[\\/:*?"<>|]/g, '-') + '.png'
    link.href = URL.createObjectURL(png)
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 10000)
  } finally {
    URL.revokeObjectURL(url)
  }
}

function precise(n: number) {
  return String(Number(n.toPrecision(6)))
}

export function Plot({ title, xLabel, yLabel, series, cursor, height = defaultHeight, onSeek }: PlotProps) {
  const bottom = height - 42
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const svg = useRef<SVGSVGElement>(null)
  const [width, setWidth] = useState(480)
  const [pointer, setPointer] = useState<Point | null>(null)
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => {
    const node = svg.current!
    const resize = () => setWidth(Math.max(200, Math.floor(node.getBoundingClientRect().width)))
    const observer = new ResizeObserver(resize)
    resize()
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const plot = useMemo(() => {
    const clean = series.map((s) => ({
      ...s,
      data: s.data.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)),
    }))
    const all = clean.flatMap((s) => s.data)
    const y = axis(
      all.map((p) => p.y),
      5,
      0.08,
    )
    const left = Math.max(42, 31 + y.labelWidth)
    const x = axis(
      all.map((p) => p.x),
      Math.max(2, Math.floor((width - left) / 66)),
      0.035,
    )
    const right = width - Math.max(12, x.labelWidth / 2 + 2)
    const X = (n: number) => left + ((right - left) * (n - x.lo)) / (x.hi - x.lo)
    const Y = (n: number) => bottom - ((bottom - top) * (n - y.lo)) / (y.hi - y.lo)
    const marks = clean.map((s, i) => {
      if (!s.data.length) return null
      const coords = s.data.map((p) => X(p.x).toFixed(2) + ',' + Y(p.y).toFixed(2))
      if (s.kind === 'dots' || coords.length === 1) {
        const size = coords.length > 100 ? 3.6 : 7
        return (
          <path
            key={i}
            d={'M' + coords.join('h0M') + 'h0'}
            stroke={s.color}
            strokeLinecap="round"
            strokeWidth={size}
            opacity=".86"
            fill="none"
          />
        )
      }
      const gradient = id + '-fill-' + i
      const d = 'M' + coords.join('L')
      const base = Math.max(top, Math.min(bottom, Y(0)))
      return (
        <g key={i}>
          {s.kind === 'area' && (
            <>
              <defs>
                <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor={s.color} stopOpacity=".24" />
                  <stop offset="100%" stopColor={s.color} stopOpacity=".02" />
                </linearGradient>
              </defs>
              <path
                d={d + 'L' + X(s.data.at(-1)!.x) + ',' + base + 'L' + X(s.data[0].x) + ',' + base + 'Z'}
                fill={'url(#' + gradient + ')'}
              />
            </>
          )}
          <path
            d={d}
            stroke={s.color}
            strokeWidth="2"
            fill="none"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </g>
      )
    })
    return { clean, empty: !all.length, x, y, left, right, X, Y, marks }
  }, [series, width, id])
  const { x, y, left, right, X, Y, clean, empty, marks } = plot
  const midX = (left + right) / 2,
    midY = (top + bottom) / 2
  const active =
    pointer &&
    !empty &&
    pointer.x >= left &&
    pointer.x <= right &&
    pointer.y >= top &&
    pointer.y <= bottom
  let focus: { p: Point; s: Series } | undefined
  if (active) {
    let best = Infinity
    for (const s of clean)
      for (const p of s.data) {
        const distance = (X(p.x) - pointer.x) ** 2 + (Y(p.y) - pointer.y) ** 2
        if (distance < best) {
          focus = { p, s }
          best = distance
        }
      }
  }
  const px = focus ? X(focus.p.x) : 0
  const py = focus ? Y(focus.p.y) : 0
  const boxWidth = Math.min(187, width - 8)
  const boxX = Math.max(4, Math.min(width - boxWidth - 4, px < width / 2 ? px + 12 : px - boxWidth - 12))
  const boxY = py > midY ? py - 78 : py + 12
  const download = async () => {
    setFailed(false)
    try {
      await exportPlot(svg.current!, title, clean, height)
    } catch {
      setFailed(true)
    }
  }
  function locate(e: React.PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    const point = {
      x: ((e.clientX - rect.left) * width) / rect.width,
      y: ((e.clientY - rect.top) * height) / rect.height,
    }
    setPointer(point)
    if (
      onSeek &&
      !empty &&
      point.x >= left &&
      point.x <= right &&
      point.y >= top &&
      point.y <= bottom &&
      (e.type === 'pointerdown' || (e.buttons === 1 && e.pointerType === 'mouse'))
    ) {
      const t = x.lo + ((point.x - left) / (right - left)) * (x.hi - x.lo)
      onSeek(Math.max(x.min, Math.min(x.max, t)))
    }
  }

  return (
    <div style={{ minWidth: 0, width: '100%', color: ink, background: paper, fontFamily: font }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 36 }}>
        <div
          style={{ flex: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '5px 15px' }}
        >
          <strong style={{ marginRight: 'auto', fontSize: 15, fontWeight: 540 }}>{title}</strong>
          <div style={{ display: 'flex', gap: '4px 13px', alignItems: 'center', flexWrap: 'wrap' }}>
            {series.map((s, i) => (
              <span
                key={i}
                style={{
                  display: 'inline-flex',
                  gap: 6,
                  alignItems: 'center',
                  color: muted,
                  fontSize: 11,
                }}
              >
                <span
                  style={{
                    background: s.color,
                    width: s.kind === 'dots' ? 7 : 14,
                    height: s.kind === 'dots' ? 7 : 2,
                    borderRadius: 4,
                  }}
                />
                {s.name}
              </span>
            ))}
          </div>
        </div>
        <button
          type="button"
          onClick={download}
          disabled={empty}
          title="下载 PNG"
          aria-label={'下载 ' + title + ' PNG'}
          style={{
            display: 'grid',
            placeItems: 'center',
            width: 30,
            height: 30,
            padding: 0,
            color: '#444746',
            background: '#f2f0f0',
            border: 'none',
            borderRadius: 9999,
            cursor: empty ? 'default' : 'pointer',
            opacity: empty ? 0.45 : 1,
          }}
        >
          <Download size={15} />
        </button>
      </div>
      {failed && (
        <div role="alert" style={{ color: '#b3261e', fontSize: 12 }}>
          图片导出失败，请重试。
        </div>
      )}
      <svg
        ref={svg}
        viewBox={'0 0 ' + width + ' ' + height}
        width="100%"
        height={height}
        role="img"
        aria-label={title + '，横轴 ' + xLabel + '，纵轴 ' + yLabel}
        fontSize="11"
        fontFamily={digits}
        fill={muted}
        style={{
          display: 'block',
          userSelect: 'none',
          touchAction: 'pan-y',
          cursor: empty ? 'default' : 'crosshair',
        }}
        onPointerMove={locate}
        onPointerDown={locate}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch') setPointer(null)
        }}
        onPointerCancel={() => setPointer(null)}
      >
        {x.ticks.map((t) => (
          <g key={t.value}>
            <line
              x1={X(t.value)}
              y1={top}
              x2={X(t.value)}
              y2={bottom}
              stroke={grid}
              strokeDasharray="2 4"
            />
            <text x={X(t.value)} y={bottom + 17} textAnchor="middle">
              {t.label}
            </text>
          </g>
        ))}
        {y.ticks.map((t) => (
          <g key={t.value}>
            <line
              x1={left}
              y1={Y(t.value)}
              x2={right}
              y2={Y(t.value)}
              stroke={t.value === 0 ? '#c4c7c5' : grid}
            />
            <text x={left - 8} y={Y(t.value) + 4} textAnchor="end">
              {t.label}
            </text>
          </g>
        ))}
        <g fontFamily={font} fontSize="12" textAnchor="middle" fill="#444746">
          <text x={midX} y={height - 6}>
            {xLabel}
          </text>
          <text transform={'translate(13 ' + midY + ') rotate(-90)'}>{yLabel}</text>
          {empty && (
            <text x={midX} y={midY}>
              暂无数据
            </text>
          )}
        </g>
        {marks}
        <g data-overlay="" pointerEvents="none">
          {!empty && cursor !== undefined && cursor >= x.lo && cursor <= x.hi && (
            <line
              x1={X(cursor)}
              x2={X(cursor)}
              y1={top}
              y2={bottom}
              stroke="#0b57d0"
              strokeDasharray="4 3"
            />
          )}
          {focus && (
            <>
              <path
                d={'M' + left + ',' + py + 'H' + right + 'M' + px + ',' + top + 'V' + bottom}
                stroke={muted}
                strokeDasharray="3 3"
                fill="none"
              />
              <circle cx={px} cy={py} r="4.5" fill={focus.s.color} stroke={paper} strokeWidth="2" />
              <g transform={'translate(' + boxX + ' ' + boxY + ')'}>
                <rect width={boxWidth} height="66" rx="14" fill="#ffffff" stroke="#e0e2e7" />
                <text x="10" y="17" fontFamily={font} fontWeight="600" fill={focus.s.color}>
                  {focus.s.name}
                </text>
                {[xLabel, yLabel].map((label, i) => (
                  <g key={i}>
                    <text x="10" y={36 + i * 18} fontFamily={font}>
                      {label}
                    </text>
                    <text x={boxWidth - 10} y={36 + i * 18} fill={ink} textAnchor="end">
                      {precise(i ? focus.p.y : focus.p.x)}
                    </text>
                  </g>
                ))}
              </g>
            </>
          )}
        </g>
      </svg>
    </div>
  )
}
