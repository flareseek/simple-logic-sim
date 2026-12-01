export const kinds = [
  'Input',
  'Output',
  'LED',
  'Probe',
  'Tunnel',
  'Clock',
  'AND',
  'OR',
  'NOT',
  'NAND',
  'NOR',
  'XOR',
  'XNOR',
  'Splitter',
  'Joiner',
  'Bit Extender',
] as const
export type Kind = (typeof kinds)[number]
export const extensionTypes = ['zero', 'one', 'sign', 'input'] as const
export type ExtensionType = (typeof extensionTypes)[number]
export const BIT_EXTENDER_DEFAULTS = { width: 16, inputWidth: 8, extensionType: 'sign' } as const

export function defaultComponentProperties(kind: Kind) {
  if (kind === 'Bit Extender') return BIT_EXTENDER_DEFAULTS
  return { width: kind === 'Splitter' || kind === 'Joiner' ? 4 : 1 }
}
export type Rotation = 0 | 90 | 180 | 270
const multiInputGates = new Set<Kind>(['AND', 'OR', 'NAND', 'NOR', 'XOR', 'XNOR'])

export function supportsInputCount(kind: Kind): boolean {
  return multiInputGates.has(kind)
}

export interface Point {
  x: number
  y: number
}
export interface Endpoint {
  node: string
  pin: number
}
export interface Component extends Point {
  id: string
  kind: Kind
  width: number
  inputWidth?: number
  extensionType?: ExtensionType
  inputCount?: number
  sizePercent?: number
  rotation?: Rotation
  label: string
  value?: string
}
export interface Wire {
  from: Endpoint
  to: Endpoint
  points: Point[]
}
export interface CircuitDocument {
  version: 1
  name: string
  nodes: Component[]
  wires: Wire[]
}

export function emptyCircuit(): CircuitDocument {
  return { version: 1, name: 'Untitled circuit', nodes: [], wires: [] }
}

export const MIN_SIZE_PERCENT = 50
export const MAX_SIZE_PERCENT = 300
export const MAX_DATA_BITS = 128
export const MAX_GATE_INPUTS = 32

export function componentScale(node: Component): number {
  return (node.sizePercent ?? 100) / 100
}

function checkSizePercent(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_SIZE_PERCENT || value > MAX_SIZE_PERCENT)
    throw Error(`Use a whole-number component size from ${MIN_SIZE_PERCENT}% to ${MAX_SIZE_PERCENT}%.`)
}

export function normalizeValue(raw: string, width: number): string {
  const trimmed = raw.trim()
  const text = trimmed.toUpperCase()
  let bits = text.replace(/^0B/, '')
  // A leading 0X can also be two binary digits, as in the bus value 0X01.
  if (trimmed.startsWith('0x') || (text.startsWith('0X') && /[2-9A-F]/.test(text.slice(2)))) {
    if (!/^[0-9A-FX]+$/.test(text.slice(2))) throw Error('Use hexadecimal digits after 0x.')
    bits = [...text.slice(2)]
      .map((c) => (c === 'X' ? 'XXXX' : parseInt(c, 16).toString(2).padStart(4, '0')))
      .join('')
  }
  if (!/^[01X]+$/.test(bits))
    throw Error('Enter binary digits (0, 1, X), or hexadecimal with a 0x prefix.')
  if (bits.length > width && !/^0+$/.test(bits.slice(0, -width)))
    throw Error('The value exceeds the selected bit width.')
  return bits.slice(-width).padStart(width, '0')
}

