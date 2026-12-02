import { compact, GRID, hitSegment, pinPath, same, snap, symbolFootprint, type Bounds, type Pin } from './canvas-geometry.ts'
import type { Component, Point, Rotation } from './model.ts'

// One grid track beyond each side, including when the body sits on a grid line.
const finite = (n: number) => Math.max(-Number.MAX_VALUE, Math.min(Number.MAX_VALUE, n))
const before = (v: number) => finite((Math.ceil(v / GRID) - 1) * GRID)
const after = (v: number) => finite((Math.floor(v / GRID) + 1) * GRID)

export type RoutingBounds = Bounds & { component?: Component }
type Track = readonly Point[]
type Obstacle = Bounds & { run?: [Point, Point] }
type Axis = 'h' | 'v'
type Direction = 'right' | 'down' | 'left' | 'up'
type Lead = Direction | Axis | 'any'
type RoutedPoint = Point & { rotation?: Rotation; side?: Pin['side'] }
const clockwise: readonly Direction[] = ['right', 'down', 'left', 'up']

function heading(point: RoutedPoint, reverse = false): Direction {
  return clockwise[(((point.rotation ?? 0) / 90) + (reverse ? 2 : 0)) % 4]
}

function permits(lead: Lead, across: boolean, sign: number) {
  return lead === 'any' || lead === (across ? 'h' : 'v') ||
    lead === (across ? (sign > 0 ? 'right' : 'left') : (sign > 0 ? 'down' : 'up'))
}

function shareTrack(a: Point, b: Point, c: Point, d: Point) {
  if (a.y === b.y && a.y === c.y && c.y === d.y)
    return Math.min(a.x, b.x) < Math.max(c.x, d.x) && Math.min(c.x, d.x) < Math.max(a.x, b.x)
  if (a.x === b.x && a.x === c.x && c.x === d.x)
    return Math.min(a.y, b.y) < Math.max(c.y, d.y) && Math.min(c.y, d.y) < Math.max(a.y, b.y)
  return false
}

function crosses(a: Point, b: Point, box: Obstacle) {
  if (box.run) return shareTrack(a, b, box.run[0], box.run[1])
  return Math.max(a.x, b.x) >= box.left && Math.min(a.x, b.x) <= box.right &&
    Math.max(a.y, b.y) >= box.top && Math.min(a.y, b.y) <= box.bottom
}

export function crossesBody(path: Point[], box: Bounds) {
  return path.some((p, i) => i > 0 && crosses(path[i - 1], p, box))
}

type Body = Bounds & { node: Component }

class AxisIndex {
  readonly bodies: Body[]
  // Aligned symbols share one search entry for the whole row or column.
  private groups: { start: number; offset: number; furthestEnd: number }[] = []
  private span = 0

  constructor(bodies: Body[], start: 'left' | 'top', end: 'right' | 'bottom') {
    this.bodies = bodies.slice().sort((a, b) => a[start] - b[start])
    let furthestEnd = -Infinity
    for (let i = 0; i < this.bodies.length; i++) {
      const box = this.bodies[i], edge = box[start]
      furthestEnd = Math.max(furthestEnd, box[end])
      this.span = Math.max(this.span, box[end] - edge)
      const group = this.groups.at(-1)
      if (group?.start === edge) group.furthestEnd = furthestEnd
      else this.groups.push({ start: edge, offset: i, furthestEnd })
    }
  }

  private boundary(edge: number, skipEqual: boolean) {
    let lo = 0, hi = this.groups.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2), value = this.groups[mid].start
      if (value < edge || (skipEqual && value === edge)) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  range(low: number, high: number): [number, number] | undefined {
    const end = this.boundary(high, true)
    // The prefix maximum lets one lookup reject a gap between rows or columns.
    if (!end || this.groups[end - 1].furthestEnd < low) return
    // A body starting farther back than the widest body cannot reach the segment.
    const start = this.boundary(low - this.span, false)
    if (start === end) return
    return [this.groups[start].offset, this.groups[end]?.offset ?? this.bodies.length]
  }
}

