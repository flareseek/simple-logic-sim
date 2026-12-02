export const arithmeticKinds = ['Adder', 'Subtractor', 'Multiplier', 'Divider', 'Negator', 'Comparator', 'Shifter', 'Absolute'] as const
export type ArithmeticKind = (typeof arithmeticKinds)[number]
export const kinds = [
  'Input',
  'Output',
  'LED',
  'Probe',
  'Tunnel',
  'Clock',
  'Transistor',
  'AND',
  'OR',
  'Buffer',
  'Controlled Buffer',
  'NOT',
  'NAND',
  'NOR',
  'XOR',
  'XNOR',
  'Splitter',
  'Joiner',
  'Bit Extender',
  'Multiplexer',
  'Demultiplexer',
  'Decoder',
  'Bit Selector',
  ...arithmeticKinds,
  'Flip-Flop',
  'Register',
  'RAM',
  'ROM',
] as const
export type Kind = (typeof kinds)[number]
const arithmeticSet: ReadonlySet<Kind> = new Set(arithmeticKinds)
export function isArithmetic(kind: Kind): kind is ArithmeticKind {
  return arithmeticSet.has(kind)
}
export const shiftTypes = ['logical-left', 'logical-right', 'arithmetic-right', 'rotate-left', 'rotate-right'] as const
export type ShiftType = (typeof shiftTypes)[number]
export type NumericType = 'unsigned' | 'signed'
export const extensionTypes = ['zero', 'one', 'sign', 'input'] as const
export type ExtensionType = (typeof extensionTypes)[number]
export const BIT_EXTENDER_DEFAULTS = { width: 16, inputWidth: 8, extensionType: 'sign' } as const
export type TransistorType = 'p' | 'n'
export type GateLocation = 'top' | 'bottom'
export const TRANSISTOR_DEFAULTS = { width: 1, transistorType: 'p', gateLocation: 'top' } as const
export const flipFlopTypes = ['d', 't', 'jk', 'sr'] as const
export type FlipFlopType = (typeof flipFlopTypes)[number]
export const MEMORY_DEFAULTS = { width: 8, addressBits: 8 } as const
export type MemoryContents = Record<string, string>

export function defaultComponentProperties(kind: Kind) {
  if (kind === 'Comparator') return { width: 8, numericType: 'unsigned' } as const
  if (kind === 'Shifter') return { width: 8, shiftType: 'logical-left' } as const
  if (isArithmetic(kind)) return { width: 8 }
  if (kind === 'Bit Extender') return BIT_EXTENDER_DEFAULTS
  if (supportsSelectBits(kind)) return { width: 1, selectBits: 1 }
  if (kind === 'Bit Selector') return { width: 8, outputBits: 1 }
  if (kind === 'Transistor') return TRANSISTOR_DEFAULTS
  if (kind === 'Flip-Flop') return { width: 1, flipFlopType: 'd' } as const
  if (kind === 'Register') return { width: MEMORY_DEFAULTS.width }
  if (kind === 'RAM' || kind === 'ROM') return MEMORY_DEFAULTS
  return { width: kind === 'Splitter' || kind === 'Joiner' ? 4 : 1 }
}
export type Rotation = 0 | 90 | 180 | 270
const multiInputGates = new Set<Kind>(['AND', 'OR', 'NAND', 'NOR', 'XOR', 'XNOR'])

export function supportsInputCount(kind: Kind): boolean {
  return multiInputGates.has(kind)
}

export function supportsSelectBits(kind: Kind): boolean {
  return kind === 'Multiplexer' || kind === 'Demultiplexer' || kind === 'Decoder'
}

export function plexerChannelCount(node: Component): number {
  return 2 ** (node.selectBits ?? 1)
}