export function pinWidths(node: Component, side: 'from' | 'to'): number[] {
  const { kind, width } = node
  if (kind === 'Tunnel') return [width]
  if (side === 'from') {
    if (kind === 'Output' || kind === 'LED' || kind === 'Probe') return []
    return kind === 'Splitter' ? Array(width).fill(1) : [width]
  }
  if (kind === 'Input' || kind === 'Clock') return []
  if (kind === 'Joiner') return Array(width).fill(1)
  if (kind === 'Bit Extender') {
    const dataWidth = node.inputWidth ?? BIT_EXTENDER_DEFAULTS.inputWidth
    return node.extensionType === 'input' ? [dataWidth, 1] : [dataWidth]
  }
  if (kind === 'NOT' || kind === 'Output' || kind === 'LED' || kind === 'Probe' || kind === 'Splitter') return [width]
  return Array(node.inputCount ?? 2).fill(width)
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function point(v: unknown): Point {
  if (!record(v) || typeof v.x !== 'number' || typeof v.y !== 'number')
    throw Error('A component or wire has invalid coordinates.')
  const p = { x: v.x, y: v.y }
  checkCoordinates(p)
  return p
}

function checkCoordinates({ x, y }: Point) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw Error('A component or wire has invalid coordinates.')
  if (Math.max(Math.abs(x), Math.abs(y)) > Number.MAX_SAFE_INTEGER)
    throw Error('Coordinates exceed the editable grid range.')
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

export function rebasePoint(point: Point, origin: Point, target: Point): Point {
  function rebase(value: number, from: number, to: number) {
    const offset = value - from, shift = to - from
    // A long paste or a very wide group can exceed safe integer precision
    // in one difference even when all three coordinates and the result fit.
    return Math.abs(offset) < Math.abs(shift) ? to + offset : value + shift
  }
  return { x: rebase(point.x, origin.x, target.x), y: rebase(point.y, origin.y, target.y) }
}

export function moveComponents(doc: CircuitDocument, ids: ReadonlySet<string>, dx: number, dy: number): CircuitDocument {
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

function endpoint(v: unknown): Endpoint {
  if (!record(v) || typeof v.node !== 'string' || typeof v.pin !== 'number' || !Number.isInteger(v.pin))
    throw Error('Invalid wire endpoint.')
  return { node: v.node, pin: v.pin }
}
function checkPins(nodes: Map<string, Component>, from: Endpoint, to: Endpoint) {
  const source = nodes.get(from.node),
    sink = nodes.get(to.node)
  if (!source || !sink) throw Error('A wire references a missing component.')
  const sourceWidth = pinWidths(source, 'from')[from.pin],
    sinkWidth = pinWidths(sink, 'to')[to.pin]
  if (sourceWidth === undefined || sinkWidth === undefined)
    throw Error('Choose an output pin and an input pin to connect.')
  if (sourceWidth !== sinkWidth && sink.kind !== 'Probe')
    throw Error(`Width mismatch. The output is ${sourceWidth} bit(s) and the input is ${sinkWidth} bit(s).`)
  return { sink, sourceWidth }
}
const pinKey = (e: Endpoint) => JSON.stringify([e.node, e.pin])
const occupiedMessage = 'This input already has a driver. Remove its wire before reconnecting it.'

interface TunnelNet {
  label: string
  width: number
  parent?: TunnelNet
  driver?: Endpoint
}

function rootNet(net: TunnelNet): TunnelNet {
  while (net.parent) {
    if (net.parent.parent) net.parent = net.parent.parent
    net = net.parent
  }
  return net
}

/** Collapse named and physically joined tunnel pins into electrical nets before resolving drivers. */
function resolveTunnelNets(tunnels: Component[], wires: Wire[]) {
  const byId = new Map<string, TunnelNet>(), byLabel = new Map<string, TunnelNet>()
  for (const { id, label, width } of tunnels) {
    const net = byLabel.get(label) ?? { label, width }
    if (net.width !== width)
      throw Error(`Tunnels named “${label}” must use the same Data Bits (${net.width} and ${width}).`)
    if (label.trim()) byLabel.set(label, net)
    byId.set(id, net)
  }

  const physicalLinks = new Set<string>()
  for (const { from, to } of wires) {
    const sink = byId.get(to.node)
    if (!sink) continue
    const source = byId.get(from.node)
    if (source && from.node === to.node) throw Error('A tunnel pin cannot connect to itself.')
    // Both ends of a wire between tunnels are interchangeable.
    const key = source && from.node > to.node
      ? JSON.stringify([to.node, 0, from.node]) : JSON.stringify([from.node, from.pin, to.node])
    if (physicalLinks.has(key)) throw Error('These pins are already connected.')
    physicalLinks.add(key)
    if (source) {
      const a = rootNet(source), b = rootNet(sink)
      if (a !== b) a.parent = b
    }
  }
  for (const [id, net] of byId) byId.set(id, rootNet(net))
  for (const { from, to } of wires) {
    const net = byId.get(to.node)
    if (!net || byId.has(from.node)) continue
    if (net.driver && (net.driver.node !== from.node || net.driver.pin !== from.pin))
      throw Error(`Tunnel “${net.label || to.node}” has multiple drivers. Disconnect one output or use a different tunnel label.`)
    net.driver = from
  }
  return byId
}

export function connectPins(doc: CircuitDocument, from: Endpoint, to: Endpoint, points: Point[]): Wire {
  const nodes = new Map(doc.nodes.map(n => [n.id, n]))
  const { sink } = checkPins(nodes, from, to)
  if (sink.kind !== 'Tunnel' && doc.wires.some(w => w.to.node === to.node && w.to.pin === to.pin))
    throw Error(occupiedMessage)
  const wire = { from, to, points: points.map(point) }
  if (sink.kind === 'Tunnel') resolveTunnelNets(doc.nodes.filter(n => n.kind === 'Tunnel'), [...doc.wires, wire])
  return wire
}

export function validateDocument(data: unknown): CircuitDocument {
  if (!record(data) || data.version !== 1)
    throw Error('Unsupported circuit file version. Expected version 1.')
  if (typeof data.name !== 'string' || !Array.isArray(data.nodes) || !Array.isArray(data.wires))
    throw Error('The file must contain a circuit name, components, and wires.')
  const nodes = new Map<string, Component>()
  const tunnels: Component[] = []
  for (const raw of data.nodes) {
    if (!record(raw) || typeof raw.id !== 'string' || !raw.id.trim() || nodes.has(raw.id))
      throw Error('Component IDs must be unique, nonempty strings.')
    if (!kinds.includes(raw.kind as Kind) || typeof raw.label !== 'string')
      throw Error('Invalid component kind or label.')
    const kind = raw.kind as Kind,
      width = raw.width
    if (
      typeof width !== 'number' ||
      !Number.isInteger(width) ||
      width < 1 ||
      width > MAX_DATA_BITS ||
      ((kind === 'Clock' || kind === 'LED') && width !== 1)
    )
      throw Error(`Use a width of 1–${MAX_DATA_BITS} bits. Clocks and LEDs have a fixed width of 1 bit.`)
    const node: Component = { id: raw.id, kind, width, label: raw.label, ...point(raw) }
    if (kind === 'Bit Extender') {
      const { inputWidth = BIT_EXTENDER_DEFAULTS.inputWidth, extensionType = BIT_EXTENDER_DEFAULTS.extensionType } = raw
      if (typeof inputWidth !== 'number' || !Number.isInteger(inputWidth) || inputWidth < 1 || inputWidth > MAX_DATA_BITS)
        throw Error(`Input Bits must be an integer from 1 to ${MAX_DATA_BITS}.`)
      if (!extensionTypes.includes(extensionType as ExtensionType))
        throw Error('Invalid Bit Extender extension type. Choose Zero, One, Sign, or Input.')
      node.inputWidth = inputWidth
      node.extensionType = extensionType as ExtensionType
    } else if (raw.inputWidth !== undefined || raw.extensionType !== undefined) {
      throw Error('Input Bits and Extension Type apply only to a Bit Extender.')
    }
    if (raw.rotation !== undefined) {
      const r = raw.rotation
      if (r !== 0 && r !== 90 && r !== 180 && r !== 270)
        throw Error('Use a component rotation of 0, 90, 180, or 270 degrees.')
      if (r) node.rotation = r
    }
    if (raw.sizePercent !== undefined) {
      checkSizePercent(raw.sizePercent)
      if (raw.sizePercent !== 100) node.sizePercent = raw.sizePercent
    }
    if (raw.inputCount !== undefined) {
      if (!supportsInputCount(kind)) throw Error(`Input count cannot be set on ${kind} components.`)
      const count = raw.inputCount
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 2 || count > MAX_GATE_INPUTS)
        throw Error(`Use an input count of 2–${MAX_GATE_INPUTS} pins.`)
      node.inputCount = count
    }
    if (kind === 'Input') {
      if (typeof raw.value !== 'string' || raw.value.length !== width || !/^[01X]+$/.test(raw.value))
        throw Error('An input value does not match its width or contains invalid digits.')
      node.value = raw.value
    }
    nodes.set(node.id, node)
    if (kind === 'Tunnel') tunnels.push(node)
  }
  const driven = new Set<string>()
  const wires = data.wires.map((raw) => {
    if (!record(raw) || !Array.isArray(raw.points)) throw Error('A wire is missing its route.')
    const from = endpoint(raw.from),
      to = endpoint(raw.to)
    const { sink, sourceWidth } = checkPins(nodes, from, to)
    if (sink.kind !== 'Tunnel') {
      const key = pinKey(to)
      if (driven.has(key)) throw Error(occupiedMessage)
      driven.add(key)
    }
    if (sink.kind === 'Probe') sink.width = sourceWidth
    return { from, to, points: raw.points.map(point) }
  })
  if (tunnels.length) resolveTunnelNets(tunnels, wires)
  return { version: 1, name: data.name, nodes: [...nodes.values()], wires }
}

function simulationWires(doc: CircuitDocument) {
  const tunnels = doc.nodes.filter(n => n.kind === 'Tunnel')
  if (!tunnels.length) return doc.wires.map(({ from, to }) => ({ from, to }))
  const nets = resolveTunnelNets(tunnels, doc.wires)
  const wires: Pick<Wire, 'from' | 'to'>[] = []
  for (const { from, to } of doc.wires) {
    if (nets.has(to.node)) continue
    const net = nets.get(from.node)
    if (!net) wires.push({ from, to })
    else if (net.driver) wires.push({ from: net.driver, to })
  }
  // A probe mirrors each physical tunnel for rendering. Gates still connect
  // directly to the original driver, including inside zero-delay feedback loops.
  for (const [node, net] of nets) {
    if (net.driver) wires.push({ from: net.driver, to: { node, pin: 0 } })
  }
  return wires
}

export function topology(doc: CircuitDocument) {
  return {
    nodes: doc.nodes.map(({ id, kind, width, inputCount, inputWidth, extensionType, value }) => ({
      id,
      kind: kind === 'Tunnel' ? 'Probe' as const : kind,
      width,
      ...(inputCount !== undefined && { inputCount }),
      ...(kind === 'Bit Extender' && {
        inputWidth: inputWidth ?? BIT_EXTENDER_DEFAULTS.inputWidth,
        extensionType: extensionType ?? BIT_EXTENDER_DEFAULTS.extensionType,
      }),
      ...(kind === 'Input' && { value }),
    })),
    wires: simulationWires(doc),
  }
}
