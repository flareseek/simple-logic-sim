import { componentScale, hasMemoryContents, isArithmetic, partPorts, pinWidths, plexerChannelCount, propertyDefaults, supportsSelectBits, type Component, type Endpoint, type Point, type Rotation } from './model.ts'
export { translatedWirePoints } from './model.ts'

export const GRID = 12
export const LED_SIDE = 18
export const PIN_SIDE = 7
export const LED_PIN_SIDE = 4
export const TRANSISTOR_PIN_OFFSET = 2 * GRID
export const SUBCIRCUIT_HALF_WIDTH = 6 * GRID
export const MEMORY_HALF_WIDTH = 4 * GRID
export const ARITHMETIC_HALF_WIDTH = 3 * GRID
const EXTENDER_FILL_OFFSET = 3 * GRID
export const snap = (n: number) => Math.round(n / GRID) * GRID
export const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y
export type Side = 'in' | 'out'
export type Pin = Endpoint & Point & { side: Side; width: number; rotation?: Rotation }

/** Upright caption anchor in world coordinates. Stagger the two ends of a
 * short wire and leave the upper side of horizontal pins for signal values. */
export function pinWidthLabel(node: Component, pin: Pin, scale: number) {
  if (node.kind === 'LED') {
    // Keep the single-bit marking on the edge of its own 24-unit pixel cell.
    return { x: node.x + (pin.x < node.x ? -7 : 7) * scale,
      y: node.y + (pin.y > node.y ? 9 : -10) * scale, align: 'center' as const, maxWidth: 8 }
  }
  const side = pin.side === 'out' ? 1 : -1
  const outward = rotateOffset({ x: side, y: 0 }, pin.rotation)
  const dx = outward.x ? 5 * outward.x : -5
  const dy = outward.y ? 0 : pin.side === 'in' ? 12 : 4
  // Rotated rows leave 17 units between contact squares on a 24-unit pitch.
  return { x: pin.x + dx * scale, y: pin.y + dy * scale,
    align: dx > 0 ? 'left' : 'right', maxWidth: outward.y ? 14 : 20 } as const
}

export interface Bounds {
  left: number
  top: number
  right: number
  bottom: number
}

export function isMemory(kind: Component['kind']): kind is 'Flip-Flop' | 'Register' | 'RAM' | 'ROM' {
  return kind === 'Flip-Flop' || kind === 'Register' || hasMemoryContents(kind)
}

export function isPlexer(kind: Component['kind']): kind is 'Multiplexer' | 'Demultiplexer' | 'Decoder' | 'Bit Selector' {
  return supportsSelectBits(kind) || kind === 'Bit Selector'
}

/** These parts have a cascading input above the symbol and a second output below. */
export function hasArithmeticAuxPins(kind: Component['kind']) {
  return kind === 'Adder' || kind === 'Subtractor' || kind === 'Multiplier' || kind === 'Divider'
}

export function fitViewport(bounds: Bounds, width: number, height: number) {
  const centerX = bounds.left / 2 + bounds.right / 2
  const centerY = bounds.top / 2 + bounds.bottom / 2
  // Halve first so finite imported coordinates cannot overflow the extent.
  const scale = Math.min(
    1.5,
    Number.MAX_VALUE / Math.max(1, Math.abs(centerX), Math.abs(centerY)),
    Math.max(1, width - 90) / 2 / Math.max(0.5, bounds.right / 2 - bounds.left / 2),
    Math.max(1, height - 100) / 2 / Math.max(0.5, bounds.bottom / 2 - bounds.top / 2),
  )
  return {
    scale,
    origin: {
      x: width / 2 - centerX * scale,
      y: height / 2 - centerY * scale,
    },
  }
}