/** For each orthogonal segment, check only the smaller of its two candidate ranges. */
export class WireBodyIndex {
  private x: AxisIndex
  private y: AxisIndex

  constructor(nodes: Iterable<Component>) {
    const bodies = Array.from(nodes, node => {
      const body = symbolFootprint(node) as Body
      body.node = node
      return body
    })
    this.x = new AxisIndex(bodies, 'left', 'right')
    this.y = new AxisIndex(bodies, 'top', 'bottom')
  }

  blockers(path: Point[], from: string, to: string, previous?: Set<Component>) {
    let found = previous
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i]
      const x = this.x.range(Math.min(a.x, b.x), Math.max(a.x, b.x))
      if (!x) continue
      const y = this.y.range(Math.min(a.y, b.y), Math.max(a.y, b.y))
      if (!y) continue
      const useX = x[1] - x[0] < y[1] - y[0]
      const candidates = useX ? this.x.bodies : this.y.bodies, [start, limit] = useX ? x : y
      for (let j = start; j < limit; j++) {
        const box = candidates[j]
        if (box.node.id !== from && box.node.id !== to && crosses(a, b, box))
          (found ??= new Set()).add(box.node)
      }
    }
    return found
  }
}

function obstructions(path: Point[], bodies: readonly Bounds[], foreign: readonly Track[]) {
  const hits: Obstacle[] = bodies.filter(box => crossesBody(path, box))
  for (const wire of foreign) {
    for (let i = 1; i < wire.length; i++) {
      const a = wire[i - 1], b = wire[i]
      if (path.some((p, j) => j > 0 && shareTrack(path[j - 1], p, a, b))) {
        hits.push({ left: Math.min(a.x, b.x), right: Math.max(a.x, b.x),
          top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y), run: [a, b] })
      }
    }
  }
  return hits
}

function between(a: number, b: number) {
  const mid = a / 2 + b / 2
  const rounded = snap(mid)
  return rounded > Math.min(a, b) && rounded < Math.max(a, b) ? rounded : mid
}

function detour(start: Point, end: Point, y: number, departure: Lead) {
  let exit = start.x
  if (departure === 'right' || (departure === 'h' && end.x > start.x)) exit += GRID
  else if (departure === 'h') exit -= GRID
  const left = end.x - GRID === exit ? between(exit, end.x) : end.x - GRID
  return compact([start, { x: exit, y: start.y }, { x: exit, y }, { x: left, y }, { x: left, y: end.y }, end])
}

// In a dense array a pin can sit less than one grid step from its neighbor.
// Use the gaps immediately beside each endpoint and two tracks outside the array.
function addClearanceTracks(tracks: Set<number>, boxes: readonly Bounds[], low: 'left' | 'top',
  high: 'right' | 'bottom', start: number, end: number) {
  let minimum = Math.min(start, end), maximum = Math.max(start, end)
  for (const pin of [start, end]) {
    let lower = pin - GRID, upper = pin + GRID
    for (const box of boxes) {
      minimum = Math.min(minimum, box[low])
      maximum = Math.max(maximum, box[high])
      if (box[high] < pin) lower = Math.max(lower, box[high])
      if (box[low] > pin) upper = Math.min(upper, box[low])
    }
    tracks.add(between(lower, pin)).add(between(pin, upper))
  }
  tracks.add(before(minimum)).add(after(maximum))
}

// Resized or off-grid components can leave a passage with no grid line in it.
function addGapTracks(tracks: Set<number>, boxes: readonly Bounds[], low: 'left' | 'top', high: 'right' | 'bottom') {
  for (const box of boxes) {
    const edge = box[high]
    let next = Infinity
    for (const other of boxes) if (other[low] > edge) next = Math.min(next, other[low])
    if (Number.isFinite(next) && before(next) <= edge) tracks.add(between(edge, next))
  }
}

// A segment starting one track before the box may reach its near edge.
function firstTrack(tracks: number[], edge: number) {
  let low = 0, high = tracks.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (tracks[mid] < edge) low = mid + 1
    else high = mid
  }
  return Math.max(0, low - 1)
}

