import {
  hasBusBitPins, nodesById, pinWidths, plexerChannelCount, type CircuitDocument, type Component, type Endpoint,
  type PinSide, type Point, type Wire, type WireSource, type WireTarget,
} from './components.ts'
import { readPoint, isRecord } from './validation.ts'

function endpoint<S extends PinSide>(v: unknown, nonDefault: S): Endpoint & { side?: S } {
  if (!isRecord(v) || typeof v.node !== 'string' || typeof v.pin !== 'number' || !Number.isInteger(v.pin))
    throw Error('Invalid wire endpoint.')
  if (v.side !== undefined && v.side !== 'in' && v.side !== 'out') throw Error('Invalid wire endpoint side.')
  return v.side === nonDefault ? { node: v.node, pin: v.pin, side: nonDefault } : { node: v.node, pin: v.pin }
}

export function samePin(a: Endpoint, b: Endpoint): boolean {
  return a.node === b.node && a.pin === b.pin
}

// Saved bends can change while an edit is queued. Identify the wire by its original contacts.
export function sameWireEndpoints(a: Pick<Wire, 'from' | 'to'>, b: Pick<Wire, 'from' | 'to'>): boolean {
  return samePin(a.from, b.from) && a.from.side === b.from.side &&
    samePin(a.to, b.to) && a.to.side === b.to.side
}

export function terminalKey(e: Endpoint, side: PinSide): string {
  return JSON.stringify([e.node, e.pin, side])
}

function pinWidthLookup(side: 'from' | 'to') {
  let last: Component | undefined
  let widths: number[] = []
  return (node: Component, at: Endpoint) => {
    // Bus bits and plexer channels have uniform widths. Check one pin without allocating its siblings.
    if (Number.isInteger(at.pin) && at.pin >= 0) {
      if (hasBusBitPins(node.kind, side) && at.pin < node.width) return 1
      const channelSide = side === 'to' ? node.kind === 'Multiplexer' : node.kind === 'Demultiplexer' || node.kind === 'Decoder'
      if (channelSide && at.pin < plexerChannelCount(node)) return node.kind === 'Decoder' ? 1 : node.width
    }
    if (node !== last) {
      widths = pinWidths(node, side)
      last = node
    }
    const width = widths[at.pin]
    if (width === undefined) throw Error('Choose an existing pin on each component.')
    return width
  }
}

interface NetPin {
  index: number
  endpoint: Endpoint
  component: Component
  side: PinSide
  width: number
  parent?: NetPin
  net?: ElectricalNet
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

export interface SharedWiring {
  nodes: Map<string, Component>
  nets: ElectricalNet[]
}

/** Physical connections are undirected. A tunnel has one pin in both directions. */
export function electricalNets(nodes: Map<string, Component>, wires: Wire[]): SharedWiring {
  const pins: NetPin[] = []
  const bySide = { in: new Map<number, Map<string, NetPin>>(), out: new Map<number, Map<string, NetPin>>() }
  const widths = { in: pinWidthLookup('to'), out: pinWidthLookup('from') }
  function terminal(e: Endpoint, side: PinSide) {
    const component = nodes.get(e.node)
    if (!component) throw Error('A wire references a missing component.')
    if (component.kind === 'Tunnel') side = 'in'
    let byNode = bySide[side].get(e.pin)
    if (!byNode) {
      byNode = new Map()
      bySide[side].set(e.pin, byNode)
    }
    let pin = byNode.get(e.node)
    if (!pin) {
      const width = widths[side](component, e)
      pin = { index: pins.length, component, endpoint: { node: e.node, pin: e.pin }, side, width }
      pins.push(pin)
      byNode.set(e.node, pin)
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

  // One pin per tunnel plus two per wire bounds the indices of both endpoints.
  const pinLimit = pins.length + 2 * wires.length
  const links = new Set<number | string>()
  for (const { from, to } of wires) {
    const a = terminal(from, from.side ?? 'out'), b = terminal(to, to.side ?? 'in')
    if (a === b) throw Error('A pin cannot connect to itself.')
    const low = Math.min(a.index, b.index), high = Math.max(a.index, b.index)
    const pair = low * pinLimit + high
    const key = Number.isSafeInteger(pair) ? pair : low + ',' + high
    if (links.has(key)) throw Error('These pins are already connected by a wire.')
    links.add(key)
    joinPins(a, b)
  }

  const nets: ElectricalNet[] = []
  for (const pin of pins) {
    const root = rootPin(pin)
    let net = root.net
    if (!net) {
      net = { drivers: [], sinks: [], width: 0 }
      root.net = net
      nets.push(net)
    }
    if (pin.side === 'out') net.drivers.push(pin.endpoint)
    else net.sinks.push(pin.endpoint)
    if (pin.component.kind === 'Probe') continue
    if (net.width && net.width !== pin.width) throw Error('Width mismatch. All pins on a shared net must use the same Data Bits.')
    net.width = pin.width
  }
  for (const net of nets) {
    // A chain of probes alone retains the largest visible width until it joins a fixed-width pin.
    if (!net.width) net.width = net.sinks.reduce((width, pin) => Math.max(width, nodes.get(pin.node)!.width), 1)
  }
  return { nodes, nets }
}

// Most circuits are just fan-out trees, with one incoming wire per sink and no aliases.
export function needsElectricalNets(nodes: Iterable<Component>, wires: Wire[]): boolean {
  for (const node of nodes) if (node.kind === 'Tunnel') return true
  const receiversByPin = new Map<number, Set<string>>()
  for (const { from, to } of wires) {
    if (from.side || to.side) return true
    let receivers = receiversByPin.get(to.pin)
    if (!receivers) {
      receivers = new Set()
      receiversByPin.set(to.pin, receivers)
    }
    const count = receivers.size
    receivers.add(to.node)
    if (receivers.size === count) return true
  }
  return false
}

export function checkWires(nodes: Map<string, Component>, wires: Wire[], inferProbeWidths: boolean) {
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
  const outputWidth = pinWidthLookup('from'), inputWidth = pinWidthLookup('to')
  for (const { from, to } of wires) {
    const source = nodes.get(from.node), sink = nodes.get(to.node)
    if (!source || !sink) throw Error('A wire references a missing component.')
    const width = outputWidth(source, from), targetWidth = inputWidth(sink, to)
    if (sink.kind === 'Probe') {
      if (inferProbeWidths) sink.width = width
    } else if (targetWidth !== width) {
      throw Error(`Width mismatch. The output is ${width} bit(s) and the input is ${targetWidth} bit(s).`)
    }
  }
}

export function parseWire(source: unknown, target: unknown, points: unknown[]): Wire {
  return { from: endpoint(source, 'in'), to: endpoint(target, 'out'), points: points.map(readPoint) }
}

export function createWire(source: WireSource, target: WireTarget, points: Point[]): Wire {
  return parseWire(source, target, points)
}

export function connectPins(doc: CircuitDocument, source: WireSource, target: WireTarget, points: Point[]): Wire {
  const wire = createWire(source, target, points)
  checkWires(nodesById(doc.nodes), [...doc.wires, wire], false)
  return wire
}
