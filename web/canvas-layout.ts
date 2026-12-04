import { componentScale, isArithmetic, samePin, terminalKey, translatedWirePoints } from './model.ts'
import type { CircuitDocument, Component, Endpoint, Point, Wire } from './model.ts'
import {
  GRID, compileBranches, componentBounds, flipLabelSide, hasArithmeticAuxPins,
  isMemory, isPlexer, pinOffsetX, pins, pinWidthLabel, route, selectionBounds, symbolFootprint, selectionHalfWidth,
  tunnelShape, verticalPins, type Bounds, type Junction, type Pin,
} from './canvas-geometry.ts'
import { autoRoute, crossesBody, reattachWire, WireBodyIndex, type RoutingBounds } from './wire-routing.ts'

export type Placed = { node: Component; pins: Pin[]; inputCount: number; bounds: Bounds; outputSignals?: Endpoint[] }
export type Trace = { source: Endpoint; path: Point[]; bounds: Bounds }
export type Line = Trace & { wire: Wire; index: number; bodyDetour: boolean }

export const endpoint = (p: Endpoint): Endpoint => ({ node: p.node, pin: p.pin })
export const intersects = (a: Bounds, b: Bounds) =>
  a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top
export const inBox = (p: Point, b: Bounds) => p.x >= b.left && p.x <= b.right && p.y >= b.top && p.y <= b.bottom
export const signalKey = (e: Endpoint) => JSON.stringify([e.node, e.pin])