// Search only the tracks beside the blocking bodies. Each breadth-first layer
// adds a perpendicular segment, so the first finish has the fewest bends. At
// equal depth, keep the shorter wire to each (intersection, next axis) state.
function around(start: Point, end: Point, boxes: readonly Obstacle[], departure: Lead, arrival: Lead,
  endpointTracksOnly = false): Point[] | undefined {
  const columns = new Set([start.x, end.x, start.x + GRID, end.x - GRID])
  if (departure === 'h') columns.add(start.x - GRID)
  const rows = new Set([start.y, end.y, between(start.y, end.y),
    before(Math.min(start.y, end.y)), after(Math.max(start.y, end.y))])
  if (arrival !== 'right' || !['right', 'h', 'v'].includes(departure)) {
    // Tracks on either side of both pins allow each of the four lead directions.
    columns.add(start.x - GRID).add(end.x + GRID).add(between(start.x, end.x))
    rows.add(start.y - GRID).add(start.y + GRID).add(end.y - GRID).add(end.y + GRID)
  }
  // A pin can lie on the last grid line before a neighboring body. Include
  // room to turn there alongside the tracks that skirt the other obstacles.
  if (boxes.length) {
    addClearanceTracks(columns, boxes, 'left', 'right', start.x, end.x)
    addClearanceTracks(rows, boxes, 'top', 'bottom', start.y, end.y)
  }
  if (!endpointTracksOnly) {
    for (const box of boxes) {
      columns.add(before(box.left)).add(after(box.right))
      rows.add(before(box.top)).add(after(box.bottom))
    }
    addGapTracks(columns, boxes, 'left', 'right')
    addGapTracks(rows, boxes, 'top', 'bottom')
  }
  const sorted = (values: Set<number>) => [...values].sort((a, b) => a - b)
  const xs = sorted(columns), ys = sorted(rows), width = xs.length
  const count = width * ys.length
  const location = (p: Point) => ys.indexOf(p.y) * width + xs.indexOf(p.x)
  const source = location(start), target = location(end)
  const points = ys.flatMap(y => xs.map(x => ({ x, y })))
  // Edge masks catch a narrow body even if both ends of a segment clear it.
  const horizontal = new Uint8Array(count), vertical = new Uint8Array(count)
  for (const box of boxes) {
    const left = firstTrack(xs, box.left)
    for (let y = firstTrack(ys, box.top); y < ys.length && ys[y] <= box.bottom; y++) {
      for (let x = left; x < width && xs[x] <= box.right; x++) {
        const i = y * width + x
        if (x + 1 < width && crosses(points[i], points[i + 1], box)) horizontal[i] = 1
        if (y + 1 < ys.length && crosses(points[i], points[i + width], box)) vertical[i] = 1
      }
    }
  }
  // Even states extend horizontally next. Odd states extend vertically.
  const parent = new Int32Array(count * 2).fill(-1)
  const depth = new Int16Array(count * 2).fill(-1)
  const distance = new Float64Array(count * 2)
  let frontier = [2 * source, 2 * source + 1].filter(key => {
    const across = key % 2 === 0
    return permits(departure, across, 1) || permits(departure, across, -1)
  })
  for (const key of frontier) depth[key] = 0
  for (let layer = 1; frontier.length; layer++) {
    const next: number[] = []
    for (const state of frontier) {
      const point = state >> 1, across = state % 2 === 0
      const increment = across ? 1 : width
      const edge = across ? horizontal : vertical
      const offset = across ? point % width : Math.floor(point / width)
      const extent = across ? width : ys.length
      for (const sign of [1, -1]) {
        if (layer === 1 && !permits(departure, across, sign)) continue
        let previous = point
        for (let j = offset + sign; j >= 0 && j < extent; j += sign) {
          const index = previous + sign * increment
          if (edge[Math.min(previous, index)]) break
          previous = index
          if (index === target && !permits(arrival, across, sign)) continue
          const key = 2 * index + (across ? 1 : 0)
          if (depth[key] >= 0 && depth[key] < layer) continue
          const length = distance[state] + (across
            ? Math.abs(points[point].x - points[index].x)
            : Math.abs(points[point].y - points[index].y))
          if (depth[key] === layer && length >= distance[key]) continue
          if (depth[key] < 0) next.push(key)
          depth[key] = layer
          parent[key] = state
          distance[key] = length
        }
      }
    }
    const finishes = [2 * target, 2 * target + 1].filter(key => depth[key] === layer)
    if (finishes.length) {
      const finish = finishes.reduce((a, b) => distance[a] <= distance[b] ? a : b)
      const result: Point[] = []
      for (let key = finish; key !== -1; key = parent[key]) result.push(points[key >> 1])
      return result.reverse()
    }
    frontier = next
  }
}