export function baseBodyHeight(node: Component): number {
  if (node.kind === 'Subcircuit') {
    const ports = node[partPorts]
    return Math.max(2, ports?.in.length ?? 0, ports?.out.length ?? 0) * 2 * GRID
  }
  if (node.kind === 'LED') return LED_SIDE
  if (node.kind === 'Transistor') return 32
  if (node.kind === 'Tunnel') return tunnelShape(node).halfHeight * 2
  if (isMemory(node.kind)) return Math.max(2, pinWidths(node, 'to').length) * 2 * GRID
  if (hasArithmeticAuxPins(node.kind) || node.kind === 'Comparator') return 6 * GRID
  if (supportsSelectBits(node.kind)) return plexerChannelCount(node) * 2 * GRID
  const rows = node.kind === 'Splitter' || node.kind === 'Joiner' ? node.width : node.inputCount ?? propertyDefaults.inputCount
  return Math.max(2, rows) * 24
}

export function bodyHeight(node: Component): number {
  return baseBodyHeight(node) * componentScale(node)
}

export const SELECTION_HALF_WIDTH = 52
export const SELECTION_VERTICAL_PADDING = 5

export function verticalPins(node: Component): boolean {
  return node.rotation === 90 || node.rotation === 270
}

/** Place the caption opposite a perpendicular control pin. */
export function flipLabelSide(node: Component): boolean {
  const top = !node.rotation || node.rotation === 270
  if (node.kind === 'Controlled Buffer' || isPlexer(node.kind)) return !top
  if (node.kind === 'Transistor') return node.gateLocation === 'bottom' ? !top : top
  return node.kind === 'Bit Extender' && node.extensionType === 'input' && top
}

/** Dimensions in the pin's coordinate system. The name always reads horizontally. */
export function tunnelShape(node: Component) {
  let textWidth = 0
  for (const char of tunnelLabel(node)) textWidth += char.charCodeAt(0) < 128 ? 7 : 12
  const width = Math.max(38, Math.ceil((textWidth + 20) / 2))
  return verticalPins(node) ? { halfLength: 18, halfHeight: width } : { halfLength: width, halfHeight: 18 }
}

export function tunnelLabel(node: Component) {
  if (!node.label.trim()) return 'Unnamed'
  return node.label.length > 120 ? node.label.slice(0, 119) + '…' : node.label
}

export function rotateOffset(point: Point, rotation: Rotation = 0): Point {
  switch (rotation) {
    case 90: return { x: -point.y, y: point.x }
    case 180: return { x: -point.x, y: -point.y }
    case 270: return { x: point.y, y: -point.x }
    default: return point
  }
}

/** Enclose a centered rectangle expressed at the symbol's native scale and orientation. */
export function componentBounds(node: Component, halfWidth: number, halfHeight = baseBodyHeight(node) / 2): Bounds {
  const scale = componentScale(node)
  const vertical = verticalPins(node)
  const dx = (vertical ? halfHeight : halfWidth) * scale
  const dy = (vertical ? halfWidth : halfHeight) * scale
  return { left: node.x - dx, right: node.x + dx, top: node.y - dy, bottom: node.y + dy }
}

// Native horizontal extents of the painted symbol, including the outline and
// inversion bubble. The pin stubs and caption have separate routing clearance.
const symbolEdges = {
  Input: [-43, 44], Output: [-44, 43], Probe: [-43, 43], Clock: [-35, 35], Switch: [-35, 35],
  AND: [-28, 28], OR: [-32, 31], XOR: [-40, 31], Buffer: [-31, 31], 'Controlled Buffer': [-31, 31], NOT: [-31, 35],
  NAND: [-28, 41], NOR: [-32, 41], XNOR: [-40, 41],
  Joiner: [-32, 32], Splitter: [-32, 32], 'Bit Extender': [-33, 33],
} as const

