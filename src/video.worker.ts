import {
  BlobSource,
  EncodedPacketSink,
  Input,
  MP4,
  QTFF,
  VideoSampleSink,
  WEBM,
  type InputVideoTrack,
} from 'mediabunny'
import { markerTracker, VisionError } from './vision'
import { hybridTracker } from './hybrid'
import type { Point, Sample, VideoJob } from './video'

const unsupported = '无法解码此视频。请使用新版 Chrome、Safari 或 Edge 打开，并将视频转为 H.264 编码的 MP4。'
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

  const w = await track.getDisplayWidth()
  const h = await track.getDisplayHeight()
  const trackRotation = await track.getRotation()
  const trackFlip = await track.getFlip()
  if (![center, marker].every((p) => p.x >= 0 && p.x < w && p.y >= 0 && p.y < h))
    throw new VisionError('请在视频画面内标定转轴与参考点。')
  const radius = Math.hypot(center.x - marker.x, center.y - marker.y)
  if (radius < 12) throw new VisionError('标记太靠近轴心，请选取更靠外的彩色标记。')

  // Bound both the full-frame draw canvas and the wheel crop readback region.
  // We always draw the full frame via 5-argument drawImage (never 9-argument VideoFrame crop,
  // which triggers blank/shifted frames in Safari/WebKit OffscreenCanvas) and crop via getImageData.
  const half = Math.ceil((rim || radius) * 1.32)
  const left = Math.max(0, Math.floor(center.x - half))
  const top = Math.max(0, Math.floor(center.y - half))
  const cw = Math.min(w, Math.ceil(center.x + half)) - left
  const ch = Math.min(h, Math.ceil(center.y + half)) - top
  const scale = Math.min(1, 1600 / Math.max(w, h), (rim ? 960 : 900) / Math.max(cw, ch))
  const fullW = Math.max(1, Math.round(w * scale))
  const fullH = Math.max(1, Math.round(h * scale))
  const sx = Math.max(0, Math.min(fullW - 1, Math.floor((left * fullW) / w)))
  const sy = Math.max(0, Math.min(fullH - 1, Math.floor((top * fullH) / h)))
  const width = Math.max(1, Math.min(fullW - sx, Math.ceil(((left + cw) * fullW) / w) - sx))
  const height = Math.max(1, Math.min(fullH - sy, Math.ceil(((top + ch) * fullH) / h) - sy))

  const project = (p: Point) => ({ x: (p.x * fullW) / w - sx, y: (p.y * fullH) / h - sy })
  const rimScaled = rim ? rim * 0.5 * (fullW / w + fullH / h) : 0
  const detect: (
    pixels: Uint8ClampedArray,
    t: number,
  ) => (Point & { quality: number; dx?: number; dy?: number }) | null = rim
    ? hybridTracker(width, height, project(center), rimScaled, project(marker))
    : markerTracker(width, height, project(center), project(marker))

  const fullCanvas = new OffscreenCanvas(fullW, fullH)
  const fullCtx = fullCanvas.getContext('2d', { willReadFrequently: true })
  if (!fullCtx) throw new VisionError('无法读取视频画面，请更新浏览器后重试。')

  const sink = new VideoSampleSink(track)
  const packet = await new EncodedPacketSink(track).getPacket(start + epsilon, { metadataOnly: true })
  const from = Math.max(0, (packet?.timestamp ?? start) - epsilon)
  const samples: Sample[] = []
  let previousProgress = -1
  // Report positions on the user's exact reference radius, anchored so the first frame lands precisely on
  // the point the user clicked (colored-blob mode measures the blob's own centroid internally).
  const clickAngle = Math.atan2(marker.y - center.y, marker.x - center.x)
  let angleOffset: number | null = null
  let useBitmap = typeof createImageBitmap === 'function'

  function drawFullFrame(source: CanvasImageSource, srcW: number, srcH: number, rot: number, flp: boolean) {
    // Guard against browsers that already bake display rotation into VideoFrame/ImageBitmap.
    const alreadyRotated = rot % 180 !== 0 && w !== h && (srcW > srcH) === (w > h)
    const effRot = alreadyRotated ? 0 : rot
    const drawW = effRot % 180 === 0 ? fullW : fullH
    const drawH = effRot % 180 === 0 ? fullH : fullW
    fullCtx!.save()
    fullCtx!.setTransform(1, 0, 0, 1, 0, 0)
    fullCtx!.clearRect(0, 0, fullW, fullH)
    fullCtx!.translate(fullW / 2, fullH / 2)
    if (flp) fullCtx!.scale(-1, 1)
    if (effRot) fullCtx!.rotate((effRot * Math.PI) / 180)
    fullCtx!.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH)
    fullCtx!.restore()
  }

  function hasImageContent(pixels: Uint8ClampedArray) {
    const step = Math.max(4, Math.floor(pixels.length / 4096) * 4)
    for (let i = 0; i < pixels.length; i += step) {
      if (pixels[i] | pixels[i + 1] | pixels[i + 2]) return true
    }
    return false
  }

  for await (const sample of sink.samples(from, end + epsilon)) {
    try {
      const t = seconds(sample.timestamp)
      if (t < start - epsilon || t > end + epsilon) continue
      if (samples.length && samples[samples.length - 1].t >= t) continue

      const rot = sample.rotation ?? trackRotation
      const flp = sample.flip ?? trackFlip
      const vf = sample.toVideoFrame()
      let pixels: Uint8ClampedArray
      try {
        let bmp: ImageBitmap | null = null
        if (useBitmap) {
          try {
            bmp = await createImageBitmap(vf)
          } catch {
            useBitmap = false
          }
        }
        try {
          if (bmp) {
            drawFullFrame(bmp, bmp.width, bmp.height, rot, flp)
          } else {
            drawFullFrame(vf, vf.displayWidth || vf.codedWidth, vf.displayHeight || vf.codedHeight, rot, flp)
          }
        } finally {
          bmp?.close()
        }
        pixels = fullCtx.getImageData(sx, sy, width, height).data
        // On frame 0, verify the ImageBitmap path produced non-blank pixels; fall back to direct drawImage if not.
        if (!samples.length && useBitmap && !hasImageContent(pixels)) {
          useBitmap = false
          drawFullFrame(vf, vf.displayWidth || vf.codedWidth, vf.displayHeight || vf.codedHeight, rot, flp)
          pixels = fullCtx.getImageData(sx, sy, width, height).data
        }
        if (!samples.length && !hasImageContent(pixels)) {
          throw new VisionError('视频首帧解码为空白，请将视频转为 H.264 编码的 MP4 后重试。')
        }
      } finally {
        vf.close()
      }

      const point = detect(pixels, t)
      if (point) {
        const px = ((point.x + sx) * w) / fullW
        const py = ((point.y + sy) * h) / fullH
        const measured = Math.atan2(py - center.y, px - center.x)
        if (angleOffset === null) angleOffset = rim ? 0 : clickAngle - measured
        const theta = measured + angleOffset
        samples.push({
          t,
          x: center.x + radius * Math.cos(theta),
          y: center.y + radius * Math.sin(theta),
          quality: point.quality,
          dx: ((point.dx ?? 0) * w) / fullW,
          dy: ((point.dy ?? 0) * h) / fullH,
        })
      } else {
        samples.push({ t, x: 0, y: 0, quality: 0 })
      }

      const progress = Math.min(1, Math.max(0, (t - start) / (end - start)))
      if (progress >= previousProgress + 0.01) {
        postMessage({ progress })
        previousProgress = progress
      }
    } finally {
      sample.close()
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