function findRoute(initial: Point[], departure: Lead, arrival: Lead, bodies: readonly Bounds[], foreign: readonly Track[]): Point[] | undefined {
  const start = initial[0], end = initial[initial.length - 1]
  let path = initial
  let hits = obstructions(path, bodies, foreign)
  const blockers = new Map<string, Obstacle>()
  // Only bodies and wire runs actually hit by a candidate enter the search.
  // Bound its grid for crowded imports, then try exterior tracks in linear time.
  for (let pass = 0; hits.length && pass < 8; pass++) {
    for (const b of hits) {
      const key = [b.left, b.top, b.right, b.bottom, !!b.run].join(',')
      blockers.set(key, b)
      if (blockers.size > 32) break
    }
    if (blockers.size > 32) break
    const next = around(start, end, [...blockers.values()], departure, arrival)
    if (!next) break
    path = next
    hits = obstructions(path, bodies, foreign)
  }
  if (!hits.length) return path
  if (arrival !== 'right' || !['right', 'h', 'v'].includes(departure)) {
    // A large row of obstructions can be bypassed as a single rectangle.
    const envelope = [...blockers.values(), ...hits].reduce((a, b) => ({
      left: Math.min(a.left, b.left), right: Math.max(a.right, b.right),
      top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom),
    }))
    const outer = around(start, end, [envelope], departure, arrival)
    return outer && !obstructions(outer, bodies, foreign).length ? outer : undefined
  }
  let top = Math.min(start.y, end.y), bottom = Math.max(start.y, end.y)
  const minX = Math.min(departure === 'h' ? start.x - GRID : start.x, end.x - GRID)
  const maxX = Math.max(start.x + GRID, end.x)
  for (const box of bodies) {
    if (box.right < minX || box.left > maxX) continue
    top = Math.min(top, box.top)
    bottom = Math.max(bottom, box.bottom)
  }
  const tracks = [before(top), after(bottom)].sort((a, b) =>
    Math.abs(a - start.y) + Math.abs(a - end.y) - Math.abs(b - start.y) - Math.abs(b - end.y))
  for (const y of tracks) {
    const outer = detour(start, end, y, departure)
    if (!obstructions(outer, bodies, foreign).length) return outer
  }
}

function obstacleAtPins(box: RoutingBounds, start: Point, end: Point): Bounds {
  const contains = (bounds: Bounds, p: Point) => p.x >= bounds.left && p.x <= bounds.right &&
    p.y >= bounds.top && p.y <= bounds.bottom
  if (!contains(box, start) && !contains(box, end)) return box
  // A close pin can occupy the margin set aside for a caption or pin stubs.
  let body = box.component ? symbolFootprint(box.component) : box
  for (const pin of [start, end]) {
    if (!contains(body, pin)) continue
    // Physically overlapping components need an exit. Open just the nearest
    // edge past the pin so the wire still routes around the rest of the body.
    const left = pin.x - body.left, right = body.right - pin.x
    const top = pin.y - body.top, bottom = body.bottom - pin.y
    const gap = Math.min(left, right, top, bottom)
    if (gap === left) body = { ...body, left: pin.x + 1 }
    else if (gap === right) body = { ...body, right: pin.x - 1 }
    else if (gap === top) body = { ...body, top: pin.y + 1 }
    else body = { ...body, bottom: pin.y - 1 }
  }
  return body
}

