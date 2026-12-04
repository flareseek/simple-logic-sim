import type { Annotation, Point } from './model'
import type { Bounds } from './canvas-geometry'
import { lineBounds } from './canvas-layout'

const TEXT_FONT = '16px Geist, Inter, system-ui, sans-serif'
const LINE_HEIGHT = 21

export interface AnnotationLayout {
  mark: Annotation
  bounds: Bounds
  paintBounds?: Bounds
  text?: { lines: string[]; width: number; ink?: Bounds }
}

function measureAnnotationText(ctx: CanvasRenderingContext2D, text: string) {
  const lines = text.split(/\r\n|[\r\n]/)
  ctx.save()
  ctx.font = TEXT_FONT
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  const height = lines.length * LINE_HEIGHT
  let width = 1, left = 0, right = 0, top = 0, bottom = height
  for (let i = 0; i < lines.length; i++) {
    const metrics = ctx.measureText(lines[i]), y = i * LINE_HEIGHT
    width = Math.max(width, metrics.width)
    left = Math.min(left, -metrics.actualBoundingBoxLeft)
    right = Math.max(right, metrics.actualBoundingBoxRight)
    top = Math.min(top, y - metrics.actualBoundingBoxAscent)
    bottom = Math.max(bottom, y + metrics.actualBoundingBoxDescent)
  }
  ctx.restore()
  // Keep the advance box for hit tests and fit. Accents and other overhangs also need paint.
  const ink = left < 0 || right > width || top < 0 || bottom > height
    ? { left, right: Math.max(width, right), top, bottom } : undefined
  return { lines, width, ink }
}

export function layoutAnnotation(ctx: CanvasRenderingContext2D, mark: Annotation, previous?: AnnotationLayout): AnnotationLayout {
  if (mark.kind !== 'text') return { mark, bounds: lineBounds([mark.start, mark.end]) }
  const text = previous?.text && previous.mark.kind === 'text' && previous.mark.text === mark.text
    ? previous.text : measureAnnotationText(ctx, mark.text)
  const { x, y } = mark.start
  const bounds = { left: x, top: y, right: x + text.width, bottom: y + text.lines.length * LINE_HEIGHT }
  const ink = text.ink
  const paintBounds = ink && { left: x + ink.left, right: x + ink.right, top: y + ink.top, bottom: y + ink.bottom }
  return { mark, text, bounds, paintBounds }
}

export function annotationDistance(mark: Annotation, bounds: Bounds, point: Point, tolerance: number) {
  const { left, top, right, bottom } = bounds
  const outsideX = Math.max(0, left - point.x, point.x - right)
  const outsideY = Math.max(0, top - point.y, point.y - bottom)
  if (outsideX > tolerance || outsideY > tolerance) return Infinity
  if (mark.kind !== 'line') {
    if (mark.kind === 'text' || outsideX || outsideY) return Math.hypot(outsideX, outsideY)
    return Math.min(Math.abs(point.x - left), Math.abs(point.x - right),
      Math.abs(point.y - top), Math.abs(point.y - bottom))
  }
  const dx = mark.end.x - mark.start.x, dy = mark.end.y - mark.start.y
  const length = Math.hypot(dx, dy), ux = length ? dx / length : 0, uy = length ? dy / length : 0
  const x = point.x - mark.start.x, y = point.y - mark.start.y
  const along = Math.max(0, Math.min(length, x * ux + y * uy))
  return Math.hypot(x - along * ux, y - along * uy)
}

export function drawAnnotation(ctx: CanvasRenderingContext2D, { mark, bounds, text }: AnnotationLayout, selected: boolean, scale: number) {
  ctx.strokeStyle = selected ? '#147663' : '#687d73'
  ctx.lineWidth = Math.max(selected ? 3 : 2, 1 / scale)
  if (mark.kind === 'line') {
    ctx.beginPath()
    ctx.moveTo(mark.start.x, mark.start.y)
    ctx.lineTo(mark.end.x, mark.end.y)
    ctx.stroke()
  } else if (mark.kind === 'rectangle') {
    ctx.strokeRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top)
  } else if (text) {
    ctx.fillStyle = selected ? '#147663' : '#42554b'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    ctx.font = TEXT_FONT
    for (let i = 0; i < text.lines.length; i++) ctx.fillText(text.lines[i], mark.start.x, mark.start.y + i * LINE_HEIGHT)
    if (selected) {
      ctx.save()
      ctx.lineWidth = 1 / scale
      ctx.setLineDash([4 / scale, 3 / scale])
      ctx.strokeRect(bounds.left - 2, bounds.top - 2, bounds.right - bounds.left + 4, bounds.bottom - bounds.top + 4)
      ctx.restore()
    }
  }
}