export function symbolFootprint(node: Component): Bounds {
  if (node.kind === 'Subcircuit') return componentBounds(node, SUBCIRCUIT_HALF_WIDTH + 1, baseBodyHeight(node) / 2 + 1)
  if (isArithmetic(node.kind)) return componentBounds(node, ARITHMETIC_HALF_WIDTH + 1, baseBodyHeight(node) / 2 + 1)
  if (isMemory(node.kind)) return componentBounds(node, MEMORY_HALF_WIDTH + 1, baseBodyHeight(node) / 2 + 1)
  if (isPlexer(node.kind)) return componentBounds(node, 33, baseBodyHeight(node) / 2 + 1)
  if (node.kind === 'LED') return componentBounds(node, LED_SIDE / 2)
  if (node.kind === 'Transistor') return componentBounds(node, 15, 19)
  if (node.kind === 'Tunnel') {
    const { halfLength, halfHeight } = tunnelShape(node)
    return componentBounds(node, halfLength + 1, halfHeight + 1)
  }
  const [left, right] = symbolEdges[node.kind]
  const bus = node.kind === 'Joiner' || node.kind === 'Splitter'
  const height = node.kind === 'Probe' ? 24 : node.kind === 'Buffer' || node.kind === 'Controlled Buffer' || node.kind === 'NOT' ? 23
    : baseBodyHeight(node) / 2 + (bus ? 1 : -2)
  const a = rotateOffset({ x: left, y: -height }, node.rotation)
  const b = rotateOffset({ x: right, y: height }, node.rotation)
  const scale = componentScale(node)
  return { left: node.x + Math.min(a.x, b.x) * scale, right: node.x + Math.max(a.x, b.x) * scale,
    top: node.y + Math.min(a.y, b.y) * scale, bottom: node.y + Math.max(a.y, b.y) * scale }
}

export function selectionBounds(node: Component): Bounds {
  return componentBounds(node, selectionHalfWidth(node), selectionHalfHeight(node))
}

export function selectionHalfHeight(node: Component): number {
  if (node.kind === 'Transistor') return TRANSISTOR_PIN_OFFSET + SELECTION_VERTICAL_PADDING
  if (isPlexer(node.kind) || hasArithmeticAuxPins(node.kind)) return baseBodyHeight(node) / 2 + GRID + SELECTION_VERTICAL_PADDING
  if (node.kind === 'Bit Extender' && node.extensionType === 'input')
    return EXTENDER_FILL_OFFSET + SELECTION_VERTICAL_PADDING
  return node.kind === 'LED' ? GRID : baseBodyHeight(node) / 2 + SELECTION_VERTICAL_PADDING
}

export function selectionHalfWidth(node: Component): number {
  if (node.kind === 'Subcircuit') return SUBCIRCUIT_HALF_WIDTH + GRID + SELECTION_VERTICAL_PADDING
  if (isArithmetic(node.kind)) return ARITHMETIC_HALF_WIDTH + GRID + SELECTION_VERTICAL_PADDING
  if (isMemory(node.kind)) return MEMORY_HALF_WIDTH + GRID + SELECTION_VERTICAL_PADDING
  if (node.kind === 'LED') return GRID
  if (node.kind === 'Transistor') return TRANSISTOR_PIN_OFFSET + SELECTION_VERTICAL_PADDING
  return node.kind === 'Tunnel' ? tunnelShape(node).halfLength + 14 : SELECTION_HALF_WIDTH
}

/** Pin center in unscaled, unrotated symbol coordinates. */
export function pinOffsetX(node: Component, side: Side): number {
  if (node.kind === 'Subcircuit') return (side === 'in' ? -1 : 1) * (SUBCIRCUIT_HALF_WIDTH + GRID)
  if (isArithmetic(node.kind)) return (side === 'in' ? -1 : 1) * (ARITHMETIC_HALF_WIDTH + GRID)
  if (isMemory(node.kind)) return (side === 'in' ? -1 : 1) * (MEMORY_HALF_WIDTH + GRID)
  if (node.kind === 'LED') return -10
  if (node.kind === 'Transistor') return side === 'in' ? -TRANSISTOR_PIN_OFFSET : TRANSISTOR_PIN_OFFSET
  if (node.kind === 'Tunnel') return -tunnelShape(node).halfLength - 10
  if (side === 'out') {
    switch (node.kind) {
      case 'Input':
      case 'NAND':
      case 'NOR':
      case 'XNOR':
        return 51
      case 'Clock':
      case 'Switch':
      case 'NOT':
        return 45
      default:
        return 42
    }
  }
  if (node.kind === 'Output' || node.kind === 'Probe') return -51
  if (node.kind === 'XOR' || node.kind === 'XNOR') return -48
  return -42
}

