import { BlobSource, EncodedPacketSink, Input, MP4, QTFF, VideoSampleSink, WEBM } from 'mediabunny'

const EPS = 0.000002
const seconds = (t: number) => Math.max(0, Math.round(t * 1e6) / 1e6)

export type FramePlayerOpts = {
  file: File
  startTime: number
  endTime: number
  getRate: () => number
  onFrame: (
    source: CanvasImageSource,
    srcW: number,
    srcH: number,
    rot: number,
    flp: boolean,
    t: number,
  ) => void
  onEnd: () => void
  onFallback: () => void
  signal: AbortSignal
}

function nextFrame(signal: AbortSignal): Promise<number> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(performance.now())
    let id = 0
    const onAbort = () => {
      cancelAnimationFrame(id)
      resolve(performance.now())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    id = requestAnimationFrame((now) => {
      signal.removeEventListener('abort', onAbort)
      resolve(now)
    })
  })
}

/**
 * Streams decoded VideoFrames directly via WebCodecs (mediabunny) and paces them with rAF,
 * guaranteeing that each drawn video bitmap and its tracking sample share the exact same PTS
 * without relying on HTMLVideoElement's asynchronous hardware compositor layer.
 */
export async function playDecodedFrames({
  file,
  startTime,
  endTime,
  getRate,
  onFrame,
  onEnd,
  onFallback,
  signal,
}: FramePlayerOpts) {
  if (typeof VideoDecoder === 'undefined') {
    onFallback()
    return
  }
  const input = new Input({ formats: [MP4, QTFF, WEBM], source: new BlobSource(file) })
  let emitted = false
  try {
    const track = await input.getPrimaryVideoTrack()
    if (signal.aborted) return
    if (!track || !(await track.canDecode())) {
      onFallback()
      return
    }
    const trackRot = await track.getRotation()
    const trackFlip = await track.getFlip()
    const packet = await new EncodedPacketSink(track).getPacket(startTime + EPS, { metadataOnly: true })
    if (signal.aborted) return
    const from = Math.max(0, (packet?.timestamp ?? startTime) - EPS)
    const sink = new VideoSampleSink(track)

    let clockAnchor = 0
    let mediaAnchor = 0
    let lastRate = getRate()
    let useBitmap = typeof createImageBitmap === 'function'

    for await (const sample of sink.samples(from, endTime + EPS)) {
      try {
        if (signal.aborted) return
        const t = seconds(sample.timestamp)
        if (t < startTime - EPS) continue
        if (t > endTime + EPS) break

        if (!emitted) {
          clockAnchor = performance.now()
          mediaAnchor = t
          lastRate = getRate()
        } else {
          // Pace display against wall clock while allowing live playbackRate changes.
          while (!signal.aborted) {
            const now = performance.now()
            const curRate = getRate()
            if (curRate !== lastRate) {
              mediaAnchor += ((now - clockAnchor) * lastRate) / 1000
              clockAnchor = now
              lastRate = curRate
            }
            const mediaElapsed = ((now - clockAnchor) * curRate) / 1000
            if (mediaElapsed >= t - mediaAnchor - 0.004) break
            await nextFrame(signal)
          }
          if (signal.aborted) return
        }

        const rot = sample.rotation ?? trackRot
        const flp = sample.flip ?? trackFlip
        const vf = sample.toVideoFrame()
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
            if (signal.aborted) return
            if (bmp) {
              onFrame(bmp, bmp.width, bmp.height, rot, flp, t)
            } else {
              onFrame(vf, vf.displayWidth || vf.codedWidth, vf.displayHeight || vf.codedHeight, rot, flp, t)
            }
            emitted = true
          } finally {
            bmp?.close()
          }
        } finally {
          vf.close()
        }
      } finally {
        sample.close()
      }
    }
    if (!signal.aborted) {
      if (emitted) onEnd()
      else onFallback()
    }
  } catch {
    if (!signal.aborted && !emitted) onFallback()
  } finally {
    input.dispose()
  }
}
