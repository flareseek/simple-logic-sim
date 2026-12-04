import {
  plexerChannelCount, propertyDefaults, supportsSelectBits, TRANSISTOR_DEFAULTS,
  type Annotation, type CircuitDocument, type Component, type Endpoint, type GateLocation, type PinSide,
  type Point, type Rotation, type TransistorType, type Wire,
} from './components.ts'
import { replaceComponent } from './component-properties.ts'
import { disconnectRemovedNodes } from './runtime.ts'
import { checkCoordinates, checkGateLocation, checkSelectBits, checkSizePercent, checkTransistorType } from './validation.ts'

export function removeComponents(doc: CircuitDocument, ids: ReadonlySet<string>): CircuitDocument {
  if (!ids.size) return doc
  if (doc.annotations?.some(item => ids.has(item.id))) {
    const annotations = doc.annotations.filter(item => !ids.has(item.id))
    doc = { ...doc }
    if (annotations.length) doc.annotations = annotations
    else delete doc.annotations
  }
  const nodes = doc.nodes.filter(node => !ids.has(node.id))
  if (nodes.length === doc.nodes.length) return doc
  const wires = doc.wires.filter(wire => !ids.has(wire.from.node) && !ids.has(wire.to.node))
  const next = { ...doc, nodes, wires }
  if (doc.runtime) {
    const runtime = disconnectRemovedNodes(doc.runtime, ids)
    if (runtime) next.runtime = runtime
    else delete next.runtime
  }
  return next
}

export function setTransistorType(doc: CircuitDocument, id: string, transistorType: TransistorType): CircuitDocument {
  checkTransistorType(transistorType)
  const node = doc.nodes.find(n => n.id === id)
  if (node?.kind !== 'Transistor' || (node.transistorType ?? TRANSISTOR_DEFAULTS.transistorType) === transistorType) return doc
  return replaceComponent(doc, node, { ...node, transistorType })
}

export function setGateLocation(doc: CircuitDocument, id: string, gateLocation: GateLocation): CircuitDocument {
  checkGateLocation(gateLocation)
  const node = doc.nodes.find(n => n.id === id)
  if (node?.kind !== 'Transistor' || (node.gateLocation ?? TRANSISTOR_DEFAULTS.gateLocation) === gateLocation) return doc
  return replaceComponent(doc, node, { ...node, gateLocation })
}

export function setSelectBits(doc: CircuitDocument, id: string, selectBits: number): CircuitDocument {
  checkSelectBits(selectBits)
  const node = doc.nodes.find(n => n.id === id)
  if (!node || !supportsSelectBits(node.kind) || (node.selectBits ?? propertyDefaults.selectBits) === selectBits) return doc
  const updated = { ...node, selectBits }
  const oldCount = plexerChannelCount(node), newCount = plexerChannelCount(updated)
  const channelSide = node.kind === 'Multiplexer' ? 'in' : 'out'
  function remap<T extends Endpoint>(endpoint: T, side: PinSide): T {
    if (endpoint.node !== id || side !== channelSide) return endpoint
    // The mux select input follows all data pins, so its index changes with the channel count.
    if (channelSide === 'in' && endpoint.pin === oldCount) return { ...endpoint, pin: newCount }
    if (endpoint.pin >= newCount) throw Error(`Disconnect channel ${endpoint.pin} before reducing Select Bits.`)
    return endpoint
  }
  const wires = doc.wires.map(wire => {
    const from = remap(wire.from, wire.from.side ?? 'out'), to = remap(wire.to, wire.to.side ?? 'in')
    return from === wire.from && to === wire.to ? wire : { ...wire, from, to }
  })
  return { ...replaceComponent(doc, node, updated), wires }
}

