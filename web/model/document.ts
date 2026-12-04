import { readRuntime } from './runtime.ts'
import {
  BIT_EXTENDER_DEFAULTS, extensionTypes, flipFlopTypes, hasMemoryContents, kinds, MAX_DATA_BITS,
  MAX_GATE_INPUTS, MEMORY_DEFAULTS, propertyDefaults, shiftTypes, supportsInputCount, supportsSelectBits,
  TRANSISTOR_DEFAULTS, type Annotation, type CircuitDocument, type Component, type Endpoint, type PartDefinition, partPorts,
} from './components.ts'
import { checkedContents } from './memory.ts'
import { checkPartDepth, definitionPorts, interfacePorts } from './subcircuits.ts'
import { compileTopology } from './topology.ts'
import {
  checkAddressBits, checkClockHz, checkDataWidth, checkGateLocation, checkSelectBits, checkSizePercent,
  checkTransistorType, integerInRange, isOneOf, isRecord, readPoint,
} from './validation.ts'
import { checkWires, parseWire } from './wiring.ts'

function readAnnotation(raw: unknown): Annotation {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id.trim())
    throw Error('An annotation needs a nonempty ID.')
  const { id, kind } = raw
  const start = readPoint(raw.start)
  if (kind === 'rectangle' || kind === 'line') return { id, kind, start, end: readPoint(raw.end) }
  if (kind === 'text') {
    if (typeof raw.text !== 'string') throw Error('A text annotation must contain a string.')
    return { id, kind, start, text: raw.text }
  }
  throw Error('Unknown annotation kind. Choose rectangle, line, or text.')
}

function readComponent(raw: unknown, existingNodes: ReadonlyMap<string, Component>, parts: Map<string, PartDefinition>,
  previous?: Component): Component {
  if (previous && previous.kind !== 'Subcircuit' && !existingNodes.has(previous.id)) {
    // Probes acquire their width during wire validation. An instance must
    // resolve its ports against this revision's library, even if it did not move.
    return previous.kind === 'Probe' ? { ...previous } : previous
  }
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id.trim() || existingNodes.has(raw.id))
    throw Error('Component IDs must be unique, nonempty strings.')
  if (!isOneOf(kinds, raw.kind) || typeof raw.label !== 'string')
    throw Error('Invalid component kind or label.')
  const { kind, width } = raw
  checkDataWidth(width)
  if ((kind === 'Clock' || kind === 'Switch' || kind === 'LED' || kind === 'Flip-Flop' || kind === 'Decoder') && width !== 1)
    throw Error(`${kind} has a fixed width of 1 bit.`)
  const { x, y } = readPoint(raw)
  const node: Component = { id: raw.id, kind, width, label: raw.label, x, y }
  if (kind === 'Subcircuit') {
    const part = typeof raw.partId === 'string' && parts.get(raw.partId)
    if (!part) throw Error('A subcircuit references a missing part definition.')
    node.partId = part.id
    node[partPorts] = interfacePorts(part.circuit)
  } else if (raw.partId !== undefined) throw Error('Only a subcircuit instance can reference a part.')
  if (kind === 'Comparator') {
    const { numericType = propertyDefaults.numericType } = raw
    if (numericType !== 'unsigned' && numericType !== 'signed') throw Error('Numeric Type must be Unsigned or Signed.')
    node.numericType = numericType
  } else if (raw.numericType !== undefined) {
    throw Error('Numeric Type applies only to a Comparator.')
  }
  if (kind === 'Shifter') {
    const { shiftType = propertyDefaults.shiftType } = raw
    if (!isOneOf(shiftTypes, shiftType)) throw Error('Invalid Shift Type.')
    node.shiftType = shiftType
  } else if (raw.shiftType !== undefined) {
    throw Error('Shift Type applies only to a Shifter.')
  }
  if (supportsSelectBits(kind)) {
    const { selectBits = propertyDefaults.selectBits } = raw
    checkSelectBits(selectBits)
    node.selectBits = selectBits
  } else if (raw.selectBits !== undefined) {
    throw Error('Select Bits can be set on a Multiplexer, Demultiplexer or Decoder.')
  }
  if (kind === 'Bit Selector') {
    const { outputBits = propertyDefaults.outputBits } = raw
    checkDataWidth(outputBits)
    node.outputBits = outputBits
  } else if (raw.outputBits !== undefined) {
    throw Error(`Unexpected Output Bits property on ${kind}.`)
  }
  if (kind === 'Bit Extender') {
    const { inputWidth = BIT_EXTENDER_DEFAULTS.inputWidth, extensionType = BIT_EXTENDER_DEFAULTS.extensionType } = raw
    if (!integerInRange(inputWidth, 1, MAX_DATA_BITS))
      throw Error(`Input Bits must be an integer from 1 to ${MAX_DATA_BITS}.`)
    if (!isOneOf(extensionTypes, extensionType))
      throw Error('Invalid Bit Extender extension type. Choose Zero, One, Sign, or Input.')
    node.inputWidth = inputWidth
    node.extensionType = extensionType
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
    const { flipFlopType = propertyDefaults.flipFlopType } = raw
    if (!isOneOf(flipFlopTypes, flipFlopType)) throw Error('Choose a D, T, JK or SR flip-flop.')
    node.flipFlopType = flipFlopType
  } else if (raw.flipFlopType !== undefined) {
    throw Error('Flip-Flop Type applies only to flip-flops.')
  }
  if (hasMemoryContents(kind)) {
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
    if (!integerInRange(count, 2, MAX_GATE_INPUTS))
      throw Error(`Use an input count of 2–${MAX_GATE_INPUTS} pins.`)
    node.inputCount = count
  }
  if (kind === 'Input') {
    if (typeof raw.value !== 'string' || raw.value.length !== width || !/^[01XZ]+$/.test(raw.value))
      throw Error('An input value does not match its width or contains invalid digits.')
    node.value = raw.value
  } else if (kind === 'Switch') {
    const { value = '0' } = raw
    if (value !== '0' && value !== '1') throw Error('A Switch value must be 0 or 1.')
    node.value = value
  }
  return node
}

