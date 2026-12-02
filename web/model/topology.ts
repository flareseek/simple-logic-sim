import {
  BIT_EXTENDER_DEFAULTS, hasMemoryContents, MEMORY_DEFAULTS, nodesById, propertyDefaults, supportsSelectBits, TRANSISTOR_DEFAULTS,
  type CircuitDocument, type Component, type Endpoint, type Kind, type Point,
} from './components.ts'
import { electricalNets, needsElectricalNets, terminalKey, type SharedWiring } from './wiring.ts'

type EngineNode = Omit<Component, keyof Point | 'kind' | 'label' | 'sizePercent' | 'rotation' | 'gateLocation'> & {
  kind: Exclude<Kind, 'Tunnel'> | 'Resolved Net'
}
interface EngineCircuit {
  nodes: EngineNode[]
  wires: { from: Endpoint; to: Endpoint }[]
}

/** Map connected physical terminals to the engine output whose value appears on the wire. */
export function topology(doc: CircuitDocument, wireSources?: Map<string, Endpoint>): EngineCircuit {
  wireSources?.clear()
  const wiring = needsElectricalNets(doc.nodes, doc.wires)
    ? electricalNets(nodesById(doc.nodes), doc.wires)
    : undefined
  return compileTopology(doc, wireSources, wiring)
}

function engineNode(node: Component): EngineNode {
  const { id, kind, width } = node
  const compiled: EngineNode = { id, kind: kind === 'Tunnel' ? 'Probe' : kind, width }
  if (node.inputCount !== undefined) compiled.inputCount = node.inputCount

  if (supportsSelectBits(kind)) {
    compiled.selectBits = node.selectBits ?? propertyDefaults.selectBits
  } else if (hasMemoryContents(kind)) {
    compiled.addressBits = node.addressBits ?? MEMORY_DEFAULTS.addressBits
    if (node.contents !== undefined) compiled.contents = node.contents
  } else {
    switch (kind) {
      case 'Input':
        compiled.value = node.value
        break
      case 'Bit Selector':
        compiled.outputBits = node.outputBits ?? propertyDefaults.outputBits
        break
      case 'Comparator':
        compiled.numericType = node.numericType ?? propertyDefaults.numericType
        break
      case 'Shifter':
        compiled.shiftType = node.shiftType ?? propertyDefaults.shiftType
        break
      case 'Bit Extender':
        compiled.inputWidth = node.inputWidth ?? BIT_EXTENDER_DEFAULTS.inputWidth
        compiled.extensionType = node.extensionType ?? BIT_EXTENDER_DEFAULTS.extensionType
        break
      case 'Transistor':
        compiled.transistorType = node.transistorType ?? TRANSISTOR_DEFAULTS.transistorType
        break
      case 'Flip-Flop':
        compiled.flipFlopType = node.flipFlopType ?? propertyDefaults.flipFlopType
        break
    }
  }
  return compiled
}

export function compileTopology(
  doc: CircuitDocument, wireSources: Map<string, Endpoint> | undefined, wiring?: SharedWiring,
): EngineCircuit {
  const nodes = doc.nodes.map(engineNode)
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