export function resizeComponent(
  doc: CircuitDocument, id: string, sizePercent: number, center?: Point,
): CircuitDocument {
  const index = doc.nodes.findIndex(node => node.id === id)
  if (index < 0) return doc
  const node = doc.nodes[index]
  const { x, y } = center ?? node
  checkSizePercent(sizePercent)
  checkCoordinates({ x, y })
  if ((node.sizePercent ?? 100) === sizePercent && node.x === x && node.y === y) return doc
  const resized: Component = { ...node, x, y, sizePercent }
  if (sizePercent === 100) delete resized.sizePercent
  const nodes = doc.nodes.slice()
  nodes[index] = resized
  return { ...doc, nodes }
}

export function rotateComponents(doc: CircuitDocument, ids: ReadonlySet<string>, degrees: 90 | -90): CircuitDocument {
  let changed = false
  const nodes = doc.nodes.map(node => {
    if (!ids.has(node.id)) return node
    changed = true
    const rotation = ((360 + (node.rotation ?? 0) + degrees) % 360) as Rotation
    const rotated: Component = { ...node, rotation }
    if (!rotation) delete rotated.rotation
    return rotated
  })
  return changed ? { ...doc, nodes } : doc
}

export function translatedWirePoints(wire: Wire, ids: ReadonlySet<string>, dx: number, dy: number): Point[] {
  if (!wire.points.length || !ids.has(wire.from.node) || !ids.has(wire.to.node)) return wire.points
  return wire.points.map(({ x, y }) => ({ x: x + dx, y: y + dy }))
}

// FastTwoSum recovers the exact rounding error by subtracting the larger operand first.
function additionError(a: number, b: number, sum: number): number {
  return Math.abs(a) >= Math.abs(b) ? b - (sum - a) : a - (sum - b)
}

function rebaseCoordinate(value: number, from: number, to: number): number {
  const offset = value - from
  const lost = additionError(value, -from, offset)
  if (lost === 0) return to + offset

  // A wide imported group can lose part of its offset before the addition.
  const adjusted = to + lost
  const result = offset + adjusted
  const tail = additionError(to, lost, adjusted)
  if (tail === 0) return result

  const remainder = additionError(offset, adjusted, result)
  if (remainder === 0) return result + tail
  // If the rounded result was exactly halfway, the smallest remainder breaks the tie.
  const step = 2 * remainder
  const neighbor = result + step
  return Math.sign(tail) === Math.sign(remainder) && neighbor - result === step ? neighbor : result
}

export function rebasePoint(point: Point, origin: Point, target: Point): Point {
  return { x: rebaseCoordinate(point.x, origin.x, target.x), y: rebaseCoordinate(point.y, origin.y, target.y) }
}

export function mapAnnotationPoints(annotation: Annotation, transform: (point: Point) => Point): Annotation {
  const start = transform(annotation.start)
  checkCoordinates(start)
  if (annotation.kind === 'text') return { ...annotation, start }
  const end = transform(annotation.end)
  checkCoordinates(end)
  return { ...annotation, start, end }
}

export function moveComponents(doc: CircuitDocument, ids: ReadonlySet<string>, dx: number, dy: number): CircuitDocument {
  if (!ids.size || (dx === 0 && dy === 0)) return doc
  if (doc.annotations?.some(item => ids.has(item.id))) {
    const translate = (point: Point) => ({ x: point.x + dx, y: point.y + dy })
    const annotations = doc.annotations.map(item => ids.has(item.id) ? mapAnnotationPoints(item, translate) : item)
    doc = { ...doc, annotations }
  }
  if (!doc.nodes.some(node => ids.has(node.id))) return doc
  const nodes = doc.nodes.map(node => {
    if (!ids.has(node.id)) return node
    const moved = { ...node, x: node.x + dx, y: node.y + dy }
    checkCoordinates(moved)
    return moved
  })
  const wires = doc.wires.map(wire => {
    const points = translatedWirePoints(wire, ids, dx, dy)
    if (points === wire.points) return wire
    points.forEach(checkCoordinates)
    return { ...wire, points }
  })
  return { ...doc, nodes, wires }
}