export interface Point {
  x: number
  y: number
}
export interface Endpoint {
  node: string
  pin: number
}
// Legacy wires run from an output to an input. Persist a side only for the other direction.
export type WireSource = Endpoint & { side?: 'in' }
export type WireTarget = Endpoint & { side?: 'out' }
export interface Component extends Point {
  id: string
  kind: Kind
  width: number
  inputWidth?: number
  selectBits?: number
  outputBits?: number
  numericType?: NumericType
  shiftType?: ShiftType
  extensionType?: ExtensionType
  transistorType?: TransistorType
  gateLocation?: GateLocation
  flipFlopType?: FlipFlopType
  addressBits?: number
  contents?: MemoryContents
  inputCount?: number
  sizePercent?: number
  rotation?: Rotation
  label: string
  value?: string
}
export interface Wire {
  from: WireSource
  to: WireTarget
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
export const MAX_ADDRESS_BITS = 24
export const MAX_GATE_INPUTS = 32
export const MAX_SELECT_BITS = 7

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
  // "0X01" can be binary. Prefer that reading when its X still fits on the bus.
  const uppercaseHex = trimmed.startsWith('0X') && (text.length - 1 > width || /[2-9A-F]/.test(text.slice(2)))
  if (trimmed.startsWith('0x') || uppercaseHex) {
    if (!/^[0-9A-FXZ]+$/.test(text.slice(2))) throw Error('Use hexadecimal digits after 0x.')
    bits = [...text.slice(2)]
      .map((c) => (c === 'X' || c === 'Z' ? c.repeat(4) : parseInt(c, 16).toString(2).padStart(4, '0')))
      .join('')
  }
  if (!/^[01XZ]+$/.test(bits))
    throw Error('Enter binary digits (0, 1, X, Z), or hexadecimal with a 0x prefix.')
  if (bits.length > width && !/^0+$/.test(bits.slice(0, -width)))
    throw Error('The value exceeds the selected bit width.')
  return bits.slice(-width).padStart(width, '0')
}

export function pinWidths(node: Component, side: 'from' | 'to'): number[] {
  const { kind, width } = node
  switch (kind) {
    case 'Adder':
    case 'Subtractor': return side === 'to' ? [width, width, 1] : [width, 1]
    case 'Multiplier':
    case 'Divider': return side === 'to' ? [width, width, width] : [width, width]
    case 'Comparator': return side === 'to' ? [width, width] : [1, 1, 1]
    case 'Shifter': return side === 'to' ? [width, Math.max(1, Math.ceil(Math.log2(width)))] : [width]
    case 'Negator':
    case 'Absolute': return [width]
  }
  if (supportsSelectBits(kind)) {
    const select = node.selectBits ?? 1, channels = plexerChannelCount(node)
    if (kind === 'Multiplexer') return side === 'to' ? [...Array(channels).fill(width), select] : [width]
    if (side === 'from') return Array(channels).fill(kind === 'Decoder' ? 1 : width)
    return kind === 'Decoder' ? [select] : [width, select]
  }
  if (kind === 'Bit Selector') {
    const output = node.outputBits ?? 1
    const groups = Math.ceil(width / output)
    return side === 'to' ? [width, Math.max(1, Math.ceil(Math.log2(groups)))] : [output]
  }
  if (kind === 'Tunnel') return [width]
  if (side === 'from') {
    if (kind === 'Flip-Flop') return [1, 1]
    if (kind === 'Output' || kind === 'LED' || kind === 'Probe') return []
    return kind === 'Splitter' ? Array(width).fill(1) : [width]
  }
  if (kind === 'Input' || kind === 'Clock') return []
  if (kind === 'Flip-Flop') return node.flipFlopType === 'jk' || node.flipFlopType === 'sr' ? [1, 1, 1, 1] : [1, 1, 1]
  if (kind === 'Register') return [width, 1, 1, 1]
  if (kind === 'RAM' || kind === 'ROM') {
    const address = node.addressBits ?? MEMORY_DEFAULTS.addressBits
    return kind === 'RAM' ? [address, width, 1, 1] : [address]
  }
  if (kind === 'Transistor' || kind === 'Controlled Buffer') return [width, 1]
  if (kind === 'Joiner') return Array(width).fill(1)
  if (kind === 'Bit Extender') {
    const dataWidth = node.inputWidth ?? BIT_EXTENDER_DEFAULTS.inputWidth
    return node.extensionType === 'input' ? [dataWidth, 1] : [dataWidth]
  }
  return supportsInputCount(kind) ? Array(node.inputCount ?? 2).fill(width) : [width]
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function checkDataWidth(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_DATA_BITS)
    throw Error(`Use a width of 1–${MAX_DATA_BITS} bits.`)
}

function checkAddressBits(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_ADDRESS_BITS)
    throw Error(`Address Bits must be an integer from 1 to ${MAX_ADDRESS_BITS}.`)
}

function checkSelectBits(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_SELECT_BITS)
    throw Error(`Select Bits must be an integer from 1 to ${MAX_SELECT_BITS}.`)
}

