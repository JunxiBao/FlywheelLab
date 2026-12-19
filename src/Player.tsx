import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useId,
  startTransition,
  type MouseEvent,
  type PointerEvent,
} from 'react'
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
import { playDecodedFrames } from './playback'

function frameAt(stamps: number[], time: number) {
  let lo = 0,
    hi = stamps.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (stamps[mid] < time) lo = mid + 1
    else hi = mid
  }
  return lo > 0 && Math.abs(stamps[lo - 1] - time) < Math.abs(stamps[lo] - time) ? lo - 1 : lo
}

export type HandleKind = 'center' | 'rim' | 'marker'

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
  canDrag?: boolean
  dragTarget?: HandleKind | null
  onDrag?: (kind: HandleKind, point: Point, done: boolean) => void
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
  canDrag = false,
  dragTarget = null,
  onDrag,
  setFrame,
  mark,
  trim,
  paused,
  setPaused,
  setError,
}: Props) {
  const video = useRef<HTMLVideoElement>(null)
  const playCanvas = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState([1280, 640])
  const [overlay, setOverlay] = useState(true)
  const [focus, setFocus] = useState<boolean | null>(null)
  const captured = useRef(false)
  const [wide, setWide] = useState(false)
  const [rate, setRate] = useState(1)
  const rateRef = useRef(rate)
  rateRef.current = rate
  const hasCanvasFrame = useRef(false)
  const [w, h] = size,
    last = stamps.length - 1,
    t = stamps[frame] ?? 0
  const [hovered, setHovered] = useState<HandleKind | null>(null)
  const [dragging, setDragging] = useState<HandleKind | null>(null)
  const [selected, setSelected] = useState<HandleKind | null>(null)
  const dragRef = useRef<{
    kind: HandleKind
    pointerId: number
    viewport: { viewW: number; viewH: number; x0: number; y0: number }
  } | null>(null)
  const suppressClick = useRef(false)
  const [ready, setReady] = useState(false)
  const [presented, setPresented] = useState<number | null>(null)
  const shown = useRef<number | null>(null)
  const activeFrame = paused ? (presented !== frame ? null : presented) : (shown.current ?? presented)
  const compositePlayback = !paused && ready && overlay && samples.length > 0 && !!file
  const showCanvas = compositePlayback || (paused && activeFrame === null && hasCanvasFrame.current)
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
    return rim && rim.quality > 0 && rim.r > 0 ? '轮缘锁定' : center && marker ? '已标定' : '原始画面'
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
  const liveViewW = focused ? span : w
  const liveViewH = focused ? span : h
  const liveX0 = Math.max(0, Math.min(w - liveViewW, pivot.x - liveViewW / 2))
  const liveY0 = Math.max(0, Math.min(h - liveViewH, pivot.y - liveViewH / 2))
  // Keep viewport steady during an active handle drag so zoomed-in dragging never jitters.
  const lockedView = dragRef.current?.viewport
  const viewW = lockedView ? lockedView.viewW : liveViewW
  const viewH = lockedView ? lockedView.viewH : liveViewH
  const x0 = lockedView ? lockedView.x0 : liveX0
  const y0 = lockedView ? lockedView.y0 : liveY0
  const u = Math.min(viewW, viewH) / 640
  const dragEnabled = !!(canDrag && onDrag && ready && paused && activeFrame === start && !review)
  const activeHandle = dragging ?? hovered
  function loaded(v: HTMLVideoElement) {
    if (captured.current || !v.videoWidth || !v.videoHeight || v.readyState < 2) return
    captured.current = true
    setSize([v.videoWidth, v.videoHeight])
    setReady(true)
    if (!onDetect) return
    const scale = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight))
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
    hasCanvasFrame.current = false
    dragRef.current = null
    setDragging(null)
    setHovered(null)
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
    const ctrl = new AbortController()
    const cleanup = () => {
      stopped = true
      ctrl.abort()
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
      // Safari / MOV decoders may settle a few milliseconds off the packet PTS,
      // but never accept an adjacent frame (cap strictly below half a frame).
      return Math.abs(v.currentTime - t) <= Math.min(0.006, frameSpan * 0.45)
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
              Math.abs(meta.mediaTime - t) <= Math.min(0.006, frameSpan * 0.45))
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
    let lastUiSync = 0
    // Atomic single-canvas compositing: draws the exact decoded video bitmap and its matching
    // tracking reticle in one pass so video and overlay can never desync on Safari or Chrome.
    function drawComposite(
      source: CanvasImageSource,
      srcW: number,
      srcH: number,
      rot: number,
      flp: boolean,
      n: number,
    ) {
      const canvas = playCanvas.current
      if (!canvas || !w || !h) return
      const scale = Math.min(1, 1440 / Math.max(w, h))
      const cw = Math.max(1, Math.round(w * scale))
      const ch = Math.max(1, Math.round(h * scale))
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw
        canvas.height = ch
      }
      const ctx = canvas.getContext('2d', { alpha: false })
      if (!ctx) return
      const alreadyRotated = rot % 180 !== 0 && w !== h && (srcW > srcH) === (w > h)
      const effRot = alreadyRotated ? 0 : rot
      const drawW = effRot % 180 === 0 ? w : h
      const drawH = effRot % 180 === 0 ? h : w
      ctx.save()
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      ctx.translate(w / 2, h / 2)
      if (flp) ctx.scale(-1, 1)
      if (effRot) ctx.rotate((effRot * Math.PI) / 180)
      ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH)
      ctx.restore()
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      hasCanvasFrame.current = true

      const sample = positions.get(Math.round(stamps[n] * 1e6))
      const sdx = sample?.dx ?? 0
      const sdy = sample?.dy ?? 0
      const st = sample?.status ?? (sample ? (sample.quality ? 'observed' : 'missing') : null)
      const pt = sample
        ? st === 'missing'
          ? null
          : sample.rawX != null && sample.rawY != null
            ? { x: sample.rawX, y: sample.rawY }
            : { x: sample.x + sdx, y: sample.y + sdy }
        : n === start
          ? marker
          : null
      const col = st === 'uncertain' ? '#ffc557' : st === 'corrected' ? '#7fd2ff' : '#74ffce'
      const pxScale = u * 1.15

      ctx.save()
      if (pt) {
        ctx.beginPath()
        ctx.rect(0, 0, w, h)
        ctx.arc(pt.x, pt.y, 19 * u, 0, Math.PI * 2, true)
        ctx.clip('evenodd')
      }
      if (wheel) {
        ctx.beginPath()
        ctx.arc(wheel.x + sdx, wheel.y + sdy, wheel.r, 0, Math.PI * 2)
        ctx.strokeStyle = 'rgba(17,19,29,0.72)'
        ctx.lineWidth = 3.6 * pxScale
        ctx.stroke()
        ctx.strokeStyle = '#b9b3ff'
        ctx.lineWidth = 1.6 * pxScale
        ctx.stroke()
      }
      if (center) {
        const cx = center.x + sdx
        const cy = center.y + sdy
        if (radius > 0) {
          ctx.save()
          ctx.setLineDash([5 * pxScale, 5 * pxScale])
          ctx.beginPath()
          ctx.arc(cx, cy, radius, 0, Math.PI * 2)
          ctx.strokeStyle = 'rgba(18,22,26,0.7)'
          ctx.lineWidth = 3 * pxScale
          ctx.stroke()
          ctx.strokeStyle = '#79ffce'
          ctx.lineWidth = 1.25 * pxScale
          ctx.stroke()
          ctx.restore()
        }
        ctx.strokeStyle = '#fdfdfd'
        ctx.lineWidth = 2 * u
        ctx.beginPath()
        ctx.arc(cx, cy, 10 * u, 0, Math.PI * 2)
        ctx.moveTo(cx - 20 * u, cy)
        ctx.lineTo(cx - 5 * u, cy)
        ctx.moveTo(cx + 5 * u, cy)
        ctx.lineTo(cx + 20 * u, cy)
        ctx.moveTo(cx, cy - 20 * u)
        ctx.lineTo(cx, cy - 5 * u)
        ctx.moveTo(cx, cy + 5 * u)
        ctx.lineTo(cx, cy + 20 * u)
        ctx.stroke()
      }
      if (pt && center) {
        ctx.beginPath()
        ctx.moveTo(center.x + sdx, center.y + sdy)
        ctx.lineTo(pt.x, pt.y)
        ctx.strokeStyle = col
        ctx.lineWidth = 1.8 * u
        ctx.stroke()
      }
      ctx.restore()

      if (pt) {
        ctx.save()
        if (st === 'uncertain') ctx.setLineDash([5 * pxScale, 4 * pxScale])
        ctx.beginPath()
        ctx.arc(pt.x, pt.y, 23 * u, 0, Math.PI * 2)
        ctx.strokeStyle = '#0a1116'
        ctx.lineWidth = 4 * pxScale
        ctx.stroke()
        ctx.strokeStyle = col
        ctx.lineWidth = 2 * pxScale
        ctx.stroke()
        ctx.setLineDash([])
        // Inner reticle ticks
        ctx.beginPath()
        ctx.moveTo(pt.x - 21 * u, pt.y)
        ctx.lineTo(pt.x - 15 * u, pt.y)
        ctx.moveTo(pt.x + 15 * u, pt.y)
        ctx.lineTo(pt.x + 21 * u, pt.y)
        ctx.moveTo(pt.x, pt.y - 21 * u)
        ctx.lineTo(pt.x, pt.y - 15 * u)
        ctx.moveTo(pt.x, pt.y + 15 * u)
        ctx.lineTo(pt.x, pt.y + 21 * u)
        ctx.strokeStyle = '#0a1116'
        ctx.lineWidth = 3.2 * u
        ctx.stroke()
        ctx.strokeStyle = col
        ctx.lineWidth = 1.5 * u
        ctx.stroke()
        // Center pinpoint dot
        ctx.beginPath()
        ctx.arc(pt.x, pt.y, 3.4 * u, 0, Math.PI * 2)
        ctx.fillStyle = '#0a1116'
        ctx.fill()
        ctx.beginPath()
        ctx.arc(pt.x, pt.y, 2.1 * u, 0, Math.PI * 2)
        ctx.fillStyle = col
        ctx.fill()
        ctx.restore()
      }
    }
    function startNativePlayback() {
      if (stopped) return
      function syncNative(time: number, nowMs: number) {
        if (stopped || v.seeking || v.ended) return
        const n = frameAt(stamps, time)
        const changed = n !== shown.current
        shown.current = n
        if (compositePlayback) {
          if (v.readyState >= 2) drawComposite(v, w, h, 0, false, n)
        } else if (changed) {
          flushSync(() => setPresented(n))
        }
        if (changed && nowMs - lastUiSync >= 80) {
          lastUiSync = nowMs
          startTransition(() => setFrame(n))
        }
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
        const follow: VideoFrameRequestCallback = (now, metadata) => {
          if (stopped) return
          syncNative(metadata.mediaTime, now)
          if (!stopped) videoId = v.requestVideoFrameCallback(follow)
        }
        videoId = v.requestVideoFrameCallback(follow)
      } else {
        function tick(now: number) {
          if (stopped) return
          syncNative(v.currentTime, now)
          if (!stopped) animationId = requestAnimationFrame(tick)
        }
        animationId = requestAnimationFrame(tick)
      }
    }

    if (compositePlayback && file) {
      // Keep HTMLVideoElement paused and stream decoded frames directly via WebCodecs so
      // each frame's pixels and tracking circle are guaranteed to come from the exact same PTS.
      v.pause()
      const startIdx = frame >= last ? 0 : frame
      if (v.readyState >= 2) drawComposite(v, w, h, 0, false, shown.current ?? startIdx)
      void playDecodedFrames({
        file,
        startTime: stamps[startIdx],
        endTime: stamps[last],
        getRate: () => rateRef.current,
        onFrame: (source, srcW, srcH, rot, flp, mediaT) => {
          if (stopped) return
          const n = frameAt(stamps, mediaT)
          const changed = n !== shown.current
          shown.current = n
          drawComposite(source, srcW, srcH, rot, flp, n)
          const now = performance.now()
          if (changed && now - lastUiSync >= 70) {
            lastUiSync = now
            startTransition(() => setFrame(n))
          }
        },
        onEnd: () => {
          if (stopped) return
          shown.current = last
          setFrame(last)
          setPaused(true)
        },
        onFallback: startNativePlayback,
        signal: ctrl.signal,
      })
      return cleanup
    }

    startNativePlayback()
    return cleanup
  }, [ready, file, stamps, paused, paused ? frame : -1, compositePlayback ? 0 : rate, compositePlayback, positions, center, marker, wheel, radius, start, u, w, h])
  // Arrow keys nudge the last-touched handle by 1 video pixel (Shift = 5) for pixel-exact centring.
  useEffect(() => {
    if (!dragEnabled || !onDrag) return
    function key(e: KeyboardEvent) {
      const sel = selected ?? (marker ? 'marker' : null)
      if (!sel || e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return
      const dxKey = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
      const dyKey = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
      if (!dxKey && !dyKey) return
      const step = e.shiftKey ? 5 : 1
      const clampX = (v: number) => Math.max(0, Math.min(w - 1, v))
      const clampY = (v: number) => Math.max(0, Math.min(h - 1, v))
      if (sel === 'marker' && marker) {
        e.preventDefault()
        onDrag!('marker', { x: clampX(marker.x + dxKey * step), y: clampY(marker.y + dyKey * step) }, true)
      } else if (sel === 'center' && center) {
        e.preventDefault()
        onDrag!('center', { x: clampX(center.x + dxKey * step), y: clampY(center.y + dyKey * step) }, true)
      } else if (sel === 'rim' && wheel && center) {
        e.preventDefault()
        const grow = (dxKey > 0 || dyKey < 0 ? 1 : -1) * step
        onDrag!('rim', { x: center.x, y: center.y - Math.max(1, wheel.r + grow) }, true)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [dragEnabled, onDrag, selected, marker, center, wheel, w, h])
  function toggle() {
    if (!paused) {
      const v = video.current
      v?.pause()
      const idx = compositePlayback
        ? shown.current
        : v && stamps.length
          ? frameAt(stamps, v.currentTime)
          : shown.current
      if (idx !== null) setFrame(idx)
    }
    setPaused(!paused)
  }
  function step(i: number) {
    if (last < 0) return
    hasCanvasFrame.current = false
    setPaused(true)
    setFrame(Math.min(last, Math.max(0, i)))
  }
  function toVideoPoint(clientX: number, clientY: number, clamp = false): Point | null {
    const el = video.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    let x = ((clientX - rect.left) * w) / rect.width
    let y = ((clientY - rect.top) * h) / rect.height
    if (clamp) {
      x = Math.max(0, Math.min(w - 1, x))
      y = Math.max(0, Math.min(h - 1, y))
      return { x, y }
    }
    return x >= 0 && x < w && y >= 0 && y < h ? { x, y } : null
  }
  function hitHandle(p: Point): HandleKind | null {
    if (!dragEnabled || (!overlay && !targeting)) return null
    const m = point ?? marker
    if (m && Math.hypot(p.x - m.x, p.y - m.y) <= 30 * u) return 'marker'
    if (center && Math.hypot(p.x - (center.x + dx), p.y - (center.y + dy)) <= 24 * u) return 'center'
    if (wheel && Math.abs(Math.hypot(p.x - (wheel.x + dx), p.y - (wheel.y + dy)) - wheel.r) <= 16 * u) {
      return 'rim'
    }
    return null
  }
  function onSvgPointerDown(e: PointerEvent<SVGSVGElement>) {
    if (e.button !== 0 || !dragEnabled || !onDrag) return
    const el = video.current
    if (!el || el.seeking || el.readyState < 2 || activeFrame !== frame || shown.current !== frame) return
    const pt = toVideoPoint(e.clientX, e.clientY, false)
    if (!pt) return
    const kind = dragTarget ?? hitHandle(pt)
    if (!kind) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { kind, pointerId: e.pointerId, viewport: { viewW, viewH, x0, y0 } }
    setDragging(kind)
    setHovered(kind)
    setSelected(kind)
    suppressClick.current = true
    onDrag(kind, pt, false)
  }
  function onSvgPointerMove(e: PointerEvent<SVGSVGElement>) {
    const active = dragRef.current
    if (active && active.pointerId === e.pointerId && onDrag) {
      const pt = toVideoPoint(e.clientX, e.clientY, true)
      if (pt) onDrag(active.kind, pt, false)
      return
    }
    if (!dragEnabled || dragTarget) {
      if (hovered) setHovered(null)
      return
    }
    const pt = toVideoPoint(e.clientX, e.clientY, false)
    const next = pt ? hitHandle(pt) : null
    if (next !== hovered) setHovered(next)
  }
  function endDrag(e: PointerEvent<SVGSVGElement>) {
    const active = dragRef.current
    if (!active || active.pointerId !== e.pointerId) return
    const pt = toVideoPoint(e.clientX, e.clientY, true)
    dragRef.current = null
    setDragging(null)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    if (pt && onDrag) onDrag(active.kind, pt, true)
    window.setTimeout(() => {
      suppressClick.current = false
    }, 0)
  }
  function hit(e: MouseEvent<SVGSVGElement>) {
    if (suppressClick.current) {
      suppressClick.current = false
      return
    }
    const el = video.current!
    if (!ready || last < 0) return
    if (!targeting || !paused) {
      toggle()
      return
    }
    if (el.seeking || el.readyState < 2 || activeFrame !== frame || shown.current !== frame) return
    // Map directly through the rendered video box (avoids Safari getScreenCTM() bugs on cropped/scaled SVGs).
    const pt = toVideoPoint(e.clientX, e.clientY, false)
    if (pt) mark(pt)
  }
  const svgClass = dragging
    ? 'grabbing'
    : targeting
      ? 'targeting'
      : hovered
        ? 'grab'
        : ''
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
                shown.current = last
                setPresented(last)
                setFrame(last)
                setPaused(true)
              }}
              onError={() => setError('此设备无法播放该文件，请转为 H.264 MP4 后导入。')}
            />
            <canvas ref={playCanvas} style={{ display: showCanvas ? 'block' : 'none' }} />
            <svg
              className={svgClass}
              viewBox={'0 0 ' + w + ' ' + h}
              preserveAspectRatio="none"
              onClick={hit}
              onPointerDown={onSvgPointerDown}
              onPointerMove={onSvgPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onPointerLeave={() => {
                if (!dragRef.current && hovered) setHovered(null)
              }}
            >
              {!showCanvas && point && (
                <defs>
                  <mask id={hideCenter} maskUnits="userSpaceOnUse" x={0} y={0} width={w} height={h}>
                    <rect fill="white" x={0} y={0} width={w} height={h} />
                    <circle fill="black" cx={point.x} cy={point.y} r={19 * u} />
                  </mask>
                </defs>
              )}
              {!showCanvas && activeFrame !== null && (overlay || targeting) && (
                <g fill="none">
                  <g mask={point ? 'url(#' + hideCenter + ')' : undefined}>
                    <g transform={'translate(' + dx + ' ' + dy + ')'}>
                      {wheel && (
                        <g fill="none" stroke="#11131d">
                          <circle
                            cx={wheel.x}
                            cy={wheel.y}
                            r={wheel.r}
                            strokeWidth={activeHandle === 'rim' ? '4.8' : '3.6'}
                            strokeOpacity=".72"
                            vectorEffect="non-scaling-stroke"
                          />
                          <circle
                            cx={wheel.x}
                            cy={wheel.y}
                            r={wheel.r}
                            stroke={activeHandle === 'rim' ? '#dad6ff' : '#b9b3ff'}
                            strokeWidth={activeHandle === 'rim' ? '2.4' : '1.6'}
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
                            strokeWidth={activeHandle === 'center' ? '2.5' : '2'}
                            stroke={activeHandle === 'center' ? '#dad6ff' : 'white'}
                          >
                            <circle r="10" stroke={activeHandle === 'center' ? '#dad6ff' : '#fdfdfd'} />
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
                        strokeWidth={activeHandle === 'marker' ? '5.2' : '4'}
                        vectorEffect="non-scaling-stroke"
                      />
                      <circle
                        cx={point.x}
                        cy={point.y}
                        r={23 * u}
                        stroke={color}
                        strokeWidth={activeHandle === 'marker' ? '2.8' : '2'}
                        vectorEffect="non-scaling-stroke"
                      />
                      <g
                        transform={'translate(' + point.x + ' ' + point.y + ') scale(' + u + ')'}
                        strokeDasharray="none"
                      >
                        <path
                          d="M-21 0h6 M15 0h6 M0 -21v6 M0 15v6"
                          stroke="#0a1116"
                          strokeWidth="3.2"
                        />
                        <path
                          d="M-21 0h6 M15 0h6 M0 -21v6 M0 15v6"
                          stroke={color}
                          strokeWidth="1.5"
                        />
                        <circle r="3.4" fill="#0a1116" stroke="none" />
                        <circle r="2.1" fill={color} stroke="none" />
                      </g>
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
        {(prompt || (dragEnabled && (center || marker || wheel))) && ready && (
          <div className="prompt">
            <ScanLine />{' '}
            {prompt ||
              (dragging === 'marker'
                ? '松开完成标记微调'
                : dragging === 'center'
                  ? '松开完成轴心微调'
                  : dragging === 'rim'
                    ? '松开完成轮缘微调'
                    : wheel
                      ? '可拖拽轴心、轮缘或圆圈微调，选中后方向键 1 px 微调（Shift 5 px）'
                      : '可拖拽轴心或圆圈微调，选中后方向键 1 px 微调（Shift 5 px）')}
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