// A deletion keeps the prefix in place and shifts the suffix by the number
// removed. Index by identity only when records between disjoint removals need it.
function retainedRecords<T>(previous: T[] | undefined, length: number) {
  if (!previous) return
  const removed = previous.length - length
  let retained: Set<unknown> | undefined
  return (raw: unknown, index: number): raw is T => {
    if (index < previous.length && previous[index] === raw) return true
    if (removed <= 0) return false
    if (previous[index + removed] === raw) return true
    retained ??= new Set(previous)
    return retained.has(raw)
  }
}

function readDocument(data: unknown, depth = 0, disconnectPorts = false, previous?: CircuitDocument) {
  checkPartDepth(depth)
  if (!isRecord(data) || data.version !== 1)
    throw Error('Unsupported circuit file version. Expected version 1.')
  if (typeof data.name !== 'string' || !Array.isArray(data.nodes) || !Array.isArray(data.wires))
    throw Error('The file must contain a circuit name, components, and wires.')
  const parts = new Map<string, PartDefinition>()
  if (data.parts !== undefined) {
    if (!Array.isArray(data.parts)) throw Error('The subcircuit library must be an array.')
    for (const entry of data.parts) {
      if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id.trim() || parts.has(entry.id))
        throw Error('Subcircuit definitions need unique, nonempty IDs.')
      const known = previous?.parts?.[parts.size]
      if (known && entry.id === known.id && entry.circuit === known.circuit) {
        parts.set(known.id, known)
        continue
      }
      const circuit: CircuitDocument = readDocument(entry.circuit, depth + 1, false,
        known?.id === entry.id ? known.circuit : undefined).document
      definitionPorts(circuit)
      parts.set(entry.id, { id: entry.id, circuit })
    }
  }
  const nodes = new Map<string, Component>()
  const knownNode = retainedRecords(previous?.nodes, data.nodes.length)
  for (const raw of data.nodes) {
    const node = readComponent(raw, nodes, parts, knownNode?.(raw, nodes.size) ? raw : undefined)
    nodes.set(node.id, node)
  }
  const knownWire = retainedRecords(previous?.wires, data.wires.length)
  const wires = previous && data.wires === previous.wires ? previous.wires : data.wires.map((raw, i) => {
    if (knownWire?.(raw, i)) return raw
    if (!isRecord(raw) || !Array.isArray(raw.points)) throw Error('A wire is missing its route.')
    return parseWire(raw.from, raw.to, raw.points)
  })
  const wiring = checkWires(nodes, wires, true)
  const document: CircuitDocument = { version: 1, name: data.name, nodes: [...nodes.values()], wires }
  if (data.annotations !== undefined) {
    if (!Array.isArray(data.annotations)) throw Error('Sheet annotations must be an array.')
    const annotations = previous && previous.annotations === data.annotations
      ? previous.annotations : Array.from(data.annotations, readAnnotation)
    const ids = new Set<string>()
    for (const { id } of annotations) {
      if (ids.has(id) || nodes.has(id)) throw Error('Annotation and component IDs must be unique on each sheet.')
      ids.add(id)
    }
    document.annotations = annotations
  }
  if (data.clockHz !== undefined) {
    checkClockHz(data.clockHz)
    document.clockHz = data.clockHz
  }
  if (parts.size) document.parts = previous && previous.parts === data.parts ? previous.parts : [...parts.values()]
  const runtime = readRuntime(data.runtime, nodes, disconnectPorts)
  if (runtime) document.runtime = runtime
  return { document, wiring }
}

export function validateDocument(data: unknown): CircuitDocument {
  return readDocument(data).document
}

/** Validate and compile a single document revision using the same inferred net widths. */
export function prepareDocument(data: unknown, disconnectPorts = false) {
  return compileDocument(readDocument(data, 0, disconnectPorts))
}

/** The editor's previous revision is validated and immutable. File imports
 * always take the full validation path, even when IDs or names coincide. */
export function prepareDocumentEdit(next: CircuitDocument, previous: CircuitDocument) {
  return compileDocument(readDocument(next, 0, true, previous))
}

function compileDocument({ document, wiring }: ReturnType<typeof readDocument>) {
  const wireSources = new Map<string, Endpoint>()
  const circuit = compileTopology(document, wireSources, wiring ?? null)
  return { document, wireSources, circuit }
}