function checkedContents(raw: unknown, width: number, addressBits: number): MemoryContents {
  if (!record(raw)) throw Error('Memory contents must be an object mapping decimal addresses to binary words.')
  const contents: MemoryContents = {}
  for (const [address, word] of Object.entries(raw)) {
    if (!/^(0|[1-9][0-9]*)$/.test(address) || Number(address) >= 2 ** addressBits)
      throw Error(`Invalid memory address “${address}” for ${addressBits} address bits.`)
    if (typeof word !== 'string' || word.length !== width || !/^[01X]+$/.test(word))
      throw Error(`The word at address ${address} must contain exactly ${width} binary digits (0, 1, X).`)
    if (/[1X]/.test(word)) contents[address] = word
  }
  return contents
}

export function parseMemoryImage(text: string, width: number, addressBits: number): MemoryContents {
  checkDataWidth(width)
  checkAddressBits(addressBits)
  const contents: MemoryContents = {}
  const seen = new Set<number>()
  for (const [index, row] of text.split(/\r?\n/).entries()) {
    if (!row.trim()) continue
    const line = `Line ${index + 1}`
    const match = row.trim().match(/^(?:0x)?([\da-f]+)\s*:\s*(\S+)$/i)
    if (!match) throw Error(`${line} needs a hex address and a word, such as 00: 2A.`)
    const address = parseInt(match[1], 16)
    if (address >= 2 ** addressBits) throw Error(`${line} exceeds the ${addressBits}-bit address range.`)
    if (seen.has(address)) throw Error(`${line} contains a duplicate address.`)
    seen.add(address)

    const raw = match[2]
    // A leading 0B or 0X can be part of a formatted hex word. If B or X
    // would exceed the bus, the uppercase prefix is unambiguous.
    const prefix = raw.slice(0, 2)
    const radix = (raw.length - 1) * 4 > width ? prefix.toLowerCase() : prefix
    const suffix = raw.slice(2)
    const binary = radix === '0b' && /^[01X]+$/i.test(suffix)
    const digits = binary || (radix === '0x' && suffix.length > 0) ? suffix : raw
    if (!/^[\dA-FX]+$/i.test(digits))
      throw Error(`${line} contains an invalid memory word. Use hex digits, X, or a 0b binary word.`)
    let word: string
    try {
      word = normalizeValue((binary ? '0b' : '0x') + digits, width)
    } catch {
      throw Error(`${line} contains a word that exceeds the ${width}-bit data width.`)
    }
    if (/[1X]/.test(word)) contents[address] = word
  }
  return contents
}

export function formatMemoryImage(contents: MemoryContents | undefined, width: number, addressBits: number): string {
  const addressDigits = Math.ceil(addressBits / 4)
  const wordDigits = Math.ceil(width / 4)
  // Decimal address keys up to 24 bits enumerate in ascending numeric order.
  return Object.entries(contents ?? {}).map(([address, word]) => {
    const nibbles = word.padStart(4 * wordDigits, '0').match(/.{4}/g)!
    const hex = nibbles.every(n => !n.includes('X') || n === 'XXXX')
      ? nibbles.map(n => n === 'XXXX' ? 'X' : parseInt(n, 2).toString(16).toUpperCase()).join('')
      : '0b' + word
    return Number(address).toString(16).toUpperCase().padStart(addressDigits, '0') + ': ' + hex
  }).join('\n')
}

