import { useState, useMemo, useEffect, useRef } from 'react'
import {
  Scan,
  CircleDot,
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
  Ban,
  Film,
} from 'lucide-react'
import { Player, type HandleKind } from './Player'
import { Plot } from './Plot'
import { Field, Parameters, Metric, Modal } from './Fields'
import { calc, demoSetup, fmt, saveTrace, type Lab, type Trace, type Update } from './model'
import { getFrames, track, type Sample, type Point } from './video'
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
function useChartSlots() {
  const calcSlots = () => {
    const w = window.innerWidth
    const h = window.innerHeight
    if (w >= 1620 && h >= 800) return 4
    if (w >= 1220 && h >= 760) return 3
    if (w >= 960 && h >= 740) return 2
    return 1
  }
  const [slots, setSlots] = useState(calcSlots)
  useEffect(() => {
    const onResize = () => setSlots(calcSlots())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return slots
}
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
      className="tracker-root"
      hidden={!props.active}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        if (e.dataTransfer.files[0]) load(e.dataTransfer.files[0])
      }}
    >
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
      <Session
        key={clip.id}
        {...props}
        clip={clip}
        onImport={() => input.current?.click()}
        onDemo={() => load(null)}
      />
    </div>
  )
}
function Session({
  lab,
  update,
  active,
  records,
  clip: { demo, file: initial },
  onImport,
  onDemo,
}: Props & { clip: Clip; onImport: () => void; onDemo: () => void }) {
  const [file, setFile] = useState(initial)
  const [ts, setTs] = useState<number[]>([])
  const [paused, setPaused] = useState(true)
  const [frame, setFrame] = useState(0),
    [start, setStart] = useState(0),
    [end, setEnd] = useState(0)
  const [center, setCenter] = useState<Point | null>(demo ? demoCenter : null)
  const [marker, setMarker] = useState<Point | null>(demo ? demoMarker : null)
  const [action, setAction] = useState<'center' | 'marker' | 'manual' | ''>(demo ? '' : 'center')
  function onDetect(frame: ImageData, scale: number) {
    if (demo) return
    const circle = detectRim(frame.data, frame.width, frame.height)
    if (!circle) {
      setError('未自动识别到转轴中心，请先点选旋转中心。')
      setAction('center')
      return
    }
    const c = { x: circle.x / scale, y: circle.y / scale }
    setCenter(c)
    const feat = suggestFeature(frame.data, frame.width, frame.height, circle, circle.r)
    if (feat && isVividAt(frame, feat.x, feat.y)) {
      setMarker({ x: feat.x / scale, y: feat.y / scale })
    } else {
      setMarker(null)
    }
    // Always stay in marker click/drag mode so the user can place or fine-tune the marker center.
    setAction(manual ? 'manual' : 'marker')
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
  const [notices, setNotices] = useState<string[]>([])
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
    setNotices([])
    setAction('')
    try {
      const results = await track(f, c, p, a, b, setProgress, ctrl.signal)
      if (ctrl.signal.aborted) return
      setAuto(results)
      if (results.filter((x) => x.quality > 0).length < 3) {
        setNotices(['有效帧不足，请重新标定、调整分析区间或切换到手动逐帧。'])
      } else if (!demo) {
        const nextFit = fit(results, c, slow)
        const list: string[] = []
        if (nextFit?.points.some((pt) => Math.abs(pt.residual) > 0.35)) {
          list.push('角位置偏离匀加速模型，请核对驱动区间。')
        }
        if (nextFit?.warnings.length) list.push(...nextFit.warnings)
        if (list.length) setNotices(list)
      }
    } catch (e) {
      if (!ctrl.signal.aborted) setNotices([(e as Error).message])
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
    if (start !== a) {
      setMarker(null)
    }
    setClicks((prev) => prev.filter((p) => p.t >= ts[a] && p.t <= ts[b]))
    setAction(!center ? 'center' : manual ? 'manual' : start !== a ? 'marker' : '')
  }
  function drag(kind: HandleKind, p: Point, done: boolean) {
    if (busy) return
    if (kind === 'center') {
      setError('')
      setCenter(p)
      setAuto([])
      if (done && action === 'center') {
        setAction(manual ? 'manual' : !marker ? 'marker' : '')
      }
    } else if (kind === 'marker') {
      if (frame !== start) {
        if (done) {
          seek(start)
          setError('请在区间起点重新点选标记。')
        }
        return
      }
      if (center && Math.hypot(p.x - center.x, p.y - center.y) < 12) {
        if (done) setError('标记太靠近轴心，请选取更靠外的位置。')
        return
      }
      setError('')
      setMarker(p)
      setAuto([])
      if (done && action === 'marker') setAction('')
    }
  }
  function mark(p: Point) {
    if (busy) return
    setError('')
    if (action === 'center' || action === 'marker') {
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
          whole: false,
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
      ? '点选旋转轴心'
      : action === 'marker'
        ? '点选彩色圆点'
        : action === 'manual'
          ? '点选当前帧圆点'
          : ''
  const coords = (p: Point | null) => (p ? Math.round(p.x) + ', ' + Math.round(p.y) : '待选取')
  const valid = results?.points ?? []
  const placed = valid.length
  const local = useMemo(() => valid.map((p) => p.t), [results])
  const cursor = t >= 0 && t <= (valid.at(-1)?.t ?? 0) ? t : undefined
  const [chart, setChart] = useState(0)
  const slots = useChartSlots()
  const allCharts = useMemo(() => {
    const line = valid.map((p) => ({ x: p.t, y: p.theta - p.residual }))
    return [
      {
        id: 0,
        short: 'ω',
        title: '角速度 ω(t)',
        yLabel: 'ω (rad/s)',
        series: [
          { name: '局部角速度', kind: 'line' as const, color: '#007b83', data: valid.map((p) => ({ x: p.t, y: p.localOmega })) },
          { name: '整段拟合', kind: 'line' as const, color: '#0b57d0', data: valid.map((p) => ({ x: p.t, y: p.omega })) },
        ],
      },
      {
        id: 1,
        short: 'θ',
        title: '角位置 θ(t)',
        yLabel: 'θ (rad)',
        series: [
          { name: '观测值', kind: 'dots' as const, color: '#007b83', data: valid.map((p) => ({ x: p.t, y: p.theta })) },
          { name: '二次拟合', kind: 'line' as const, color: '#0b57d0', data: line },
        ],
      },
      {
        id: 2,
        short: '残差',
        title: '拟合残差 Δθ',
        yLabel: 'Δθ (rad)',
        series: [
          { name: '观测 − 拟合', kind: 'line' as const, color: '#007b83', data: valid.map((p) => ({ x: p.t, y: p.residual })) },
        ],
      },
      {
        id: 3,
        short: 'α',
        title: '角加速度 α(t)',
        yLabel: 'α (rad/s²)',
        series: [
          { name: '恒定 α', kind: 'line' as const, color: '#0b57d0', data: valid.map((p) => ({ x: p.t, y: results?.alpha ?? 0 })) },
        ],
      },
    ]
  }, [results, valid])
  const visibleCharts =
    slots >= 4
      ? [0, 1, 2, 3]
      : slots === 3
        ? [0, 1, chart === 3 ? 3 : 2]
        : slots === 2
          ? chart >= 2
            ? [2, 3]
            : [0, 1]
          : [chart]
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
    <div className="cockpit">
      {error && (
        <div role="alert" className="warning cockpit-alert">
          {error}
        </div>
      )}
      <div className="cockpit-grid">
        <div className="cockpit-left">
          <Player
            {...{
              file,
              demo,
              frame,
              start,
              end,
              center,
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
            dragTarget={action === 'center' || action === 'marker' ? action : null}
            onDrag={drag}
            stamps={ts}
          />
        </div>
        <aside className="cockpit-right">
          <div className="inspector panel">
            <div className="bar compact-top">
              <span className="filename" title={file?.name ?? 'Flywheel.mp4'}>
                <FileVideo />
                {file?.name ?? 'Flywheel.mp4'}
              </span>
              <div className="actions">
                {!demo && (
                  <button className="compact-btn" onClick={onDemo}>
                    <Film />
                    示例
                  </button>
                )}
                <button className="primary compact-btn" onClick={onImport}>
                  <Upload />
                  导入视频
                </button>
              </div>
            </div>
            <div className="bar">
              <div className="segmented" style={{ flex: 1 }}>
                {[false, true].map((b) => (
                  <button
                    key={+b}
                    disabled={busy}
                    aria-pressed={manual === b}
                    onClick={() => {
                      if (b === manual) return
                      setError('')
                      setManual(b)
                      setAction(!center ? 'center' : b ? 'manual' : !marker ? 'marker' : '')
                      seek(start)
                    }}
                  >
                    {b ? <MousePointer2 /> : <Scan />}
                    {b ? '手动逐帧' : '自动追踪'}
                  </button>
                ))}
              </div>
              {!!placed && (
                <span className="mint">
                  <Check />
                  {placed} 帧
                </span>
              )}
            </div>
            <div className="pickers two-col">
              <button
                disabled={busy || !ts.length}
                aria-pressed={action === 'center'}
                onClick={() => {
                  seek(start)
                  setAction('center')
                }}
              >
                <Crosshair />
                中心<span>{coords(center)}</span>
              </button>
              {manual ? (
                <button
                  disabled={busy || !clicks.length}
                  onClick={() => {
                    seek(nearest(ts, clicks.at(-1)!.t))
                    setClicks(clicks.slice(0, -1))
                  }}
                >
                  <Undo2 />
                  撤销<span>{clicks.length} 点</span>
                </button>
              ) : (
                <button
                  disabled={busy || !ts.length || !center}
                  aria-pressed={action === 'marker'}
                  onClick={() => {
                    seek(start)
                    setAction('marker')
                  }}
                >
                  <CircleDot className="green" />
                  标记<span>{coords(marker)}</span>
                </button>
              )}
            </div>
            <div className="params-row">
              <Parameters s={s} change={(v) => (demo ? setConfig(v) : update({ setup: v }))} />
              <div className="slow">
                <Field label="慢放倍数" unit="×" value={slow} onChange={setSlow} />
              </div>
            </div>
            {!slow && <p className="warning compact-warn">原速填 1，慢放 4 倍填 4。</p>}
            {results && !force && (
              <p className="warning compact-warn">请填写有效的悬挂质量与绕线半径。</p>
            )}
            <div className="actions run-row">
              {manual ? (
                <span className="hint">已标 {clicks.length} 帧（至少 3 帧）</span>
              ) : busy ? (
                <button className="primary block" onClick={cancel}>
                  <Ban />
                  停止 · {Math.round(progress * 100)}%
                </button>
              ) : (
                <button
                  className="primary"
                  style={{ flex: 1 }}
                  disabled={!file || !ts.length || !center || !marker || !slow}
                  onClick={() => void analyze(file!, center!, marker!, ts[start], ts[end])}
                >
                  {auto.length ? <RotateCcw /> : <Scan />}
                  {auto.length ? '重新追踪' : '开始追踪'}
                </button>
              )}
              {trace && auto.length + clicks.length > 0 && (
                <>
                  <button
                    className="icon"
                    title="导出逐帧 CSV"
                    aria-label="导出逐帧 CSV"
                    onClick={() => saveTrace(file!.name, trace)}
                  >
                    <FileDown />
                  </button>
                  {demo ? (
                    <button onClick={() => records(true)}>
                      示例记录
                      <ChevronRight />
                    </button>
                  ) : (
                    <button
                      onClick={() => {
                        setNote(prior?.note ?? '')
                        setSaving(true)
                      }}
                      disabled={!ok}
                    >
                      {prior ? <RotateCcw /> : <Plus />}
                      {prior ? '更新' : '存入'}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
          <div className="metrics track-metrics">
            <Metric
              label="角速度 ω"
              value={cursor != null ? fmt(valid[nearest(local, cursor)]?.localOmega, 3) : '—'}
              unit="rad/s"
            />
            <Metric label="角加速度 α" value={results ? fmt(results.alpha, 4) : '—'} unit="rad/s²" />
            <Metric label="拟合 R²" value={results ? results.r2.toFixed(5) : '—'} />
            <Metric label="线加速度 a" value={fmt(force?.a, 4)} unit="m/s²" />
            <Metric label="张力 T" value={fmt(force?.T, 4)} unit="N" />
            <Metric label="力矩 τ" value={fmt(force?.tau, 6)} unit="N·m" />
          </div>
        </aside>
      </div>
      {results && (
        <div className="panel chart-panel chart-deck">
          {(slots < 4 || compare) && (
            <div className="bar deck-bar">
              {slots === 1 && (
                <div className="chart-tabs">
                  {allCharts.map((c) => (
                    <button key={c.id} aria-pressed={chart === c.id} onClick={() => setChart(c.id)}>
                      {c.short}
                    </button>
                  ))}
                </div>
              )}
              {slots === 2 && (
                <div className="chart-tabs">
                  <button aria-pressed={chart < 2} onClick={() => setChart(0)}>
                    ω · θ
                  </button>
                  <button aria-pressed={chart >= 2} onClick={() => setChart(2)}>
                    残差 · α
                  </button>
                </div>
              )}
              {slots === 3 && (
                <div className="chart-tabs">
                  <button aria-pressed={chart !== 3} onClick={() => setChart(2)}>
                    第 3 图：残差
                  </button>
                  <button aria-pressed={chart === 3} onClick={() => setChart(3)}>
                    第 3 图：α
                  </button>
                </div>
              )}
              {compare && (
                <span className="comparison compact-warn">
                  对照 {compare.n} 点 · 差 {fmt(compare.mae)} rad
                </span>
              )}
            </div>
          )}
          <div className="deck-grid" style={{ gridTemplateColumns: `repeat(${visibleCharts.length}, minmax(0, 1fr))` }}>
            {visibleCharts.map((idx) => {
              const cfg = allCharts[idx]
              return (
                <div className="deck-cell" key={cfg.id}>
                  <Plot
                    title={cfg.title}
                    xLabel="t (s)"
                    yLabel={cfg.yLabel}
                    series={cfg.series}
                    cursor={cursor}
                    height={152}
                    onSeek={(x) => seek(nearest(ts, t0 + x * slow))}
                  />
                </div>
              )
            })}
          </div>
        </div>
      )}
      {notices.length > 0 && (
        <Modal title="测量提示" close={() => setNotices([])}>
          <ul className="notice-list">
            {notices.map((msg) => (
              <li key={msg}>{msg}</li>
            ))}
          </ul>
          <button className="primary block" onClick={() => setNotices([])}>
            我知道了
          </button>
        </Modal>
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
    </div>
  )
}