function clearPath(direct: Point[], departure: Lead, obstacles: readonly RoutingBounds[], foreign: readonly Track[], arrival: Lead = 'right') {
  // Keep gates clear even when a pin opens directly onto another signal's wire.
  const start = direct[0], end = direct[direct.length - 1]
  const avoidBodies = (boxes: Bounds[]) => findRoute(direct, departure, arrival, boxes, []) ??
    around(start, end, boxes, departure, arrival, true)
  let bodies = obstacles.map(box => obstacleAtPins(box, start, end))
  let bodyPath = avoidBodies(bodies)
  if (!bodyPath && obstacles.some(box => box.component)) {
    // Label and pin-stub margins can close a gap between otherwise separate symbols.
    bodies = obstacles.map(box => obstacleAtPins(box.component ? symbolFootprint(box.component) : box, start, end))
    bodyPath = avoidBodies(bodies)
  }
  bodyPath ??= direct
  return foreign.length ? findRoute(bodyPath, departure, arrival, bodies, foreign) ?? bodyPath : bodyPath
}

function betweenLeads(start: Point, end: Point, departure: Lead, arrival: Lead,
  obstacles: readonly RoutingBounds[], foreign: readonly Track[] = []): Point[] {
  if (same(start, end)) return [{ x: start.x, y: start.y }]
  const across = start.y === end.y
  const sign = Math.sign(across ? end.x - start.x : end.y - start.y)
  const straight = (across || start.x === end.x) && permits(departure, across, sign) && permits(arrival, across, sign)
  const direct = straight ? compact([start, end]) : around(start, end, [], departure, arrival)!
  return clearPath(direct, departure, obstacles, foreign, arrival)
}

/** First manual leg from a rotated pin to a snapped waypoint, in either drawing direction. */
export function fromPin(pin: Pin, waypoint: Point, obstacles: readonly RoutingBounds[]): Point[] {
  return betweenLeads(pin, waypoint, heading(pin, pin.side === 'in'), 'any', obstacles)
}

/** Check only the new leg for obstructions, keeping every preceding waypoint fixed. */
export function toWaypoint(leg: Point[], start: Pin | Axis, obstacles: readonly RoutingBounds[]): Point[] {
  if (leg.length < 2) return leg
  const departure = typeof start === 'string' ? start : heading(start, start.side === 'in')
  return clearPath(leg, departure, obstacles, [], 'any')
}

/** Last manual leg from a fixed waypoint to a pin, preserving all preceding bends. */
export function toPin(prefix: Point[], pin: Pin, obstacles: readonly RoutingBounds[], preferred?: Point[]): Point[] {
  const last = prefix[prefix.length - 1]
  const arrival = heading(pin, pin.side === 'out')
  const leg = preferred ? clearPath(preferred, 'any', obstacles, [], arrival)
    : betweenLeads(last, pin, 'any', arrival, obstacles, [prefix])
  return compact([...prefix, ...leg.slice(1)])
}

/** Reattach saved world-space bends after a rotated pin moves. Skip bends inside either endpoint's body. */
export function reattachWire(start: Pin, end: Pin, vertices: Point[], endpointBodies: readonly RoutingBounds[]): Point[] {
  if (!vertices.length) return autoRoute(start, end, endpointBodies)
  // A branch can follow a trunk through the clearance around a symbol. Keep
  // its explicit turns and junction if the saved path still fits both pins.
  const saved = compact([start, ...vertices, end])
  const leavesPin = (pin: Pin, next: Point) => {
    const across = next.y === pin.y
    return permits(heading(pin, pin.side === 'in'), across, Math.sign(across ? next.x - pin.x : next.y - pin.y))
  }
  if (saved.length > 1 && saved.every((p, i) => !i || p.x === saved[i - 1].x || p.y === saved[i - 1].y) &&
      leavesPin(start, saved[1]) && leavesPin(end, saved[saved.length - 2]) &&
      endpointBodies.every(box => !crossesBody(saved, box.component ? symbolFootprint(box.component) : box)))
    return saved
  // Use the same clearance as the pin-to-pin router. A nearby pin can open a
  // passage inside a terminal's margin, and bends in that passage must survive.
  const bodies = endpointBodies.map(box => obstacleAtPins(box, start, end))
  const bends = vertices.filter(p => !same(p, start) && !same(p, end) && !bodies.some(b =>
    p.x >= b.left && p.x <= b.right && p.y >= b.top && p.y <= b.bottom))
  if (!bends.length) return autoRoute(start, end, endpointBodies)
  const path: Point[] = [start]
  for (const [index, next] of [...bends, end].entries()) {
    const last = path[path.length - 1]
    const departure = index === 0 ? heading(start, start.side === 'in') : 'any'
    const arrival = index === bends.length ? heading(end, end.side === 'out') : 'any'
    const leg = betweenLeads(last, next, departure, arrival, bodies)
    path.push(...leg.slice(1))
  }
  return compact(path)
}