export function pins(node: Component): Pin[] {
  const result: Pin[] = []
  const scale = componentScale(node)
  const plexer = isPlexer(node.kind)
  const auxiliary = hasArithmeticAuxPins(node.kind)
  for (const side of ['in', 'out'] as const) {
    const widths = pinWidths(node, side === 'in' ? 'to' : 'from')
    const x = pinOffsetX(node, side)
    const rows = widths.length - (auxiliary || (plexer && side === 'in') ? 1 : 0)
    for (const [pin, width] of widths.entries()) {
      // J/K and S/R sit together above CLK and CLR. Their second data pin is endpoint 3.
      const row = node.kind === 'Flip-Flop' && side === 'in' && widths.length === 4 ? [0, 2, 3, 1][pin] : pin
      let lead = { x, y: (row - (rows - 1) / 2) * 24 }
      let turn = node.kind === 'Tunnel' && side === 'out' ? 180 : 0
      if (auxiliary && pin === rows) {
        lead = { x: 0, y: (side === 'in' ? -1 : 1) * (baseBodyHeight(node) / 2 + GRID) }
        turn = 90
      } else if (plexer && side === 'in' && pin === rows) {
        lead = { x: 0, y: baseBodyHeight(node) / 2 + GRID }
        turn = 270
      } else if (node.kind === 'Transistor' || node.kind === 'Bit Extender' || node.kind === 'Controlled Buffer') {
        lead.y = 0
        if (side === 'in' && pin === 1) {
          const reach = node.kind === 'Bit Extender' ? EXTENDER_FILL_OFFSET : 2 * GRID
          const below = node.kind === 'Controlled Buffer' || (node.kind === 'Transistor' && node.gateLocation === 'bottom')
          lead = { x: 0, y: below ? reach : -reach }
          // The router's heading points into an input and out of an output.
          turn = below ? 270 : 90
        }
      }
      const offset = rotateOffset(lead, node.rotation)
      const rotation = (((node.rotation ?? 0) + turn) % 360) as Rotation
      result.push({
        side,
        pin,
        width,
        node: node.id,
        x: node.x + offset.x * scale,
        y: node.y + offset.y * scale,
        ...(rotation && { rotation }),
      })
    }
  }
  return result
}

// Drop redundant points, while preserving a user-drawn U-turn.
export function compact(path: Point[]): Point[] {
  const result: Point[] = []
  for (const p of path) {
    const b = result.at(-1)
    if (b && same(b, p)) continue
    const a = result.at(-2)
    if (
      a &&
      b &&
      ((a.x === b.x && b.x === p.x && (b.y - a.y) * (p.y - b.y) > 0) ||
        (a.y === b.y && b.y === p.y && (b.x - a.x) * (p.x - b.x) > 0))
    )
      result.pop()
    result.push({ x: p.x, y: p.y })
  }
  return result
}

function outsideRows(bounds: Bounds): [number, number] {
  return [(Math.ceil(bounds.top / GRID) - 1) * GRID, (Math.floor(bounds.bottom / GRID) + 1) * GRID]
}

function nearerRow(startY: number, endY: number, above: number, below: number) {
  const distance = (y: number) => Math.abs(startY - y) + Math.abs(endY - y)
  return distance(above) < distance(below) ? above : below
}

