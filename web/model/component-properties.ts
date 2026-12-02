import {
  defaultComponentProperties, hasMemoryContents, MAX_ADDRESS_BITS, MAX_DATA_BITS, MAX_GATE_INPUTS, MEMORY_DEFAULTS,
  propertyDefaults, type CircuitDocument, type Component, type ExtensionType, type FlipFlopType,
} from './components.ts'
import { resizeMemory } from './memory.ts'

export type PinProperty = 'width' | 'inputWidth' | 'inputCount' | 'addressBits' | 'outputBits'

export function replaceComponent(doc: CircuitDocument, node: Component, replacement: Component): CircuitDocument {
  return { ...doc, nodes: doc.nodes.map(item => item === node ? replacement : item) }
}

function connectedInputAtOrAbove(doc: CircuitDocument, id: string, minimum: number) {
  for (const { from, to } of doc.wires) {
    if (from.side === 'in' && from.node === id && from.pin >= minimum) return from.pin
    if (to.side !== 'out' && to.node === id && to.pin >= minimum) return to.pin
  }
}

export function configurePins(doc: CircuitDocument, node: Component, property: PinProperty, value: number) {
  const minimum = property === 'inputCount' ? 2 : 1
  const maximum = property === 'inputCount' ? MAX_GATE_INPUTS : property === 'addressBits' ? MAX_ADDRESS_BITS : MAX_DATA_BITS
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    const label = {
      addressBits: 'Address Bits',
      inputWidth: 'Input Bits',
      outputBits: 'Output Bits',
      width: node.kind === 'Bit Extender' ? 'Output Bits' : 'Data Bits',
      inputCount: 'Number of Inputs',
    }[property]
    throw Error(`${label} must be an integer from ${minimum} to ${maximum}.`)
  }
  const defaults: Partial<Component> = defaultComponentProperties(node.kind)
  if ((node[property] ?? defaults[property] ?? propertyDefaults.inputCount) === value) return doc
  if (property === 'inputCount') {
    const removed = connectedInputAtOrAbove(doc, node.id, value)
    if (removed !== undefined) throw Error(`Disconnect input ${removed + 1} before reducing Number of Inputs.`)
  }
  const updated = hasMemoryContents(node.kind)
    ? resizeMemory(node, property === 'width' ? value : node.width,
      property === 'addressBits' ? value : node.addressBits ?? MEMORY_DEFAULTS.addressBits)
    : { ...node, [property]: value }
  if (property === 'width' && node.kind === 'Input') updated.value = node.value!.slice(-value).padStart(value, '0')
  return replaceComponent(doc, node, updated)
}

export function configureFlipFlop(doc: CircuitDocument, node: Component, flipFlopType: FlipFlopType) {
  if (flipFlopType === (node.flipFlopType ?? propertyDefaults.flipFlopType)) return doc
  if ((flipFlopType === 'd' || flipFlopType === 't') && connectedInputAtOrAbove(doc, node.id, 3) !== undefined)
    throw Error('Disconnect the second data input before changing Flip-Flop Type.')
  return replaceComponent(doc, node, { ...node, flipFlopType })
}

export function configureExtension(doc: CircuitDocument, node: Component, extensionType: ExtensionType) {
  if (node.extensionType === extensionType) return doc
  if (extensionType !== 'input' && connectedInputAtOrAbove(doc, node.id, 1) !== undefined)
    throw Error('Disconnect the fill input before changing Extension Type.')
  return replaceComponent(doc, node, { ...node, extensionType })
}