function emptyBounds(): Bounds {
  return { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
}

export function includeBounds(area: Bounds, box: Bounds) {
  area.left = Math.min(area.left, box.left)
  area.top = Math.min(area.top, box.top)
  area.right = Math.max(area.right, box.right)
  area.bottom = Math.max(area.bottom, box.bottom)
}

export function lineBounds(path: readonly Point[]): Bounds {
  const b = emptyBounds()
  for (const p of path) {
    b.left = Math.min(b.left, p.x)
    b.right = Math.max(b.right, p.x)
    b.top = Math.min(b.top, p.y)
    b.bottom = Math.max(b.bottom, p.y)
  }
  return b
}

export function bodyBounds(node: Component, halfWidth: number): Bounds {
  if (node.kind === 'LED' || node.kind === 'Switch' || node.kind === 'Subcircuit' ||
      isMemory(node.kind) || isPlexer(node.kind) || isArithmetic(node.kind))
    return symbolFootprint(node)
  if (node.kind === 'Tunnel') {
    const { halfLength, halfHeight } = tunnelShape(node)
    return componentBounds(node, halfLength + 2, halfHeight + 2)
  }
  const box = componentBounds(node, halfWidth), scale = componentScale(node)
  // Keep half a grid clear at each pin while enclosing the full body on a pinless side.
  const inputInset = node.kind === 'Input' || node.kind === 'Clock' ? 0
    : Math.max(0, halfWidth + pinOffsetX(node, 'in') + GRID / 2) * scale
  const outputInset = node.kind === 'Output' || node.kind === 'Probe' ? 0
    : Math.max(0, halfWidth - pinOffsetX(node, 'out') + GRID / 2) * scale
  switch (node.rotation) {
    case 90:
      box.top += inputInset
      box.bottom -= outputInset
      break
    case 180:
      box.right -= inputInset
      box.left += outputInset
      break
    case 270:
      box.bottom -= inputInset
      box.top += outputInset
      break
    default:
      box.left += inputInset
      box.right -= outputInset
  }
  return box
}

// Leave clearance around the symbol and its label, with the pin ends accessible.
export function routingBounds(node: Component): RoutingBounds {
  const box: RoutingBounds = bodyBounds(node, 48), scale = componentScale(node)
  box.component = node
  if (node.kind === 'Tunnel' || node.kind === 'LED') return box
  const flip = flipLabelSide(node)
  const before = (flip ? 6 : 24) * scale
  const after = (flip ? 24 : 6) * scale
  if (verticalPins(node)) {
    box.left -= before
    box.right += after
  } else {
    box.top -= before
    box.bottom += after
  }
  return box
}

function symbolBounds(node: Component): Bounds {
  if (node.kind === 'Tunnel' || node.kind === 'LED') return selectionBounds(node)
  const bounds = componentBounds(node, node.kind === 'Subcircuit' ? selectionHalfWidth(node) : 60), scale = componentScale(node)
  if (hasArithmeticAuxPins(node.kind)) {
    // Four-sided symbols have an offset caption and a value at either output.
    const caption = Math.min(155, (node.label || node.kind).length * 12)
    const right = !node.rotation || node.rotation === 90
    bounds.left -= (right ? 65 : Math.max(65, caption)) * scale
    bounds.right += (right ? Math.max(65, caption) : 65) * scale
    bounds.top -= 62 * scale
    bounds.bottom += 62 * scale
    return bounds
  }
  const flip = flipLabelSide(node)
  if (verticalPins(node)) {
    // The label sits beside the body; upright pin readouts extend beyond its end.
    const labelWidth = 12 + Math.min(155, (node.label || node.kind).length * 12)
    bounds.left -= (flip ? 18 : labelWidth) * scale
    bounds.right += (flip ? Math.max(60, labelWidth) : 60) * scale
    bounds.top -= (node.rotation === 270 ? 54 : 14) * scale
    bounds.bottom += (node.rotation === 90 ? 54 : 14) * scale
  } else {
    // Multiline bus values can start just past the edge of a long caption.
    const outputPadding = node.width > 8 ? 80 : 65
    bounds.left -= (node.rotation === 180 ? outputPadding : 22) * scale
    bounds.right += (node.rotation === 180 ? 22 : outputPadding) * scale
    bounds.top -= 56 * scale
    const extraLead = (node.kind === 'Bit Extender' && node.extensionType === 'input') || isPlexer(node.kind)
    bounds.bottom += (extraLead ? 22 : 10) * scale
  }
  return bounds
}

type MovingNodes = { ids: ReadonlySet<string>; delta: Point }
type Fanout = { lines: Line[]; traces: Trace[]; junctions: Junction[] }

/** World-space nodes and wire paths used by drawing, hit testing and drag previews. */
export class CanvasLayout {
  doc: CircuitDocument = { version: 1, name: '', nodes: [], wires: [] }
  readonly items = new Map<string, Placed>()
  lines: Line[] = []
  traces: Trace[] = []
  junctions: Junction[] = []
  readonly sources = new Map<string, Endpoint>()
  readonly sharedPaintOrder = new Map<string, number>()
  private fanouts = new Map<string, Fanout>()
  private singleTraceCount = 0
  private wireSources: ReadonlyMap<string, Endpoint> = new Map()
  private routingObstacles: RoutingBounds[] | null = null
  private dragIndex?: { id: string; index: WireBodyIndex }
  private fixedWidthProbes: Set<string> | null = null

  // Place nodes before the controller reapplies a drag. Return the affected IDs
  // when existing line records still describe this document's connections.
  setDocument(doc: CircuitDocument, preserveInteraction: boolean, wireSources?: ReadonlyMap<string, Endpoint>) {
    // Layout edits replace the nodes array and retain wire sources. Reuse placements
    // when the existing map already has the new document's paint order.
    const previous = this.doc
    const reusePlacements = preserveInteraction && !wireSources && doc.nodes !== previous.nodes &&
      doc.nodes.length === this.items.size && doc.nodes.every((node, i) => node.id === previous.nodes[i]?.id)
    // A move can copy the wire array while sharing all the wires and their bends.
    let changed = reusePlacements && this.lines.length === doc.wires.length &&
      (doc.wires === previous.wires || this.lines.every(line => line.wire === doc.wires[line.index]))
      ? new Set<string>() : undefined
    this.doc = doc
    this.dragIndex = undefined
    if (wireSources) this.wireSources = wireSources
    else if (!preserveInteraction) this.wireSources = new Map()
    this.fixedWidthProbes = null
    if (!reusePlacements) this.items.clear()
    for (const node of doc.nodes) {
      const prior = reusePlacements ? this.items.get(node.id) : undefined
      if (prior?.node === node) continue
      const placed = this.placeNode(node)
      if (changed && prior) {
        if (prior.node.kind !== node.kind || prior.inputCount !== placed.inputCount || prior.pins.length !== placed.pins.length)
          changed = undefined
        else changed.add(node.id)
      }
    }
    return changed
  }

  bounds(): Bounds {
    const bounds = emptyBounds()
    for (const item of this.items.values()) includeBounds(bounds, item.bounds)
    for (const line of this.lines) includeBounds(bounds, line.bounds)
    return bounds
  }

  placeNode(node: Component) {
    const nodePins = pins(node), scale = componentScale(node), bounds = symbolBounds(node)
    let inputCount = 0
    for (const pin of nodePins) {
      if (pin.side === 'in') inputCount++
      if (node.kind === 'Tunnel' && pin.side === 'out') continue
      const { x, y, align, maxWidth } = pinWidthLabel(node, pin, scale)
      const width = maxWidth * scale
      const left = align === 'left' ? x : align === 'right' ? x - width : x - width / 2
      bounds.left = Math.min(bounds.left, left - 2 * scale)
      bounds.right = Math.max(bounds.right, left + width + 2 * scale)
      bounds.top = Math.min(bounds.top, y - 7 * scale)
      bounds.bottom = Math.max(bounds.bottom, y + 7 * scale)
    }
    const outputs = this.wireSources.size ? nodePins.slice(inputCount) : []
    const outputSignals = outputs.map(pin => this.netSource(pin))
    const placed = {
      node, pins: nodePins, inputCount, bounds,
      outputSignals: outputSignals.some((signal, i) => !samePin(signal, outputs[i])) ? outputSignals : undefined,
    }
    this.items.set(node.id, placed)
    return placed
  }

  getPin(p: Endpoint, side: Pin['side']) {
    const item = this.items.get(p.node)
    if (!item) return
    // pins() emits inputs first, then outputs, in logical pin order on each side.
    const pin = item.pins[side === 'in' ? p.pin : item.inputCount + p.pin]
    return pin?.side === side ? pin : undefined
  }

  netSource(pin: Pin): Endpoint {
    return this.signalFor(pin) ?? pin
  }

  signalFor(pin: Pin): Endpoint | undefined {
    if (this.wireSources.size) {
      const source = this.wireSources.get(terminalKey(pin, pin.side))
      if (source) return source
    }
    return pin.side === 'out' || this.items.get(pin.node)?.node.kind === 'Tunnel' ? pin : undefined
  }

  sameContact(a: Pin, b: Pin) {
    return samePin(a, b) && (a.side === b.side || this.items.get(a.node)?.node.kind === 'Tunnel')
  }

  // Return the contact whose width the joined net will use. Prefer a when both agree.
  connectionPin(a: Pin, b: Pin): Pin | null {
    if (a.width === b.width) return a
    const isProbe = (id: string) => this.items.get(id)?.node.kind === 'Probe'
    if (!isProbe(a.node) && !isProbe(b.node)) return null
    if (!this.fixedWidthProbes) {
      // Only probe-only nets can adopt another width. Follow probe-to-probe
      // links from every probe touching a fixed-width terminal.
      const fixed = new Set<string>(), neighbors = new Map<string, string[]>()
      for (const { from, to } of this.doc.wires) {
        const left = isProbe(from.node), right = isProbe(to.node)
        if (left && right) {
          for (const [id, other] of [[from.node, to.node], [to.node, from.node]]) {
            const adjacent = neighbors.get(id)
            if (adjacent) adjacent.push(other)
            else neighbors.set(id, [other])
          }
        } else if (left || right) fixed.add(left ? from.node : to.node)
      }
      for (const id of fixed) for (const other of neighbors.get(id) ?? []) fixed.add(other)
      this.fixedWidthProbes = fixed
    }
    const flexibleA = isProbe(a.node) && !this.fixedWidthProbes.has(a.node)
    const flexibleB = isProbe(b.node) && !this.fixedWidthProbes.has(b.node)
    if (flexibleA && flexibleB) return a.width > b.width ? a : b
    if (flexibleA) return b
    return flexibleB ? a : null
  }

  get obstacles() {
    return this.routingObstacles ??= Array.from(this.items.values(), ({ node }) => routingBounds(node))
  }

  private endpointBodies(from: Pin, to: Pin) {
    return [routingBounds(this.items.get(from.node)!.node), routingBounds(this.items.get(to.node)!.node)]
  }

  wirePath(from: Pin, to: Pin, points: Point[]) {
    const endpointBodies = this.endpointBodies(from, to)
    if (!from.rotation && !to.rotation && from.side === 'out' && to.side === 'in') {
      const path = route(from, to, points)
      const first = path[1], last = path.at(-2)
      if ((!first || !last || (first.x > from.x && first.y === from.y && last.x < to.x && last.y === to.y)) &&
          !endpointBodies.some(box => crossesBody(path, box)))
        return path
    }
    return reattachWire(from, to, points, endpointBodies)
  }

  private clearAutomaticPath(path: Point[], from: Pin, to: Pin, index: WireBodyIndex) {
    const blocked = index.blockers(path, from.node, to.node)
    if (!blocked) return path
    const ends = this.endpointBodies(from, to)
    // A detour can reach another component outside the original path.
    // Only retry when we add a previously unseen obstacle.
    let count
    do {
      count = blocked.size
      path = autoRoute(from, to, ends.concat(Array.from(blocked, routingBounds)))
      index.blockers(path, from.node, to.node, blocked)
    } while (blocked.size > count)
    return path
  }

  rebuildLines(changedNodes?: ReadonlySet<string>, move?: MovingNodes) {
    this.routingObstacles = null
    const draggedId = changedNodes?.size === 1 ? changedNodes.values().next().value : undefined
    if (this.dragIndex?.id !== draggedId) this.dragIndex = undefined
    let bodyIndex: WireBodyIndex | undefined
    const automaticPath = (initial: Point[], from: Pin, to: Pin) => {
      if (!bodyIndex) {
        // Incident wires ignore the moving body. The previous index can still prove
        // their path is clear. Detours use the current index to preserve obstacle order.
        const incident = from.node === draggedId || to.node === draggedId
        if (incident && this.dragIndex && !this.dragIndex.index.blockers(initial, from.node, to.node)) return initial
        bodyIndex = new WireBodyIndex(Array.from(this.items.values(), item => item.node))
        if (draggedId !== undefined) this.dragIndex = { id: draggedId, index: bodyIndex }
      }
      return this.clearAutomaticPath(initial, from, to, bodyIndex)
    }
    const layout = (wire: Wire, from: Pin, to: Pin) => {
      const points = move
        ? translatedWirePoints(wire, move.ids, move.delta.x, move.delta.y)
        : wire.points
      const initial = this.wirePath(from, to, points)
      const path = !points.length && this.items.size > (from.node === to.node ? 1 : 2)
        ? automaticPath(initial, from, to) : initial
      return { path, bounds: lineBounds(path), bodyDetour: path !== initial }
    }

    if (changedNodes) {
      const area = emptyBounds()
      for (const id of changedNodes) includeBounds(area, symbolFootprint(this.items.get(id)!.node))
      const changedFanouts = new Set<string>()
      for (const line of this.lines) {
        const { wire } = line
        // A previously clear automatic path only changes if a body lands on it.
        // Retry all previous detours since a body may have vacated an earlier candidate.
        if (!line.bodyDetour && !changedNodes.has(wire.from.node) && !changedNodes.has(wire.to.node)) {
          if (wire.points.length || !intersects(area, line.bounds) || !crossesBody(line.path, area)) continue
        }
        const from = this.getPin(wire.from, wire.from.side ?? 'out')!
        const to = this.getPin(wire.to, wire.to.side ?? 'in')!
        Object.assign(line, layout(wire, from, to))
        if (this.fanouts.size) {
          const key = signalKey(line.source)
          if (this.fanouts.has(key)) changedFanouts.add(key)
        }
      }
      // Unbranched traces already reference their individual lines.
      if (changedFanouts.size) this.rebuildFanouts(changedFanouts)
      return
    }
    this.lines = []
    for (const [index, wire] of this.doc.wires.entries()) {
      const from = this.getPin(wire.from, wire.from.side ?? 'out')
      const to = this.getPin(wire.to, wire.to.side ?? 'in')
      if (!from || !to) continue
      this.lines.push({ index, wire, source: endpoint(this.netSource(from)), ...layout(wire, from, to) })
    }
    this.rebuildTraces()
  }

  private rebuildTraces() {
    // A lone wire already is its paint trace. Only fan-out nets need a path list and a sweep.
    const nets = new Map<string, Line | Line[]>()
    this.sources.clear()
    for (const line of this.lines) {
      const key = signalKey(line.source)
      const net = nets.get(key)
      if (!net) {
        nets.set(key, line)
        this.sources.set(key, line.source)
      } else if (Array.isArray(net)) net.push(line)
      else nets.set(key, [net, line])
    }
    this.traces = []
    this.fanouts.clear()
    this.sharedPaintOrder.clear()
    for (const [key, net] of nets) {
      if (Array.isArray(net)) {
        this.fanouts.set(key, { lines: net, traces: [], junctions: [] })
        this.sharedPaintOrder.set(key, this.doc.wires.length + this.sharedPaintOrder.size)
      } else this.traces.push(net)
    }
    this.singleTraceCount = this.traces.length
    this.rebuildFanouts(this.fanouts.keys())
  }

  private rebuildFanouts(changed: Iterable<string>) {
    const paths = new Map<string, Point[][]>()
    for (const key of changed) paths.set(key, this.fanouts.get(key)!.lines.map(line => line.path))
    const { shared, junctions } = compileBranches(paths)
    for (const [key, segments] of shared) {
      const net = this.fanouts.get(key)!
      const source = net.lines[0].source
      net.traces = segments.map(path => ({ source, path, bounds: lineBounds(path) }))
      net.junctions = []
    }
    for (const dot of junctions) this.fanouts.get(dot.net)!.junctions.push(dot)
    // Single wires paint first, then fan-outs in their original document order.
    this.traces.length = this.singleTraceCount
    this.junctions = []
    for (const net of this.fanouts.values()) {
      for (const trace of net.traces) this.traces.push(trace)
      for (const dot of net.junctions) this.junctions.push(dot)
    }
  }
}