/** Preview and commit the same snapped waypoint, including off-grid pin rows. */
export function bendPath(
  path: Point[], axis: 'h' | 'v', cursor: Point, start?: { side: Side; bounds: Bounds },
): Point[] {
  const last = path[path.length - 1]
  const align = (value: number, previous: number) =>
    Math.abs(value - previous) <= GRID / 2 ? previous : snap(value)
  const end = { x: align(cursor.x, last.x), y: align(cursor.y, last.y) }
  if (start && path.length === 1 && !same(last, end)) {
    const direction = start.side === 'out' ? 1 : -1
    if ((end.x - last.x) * direction <= 0) {
      const exitX = last.x + direction * GRID
      const { top, bottom } = start.bounds
      let laneY = end.y
      if (end.x !== last.x && laneY >= top && laneY <= bottom)
        laneY = nearerRow(last.y, end.y, ...outsideRows(start.bounds))
      return compact([last, { x: exitX, y: last.y }, { x: exitX, y: laneY }, { x: end.x, y: laneY }, end])
    }
  }
  const corner = axis === 'h' ? { x: end.x, y: last.y } : { x: last.x, y: end.y }
  return compact([...path, corner, end])
}

/** approach is +1 when entering an input from the left, -1 when drawing back to an output. */
export function pinLeg(
  last: Point, previous: Point | undefined, axis: 'h' | 'v', target: Point, approach: 1 | -1, bounds?: Bounds,
): Point[] {
  if (same(last, target)) return [last]
  const gap = (target.x - last.x) * approach
  const retraces = previous && previous.y === last.y && (last.x - previous.x) * approach < 0
  if (gap > 0 && (last.y !== target.y || !retraces)) {
    if (last.y === target.y) return [last, target]
    const turnX = axis === 'v' ? last.x : target.x - approach * Math.min(GRID * 2, gap / 2)
    return compact([last, { x: turnX, y: last.y }, { x: turnX, y: target.y }, target])
  }

  // The waypoint is behind the pin or points the other way. Cross its column
  // on a separate row, then turn toward the pin from the outside of the gate.
  const stubX = target.x - approach * GRID * 2
  const clearance = gap < 0 ? GRID * 4 : GRID
  const crossesBody = bounds && (approach === 1 ? last.x > bounds.left : last.x < bounds.right)
  const [above, below] = crossesBody ? outsideRows(bounds) : [target.y - clearance, target.y + clearance]
  let laneY = last.y
  if (axis === 'v' || (gap !== 0 && last.y > above && last.y < below)) {
    const incomingY = previous?.x === last.x ? last.y - previous.y : 0
    laneY = incomingY === 0 ? nearerRow(last.y, target.y, above, below) : incomingY < 0 ? above : below
    if (laneY === last.y || (laneY - last.y) * incomingY < 0) laneY = last.y + (laneY === above ? -GRID : GRID)
  }
  const exitX = axis === 'h' && laneY !== last.y && previous?.x === last.x
    ? last.x + approach * GRID : last.x
  return compact([
    last, { x: exitX, y: last.y }, { x: exitX, y: laneY },
    { x: stubX, y: laneY }, { x: stubX, y: target.y }, target,
  ])
}

export function pinPath(path: Point[], axis: 'h' | 'v', target: Point, approach: 1 | -1, bounds?: Bounds): Point[] {
  const leg = pinLeg(path[path.length - 1], path.at(-2), axis, target, approach, bounds)
  return compact([...path, ...leg.slice(1)])
}

