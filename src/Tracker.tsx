import { useState, useMemo, useEffect, useRef } from 'react'
import {
  Aperture,
  Scan,
  CircleDot,
  CircleDashed,
  Crosshair,
  MousePointer2,
  FileDown,
  FileVideo,
  Upload,
  ChevronRight,
  Check,
  Undo2,
  RotateCcw,
  Plus,
  SlidersHorizontal,
  Ban,
  Film,
} from 'lucide-react'
import { Player, type HandleKind } from './Player'
import { Plot } from './Plot'
import { Field, Parameters, Metric, Modal } from './Fields'
import { calc, demoSetup, fmt, saveTrace, type Lab, type Trace, type Update } from './model'
import { getFrames, track, type Sample, type Point, type Rim } from './video'
import { detectRim } from './rim'
import { suggestFeature } from './feature'
import { motion } from './physics'

const SQRT_075 = Math.sqrt(0.75)
function isVividAt(frame: ImageData, cx: number, cy: number) {
  const { data, width, height } = frame
  const x0 = Math.max(0, Math.round(cx) - 2)
  const x1 = Math.min(width - 1, Math.round(cx) + 2)
  const y0 = Math.max(0, Math.round(cy) - 2)
  const y1 = Math.min(height - 1, Math.round(cy) + 2)
  let sum = 0
  let n = 0
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * width + x) << 2
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      const u = r - 0.5 * (g + b)
      const v = (g - b) * SQRT_075
      sum += Math.hypot(u, v)
      n++
    }
  }
  return n > 0 && sum / n >= 105
}
const demoCenter = { x: 640, y: 320 },
  demoMarker = { x: 817, y: 191 }