/** Route outwards from either physical pin, including two pins facing the same way. */
export function autoRoute(start: RoutedPoint, end: RoutedPoint, obstacles: readonly RoutingBounds[], foreign: readonly Track[] = []): Point[] {
  if (same(start, end)) return [{ x: start.x, y: start.y }]
  if (start.rotation || end.rotation || start.side === 'in' || end.side === 'out')
    return betweenLeads(start, end, heading(start, start.side === 'in'), heading(end, end.side === 'out'), obstacles, foreign)
  let direct: Point[]
  if (end.x > start.x) {
    const x = between(start.x, end.x)
    direct = compact([start, { x, y: start.y }, { x, y: end.y }, end])
  } else {
    const y = start.y === end.y ? after(start.y) : between(start.y, end.y)
    direct = detour(start, end, y, 'right')
  }
  return clearPath(direct, 'right', obstacles, foreign)
}

/** The free leg of a branch. Its first axis is perpendicular to the tapped wire. */
export function autoBranch(tap: Point, axis: Axis, end: RoutedPoint, obstacles: readonly RoutingBounds[], foreign: readonly Track[] = []): Point[] {
  if (same(tap, end)) return [{ x: tap.x, y: tap.y }]
  if (end.rotation || end.side === 'out')
    return betweenLeads(tap, end, axis, heading(end, end.side === 'out'), obstacles, foreign)
  let direct = pinPath([tap], axis, end, 1)
  const first = direct[1]
  if (axis === 'v' ? first.x !== tap.x : first.y !== tap.y)
    direct = detour(tap, end, after(Math.max(tap.y, end.y)), axis)
  return clearPath(direct, axis, obstacles, foreign)
}

/** Leave both clicked segments on their perpendicular axes. */
export function betweenTaps(start: Point, departure: Axis, end: Point, arrival: Axis,
  obstacles: readonly RoutingBounds[], foreign: readonly Track[]): Point[] {
  return betweenLeads(start, end, departure, arrival, obstacles, foreign)
}

/** Join the tapped wire to a manual waypoint and any bends already drawn from the input. */
export function joinBranch(prefix: Point[], axis: Axis, trunk: Point[], tail: Point[], obstacles: readonly RoutingBounds[] = []): Point[] {
  const tap = prefix[prefix.length - 1], end = tail[0]
  const horizontal = { x: end.x, y: tap.y }, vertical = { x: tap.x, y: end.y }
  const tracks = [trunk, tail]
  const onTrunk = hitSegment(trunk, end, 0)
  let leg = compact([tap, axis === 'h' ? horizontal : vertical, end])
  // A waypoint placed on the trunk can follow it deliberately. Otherwise
  // leave the junction on a free track, keeping the clicked waypoint fixed.
  if (!onTrunk && obstructions(leg, [], tracks).length) {
    leg = compact([tap, axis === 'h' ? vertical : horizontal, end])
    if (obstructions(leg, [], tracks).length) leg = autoBranch(tap, axis, end, [], tracks)
  }
  if (leg[1] && obstacles.length) {
    const departure = leg[1].x === tap.x ? 'v' : 'h'
    leg = clearPath(leg, departure, obstacles, onTrunk ? [] : tracks, 'any')
  }
  return compact([...prefix, ...leg.slice(1), ...tail.slice(1)])
}