/** Endpoints track the current pins. Saved intermediate vertices remain in world coordinates. */
export function route(start: Point, end: Point, vertices: Point[]): Point[] {
  if (!vertices.length) {
    if (end.x > start.x || same(start, end)) {
      const mid = start.x / 2 + end.x / 2
      return compact([start, { x: mid, y: start.y }, { x: mid, y: end.y }, end])
    }
    const right = start.x + GRID * 2,
      left = end.x - GRID * 2
    const below = Math.max(start.y, end.y) + GRID * 4
    return compact([
      start,
      { x: right, y: start.y },
      { x: right, y: below },
      { x: left, y: below },
      { x: left, y: end.y },
      end,
    ])
  }
  const path: Point[] = [start]
  for (const vertex of vertices) {
    const last = path[path.length - 1]
    path.push({ x: vertex.x, y: last.y }, vertex)
  }
  path.push({ x: path[path.length - 1].x, y: end.y }, end)
  return compact(path)
}

export function hitSegment(path: Point[], point: Point, tolerance: number) {
  let closest: { segment: number; at: Point; distance: number } | null = null
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1],
      b = path[i]
    const at = {
      x: Math.max(Math.min(a.x, b.x), Math.min(point.x, Math.max(a.x, b.x))),
      y: Math.max(Math.min(a.y, b.y), Math.min(point.y, Math.max(a.y, b.y))),
    }
    const distance = Math.hypot(point.x - at.x, point.y - at.y)
    if (distance <= tolerance && (!closest || distance < closest.distance))
      closest = { segment: i - 1, at, distance }
  }
  return closest
}

export type Junction = Point & { net: string }
type Vertex = { point: Point; horizontal: number; vertical: number; directions: number }

/** Sweep each net independently. A dot requires three distinct directions at a vertex. */
export function compileBranches(nets: Map<string, Point[][]>) {
  const shared = new Map<string, Point[][]>()
  const junctions: Junction[] = []
  for (const [net, paths] of nets) {
    if (paths.length < 2) continue
    const traces: Point[][] = []
    shared.set(net, traces)
    const rows = new Map<number, Map<number, Vertex>>()
    const columns = new Map<number, Vertex[]>()
    const vertices: Vertex[] = []
    const vertexAt = (p: Point) => {
      let row = rows.get(p.y)
      if (!row) {
        row = new Map()
        rows.set(p.y, row)
      }
      let vertex = row.get(p.x)
      if (!vertex) {
        vertex = { point: p, horizontal: 0, vertical: 0, directions: 0 }
        row.set(p.x, vertex)
        const column = columns.get(p.x)
        if (column) column.push(vertex)
        else columns.set(p.x, [vertex])
        vertices.push(vertex)
      }
      return vertex
    }
    for (const path of paths) {
      let previous: Vertex | undefined
      for (const p of path) {
        const vertex = vertexAt(p)
        if (previous) {
          const horizontal = p.y === previous.point.y
          const axis = horizontal ? 'horizontal' : 'vertical'
          const forward = horizontal ? previous.point.x <= p.x : previous.point.y <= p.y
          // Sweeping in increasing coordinate order, enter at the low end and leave at the high end.
          const delta = forward ? 1 : -1
          previous[axis] += delta
          vertex[axis] -= delta
        }
        previous = vertex
      }
    }
    const sweep = (line: Vertex[], axis: 'horizontal' | 'vertical', before: number, after: number) => {
      const coordinate = axis === 'horizontal' ? 'x' : 'y'
      line.sort((a, b) => a.point[coordinate] - b.point[coordinate])
      let active = 0
      let start: Point | undefined
      for (const vertex of line) {
        if (active) vertex.directions |= before
        const next = active + vertex[axis]
        if (next) vertex.directions |= after
        if (!active && next) start = vertex.point
        if (active && !next && start) traces.push([start, vertex.point])
        active = next
      }
    }
    for (const row of rows.values()) sweep([...row.values()], 'horizontal', 1, 2)
    for (const column of columns.values()) sweep(column, 'vertical', 4, 8)
    for (const { directions, point } of vertices) {
      if ([7, 11, 13, 14, 15].includes(directions)) junctions.push({ x: point.x, y: point.y, net })
    }
  }
  return { junctions, shared }
}
