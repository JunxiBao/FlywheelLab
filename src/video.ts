export type Point = { x: number; y: number }
export type Sample = Point & { t: number; quality: number; dx?: number; dy?: number; rawX?:number;rawY?:number;status?:'observed'|'uncertain'|'missing'|'corrected' }
export type Rim = Point & { r: number; quality: number }

export type VideoJob =
  | { type: 'frames'; file: File }
  | {
      type: 'track'
      file: File
      center: Point
      marker: Point
      start: number
      end: number
      radius?: number
    }

function run<T>(job: VideoJob, progress?: (p: number) => void, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const worker = new Worker(new URL('./video.worker.ts', import.meta.url), { type: 'module' })
    function dispose() {
      signal?.removeEventListener('abort', abort)
      worker.terminate()
    }
    function abort() {
      dispose()
      reject(new DOMException('已取消分析', 'AbortError'))
    }
    signal?.addEventListener('abort', abort, { once: true })
    worker.onerror = () => {
      dispose()
      reject(new Error('视频分析模块加载失败，请刷新页面后重试。'))
    }
    worker.onmessage = ({ data }) => {
      if ('progress' in data) return progress?.(data.progress)
      dispose()
      if ('error' in data) reject(new Error(data.error))
      else resolve(data.result)
    }
    worker.postMessage(job)
  })
}

/** Presentation timestamps in seconds, in the same coordinate system as video.currentTime. */
export function getFrames(file: File): Promise<number[]> {
  return run({ type: 'frames', file })
}

/** Both calibration points and returned positions are in display pixels (after rotation). */
export function track(
  file: File,
  center: Point,
  marker: Point,
  start: number,
  end: number,
  progress: (p: number) => void,
  signal: AbortSignal,
  radius?: number,
): Promise<Sample[]> {
  return run({ type: 'track', file, center, marker, start, end, radius }, progress, signal)
}
