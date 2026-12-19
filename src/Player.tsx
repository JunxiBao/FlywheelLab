import { useState, useRef, useEffect, useLayoutEffect, useMemo, useId, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import {
  StepBack,
  StepForward,
  Play,
  Pause,
  Eye,
  EyeOff,
  Maximize,
  Minimize,
  ScanLine,
  ZoomIn,
  ZoomOut,
  PanelLeftClose as BracketLeft,
  PanelRightClose as BracketRight,
} from 'lucide-react'
import type { Point, Sample } from './video'

function frameAt(stamps: number[], time: number) {
  let lo = 0,
    hi = stamps.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (stamps[mid] <= time + 0.000002) lo = mid
    else hi = mid - 1
  }
  return lo
}

type Props = {
  file: File | null
  demo: boolean
  stamps: number[]
  frame: number
  start: number
  end: number
  center: Point | null
  marker: Point | null
  rim?: (Point & { r: number; quality: number }) | null
  onDetect?: (frame: ImageData, scale: number) => void
  samples: Sample[]
  prompt: string
  review?: boolean
  setFrame: (v: number) => void
  mark: (point: Point) => void
  trim: (start: number, end: number) => void
  paused: boolean
  setPaused: (v: boolean) => void
  setError: (v: string) => void
}
export function Player({
  file,
  demo,
  stamps,
  frame,
  start,
  end,
  center,
  marker,
  rim,
  onDetect,
  samples,
  prompt,
  review = false,
  setFrame,
  mark,
  trim,
  paused,
  setPaused,
  setError,
}: Props) {
  const video = useRef<HTMLVideoElement>(null)
  const [size, setSize] = useState([1280, 640])
  const [overlay, setOverlay] = useState(true)
  const [focus, setFocus] = useState<boolean | null>(null)
  const captured = useRef(false)
  const [wide, setWide] = useState(false)
  const [rate, setRate] = useState(1)
  const [w, h] = size,
    last = stamps.length - 1,
    t = stamps[frame] ?? 0
  const [ready, setReady] = useState(false)
  const [presented, setPresented] = useState<number | null>(null)
  const shown = useRef<number | null>(null)
  const activeFrame = paused && presented !== frame ? null : presented
  const targeting = review || !!prompt
  const hideCenter = useId()
  const positions = useMemo(() => new Map(samples.map((s) => [Math.round(s.t * 1e6), s])), [samples])
  const cur = activeFrame === null ? undefined : positions.get(Math.round(stamps[activeFrame] * 1e6))
  const dx = cur?.dx ?? 0,
    dy = cur?.dy ?? 0
  const status = cur?.status ?? (cur ? (cur.quality ? 'observed' : 'missing') : null)
  const point = cur
    ? status === 'missing'
      ? null
      : cur.rawX != null && cur.rawY != null
        ? { x: cur.rawX, y: cur.rawY }
        : { x: cur.x + dx, y: cur.y + dy }
    : activeFrame === start
      ? marker
      : null
  const color = status === 'uncertain' ? '#ffc557' : status === 'corrected' ? '#7fd2ff' : '#74ffce'
  const message = !ready
    ? '读取中'
    : activeFrame === null
      ? '定位中'
      : status === 'uncertain'
        ? '待复核'
        : status === 'corrected'
          ? '人工修正'
          : status === 'missing'
            ? '标记丢失'
            : status === 'observed'
              ? '已定位'
              : wheelLabel()
  function wheelLabel() {
    return rim && rim.quality > 0 && rim.r > 0 ? '轮缘锁定' : '原始画面'
  }
  const radius = center && marker ? Math.hypot(center.x - marker.x, center.y - marker.y) : 0
  const wheel = rim && rim.r > 0 && rim.quality > 0 ? rim : null
  const pivot = wheel ?? center ?? { x: w / 2, y: h / 2 }
  const short = Math.min(w, h)
  const canFocus = h > w || !!wheel || !!center
  const focused = canFocus && (focus ?? (h > w && !!wheel))
  const span = Math.min(
    short,
    Math.max(short * 0.18, (wheel?.r ?? (radius ? radius * 1.28 : short * 0.38)) * 2.4),
  )
  const viewW = focused ? span : w
  const viewH = focused ? span : h
  const x0 = Math.max(0, Math.min(w - viewW, pivot.x - viewW / 2))
  const y0 = Math.max(0, Math.min(h - viewH, pivot.y - viewH / 2))
  const u = Math.min(viewW, viewH) / 640
  function loaded(v: HTMLVideoElement) {
    if (captured.current || !v.videoWidth || !v.videoHeight || v.readyState < 2) return
    captured.current = true
    setSize([v.videoWidth, v.videoHeight])
    setReady(true)
    if (!onDetect) return
    const scale = Math.min(1, 960 / Math.max(v.videoWidth, v.videoHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(v.videoWidth * scale))
    canvas.height = Math.max(1, Math.round(v.videoHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    // Drawing the uncropped video applies its display orientation before calibration.
    try {
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
      onDetect(ctx.getImageData(0, 0, canvas.width, canvas.height), scale)
    } catch {
      setError('无法读取首帧，可手动标定。')
    }
  }
  useEffect(() => {
    if (!file) return
    captured.current = false
    shown.current = null
    setPresented(null)
    setReady(false)
    setFocus(null)
    const el = video.current!,
      url = URL.createObjectURL(file)
    el.src = url
    el.load()
    return () => {
      el.pause()
      URL.revokeObjectURL(url)
    }
  }, [file])
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') setWide(false)
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [])
  useLayoutEffect(() => {
    const v = video.current!
    if (!ready || !stamps.length) return
    v.playbackRate = rate
    let stopped = false,
      videoId = 0,
      animationId = 0
    const hasCallback = typeof v.requestVideoFrameCallback === 'function'
    const show = (n: number | null) => {
      shown.current = n
      setPresented(n)
    }
    const cleanup = () => {
      stopped = true
      if (hasCallback && videoId) v.cancelVideoFrameCallback(videoId)
      cancelAnimationFrame(animationId)
      v.removeEventListener('seeked', settle)
      v.removeEventListener('loadeddata', settle)
    }
    const next = stamps[frame + 1] ?? v.duration
    const frameSpan = Math.max(0.008, Number.isFinite(next - t) && next > t ? next - t : 1 / 60)
    function atTarget() {
      if (stopped || v.seeking || v.readyState < 2) return false
      if (frameAt(stamps, v.currentTime) === frame) return true
      // Safari / MOV decoders may settle a few milliseconds off the packet PTS.
      return Math.abs(v.currentTime - t) <= Math.max(0.015, frameSpan * 0.65)
    }
    // Some decoders do not deliver a new RVFC for a seek within a single frame.
    function settle() {
      if (!atTarget()) return
      cancelAnimationFrame(animationId)
      animationId = requestAnimationFrame(() => {
        if (!atTarget()) return
        animationId = requestAnimationFrame(() => {
          if (atTarget() && shown.current !== frame) show(frame)
        })
      })
    }
    if (paused) {
      v.pause()
      if (shown.current === frame && atTarget()) return cleanup
      show(null)
      v.addEventListener('seeked', settle)
      v.addEventListener('loadeddata', settle)
      if (hasCallback) {
        const arrived: VideoFrameRequestCallback = (_, meta) => {
          if (stopped) return
          if (
            atTarget() &&
            (frameAt(stamps, meta.mediaTime) === frame ||
              Math.abs(meta.mediaTime - t) <= Math.max(0.015, frameSpan * 0.65))
          ) {
            flushSync(() => show(frame))
          } else videoId = v.requestVideoFrameCallback(arrived)
        }
        videoId = v.requestVideoFrameCallback(arrived)
      }
      const target = t + Math.max(0, Math.min(0.004, frameSpan * 0.35))
      if (Number.isFinite(target) && Math.abs(v.currentTime - target) > 0.0001) v.currentTime = target
      settle()
      return cleanup
    }
    function sync(time: number) {
      if (stopped || v.seeking || v.ended) return
      const n = frameAt(stamps, time)
      if (n === shown.current) return
      // Commit this lightweight overlay before scheduling the rest of the workspace.
      flushSync(() => show(n))
      setFrame(n)
    }
    if (v.paused) {
      if (v.ended || frame >= last) {
        show(null)
        v.currentTime = stamps[0]
      }
      v.play().catch((e) => {
        if (!stopped && e.name !== 'AbortError') {
          setPaused(true)
          setError('无法播放，请将视频转为 H.264 MP4。')
        }
      })
    }
    if (hasCallback) {
      const follow: VideoFrameRequestCallback = (_, metadata) => {
        if (stopped) return
        sync(metadata.mediaTime)
        if (!stopped) videoId = v.requestVideoFrameCallback(follow)
      }
      videoId = v.requestVideoFrameCallback(follow)
    } else {
      function tick() {
        if (stopped) return
        sync(v.currentTime)
        if (!stopped) animationId = requestAnimationFrame(tick)
      }
      animationId = requestAnimationFrame(tick)
    }
    return cleanup
  }, [ready, stamps, paused, paused ? frame : -1, rate])
  function toggle() {
    if (!paused) {
      video.current?.pause()
      if (shown.current !== null) setFrame(shown.current)
    }
    setPaused(!paused)
  }
  function step(i: number) {
    if (last < 0) return
    setPaused(true)
    setFrame(Math.min(last, Math.max(0, i)))
  }
  function hit(e: MouseEvent<SVGSVGElement>) {
    const el = video.current!
    if (!ready || last < 0) return
    if (!targeting || !paused) {
      toggle()
      return
    }
    if (el.seeking || el.readyState < 2 || activeFrame !== frame || shown.current !== frame) return
    // Map directly through the rendered video box (avoids Safari getScreenCTM() bugs on cropped/scaled SVGs).
    const rect = el.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const x = ((e.clientX - rect.left) * w) / rect.width
    const y = ((e.clientY - rect.top) * h) / rect.height
    if (x >= 0 && x < w && y >= 0 && y < h) mark({ x, y })
  }
  return (
    <div className={'player panel' + (wide ? ' expanded' : '')}>
      <div className="screen">
        <div
          className="film"
          style={{
            aspectRatio: viewW + '/' + viewH,
            width:
              'min(100%, calc(' + (wide ? '75dvh' : 'min(59dvh, 576px)') + ' * ' + viewW / viewH + '))',
          }}
        >
          <div
            style={{
              position: 'absolute',
              width: (100 * w) / viewW + '%',
              height: (100 * h) / viewH + '%',
              left: (-100 * x0) / viewW + '%',
              top: (-100 * y0) / viewH + '%',
            }}
          >
            <video
              muted
              playsInline
              preload="auto"
              ref={video}
              poster={demo ? '/flywheel.webp' : undefined}
              onLoadedData={(e) => loaded(e.currentTarget)}
              onCanPlay={(e) => loaded(e.currentTarget)}
              onEnded={() => {
                setFrame(last)
                setPaused(true)
              }}
              onError={() => setError('此设备无法播放该文件，请转为 H.264 MP4 后导入。')}
            />
            <svg
              className={targeting ? 'targeting' : ''}
              viewBox={'0 0 ' + w + ' ' + h}
              preserveAspectRatio="none"
              onClick={hit}
            >
              {point && (
                <defs>
                  <mask id={hideCenter} maskUnits="userSpaceOnUse" x={0} y={0} width={w} height={h}>
                    <rect fill="white" x={0} y={0} width={w} height={h} />
                    <circle fill="black" cx={point.x} cy={point.y} r={19 * u} />
                  </mask>
                </defs>
              )}
              {activeFrame !== null && (overlay || targeting) && (
                <g fill="none">
                  <g mask={point ? 'url(#' + hideCenter + ')' : undefined}>
                    <g transform={'translate(' + dx + ' ' + dy + ')'}>
                      {wheel && (
                        <g fill="none" stroke="#11131d">
                          <circle
                            cx={wheel.x}
                            cy={wheel.y}
                            r={wheel.r}
                            strokeWidth="3.6"
                            strokeOpacity=".72"
                            vectorEffect="non-scaling-stroke"
                          />
                          <circle
                            cx={wheel.x}
                            cy={wheel.y}
                            r={wheel.r}
                            stroke="#b9b3ff"
                            strokeWidth="1.6"
                            vectorEffect="non-scaling-stroke"
                          />
                        </g>
                      )}
                      {center && (
                        <g fill="none">
                          {!!radius && (
                            <g strokeDasharray="5 5">
                              <circle
                                cx={center.x}
                                cy={center.y}
                                r={radius}
                                stroke="#12161a"
                                strokeWidth="3"
                                opacity=".7"
                                vectorEffect="non-scaling-stroke"
                              />
                              <circle
                                cx={center.x}
                                cy={center.y}
                                r={radius}
                                stroke="#79ffce"
                                strokeWidth="1.25"
                                vectorEffect="non-scaling-stroke"
                              />
                            </g>
                          )}
                          <g
                            transform={'translate(' + center.x + ' ' + center.y + ') scale(' + u + ')'}
                            strokeWidth="2"
                            stroke="white"
                          >
                            <circle r="10" stroke="#fdfdfd" />
                            <path d="M-20 0h15 M5 0h15 M0 -20v15 M0 5v15" />
                          </g>
                        </g>
                      )}
                    </g>
                    {point && center && (
                      <line
                        x1={center.x + dx}
                        y1={center.y + dy}
                        x2={point.x}
                        y2={point.y}
                        stroke={color}
                        strokeWidth={1.8 * u}
                      />
                    )}
                  </g>
                  {point && (
                    <g strokeDasharray={status === 'uncertain' ? '5 4' : undefined}>
                      <circle
                        cx={point.x}
                        cy={point.y}
                        r={23 * u}
                        stroke="#0a1116"
                        strokeWidth="4"
                        vectorEffect="non-scaling-stroke"
                      />
                      <circle
                        cx={point.x}
                        cy={point.y}
                        r={23 * u}
                        stroke={color}
                        strokeWidth="2"
                        vectorEffect="non-scaling-stroke"
                      />
                    </g>
                  )}
                </g>
              )}
            </svg>
          </div>
        </div>
        <div className="hud hud-left">
          <i
            className={status === 'observed' ? 'live' : ''}
            style={point ? { background: color } : undefined}
          />
          <span style={{ color: status === 'uncertain' || status === 'corrected' ? color : undefined }}>
            {message}
          </span>
        </div>
        {canFocus && ready ? (
          <button
            type="button"
            title={focused ? '显示完整画面' : '聚焦轮面'}
            aria-label="聚焦轮面"
            aria-pressed={focused}
            className="hud hud-right icon"
            style={{ display: 'flex', pointerEvents: 'auto' }}
            onClick={() => setFocus(!focused)}
          >
            {focused ? <ZoomOut /> : <ZoomIn />}
          </button>
        ) : (
          <div className="hud hud-right">
            {w} × {h}
          </div>
        )}
        {prompt && ready && (
          <div className="prompt">
            <ScanLine /> {prompt}
          </div>
        )}
      </div>
      <div className="transport">
        <div className="scrub">
          <span
            style={{
              left: (100 * start) / (last || 1) + '%',
              width: (100 * (end - start)) / (last || 1) + '%',
            }}
          />
          <input
            type="range"
            aria-label="时间轴"
            min={0}
            max={Math.max(0, last)}
            value={frame}
            disabled={last < 1}
            onChange={(e) => step(+e.target.value)}
          />
        </div>
        <div className="bar">
          <div className="actions">
            <button
              className="icon ghost"
              title="上一帧"
              disabled={frame <= 0}
              onClick={() => step(frame - 1)}
            >
              <StepBack />
            </button>
            <button
              className="icon ghost play"
              disabled={last < 1}
              title={paused ? '播放' : '暂停'}
              onClick={toggle}
            >
              {paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />}
            </button>
            <button
              className="icon ghost"
              title="下一帧"
              disabled={frame >= last}
              onClick={() => step(frame + 1)}
            >
              <StepForward />
            </button>
            <span className="time mono">
              {t.toFixed(3)} <em>/ {(stamps[last] ?? 0).toFixed(3)} s</em>
            </span>
          </div>
          <div className="actions">
            <span className="frames mono">
              {last >= 0 ? frame + 1 : 0} / {stamps.length} 帧
            </span>
            <select
              title="预览速度"
              aria-label="预览速度"
              value={rate}
              onChange={(e) => setRate(+e.target.value)}
            >
              {[0.125, 0.25, 0.5, 1, 2].map((k) => (
                <option key={k} value={k}>
                  {k}×
                </option>
              ))}
            </select>
            <button
              title={overlay ? '隐藏标记' : '显示标记'}
              className="icon ghost"
              onClick={() => setOverlay(!overlay)}
            >
              {overlay ? <Eye /> : <EyeOff />}
            </button>
            <button
              title={wide ? '收起' : '放大画面'}
              className="icon ghost"
              onClick={() => setWide(!wide)}
            >
              {wide ? <Minimize /> : <Maximize />}
            </button>
          </div>
        </div>
      </div>
      <div className="clip bar">
        <span>分析区间</span>
        <div className="actions">
          <button
            title="以当前帧为起点"
            disabled={frame >= end - 1 || frame === start}
            onClick={() => trim(frame, end)}
          >
            <BracketLeft />
            设起点
          </button>
          <button className="ghost mono" title="跳至起点" onClick={() => step(start)}>
            {(stamps[start] ?? 0).toFixed(3)}
          </button>
          <em>至</em>
          <button className="ghost mono" title="跳至终点" onClick={() => step(end)}>
            {(stamps[end] ?? 0).toFixed(3)}
          </button>
          <button
            title="以当前帧为终点"
            disabled={frame <= start + 1 || frame === end}
            onClick={() => trim(start, frame)}
          >
            设终点
            <BracketRight />
          </button>
        </div>
        <button
          className="ghost"
          disabled={(start === 0 && end === last) || last < 2}
          onClick={() => trim(0, last)}
        >
          重置
        </button>
      </div>
    </div>
  )
}
