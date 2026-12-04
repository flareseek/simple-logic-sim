import type { Annotation, Point } from './model'
import type { Bounds } from './canvas-geometry'
import { lineBounds } from './canvas-layout'

const TEXT_FONT = '16px Geist, Inter, system-ui, sans-serif'
const LINE_HEIGHT = 21
const textLines = (text: string) => text.split(/\r\n|[\r\n]/)

export function annotationBounds(ctx: CanvasRenderingContext2D, mark: Annotation): Bounds {
  if (mark.kind !== 'text') return lineBounds([mark.start, mark.end])
  ctx.save()
  ctx.font = TEXT_FONT
  const lines = textLines(mark.text)
  let width = 1
  for (const line of lines) width = Math.max(width, ctx.measureText(line).width)
  ctx.restore()
  return { left: mark.start.x, top: mark.start.y, right: mark.start.x + width, bottom: mark.start.y + lines.length * LINE_HEIGHT }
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

export function drawAnnotation(ctx: CanvasRenderingContext2D, mark: Annotation, bounds: Bounds, selected: boolean, scale: number) {
  ctx.strokeStyle = selected ? '#147663' : '#687d73'
  ctx.lineWidth = Math.max(selected ? 3 : 2, 1 / scale)
  if (mark.kind === 'line') {
    ctx.beginPath()
    ctx.moveTo(mark.start.x, mark.start.y)
    ctx.lineTo(mark.end.x, mark.end.y)
    ctx.stroke()
  } else if (mark.kind === 'rectangle') {
    ctx.strokeRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top)
  } else if (mark.kind === 'text') {
    ctx.fillStyle = selected ? '#147663' : '#42554b'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    ctx.font = TEXT_FONT
    for (const [i, line] of textLines(mark.text).entries()) ctx.fillText(line, mark.start.x, mark.start.y + i * LINE_HEIGHT)
    if (selected) {
      ctx.save()
      ctx.lineWidth = 1 / scale
      ctx.setLineDash([4 / scale, 3 / scale])
      ctx.strokeRect(bounds.left - 2, bounds.top - 2, bounds.right - bounds.left + 4, bounds.bottom - bounds.top + 4)
      ctx.restore()
    }
  }
}