export function resizeMemory(node: Component, width: number, addressBits: number): Component {
  checkDataWidth(width)
  checkAddressBits(addressBits)
  if (node.kind !== 'RAM' && node.kind !== 'ROM') throw Error('Memory dimensions apply only to RAM and ROM.')
  if (width === node.width && addressBits === (node.addressBits ?? MEMORY_DEFAULTS.addressBits)) return node
  const resized = { ...node, width, addressBits }
  if (node.contents) {
    const words = Object.entries(node.contents).map(([address, word]) =>
      [address, normalizeValue('0b' + word, width)])
    resized.contents = checkedContents(Object.fromEntries(words), width, addressBits)
  }
  return resized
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

function checkTransistorType(value: unknown): asserts value is TransistorType {
  if (value !== 'p' && value !== 'n') throw Error('Transistor type must be P-type or N-type.')
}

function checkGateLocation(value: unknown): asserts value is GateLocation {
  if (value !== 'top' && value !== 'bottom') throw Error('Transistor gate location must be top or bottom.')
}

export function setTransistorType(doc: CircuitDocument, id: string, transistorType: TransistorType): CircuitDocument {
  checkTransistorType(transistorType)
  const node = doc.nodes.find(n => n.id === id)
  if (node?.kind !== 'Transistor' || (node.transistorType ?? TRANSISTOR_DEFAULTS.transistorType) === transistorType) return doc
  return { ...doc, nodes: doc.nodes.map(n => n === node ? { ...n, transistorType } : n) }
}

export function setGateLocation(doc: CircuitDocument, id: string, gateLocation: GateLocation): CircuitDocument {
  checkGateLocation(gateLocation)
  const node = doc.nodes.find(n => n.id === id)
  if (node?.kind !== 'Transistor' || (node.gateLocation ?? TRANSISTOR_DEFAULTS.gateLocation) === gateLocation) return doc
  return { ...doc, nodes: doc.nodes.map(n => n === node ? { ...n, gateLocation } : n) }
}

export function setSelectBits(doc: CircuitDocument, id: string, selectBits: number): CircuitDocument {
  checkSelectBits(selectBits)
  const node = doc.nodes.find(n => n.id === id)
  if (!node || !supportsSelectBits(node.kind) || (node.selectBits ?? 1) === selectBits) return doc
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
  return { ...doc, nodes: doc.nodes.map(n => n === node ? updated : n), wires }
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

type PinSide = 'in' | 'out'

function endpoint<S extends PinSide>(v: unknown, nonDefault: S): Endpoint & { side?: S } {
  if (!record(v) || typeof v.node !== 'string' || typeof v.pin !== 'number' || !Number.isInteger(v.pin))
    throw Error('Invalid wire endpoint.')
  if (v.side !== undefined && v.side !== 'in' && v.side !== 'out') throw Error('Invalid wire endpoint side.')
  return v.side === nonDefault ? { node: v.node, pin: v.pin, side: nonDefault } : { node: v.node, pin: v.pin }
}

export function terminalKey(e: Endpoint, side: PinSide): string {
  return JSON.stringify([e.node, e.pin, side])
}

function terminalWidth(node: Component, at: Endpoint, side: PinSide) {
  const width = pinWidths(node, side === 'out' ? 'from' : 'to')[at.pin]
  if (width === undefined) throw Error('Choose an existing pin on each component.')
  return width
}

interface NetPin {
  index: number
  endpoint: Endpoint
  component: Component
  side: PinSide
  width: number
  parent?: NetPin
}

function rootPin(pin: NetPin): NetPin {
  while (pin.parent) {
    if (pin.parent.parent) pin.parent = pin.parent.parent
    pin = pin.parent
  }
  return pin
}

function joinPins(a: NetPin, b: NetPin) {
  const first = rootPin(a), second = rootPin(b)
  if (first !== second) second.parent = first
}

interface ElectricalNet {
  drivers: Endpoint[]
  sinks: Endpoint[]
  width: number
}

interface SharedWiring {
  nodes: Map<string, Component>
  nets: ElectricalNet[]
}

/** Physical connections are undirected. A tunnel has one pin in both directions. */
function electricalNets(nodes: Map<string, Component>, wires: Wire[]): SharedWiring {
  const pins = new Map<string, NetPin>()
  function terminal(e: Endpoint, side: PinSide) {
    const component = nodes.get(e.node)
    if (!component) throw Error('A wire references a missing component.')
    if (component.kind === 'Tunnel') side = 'in'
    const key = terminalKey(e, side)
    let pin = pins.get(key)
    if (!pin) {
      const width = terminalWidth(component, e, side)
      pin = { index: pins.size, component, endpoint: { node: e.node, pin: e.pin }, side, width }
      pins.set(key, pin)
    }
    return pin
  }

  const byLabel = new Map<string, NetPin>()
  for (const { id, kind, label, width } of nodes.values()) {
    if (kind !== 'Tunnel') continue
    const pin = terminal({ node: id, pin: 0 }, 'in')
    if (!label.trim()) continue
    const named = byLabel.get(label)
    if (!named) byLabel.set(label, pin)
    else {
      if (named.width !== width)
        throw Error(`Tunnels named “${label}” must use the same Data Bits (${named.width} and ${width}).`)
      joinPins(named, pin)
    }
  }

  const links = new Set<string>()
  for (const { from, to } of wires) {
    const a = terminal(from, from.side ?? 'out'), b = terminal(to, to.side ?? 'in')
    if (a === b) throw Error('A pin cannot connect to itself.')
    const key = Math.min(a.index, b.index) + ',' + Math.max(a.index, b.index)
    if (links.has(key)) throw Error('These pins are already connected by a wire.')
    links.add(key)
    joinPins(a, b)
  }

  const groups = new Map<NetPin, ElectricalNet>()
  for (const pin of pins.values()) {
    const root = rootPin(pin)
    let net = groups.get(root)
    if (!net) {
      net = { drivers: [], sinks: [], width: 0 }
      groups.set(root, net)
    }
    if (pin.side === 'out') net.drivers.push(pin.endpoint)
    else net.sinks.push(pin.endpoint)
    if (pin.component.kind === 'Probe') continue
    if (net.width && net.width !== pin.width) throw Error('Width mismatch. All pins on a shared net must use the same Data Bits.')
    net.width = pin.width
  }
  for (const net of groups.values()) {
    // A chain of probes alone retains the largest visible width until it joins a fixed-width pin.
    if (!net.width) net.width = net.sinks.reduce((width, pin) => Math.max(width, nodes.get(pin.node)!.width), 1)
  }
  return { nodes, nets: [...groups.values()] }
}

// Most circuits are just fan-out trees, with one incoming wire per sink and no aliases.
function needsElectricalNets(nodes: Iterable<Component>, wires: Wire[]): boolean {
  for (const node of nodes) if (node.kind === 'Tunnel') return true
  const receiversByPin = new Map<number, Set<string>>()
  for (const { from, to } of wires) {
    if (from.side || to.side) return true
    let receivers = receiversByPin.get(to.pin)
    if (!receivers) {
      receivers = new Set()
      receiversByPin.set(to.pin, receivers)
    }
    if (receivers.has(to.node)) return true
    receivers.add(to.node)
  }
  return false
}

function checkWires(nodes: Map<string, Component>, wires: Wire[], inferProbeWidths: boolean) {
  if (needsElectricalNets(nodes.values(), wires)) {
    const wiring = electricalNets(nodes, wires)
    if (inferProbeWidths) {
      for (const net of wiring.nets) {
        for (const sink of net.sinks) {
          const node = nodes.get(sink.node)!
          if (node.kind === 'Probe') node.width = net.width
        }
      }
    }
    return wiring
  }
  for (const { from, to } of wires) {
    const source = nodes.get(from.node), sink = nodes.get(to.node)
    if (!source || !sink) throw Error('A wire references a missing component.')
    const width = terminalWidth(source, from, 'out'), targetWidth = terminalWidth(sink, to, 'in')
    if (sink.kind === 'Probe') {
      if (inferProbeWidths) sink.width = width
    } else if (targetWidth !== width) {
      throw Error(`Width mismatch. The output is ${width} bit(s) and the input is ${targetWidth} bit(s).`)
    }
  }
}

export function createWire(source: WireSource, target: WireTarget, points: Point[]): Wire {
  return { from: endpoint(source, 'in'), to: endpoint(target, 'out'), points: points.map(point) }
}

export function connectPins(doc: CircuitDocument, source: WireSource, target: WireTarget, points: Point[]): Wire {
  const wire = createWire(source, target, points)
  checkWires(new Map(doc.nodes.map(n => [n.id, n])), [...doc.wires, wire], false)
  return wire
}

function readDocument(data: unknown) {
  if (!record(data) || data.version !== 1)
    throw Error('Unsupported circuit file version. Expected version 1.')
  if (typeof data.name !== 'string' || !Array.isArray(data.nodes) || !Array.isArray(data.wires))
    throw Error('The file must contain a circuit name, components, and wires.')
  const nodes = new Map<string, Component>()
  for (const raw of data.nodes) {
    if (!record(raw) || typeof raw.id !== 'string' || !raw.id.trim() || nodes.has(raw.id))
      throw Error('Component IDs must be unique, nonempty strings.')
    if (!kinds.includes(raw.kind as Kind) || typeof raw.label !== 'string')
      throw Error('Invalid component kind or label.')
    const kind = raw.kind as Kind,
      width = raw.width
    checkDataWidth(width)
    if ((kind === 'Clock' || kind === 'LED' || kind === 'Flip-Flop' || kind === 'Decoder') && width !== 1)
      throw Error(`${kind} has a fixed width of 1 bit.`)
    const node: Component = { id: raw.id, kind, width, label: raw.label, ...point(raw) }
    if (kind === 'Comparator') {
      const { numericType = 'unsigned' } = raw
      if (numericType !== 'unsigned' && numericType !== 'signed') throw Error('Numeric Type must be Unsigned or Signed.')
      node.numericType = numericType
    } else if (raw.numericType !== undefined) {
      throw Error('Numeric Type applies only to a Comparator.')
    }
    if (kind === 'Shifter') {
      const { shiftType = 'logical-left' } = raw
      if (!shiftTypes.includes(shiftType as ShiftType)) throw Error('Invalid Shift Type.')
      node.shiftType = shiftType as ShiftType
    } else if (raw.shiftType !== undefined) {
      throw Error('Shift Type applies only to a Shifter.')
    }
    if (supportsSelectBits(kind)) {
      const { selectBits = 1 } = raw
      checkSelectBits(selectBits)
      node.selectBits = selectBits
    } else if (raw.selectBits !== undefined) {
      throw Error('Select Bits can be set on a Multiplexer, Demultiplexer or Decoder.')
    }
    if (kind === 'Bit Selector') {
      const { outputBits = 1 } = raw
      checkDataWidth(outputBits)
      node.outputBits = outputBits
    } else if (raw.outputBits !== undefined) {
      throw Error(`Unexpected Output Bits property on ${kind}.`)
    }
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
    if (kind === 'Transistor') {
      const { transistorType = TRANSISTOR_DEFAULTS.transistorType, gateLocation = TRANSISTOR_DEFAULTS.gateLocation } = raw
      checkTransistorType(transistorType)
      checkGateLocation(gateLocation)
      node.transistorType = transistorType
      node.gateLocation = gateLocation
    } else if (raw.transistorType !== undefined || raw.gateLocation !== undefined) {
      throw Error('Transistor Type and Gate Location apply only to a transistor.')
    }
    if (kind === 'Flip-Flop') {
      const { flipFlopType = 'd' } = raw
      if (!flipFlopTypes.includes(flipFlopType as FlipFlopType)) throw Error('Choose a D, T, JK or SR flip-flop.')
      node.flipFlopType = flipFlopType as FlipFlopType
    } else if (raw.flipFlopType !== undefined) {
      throw Error('Flip-Flop Type applies only to flip-flops.')
    }
    if (kind === 'RAM' || kind === 'ROM') {
      const { addressBits = MEMORY_DEFAULTS.addressBits } = raw
      checkAddressBits(addressBits)
      node.addressBits = addressBits
      if (raw.contents !== undefined) node.contents = checkedContents(raw.contents, width, addressBits)
    } else if (raw.addressBits !== undefined || raw.contents !== undefined) {
      throw Error('Address Bits and memory contents apply only to RAM and ROM.')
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
      if (typeof raw.value !== 'string' || raw.value.length !== width || !/^[01XZ]+$/.test(raw.value))
        throw Error('An input value does not match its width or contains invalid digits.')
      node.value = raw.value
    }
    nodes.set(node.id, node)
  }
  const wires = data.wires.map((raw) => {
    if (!record(raw) || !Array.isArray(raw.points)) throw Error('A wire is missing its route.')
    return { from: endpoint(raw.from, 'in'), to: endpoint(raw.to, 'out'), points: raw.points.map(point) }
  })
  const wiring = checkWires(nodes, wires, true)
  const document: CircuitDocument = { version: 1, name: data.name, nodes: [...nodes.values()], wires }
  return { document, wiring }
}

export function validateDocument(data: unknown): CircuitDocument {
  return readDocument(data).document
}

/** Validate and compile a single document revision using the same inferred net widths. */
export function prepareDocument(data: unknown) {
  const { document, wiring } = readDocument(data)
  const wireSources = new Map<string, Endpoint>()
  const circuit = compileTopology(document, wireSources, wiring)
  return { document, wireSources, circuit }
}

interface EngineNode {
  id: string
  kind: Exclude<Kind, 'Tunnel'> | 'Resolved Net'
  width: number
  inputCount?: number
  inputWidth?: number
  selectBits?: number
  outputBits?: number
  numericType?: NumericType
  shiftType?: ShiftType
  extensionType?: ExtensionType
  transistorType?: TransistorType
  flipFlopType?: FlipFlopType
  addressBits?: number
  contents?: MemoryContents
  value?: string
}
interface EngineCircuit {
  nodes: EngineNode[]
  wires: { from: Endpoint; to: Endpoint }[]
}

/** Map connected physical terminals to the engine output whose value appears on the wire. */
export function topology(doc: CircuitDocument, wireSources?: Map<string, Endpoint>): EngineCircuit {
  wireSources?.clear()
  const wiring = needsElectricalNets(doc.nodes, doc.wires)
    ? electricalNets(new Map(doc.nodes.map(n => [n.id, n])), doc.wires)
    : undefined
  return compileTopology(doc, wireSources, wiring)
}

function compileTopology(doc: CircuitDocument, wireSources: Map<string, Endpoint> | undefined, wiring?: SharedWiring): EngineCircuit {
  const nodes: EngineNode[] = doc.nodes.map(({ id, kind, width, inputCount, inputWidth, extensionType, transistorType,
    flipFlopType, addressBits, contents, selectBits, outputBits, numericType, shiftType, value }) => ({
    id,
    kind: kind === 'Tunnel' ? 'Probe' : kind,
    width,
    ...(inputCount !== undefined && { inputCount }),
    ...(supportsSelectBits(kind) && { selectBits: selectBits ?? 1 }),
    ...(kind === 'Bit Selector' && { outputBits: outputBits ?? 1 }),
    ...(kind === 'Comparator' && { numericType: numericType ?? 'unsigned' }),
    ...(kind === 'Shifter' && { shiftType: shiftType ?? 'logical-left' }),
    ...(kind === 'Bit Extender' && {
      inputWidth: inputWidth ?? BIT_EXTENDER_DEFAULTS.inputWidth,
      extensionType: extensionType ?? BIT_EXTENDER_DEFAULTS.extensionType,
    }),
    ...(kind === 'Transistor' && { transistorType: transistorType ?? TRANSISTOR_DEFAULTS.transistorType }),
    ...(kind === 'Flip-Flop' && { flipFlopType: flipFlopType ?? 'd' }),
    ...((kind === 'RAM' || kind === 'ROM') && {
      addressBits: addressBits ?? MEMORY_DEFAULTS.addressBits,
      ...(contents !== undefined && { contents }),
    }),
    ...(kind === 'Input' && { value }),
  }))
  if (!wiring) {
    const wires = doc.wires.map(({ from, to }) => {
      if (wireSources) {
        wireSources.set(terminalKey(from, 'out'), from)
        wireSources.set(terminalKey(to, 'in'), from)
      }
      return { from, to }
    })
    return { nodes, wires }
  }

  const byId = wiring.nodes
  function internalId(base: string) {
    let id = base
    while (byId.has(id)) id = '#' + id
    return id
  }
  const comparePins = (a: Endpoint, b: Endpoint) =>
    a.node < b.node ? -1 : a.node > b.node ? 1 : a.pin - b.pin
  const wires: EngineCircuit['wires'] = []
  for (const net of wiring.nets) {
    let driver = net.drivers[0]
    if (!driver) {
      const first = net.sinks.reduce((a, b) => comparePins(a, b) < 0 ? a : b)
      const id = internalId('@undriven:' + terminalKey(first, 'in'))
      nodes.push({ id, kind: 'Input', width: net.width, value: 'Z'.repeat(net.width) })
      driver = { node: id, pin: 0 }
    } else if (net.drivers.length > 1) {
      // Keep resolver identity and input order stable across rerouting, including split bus pins.
      net.drivers.sort(comparePins)
      const id = internalId('@resolved:' + terminalKey(net.drivers[0], 'out'))
      nodes.push({ id, kind: 'Resolved Net', width: net.width, inputCount: net.drivers.length })
      driver = { node: id, pin: 0 }
      net.drivers.forEach((from, pin) => wires.push({ from, to: { node: id, pin } }))
    }
    if (wireSources) for (const from of net.drivers) wireSources.set(terminalKey(from, 'out'), driver)
    for (const to of net.sinks) {
      wires.push({ from: driver, to })
      if (wireSources) {
        wireSources.set(terminalKey(to, 'in'), driver)
        if (byId.get(to.node)!.kind === 'Tunnel') wireSources.set(terminalKey(to, 'out'), driver)
      }
    }
  }
  return { nodes, wires }
}
