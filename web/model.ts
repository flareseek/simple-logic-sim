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
  'NOT',
  'NAND',
  'NOR',
  'XOR',
  'XNOR',
  'Splitter',
  'Joiner',
  'Bit Extender',
  'Flip-Flop',
  'Register',
  'RAM',
  'ROM',
] as const
export type Kind = (typeof kinds)[number]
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
  if (kind === 'Bit Extender') return BIT_EXTENDER_DEFAULTS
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

export interface Point {
  x: number
  y: number
}
export interface Endpoint {
  node: string
  pin: number
}
// A missing side addresses an input, preserving the original document format.
// An explicit output side addresses a transistor drain.
export type WireTarget = Endpoint & { side?: 'out' }
export interface Component extends Point {
  id: string
  kind: Kind
  width: number
  inputWidth?: number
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
  from: Endpoint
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
  if (kind === 'Transistor') return [width, 1]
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

    // Lowercase prefixes distinguish binary literals from hex words such as 0B11 or 0X01.
    const raw = match[2]
    const binary = raw.startsWith('0b') && raw.length > 2
    const digits = (binary || (raw.startsWith('0x') && raw.length > 2)) ? raw.slice(2) : raw
    if (!(binary ? /^[01X]+$/i : /^[\dA-FX]+$/i).test(digits))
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

function endpoint(v: unknown, target = false): WireTarget {
  if (!record(v) || typeof v.node !== 'string' || typeof v.pin !== 'number' || !Number.isInteger(v.pin))
    throw Error('Invalid wire endpoint.')
  const pin = { node: v.node, pin: v.pin }
  if (v.side === undefined) return pin
  if (v.side !== 'out') throw Error('Invalid wire endpoint side.')
  return target ? { ...pin, side: 'out' } : pin
}

function checkPins(nodes: Map<string, Component>, from: Endpoint, to: WireTarget) {
  const source = nodes.get(from.node),
    sink = nodes.get(to.node)
  if (!source || !sink) throw Error('A wire references a missing component.')
  if (to.side === 'out' && (sink.kind !== 'Transistor' || (source.kind !== 'Transistor' && source.kind !== 'Tunnel')))
    throw Error('A transistor drain can join another drain or a tunnel pin.')
  const sourceWidth = pinWidths(source, 'from')[from.pin],
    sinkWidth = pinWidths(sink, to.side === 'out' ? 'from' : 'to')[to.pin]
  if (sourceWidth === undefined || sinkWidth === undefined)
    throw Error('Choose an output pin and an input pin to connect.')
  if (sourceWidth !== sinkWidth && sink.kind !== 'Probe')
    throw Error(`Width mismatch. The output is ${sourceWidth} bit(s) and the input is ${sinkWidth} bit(s).`)
  return { sink, sourceWidth }
}
const pinKey = (e: Endpoint) => JSON.stringify([e.node, e.pin])
const occupiedMessage = 'This input already has a driver. Remove its wire before reconnecting it.'

interface NetPin {
  index: number
  endpoint: Endpoint
  component: Component
  role: 'driver' | 'sink' | 'tunnel'
  incomingWires: number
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
  width?: number
  widthConflict: boolean
  sharedInput: boolean
}

/** Each physical pin belongs to one net. Tunnel pins also join their named net. */
function electricalNets(nodes: Map<string, Component>, wires: Wire[]) {
  const pins = new Map<string, NetPin>()
  function terminal(e: Endpoint, side: 'driver' | 'sink') {
    const component = nodes.get(e.node)!
    const role = component.kind === 'Tunnel' ? 'tunnel' : side
    const key = JSON.stringify([e.node, e.pin, role])
    let pin = pins.get(key)
    if (!pin) {
      pin = { index: pins.size, component, endpoint: { node: e.node, pin: e.pin }, role, incomingWires: 0 }
      pins.set(key, pin)
    }
    return pin
  }

  const byLabel = new Map<string, NetPin>()
  for (const { id, kind, label, width } of nodes.values()) {
    if (kind !== 'Tunnel') continue
    const pin = terminal({ node: id, pin: 0 }, 'driver')
    if (!label.trim()) continue
    const named = byLabel.get(label)
    if (!named) byLabel.set(label, pin)
    else {
      if (named.component.width !== width)
        throw Error(`Tunnels named “${label}” must use the same Data Bits (${named.component.width} and ${width}).`)
      joinPins(named, pin)
    }
  }

  const links = new Set<string>()
  for (const { from, to } of wires) {
    const a = terminal(from, 'driver'), b = terminal(to, to.side === 'out' ? 'driver' : 'sink')
    if (a === b) throw Error('A pin cannot connect to itself.')
    // Physical wires are undirected, including tunnel links and direct drain joins.
    const key = Math.min(a.index, b.index) + ',' + Math.max(a.index, b.index)
    if (links.has(key)) throw Error('These pins are already connected to the same driver.')
    links.add(key)
    b.incomingWires++
    joinPins(a, b)
  }

  const nets = new Map<NetPin, ElectricalNet>()
  for (const pin of pins.values()) {
    const root = rootPin(pin)
    let net = nets.get(root)
    if (!net) {
      net = { drivers: [], sinks: [], widthConflict: false, sharedInput: false }
      nets.set(root, net)
    }
    const { endpoint, component, role } = pin
    if (role === 'driver') net.drivers.push(endpoint)
    else net.sinks.push(endpoint) // Each physical tunnel is an engine Probe.
    if (role === 'sink' && pin.incomingWires > 1) net.sharedInput = true
    if (role !== 'sink') {
      const width = pinWidths(component, 'from')[endpoint.pin]
      net.width ??= width
      if (net.width !== width) net.widthConflict = true
    }
  }
  for (const net of nets.values()) {
    if (net.sharedInput || net.drivers.length > 1) {
      const allDrains = net.drivers.length > 0 && net.drivers.every(e => nodes.get(e.node)!.kind === 'Transistor')
      if (!allDrains) throw Error(net.sharedInput ? occupiedMessage :
        'This net has multiple drivers. Only transistor drains can share a driven net.')
    }
    if (net.widthConflict) throw Error('Width mismatch. All pins on a shared net must use the same Data Bits.')
  }
  return nets.values()
}

function usesElectricalNets(node: Component) {
  return node.kind === 'Tunnel' || node.kind === 'Transistor'
}

export function connectPins(doc: CircuitDocument, source: Endpoint, target: WireTarget, points: Point[]): Wire {
  const from = endpoint(source)
  const to = endpoint(target, true)
  const nodes = new Map(doc.nodes.map(n => [n.id, n]))
  checkPins(nodes, from, to)
  const wire = { from, to, points: points.map(point) }
  if (doc.nodes.some(usesElectricalNets)) electricalNets(nodes, [...doc.wires, wire])
  else if (doc.wires.some(w => w.to.node === to.node && w.to.pin === to.pin))
    throw Error(occupiedMessage)
  return wire
}

export function validateDocument(data: unknown): CircuitDocument {
  if (!record(data) || data.version !== 1)
    throw Error('Unsupported circuit file version. Expected version 1.')
  if (typeof data.name !== 'string' || !Array.isArray(data.nodes) || !Array.isArray(data.wires))
    throw Error('The file must contain a circuit name, components, and wires.')
  const nodes = new Map<string, Component>()
  let hasElectricalNets = false
  for (const raw of data.nodes) {
    if (!record(raw) || typeof raw.id !== 'string' || !raw.id.trim() || nodes.has(raw.id))
      throw Error('Component IDs must be unique, nonempty strings.')
    if (!kinds.includes(raw.kind as Kind) || typeof raw.label !== 'string')
      throw Error('Invalid component kind or label.')
    const kind = raw.kind as Kind,
      width = raw.width
    checkDataWidth(width)
    if ((kind === 'Clock' || kind === 'LED' || kind === 'Flip-Flop') && width !== 1)
      throw Error(`${kind} has a fixed width of 1 bit.`)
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
    if (usesElectricalNets(node)) hasElectricalNets = true
  }
  const driven = new Set<string>()
  const wires = data.wires.map((raw) => {
    if (!record(raw) || !Array.isArray(raw.points)) throw Error('A wire is missing its route.')
    const from = endpoint(raw.from),
      to = endpoint(raw.to, true)
    const { sink, sourceWidth } = checkPins(nodes, from, to)
    if (!hasElectricalNets) {
      const key = pinKey(to)
      if (driven.has(key)) throw Error(occupiedMessage)
      driven.add(key)
    }
    if (sink.kind === 'Probe') sink.width = sourceWidth
    return { from, to, points: raw.points.map(point) }
  })
  if (hasElectricalNets) electricalNets(nodes, wires)
  return { version: 1, name: data.name, nodes: [...nodes.values()], wires }
}

interface EngineNode {
  id: string
  kind: Exclude<Kind, 'Tunnel'> | 'Resolved Net'
  width: number
  inputCount?: number
  inputWidth?: number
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

/** Optionally collect the source pin that identifies each shared physical net on the canvas. */
export function topology(doc: CircuitDocument, wireSources?: Map<string, Endpoint>): EngineCircuit {
  wireSources?.clear()
  const nodes: EngineNode[] = doc.nodes.map(({ id, kind, width, inputCount, inputWidth, extensionType, transistorType,
    flipFlopType, addressBits, contents, value }) => ({
    id,
    kind: kind === 'Tunnel' ? 'Probe' : kind,
    width,
    ...(inputCount !== undefined && { inputCount }),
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
  if (!doc.nodes.some(usesElectricalNets)) return { nodes, wires: doc.wires.map(({ from, to }) => ({ from, to })) }

  const byId = new Map(doc.nodes.map(n => [n.id, n]))
  function internalId(base: string) {
    let id = base
    while (byId.has(id)) id = '#' + id
    return id
  }
  const wires: EngineCircuit['wires'] = []
  for (const net of electricalNets(byId, doc.wires)) {
    let driver = net.drivers[0]
    if (!driver) {
      const tunnels = net.sinks.filter(e => byId.get(e.node)!.kind === 'Tunnel')
      const first = tunnels.reduce((a, b) => a.node < b.node ? a : b)
      if (tunnels.length === net.sinks.length) {
        if (wireSources && tunnels.length > 1)
          for (const tunnel of tunnels) wireSources.set(tunnel.node, first)
        continue
      }
      // A pin wired to an undriven tunnel reads X even when it has a different disconnected default.
      const id = internalId('@undriven:' + first.node)
      const width = net.width!
      nodes.push({ id, kind: 'Input', width, value: 'X'.repeat(width) })
      driver = { node: id, pin: 0 }
    } else if (net.drivers.length > 1) {
      // Sort to preserve resolver identity and pin assignments on reorder or reroute.
      net.drivers.sort((a, b) => a.node < b.node ? -1 : a.node > b.node ? 1 : 0)
      // One physical drain belongs to exactly one net, even when it has many wires.
      const id = internalId('@resolved:' + net.drivers[0].node)
      nodes.push({ id, kind: 'Resolved Net', width: net.width!, inputCount: net.drivers.length })
      driver = { node: id, pin: 0 }
      net.drivers.forEach((from, pin) => {
        wires.push({ from, to: { node: id, pin } })
        wireSources?.set(from.node, driver)
      })
    }
    for (const to of net.sinks) {
      wires.push({ from: driver, to })
      if (wireSources && byId.get(to.node)!.kind === 'Tunnel') wireSources.set(to.node, driver)
    }
  }
  return { nodes, wires }
}

/** Shared drain and probe readings use the resolved net instead of an individual drive. */
export function resolvedDrainSignals(circuit: EngineCircuit): Map<string, string> {
  const sources = new Map<string, string>()
  const resolvers = new Set(circuit.nodes.filter(n => n.kind === 'Resolved Net').map(n => n.id))
  if (!resolvers.size) return sources
  const probes = new Set(circuit.nodes.filter(n => n.kind === 'Probe').map(n => n.id))
  for (const { from, to } of circuit.wires) {
    if (resolvers.has(to.node)) sources.set(from.node, to.node)
    if (resolvers.has(from.node) && probes.has(to.node)) sources.set(to.node, from.node)
  }
  return sources
}
