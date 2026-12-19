import type { Point } from './video'
import { rotationTracker } from './rotation'
import { markerTracker } from './vision'

type Out = Point & { quality: number; dx?: number; dy?: number }

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

// Whole-wheel texture registration cross-checked against a vivid colored marker (when one exists).
// Two independent estimators guard against wrong-branch jumps on symmetric wheels, static colorful
// objects seen through spokes, and brief occlusions. The output always lies on the user's reference
// radius and starts exactly at the user's chosen reference point.
export function hybridTracker(width: number, height: number, center: Point, r: number, marker: Point) {
  const texture = rotationTracker(width, height, center, r, marker)
  const radius = Math.hypot(marker.x - center.x, marker.y - center.y)
  const clickAngle = Math.atan2(marker.y - center.y, marker.x - center.x)
  let color: ReturnType<typeof markerTracker> | null = null
  let colorDead = false
  let colorOffset: number | null = null
  let lastDx = 0
  let lastDy = 0

  return (pixels: Uint8ClampedArray, t: number): Out | null => {
    const tex = texture(pixels, t)
    let blob: (Point & { quality: number }) | null = null
    if (!colorDead) {
      try {
        color ??= markerTracker(width, height, center, marker)
        blob = color(pixels, t)
      } catch {
        // No distinct colored marker at the start frame: rely on texture only.
        if (colorOffset === null) colorDead = true
        blob = null
      }
    }
    let colorAngle: number | null = null
    if (blob) {
      const a = Math.atan2(blob.y - center.y, blob.x - center.x)
      colorOffset ??= clickAngle - a
      colorAngle = a + colorOffset
    }
    const texAngle = tex ? Math.atan2(tex.y - center.y, tex.x - center.x) : null

    let angle: number | null = null
    let quality = 0
    if (texAngle !== null && colorAngle !== null && blob) {
      if (Math.abs(wrap(texAngle - colorAngle)) > 0.26 && blob.quality > 0.3) {
        angle = colorAngle
        quality = blob.quality
        texture.resync(-colorAngle)
      } else {
        angle = texAngle
        quality = tex!.quality
      }
    } else if (texAngle !== null) {
      angle = texAngle
      quality = tex!.quality
    } else if (colorAngle !== null && blob) {
      angle = colorAngle
      quality = blob.quality
      texture.resync(-colorAngle)
    }
    if (tex) {
      lastDx = tex.dx ?? 0
      lastDy = tex.dy ?? 0
    }
    if (angle === null) return null
    return {
      x: center.x + radius * Math.cos(angle),
      y: center.y + radius * Math.sin(angle),
      dx: lastDx,
      dy: lastDy,
      quality,
    }
  }
}
