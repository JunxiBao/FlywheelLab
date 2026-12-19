import {
  BlobSource,
  CanvasSink,
  EncodedPacketSink,
  Input,
  MP4,
  QTFF,
  WEBM,
  type InputVideoTrack,
} from 'mediabunny'
import { markerTracker, VisionError } from './vision'
import { rotationTracker } from './rotation'
import type { Point, Sample, VideoJob } from './video'

const unsupported = '无法解码此视频。请使用新版 Chrome 或 Edge 打开，并将视频转为 H.264 编码的 MP4。'
const epsilon = 0.000002 // WebCodecs timestamps have microsecond precision.
const seconds = (t: number) => Math.max(0, Math.round(t * 1e6) / 1e6)

async function frameTimes(track: InputVideoTrack) {
  const times = new Set<number>()
  const sink = new EncodedPacketSink(track)
  // The demuxer applies track edits. Keep positive track delays, skip negative pre-roll.
  for await (const packet of sink.packets(undefined, undefined, { metadataOnly: true })) {
    if (packet.timestamp >= -epsilon) times.add(seconds(packet.timestamp))
  }
  if (!times.size) throw new VisionError('找不到有效的视频帧，请更换文件。')
  return [...times].sort((a, b) => a - b)
}

type TrackJob = Extract<VideoJob, { type: 'track' }>

async function analyze(track: InputVideoTrack, { center, marker, start, end, radius: rim }: TrackJob) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start)
    throw new VisionError('请选择有效的起止时间。')
  if (typeof OffscreenCanvas === 'undefined' || !(await track.canDecode()))
    throw new VisionError(unsupported)

  const w = await track.getDisplayWidth(),
    h = await track.getDisplayHeight()
  if (![center, marker].every((p) => p.x >= 0 && p.x < w && p.y >= 0 && p.y < h))
    throw new VisionError('请在视频画面内标定转轴与参考点。')
  const radius = Math.hypot(center.x - marker.x, center.y - marker.y)
  if (radius < 12) throw new VisionError('标记太靠近轴心，请选取更靠外的彩色标记。')

  // Crop in presentation coordinates to preserve native wheel resolution and bound readback time on HD/4K footage.
  // The 1.32× margin leaves clearance for up to 15% rim translation plus radial edge search span.
  const half = Math.ceil((rim || radius) * 1.32)
  const left = Math.max(0, Math.floor(center.x - half))
  const top = Math.max(0, Math.floor(center.y - half))
  const cw = Math.min(w, Math.ceil(center.x + half)) - left
  const ch = Math.min(h, Math.ceil(center.y + half)) - top
  const scale = Math.min(1, (rim ? 960 : 900) / Math.max(cw, ch))
  const width = Math.max(1, Math.round(cw * scale))
  const height = Math.max(1, Math.round(ch * scale))
  const project = (p: Point) => ({ x: ((p.x - left) * width) / cw, y: ((p.y - top) * height) / ch })
  const rimScaled = rim ? rim * 0.5 * (width / cw + height / ch) : 0
  const detect: (
    pixels: Uint8ClampedArray,
    t: number,
  ) => (Point & { quality: number; dx?: number; dy?: number }) | null = rim
    ? rotationTracker(width, height, project(center), rimScaled, project(marker))
    : markerTracker(width, height, project(center), project(marker))
  const cropped = left > 0 || top > 0 || cw < w || ch < h
  const sink = new CanvasSink(track, {
    ...(cropped ? { crop: { left, top, width: cw, height: ch } } : {}),
    width,
    height,
    fit: 'fill',
    poolSize: 1,
  })
  const packet = await new EncodedPacketSink(track).getPacket(start + epsilon, { metadataOnly: true })
  const from = Math.max(0, (packet?.timestamp ?? start) - epsilon)
  const samples: Sample[] = []
  let previousProgress = -1
  for await (const { canvas, timestamp } of sink.canvases(from, end + epsilon)) {
    const t = seconds(timestamp)
    if (t < start - epsilon || t > end + epsilon) continue
    if (samples.length && samples[samples.length - 1].t >= t) continue
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new VisionError('无法读取视频画面，请更新浏览器后重试。')
    const point = detect(ctx.getImageData(0, 0, width, height).data, t)
    const theta = point
      ? Math.atan2((point.y * ch) / height + top - center.y, (point.x * cw) / width + left - center.x)
      : 0
    samples.push(
      point
        ? {
            t,
            x: center.x + radius * Math.cos(theta),
            y: center.y + radius * Math.sin(theta),
            quality: point.quality,
            dx: ((point.dx ?? 0) * cw) / width,
            dy: ((point.dy ?? 0) * ch) / height,
          }
        : { t, x: 0, y: 0, quality: 0 },
    )
    const progress = Math.min(1, Math.max(0, (t - start) / (end - start)))
    if (progress >= previousProgress + 0.01) {
      postMessage({ progress })
      previousProgress = progress
    }
  }
  if (!samples.length) throw new VisionError('所选区间没有可读帧，请调整起止时间。')
  postMessage({ progress: 1 })
  return samples
}

self.onmessage = async ({ data }: MessageEvent<VideoJob>) => {
  const input = new Input({ formats: [MP4, QTFF, WEBM], source: new BlobSource(data.file) })
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track) throw new VisionError('文件中没有视频轨道，请检查原始录像。')
    const result = data.type === 'frames' ? await frameTimes(track) : await analyze(track, data)
    postMessage({ result })
  } catch (err) {
    postMessage({ error: err instanceof VisionError ? err.message : unsupported })
  } finally {
    input.dispose()
  }
}
