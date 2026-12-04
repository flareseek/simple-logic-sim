import type { RuntimeBindings } from './runtime.ts'
export const arithmeticKinds = ['Adder', 'Subtractor', 'Multiplier', 'Divider', 'Negator', 'Comparator', 'Shifter', 'Absolute'] as const
export type ArithmeticKind = (typeof arithmeticKinds)[number]
export const kinds = [
  'Input',
  'Switch',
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
  'Subcircuit',
] as const
export type Kind = (typeof kinds)[number]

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

export type Rotation = 0 | 90 | 180 | 270

export interface Point {
  x: number
  y: number
}

export type Annotation =
  | { id: string; kind: 'rectangle' | 'line'; start: Point; end: Point }
  | { id: string; kind: 'text'; start: Point; text: string }

export interface Endpoint {
  node: string
  pin: number
}

export type PinSide = 'in' | 'out'
// Legacy wires run from an output to an input. Persist a side only for the other direction.
export type WireSource = Endpoint & { side?: 'in' }
export type WireTarget = Endpoint & { side?: 'out' }

export interface PartDefinition {
  id: string
  circuit: CircuitDocument
}

export type PartPorts = Record<PinSide, Pick<Component, 'id' | 'label' | 'width'>[]>
// Derived from the embedded definition. Object spreads preserve the binding in edits,
// while JSON stores only the part ID and one copy of the circuit in the library.
export const partPorts = Symbol('subcircuit ports')

export interface Component extends Point {
  partId?: string
  [partPorts]?: PartPorts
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
  clockHz?: number
  runtime?: RuntimeBindings
  version: 1
  name: string
  nodes: Component[]
  wires: Wire[]
  annotations?: Annotation[]
  parts?: PartDefinition[]
}

export const MIN_SIZE_PERCENT = 50
export const MAX_SIZE_PERCENT = 300
export const MAX_DATA_BITS = 128
export const MAX_ADDRESS_BITS = 24
export const MAX_GATE_INPUTS = 32
export const MAX_SELECT_BITS = 7

// Defaults also apply when older saved components omit these properties.
export const propertyDefaults = Object.freeze({
  inputCount: 2,
  selectBits: 1,
  outputBits: 1,
  numericType: 'unsigned',
  shiftType: 'logical-left',
  flipFlopType: 'd',
} satisfies Partial<Component>)

const arithmeticSet: ReadonlySet<Kind> = new Set(arithmeticKinds)
const multiInputGates = new Set<Kind>(['AND', 'OR', 'NAND', 'NOR', 'XOR', 'XNOR'])

export function isArithmetic(kind: Kind): kind is ArithmeticKind {
  return arithmeticSet.has(kind)
}

export function supportsInputCount(kind: Kind): boolean {
  return multiInputGates.has(kind)
}

export function supportsSelectBits(kind: Kind): boolean {
  return kind === 'Multiplexer' || kind === 'Demultiplexer' || kind === 'Decoder'
}

export function hasMemoryContents(kind: Kind): kind is 'RAM' | 'ROM' {
  return kind === 'RAM' || kind === 'ROM'
}

export function defaultComponentProperties(kind: Kind) {
  if (kind === 'Input' || kind === 'Switch') return { width: 1, value: '0' }
  if (kind === 'Comparator') return { width: 8, numericType: propertyDefaults.numericType } as const
  if (kind === 'Shifter') return { width: 8, shiftType: propertyDefaults.shiftType } as const
  if (isArithmetic(kind)) return { width: 8 }
  if (kind === 'Bit Extender') return BIT_EXTENDER_DEFAULTS
  if (supportsSelectBits(kind)) return { width: 1, selectBits: propertyDefaults.selectBits }
  if (kind === 'Bit Selector') return { width: 8, outputBits: propertyDefaults.outputBits }
  if (kind === 'Transistor') return TRANSISTOR_DEFAULTS
  if (kind === 'Flip-Flop') return { width: 1, flipFlopType: propertyDefaults.flipFlopType } as const
  if (kind === 'Register') return { width: MEMORY_DEFAULTS.width }
  if (hasMemoryContents(kind)) return MEMORY_DEFAULTS
  return { width: kind === 'Splitter' || kind === 'Joiner' ? 4 : 1 }
}

export function emptyCircuit(): CircuitDocument {
  return { version: 1, name: 'Untitled circuit', nodes: [], wires: [] }
}

export function nodesById(nodes: Component[]): Map<string, Component> {
  const byId = new Map<string, Component>()
  for (const node of nodes) byId.set(node.id, node)
  return byId
}

export function plexerChannelCount(node: Component): number {
  return 2 ** (node.selectBits ?? propertyDefaults.selectBits)
}

export function componentScale(node: Component): number {
  return (node.sizePercent ?? 100) / 100
}

/** Splitter outputs and joiner inputs expose one pin per bit of the bus. */
export function hasBusBitPins(kind: Kind, side: 'from' | 'to'): boolean {
  return side === 'from' ? kind === 'Splitter' : kind === 'Joiner'
}

export function pinWidths(node: Component, side: 'from' | 'to'): number[] {
  const { kind, width } = node
  if (kind === 'Subcircuit') return (node[partPorts]?.[side === 'from' ? 'out' : 'in'] ?? []).map(port => port.width)
  if (hasBusBitPins(kind, side)) return Array(width).fill(1)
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
    const select = node.selectBits ?? propertyDefaults.selectBits, channels = plexerChannelCount(node)
    if (kind === 'Multiplexer') return side === 'to' ? [...Array(channels).fill(width), select] : [width]
    if (side === 'from') return Array(channels).fill(kind === 'Decoder' ? 1 : width)
    return kind === 'Decoder' ? [select] : [width, select]
  }
  if (kind === 'Bit Selector') {
    const output = node.outputBits ?? propertyDefaults.outputBits
    const groups = Math.ceil(width / output)
    return side === 'to' ? [width, Math.max(1, Math.ceil(Math.log2(groups)))] : [output]
  }
  if (kind === 'Tunnel') return [width]
  if (side === 'from') {
    if (kind === 'Flip-Flop') return [1, 1]
    if (kind === 'Output' || kind === 'LED' || kind === 'Probe') return []
    return [width]
  }
  if (kind === 'Input' || kind === 'Switch' || kind === 'Clock') return []
  if (kind === 'Flip-Flop') return node.flipFlopType === 'jk' || node.flipFlopType === 'sr' ? [1, 1, 1, 1] : [1, 1, 1]
  if (kind === 'Register') return [width, 1, 1, 1]
  if (hasMemoryContents(kind)) {
    const address = node.addressBits ?? MEMORY_DEFAULTS.addressBits
    return kind === 'RAM' ? [address, width, 1, 1] : [address]
  }
  if (kind === 'Transistor' || kind === 'Controlled Buffer') return [width, 1]
  if (kind === 'Bit Extender') {
    const dataWidth = node.inputWidth ?? BIT_EXTENDER_DEFAULTS.inputWidth
    return node.extensionType === 'input' ? [dataWidth, 1] : [dataWidth]
  }
  return supportsInputCount(kind) ? Array(node.inputCount ?? propertyDefaults.inputCount).fill(width) : [width]
}