type Props = { lab: Lab; update: Update; active: boolean; records: (sim: boolean) => void }
type Clip = { demo: boolean; file: File | null; id: number }
function nearest(ts: number[], v: number) {
  let lo = 0,
    hi = ts.length - 1
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (ts[mid] < v) lo = mid + 1
    else hi = mid
  }
  return lo > 0 && Math.abs(ts[lo - 1] - v) < Math.abs(ts[lo] - v) ? lo - 1 : lo
}
function fit(points: Sample[], center: Point | null, slow: number) {
  if (!center || points.length < 3) return
  try {
    return motion(points, center, slow)
  } catch {
    return
  }
}
export function Tracker(props: Props) {
  const [clip, setClip] = useState<Clip>({ demo: true, file: null, id: 0 })
  const input = useRef<HTMLInputElement>(null)
  function load(file: File | null) {
    setClip({ file, demo: !file, id: clip.id + 1 })
  }
  return (
    <div
      hidden={!props.active}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        if (e.dataTransfer.files[0]) load(e.dataTransfer.files[0])
      }}
    >
      <div className="page-title">
        <div className="actions heading">
          <h1>视频分析</h1>
          <span className="filename">
            <FileVideo />
            {clip.file?.name ?? 'Flywheel.mp4'}
          </span>
          {clip.demo && <span className="tag">模拟视频</span>}
        </div>
        <div className="actions">
          {!clip.demo && (
            <button onClick={() => load(null)}>
              <Film />
              示例
            </button>
          )}
          <button className="primary" onClick={() => input.current?.click()}>
            <Upload />
            导入视频
          </button>
          <input
            type="file"
            ref={input}
            accept="video/*,.mov,.mp4,.webm"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) load(f)
              e.target.value = ''
            }}
          />
        </div>
      </div>
      <Session key={clip.id} {...props} clip={clip} />
    </div>
  )
}
function Session({
  lab,
  update,
  active,
  records,
  clip: { demo, file: initial },
}: Props & { clip: Clip }) {
  const [file, setFile] = useState(initial)
  const [ts, setTs] = useState<number[]>([])
  const [paused, setPaused] = useState(true)
  const [frame, setFrame] = useState(0),
    [start, setStart] = useState(0),
    [end, setEnd] = useState(0)
  const [center, setCenter] = useState<Point | null>(demo ? demoCenter : null)
  const [marker, setMarker] = useState<Point | null>(demo ? demoMarker : null)
  const [customMarker, setCustomMarker] = useState(demo)
  const [action, setAction] = useState<'center' | 'rim' | 'marker' | 'manual' | ''>(demo ? '' : 'center')
  const [rim, setRim] = useState<Rim | null>(demo ? { ...demoCenter, r: 273, quality: 1 } : null)
  const [single, setSingle] = useState(demo)
  const seenFrame = useRef<{ frame: ImageData; scale: number } | null>(null)
  function onDetect(frame: ImageData, scale: number, reset = false) {
    if (demo) return
    seenFrame.current = { frame, scale }
    const circle = detectRim(frame.data, frame.width, frame.height)
    if (!circle) {
      setError('未找到完整轮缘，请依次选择轴心和外缘。')
      setAction('center')
      return
    }
    const c = { x: circle.x / scale, y: circle.y / scale }
    const r = circle.r / scale
    setSingle(false)
    setRim({ ...c, r, quality: circle.quality })
    setCenter(c)
    const keepMarker =
      !reset &&
      customMarker &&
      marker &&
      Math.hypot(marker.x - c.x, marker.y - c.y) >= 12 &&
      Math.hypot(marker.x - c.x, marker.y - c.y) <= r * 1.08
    if (!keepMarker) {
      const feat = suggestFeature(frame.data, frame.width, frame.height, circle, circle.r)
      if (feat && isVividAt(frame, feat.x, feat.y)) {
        setMarker({ x: feat.x / scale, y: feat.y / scale })
        setCustomMarker(true)
      } else {
        setMarker({ x: c.x, y: c.y - r * 0.84 })
        setCustomMarker(false)
      }
    }
    // A fresh suggestion is only a starting point: stay in click/drag mode so the user can place or
    // fine-tune the reference point exactly where they want it.
    setAction(manual ? 'manual' : keepMarker ? '' : 'marker')
    setAuto([])
    setError('')
    seek(start)
  }
  const [manual, setManual] = useState(false),
    [auto, setAuto] = useState<Sample[]>([]),
    [clicks, setClicks] = useState<Sample[]>([])
  const [slow, setSlow] = useState(1),
    [config, setConfig] = useState(demoSetup)
  const [progress, setProgress] = useState<number | null>(null),
    [error, setError] = useState('')
  const job = useRef<AbortController | null>(null)
  const [saving, setSaving] = useState(false),
    [note, setNote] = useState('')
  const s = demo ? config : lab.setup
  const busy = progress !== null
  useEffect(() => {
    if (!active) setPaused(true)
  }, [active])
  useEffect(() => {
    let stopped = false
    async function init() {
      try {
        let f = initial
        if (!f) {
          const response = await fetch('/flywheel.mp4')
          if (!response.ok) throw Error('示例视频加载失败。')
          f = new File([await response.blob()], 'Flywheel.mp4', { type: 'video/mp4' })
        }
        if (stopped) return
        setFile(f)
        const times = await getFrames(f)
        if (stopped) return
        if (times.length < 3) throw Error('视频不足 3 帧。')
        setTs(times)
        setEnd(times.length - 1)
        if (demo) void analyze(f, demoCenter, demoMarker, times[0], times[times.length - 1])
      } catch (e) {
        if (!stopped) setError((e as Error).message)
      }
    }
    void init()
    return () => {
      stopped = true
      job.current?.abort()
    }
  }, [])
  async function analyze(f: File, c: Point, p: Point, a: number, b: number) {
    const ctrl = new AbortController()
    job.current = ctrl
    setPaused(true)
    setProgress(0)
    setError('')
    setAction('')
    try {
      const results = await track(f, c, p, a, b, setProgress, ctrl.signal, single ? undefined : rim?.r)
      if (ctrl.signal.aborted) return
      setAuto(results)
      if (results.filter((x) => x.quality > 0).length < 3)
        setError('有效帧不足，请重新标定、调整分析区间或切换到手动逐帧。')
    } catch (e) {
      if (!ctrl.signal.aborted) setError((e as Error).message)
    } finally {
      if (!ctrl.signal.aborted) {
        setProgress(null)
        job.current = null
      }
    }
  }
  function cancel() {
    job.current?.abort()
    job.current = null
    setProgress(null)
  }
  function seek(n: number) {
    setPaused(true)
    setFrame(n)
  }
  function trim(a: number, b: number) {
    cancel()
    setStart(a)
    setEnd(b)
    seek(a)
    setAuto([])
    setError('')
    if (start !== a && single) {
      setMarker(null)
      setCustomMarker(false)
    }
    setClicks((prev) => prev.filter((p) => p.t >= ts[a] && p.t <= ts[b]))
    setAction(
      !center
        ? 'center'
        : manual
          ? 'manual'
          : !single && !rim
            ? 'rim'
            : start !== a && single
              ? 'marker'
              : '',
    )
  }
  function drag(kind: HandleKind, p: Point, done: boolean) {
    if (busy) return
    if (kind === 'center') {
      setError('')
      setCenter(p)
      if (rim) setRim({ ...p, r: rim.r, quality: rim.quality })
      setAuto([])
      if (done && action === 'center') {
        setAction(manual ? 'manual' : !single && !rim ? 'rim' : !marker ? 'marker' : '')
      }
    } else if (kind === 'rim' && center) {
      const r = Math.hypot(p.x - center.x, p.y - center.y)
      if (r < 18) {
        if (done) setError('轮缘距离轴心过近。')
        return
      }
      setError('')
      setRim({ ...center, r, quality: 1 })
      setAuto([])
      if (done) {
        const dist = marker ? Math.hypot(marker.x - center.x, marker.y - center.y) : 0
        const keep = marker && dist >= 12 && (customMarker || dist <= r * 1.08)
        if (!keep) {
          const theta = Math.atan2(p.y - center.y, p.x - center.x)
          setMarker({ x: center.x + 0.84 * r * Math.cos(theta), y: center.y + 0.84 * r * Math.sin(theta) })
          setCustomMarker(false)
        }
        if (action === 'rim') setAction('')
      }
    } else if (kind === 'marker') {
      if (frame !== start) {
        if (done) {
          seek(start)
          setError('请在区间起点重新点选标记。')
        }
        return
      }
      let next = p
      if (center) {
        const dx = p.x - center.x
        const dy = p.y - center.y
        const dist = Math.hypot(dx, dy)
        if (dist < 12) {
          if (done) setError('标记太靠近轴心，请选取更靠外的位置。')
          return
        }
        if (!single && rim && dist > rim.r * 1.08) {
          if (action === 'marker') {
            if (done) setError('参考点在轮缘以外，请先将紫色轮缘拖大或重新选取。')
            return
          }
          const maxR = rim.r * 1.08
          next = { x: center.x + (dx / dist) * maxR, y: center.y + (dy / dist) * maxR }
        }
      }
      setError('')
      setMarker(next)
      setCustomMarker(true)
      setAuto([])
      if (done && action === 'marker') setAction('')
    }
  }
  function mark(p: Point) {
    if (busy) return
    setError('')
    if (action === 'center' || action === 'rim' || action === 'marker') {
      drag(action, p, true)
      if (action === 'center') seek(start)
    } else if (action === 'manual' && center) {
      if (frame < start || frame > end) {
        setError('请在分析区间内取点。')
        return
      }
      const t = ts[frame]
      setClicks([...clicks.filter((c) => c.t !== t), { ...p, t, quality: 1 }])
      seek(Math.min(end, frame + 1))
    }
  }
  const autoFit = useMemo(() => fit(auto, center, slow), [auto, center, slow])
  const handFit = useMemo(() => fit(clicks, center, slow), [clicks, center, slow])
  const mode = manual ? '手动' : '自动'
  const results = manual ? handFit : autoFit
  const samples = manual ? clicks : auto
  const t0 = manual && clicks.length ? Math.min(...clicks.map((p) => p.t)) : (ts[start] ?? 0)
  const t = ((ts[frame] ?? 0) - t0) / (slow || 1)
  const force = results ? calc(s, results.alpha) : null
  const ok = results && force && Math.abs(results.alpha) > 0
  const trace: Trace | null =
    center && slow
      ? {
          auto,
          manual: clicks,
          slow,
          center,
          marker,
          start: ts[start],
          end: ts[end],
          rim: rim?.r,
          whole: !single,
        }
      : null
  const prior = lab.rows.find(
    (row) =>
      row.name === file?.name && row.trace?.start === trace?.start && row.trace?.end === trace?.end,
  )
  function save() {
    if (!results || !ok || !trace || !file || demo) return
    const row = {
      ...s,
      alpha: results.alpha,
      note,
      id: prior?.id ?? crypto.randomUUID(),
      name: file.name,
      date: prior?.date ?? new Date().toISOString(),
      excluded: prior?.excluded ?? '',
      method: manual ? ('手动' as const) : ('自动' as const),
      trace,
    }
    update({ rows: prior ? lab.rows.map((r) => (r.id === prior.id ? row : r)) : [...lab.rows, row] })
    setSaving(false)
    records(false)
  }
  const prompt =
    action === 'center'
      ? '点选或拖拽定位旋转轴心'
      : action === 'rim'
        ? '点选或拖拽飞轮外缘（紫色圆）'
        : action === 'marker'
          ? single
            ? '点选或拖拽对准彩色圆点中心'
            : '点选或拖拽对准轮面参考点'
          : action === 'manual'
            ? '点选当前帧的圆点'
            : ''
  const coords = (p: Point | null) => (p ? Math.round(p.x) + ', ' + Math.round(p.y) : '待选取')
  const valid = results?.points ?? []
  const placed = valid.length
  const span = placed ? valid[placed - 1].t - valid[0].t : 0
  const change = placed ? valid[placed - 1].theta - valid[0].theta : 0
  const local = useMemo(() => valid.map((p) => p.t), [results])
  const changing = results && valid.some((p) => Math.abs(p.residual) > 0.35)
  const cursor = t >= 0 && t <= (valid.at(-1)?.t ?? 0) ? t : undefined
  const [chart, setChart] = useState(0)
  const series = useMemo(() => {
    const dots = valid.map((p) => ({
      x: p.t,
      y: [p.localOmega, p.theta, p.residual, results?.alpha ?? 0][chart],
    }))
    const line = valid.map((p) => ({ x: p.t, y: p.theta - p.residual }))
    if (chart === 0)
      return [
        { name: '局部角速度', kind: 'line' as const, color: '#60dfc4', data: dots },
        {
          name: '整段拟合',
          kind: 'line' as const,
          color: '#a099ff',
          data: valid.map((p) => ({ x: p.t, y: p.omega })),
        },
      ]
    return chart === 1
      ? [
          { name: '观测值', kind: 'dots' as const, color: '#60dfc4', data: dots },
          { name: '二次拟合', kind: 'line' as const, color: '#a099ff', data: line },
        ]
      : [
          {
            name: ['拟合值', '', '观测 − 拟合', '恒定 α'][chart],
            kind: chart === 0 ? ('area' as const) : ('line' as const),
            color: chart === 2 ? '#62e1bd' : '#a099ff',
            data: dots,
          },
        ]
  }, [results, chart])
  const compare = useMemo(() => {
    if (!clicks.length || !auto.length || !center) return
    const map = new Map(auto.filter((x) => x.quality).map((x) => [x.t, x]))
    let origin: number | undefined
    const diffs = [...clicks]
      .sort((a, b) => a.t - b.t)
      .flatMap((p) => {
        const a = map.get(p.t)
        if (!a) return []
        const theta = (pt: Point) => Math.atan2(center.y - pt.y, pt.x - center.x)
        const raw = theta(a) - theta({ x: p.x - (a.dx ?? 0), y: p.y - (a.dy ?? 0) })
        origin ??= raw
        const d = raw - origin
        return [Math.abs(Math.atan2(Math.sin(d), Math.cos(d)))]
      })
    return diffs.length
      ? { n: diffs.length, mae: diffs.reduce((a, b) => a + b) / diffs.length }
      : undefined
  }, [auto, clicks, center])
  return (
    <>
      {error && (
        <div role="alert" className="warning">
          {error}
        </div>
      )}
      <div className="workbench">
        <Player
          {...{
            file,
            demo,
            frame,
            start,
            end,
            center,
            rim,
            onDetect,
            marker: manual ? null : marker,
            samples,
            prompt,
            mark,
            trim,
            paused,
            setPaused,
            setError,
            setFrame,
          }}
          canDrag={!busy && !manual}
          dragTarget={action === 'center' || action === 'rim' || action === 'marker' ? action : null}
          onDrag={drag}
          stamps={ts}
        />
        <aside className="inspector panel">
          <div className="bar">
            <h2>
              <SlidersHorizontal />
              分析设置
            </h2>
            {!!placed && (
              <span className="mint">
                <Check />
                {placed} 帧
              </span>
            )}
          </div>
          <div className="segmented">
            {[false, true].map((b) => (
              <button
                key={+b}
                disabled={busy}
                aria-pressed={manual === b}
                onClick={() => {
                  if (b === manual) return
                  setError('')
                  setManual(b)
                  setAction(
                    !center ? 'center' : b ? 'manual' : !single && !rim ? 'rim' : !marker ? 'marker' : '',
                  )
                  seek(start)
                }}
              >
                {b ? <MousePointer2 /> : <Scan />}
                {b ? '手动逐帧' : '自动追踪'}
              </button>
            ))}
          </div>
          {!manual && (
            <div className="bar">
              <label className="track-choice">
                追踪方式
                <select
                  disabled={busy}
                  value={single ? 'single' : 'wheel'}
                  onChange={(e) => {
                    const dot = e.target.value === 'single'
                    setSingle(dot)
                    setError('')
                    setAuto([])
                    seek(start)
                    if (dot) {
                      // Preserve a user-picked marker; only clear the auto-placed 12-o'clock placeholder.
                      if (!customMarker) setMarker(null)
                      setAction(!center ? 'center' : customMarker && marker ? '' : 'marker')
                    } else {
                      const validForWheel =
                        marker &&
                        center &&
                        rim &&
                        Math.hypot(marker.x - center.x, marker.y - center.y) >= 12 &&
                        Math.hypot(marker.x - center.x, marker.y - center.y) <= rim.r * 1.08
                      if (!validForWheel) {
                        setMarker(rim ? { x: rim.x, y: rim.y - rim.r * 0.84 } : null)
                        setCustomMarker(false)
                      }
                      setAction(!center ? 'center' : rim ? '' : 'rim')
                    }
                  }}
                >
                  <option value="wheel">整轮纹理</option>
                  <option value="single">单色标记</option>
                </select>
              </label>
              {!demo && (
                <button
                  className="icon ghost"
                  disabled={busy}
                  title="重新识别轮缘"
                  onClick={() => {
                    const cached = seenFrame.current
                    if (cached) onDetect(cached.frame, cached.scale, true)
                  }}
                >
                  <RotateCcw />
                </button>
              )}
            </div>
          )}
          <div className="pickers">
            <button
              disabled={busy || !ts.length}
              aria-pressed={action === 'center'}
              onClick={() => {
                seek(start)
                setAction('center')
              }}
            >
              <Crosshair />
              旋转中心<span>{coords(center)}</span>
              <ChevronRight />
            </button>
            {!manual && !single && (
              <button
                disabled={busy || !center || !ts.length}
                aria-pressed={action === 'rim'}
                onClick={() => {
                  seek(start)
                  setAction('rim')
                }}
              >
                <CircleDashed />
                飞轮外缘<span>{rim ? Math.round(rim.r) + ' px' : '待选取'}</span>
                <ChevronRight />
              </button>
            )}
            {manual ? (
              <button
                disabled={busy || !clicks.length}
                onClick={() => {
                  seek(nearest(ts, clicks.at(-1)!.t))
                  setClicks(clicks.slice(0, -1))
                }}
              >
                <Undo2 />
                撤销上一点<span>{clicks.length} 点</span>
              </button>
            ) : (
              <button
                disabled={busy || !ts.length || !center || (!single && !rim)}
                aria-pressed={action === 'marker'}
                onClick={() => {
                  seek(start)
                  setAction('marker')
                }}
              >
                <CircleDot className="green" />
                {single ? '彩色标记' : '角度参考点'}
                <span>{coords(marker)}</span>
                <ChevronRight />
              </button>
            )}
          </div>
          <div className="slow">
            <Field label="视频慢放倍数" unit="×" value={slow} onChange={setSlow} />
          </div>
          <div className="rule" />
          <h2>
            <Aperture />
            实验参数
          </h2>
          <Parameters s={s} change={(v) => (demo ? setConfig(v) : update({ setup: v }))} />
          {!slow && <p className="warning">原速录像填 1，慢放 4 倍填 4。</p>}
          {results && !force && (
            <p className="warning">检查悬挂质量、绕线半径及滑轮参数，驱动端张力须为正。</p>
          )}
          {manual ? (
            <p className="hint">已标 {clicks.length} 帧，至少 3 帧。相邻点转角须小于半圈。</p>
          ) : busy ? (
            <button className="primary block" onClick={cancel}>
              <Ban />
              停止分析 · {Math.round(progress * 100)}%
            </button>
          ) : (
            <button
              className="primary block"
              disabled={!file || !ts.length || !center || !marker || !slow || (!single && !rim)}
              onClick={() => void analyze(file!, center!, marker!, ts[start], ts[end])}
            >
              {auto.length ? <RotateCcw /> : <Scan />}
              {auto.length ? '重新追踪' : '开始追踪'}
            </button>
          )}
        </aside>
      </div>
      {results && (
        <div className="metrics track-metrics">
          <Metric
            label="当前角速度 ω"
            value={cursor != null ? fmt(valid[nearest(local, cursor)]?.localOmega, 3) : '—'}
            unit="rad/s"
          />
          <Metric label="拟合角加速度 α" value={fmt(results.alpha, 4)} unit="rad/s²" />
          <Metric label="线加速度 a" value={fmt(force?.a, 4)} unit="m/s²" />
          <Metric label="驱动端张力 T" value={fmt(force?.T, 4)} unit="N" />
          <Metric label="施加力矩 τ" value={fmt(force?.tau, 6)} unit="N·m" />
          <Metric label="拟合优度 R²" value={results.r2.toFixed(5)} />
        </div>
      )}
      {results && (
        <div className="motion-totals">
          <span>
            净转动 <b>{fmt(change / 2 / Math.PI, 3)}</b> 圈
          </span>
          <span>
            平均角速度 <b>{fmt(change / span, 3)}</b> rad/s
          </span>
          <span>
            有效采样{' '}
            <b>
              {placed} / {samples.length}
            </b>
          </span>
        </div>
      )}
      {changing && (
        <div className="warning">角位置偏离匀加速模型，整段拟合不能代表局部运动。请核对驱动区间。</div>
      )}
      {results?.warnings.map((s) => (
        <div className="warning" key={s}>
          {s}
        </div>
      ))}
      {trace && auto.length + clicks.length > 0 && (
        <div className="data-head bar">
          <h2>{mode}测量</h2>
          <div className="actions">
            <button onClick={() => saveTrace(file!.name, trace)}>
              <FileDown />
              逐帧 CSV
            </button>
            {demo ? (
              <button onClick={() => records(true)}>
                模拟实验记录
                <ChevronRight />
              </button>
            ) : (
              <button
                className="primary"
                onClick={() => {
                  setNote(prior?.note ?? '')
                  setSaving(true)
                }}
                disabled={!ok}
              >
                {prior ? <RotateCcw /> : <Plus />}
                {prior ? '更新记录' : '存入记录'}
              </button>
            )}
          </div>
        </div>
      )}
      {compare && (
        <div className="comparison">
          自动与手动对照 · {compare.n} 个同时间点 · 起点对齐后平均角度绝对差 {fmt(compare.mae)} rad{' '}
          {handFit && autoFit && ' · |Δα| = ' + fmt(Math.abs(handFit.alpha - autoFit.alpha)) + ' rad/s²'}
        </div>
      )}
      {results && (
        <div className="panel chart-panel">
          <div className="chart-tabs">
            {['角速度 ω', '角位置 θ', '拟合残差', '角加速度 α'].map((v, i) => (
              <button key={i} aria-pressed={chart === i} onClick={() => setChart(i)}>
                {v}
              </button>
            ))}
          </div>
          <Plot
            title={['角速度随时间变化', '角位置与二次拟合', '角位置残差', '角加速度随时间变化'][chart]}
            xLabel="实际时间 t (s)"
            yLabel={['ω (rad/s)', 'θ (rad)', 'Δθ (rad)', 'α (rad/s²)'][chart]}
            series={series}
            cursor={cursor}
            onSeek={(x) => seek(nearest(ts, t0 + x * slow))}
          />
          <div className="formula mono">
            θ(t) = {fmt(results.theta0)} + ({fmt(results.omega0)})t + ({fmt(results.alpha / 2)}
            )t²　·　逆时针为正
          </div>
        </div>
      )}
      {saving && (
        <Modal title={prior ? '更新实验记录' : '存入实验记录'} close={() => setSaving(false)}>
          <p>
            {file?.name} · {mode}测量
          </p>
          {prior && (
            <div className="warning">
              此文件名和时间区间已有记录。确认后将用当前的全部采样和参数覆盖原记录，采用{mode}
              结果拟合。原排除状态保留。
            </div>
          )}
          <p className="hint">确认所选区间为重物加速下落阶段，绳线无打滑，且相邻采样点转角小于半圈。</p>
          <textarea
            placeholder="释放条件、异常现象与备注"
            rows={4}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button className="primary block" onClick={save}>
            <Check />
            确认保存
          </button>
        </Modal>
      )}
    </>
  )
}
