import {
  partPorts, type CircuitDocument, type Component, type Endpoint, type PartDefinition,
  type PartPorts, type PinSide, type Point, type Wire,
} from './components.ts'
import { removeComponents } from './edits.ts'
import type { EngineCircuit } from './topology.ts'

const scopedPrefix = '@part:'
const interfaces = new WeakMap<CircuitDocument, PartPorts>()

export function checkPartDepth(depth: number, parts?: readonly PartDefinition[]) {
  if (depth > 64) throw Error('Subcircuits may nest up to 64 levels deep.')
  if (parts) for (const part of parts) checkPartDepth(depth + 1, part.circuit.parts)
}

/** A library can contain a draft before its first port has been drawn. */
export function definitionPorts(doc: CircuitDocument): PartPorts {
  const cached = interfaces.get(doc)
  if (cached) return cached
  const ports: PartPorts = { in: [], out: [] }
  const names = { in: new Set<string>(), out: new Set<string>() }
  for (const { kind, id, label, width } of doc.nodes) {
    if (kind !== 'Input' && kind !== 'Output') continue
    const side = kind === 'Input' ? 'in' : 'out'
    if (!label.trim() || names[side].has(label.trim()))
      throw Error(`Give each ${kind} a unique, nonempty label before using “${doc.name}” as a part.`)
    names[side].add(label.trim())
    ports[side].push({ id, label, width })
  }
  interfaces.set(doc, ports)
  return ports
}

export function interfacePorts(doc: CircuitDocument): PartPorts {
  const ports = definitionPorts(doc)
  if (!ports.in.length && !ports.out.length)
    throw Error(`“${doc.name}” needs an Input or Output to expose as a subcircuit port.`)
  return ports
}

export function canPlacePart(part: PartDefinition) {
  const ports = definitionPorts(part.circuit)
  return ports.in.length + ports.out.length > 0
}

export function instantiatePart(part: PartDefinition, id: string, point: Point, label = part.circuit.name): Component {
  return { id, kind: 'Subcircuit', partId: part.id, [partPorts]: interfacePorts(part.circuit),
    label, width: 1, ...point }
}

export function scopedId(path: readonly string[], local: string, reserved: ReadonlySet<string>) {
  if (!path.length) return local
  return unreservedId(scopedPrefix + JSON.stringify([...path, local]), reserved)
}

function unreservedId(key: string, reserved: ReadonlySet<string>) {
  while (reserved.has(key)) key = '#' + key
  return key
}

function localId(prefix: string, local: string, reserved: ReadonlySet<string>) {
  return unreservedId(prefix + JSON.stringify(local) + ']', reserved)
}

type Alias = { contact: Endpoint; side: PinSide; flat: Endpoint }

/** Scope each instance before resolving its electrical nets. Boundary terminals
 * are temporary one-input/one-output placeholders and disappear after resolution.
 * Stable scoped IDs allow edits to retain the right instance's storage. */
export function expandSubcircuits(doc: CircuitDocument) {
  const nodes: Component[] = [], wires: Wire[] = [], aliases: Alias[] = []
  const boundaries = new Map<string, number>()
  const rootIds = new Set(doc.nodes.map(n => n.id))
  const rootLabels = new Set(doc.nodes.filter(n => n.kind === 'Tunnel').map(n => n.label))

  // A compact library can describe exponentially many instances. Count reuse
  // before allocating the flat netlist, including empty or port-only instances.
  const sizes = new WeakMap<CircuitDocument, number>()
  function expandedSize(current: CircuitDocument, depth: number): number {
    checkPartDepth(depth)
    const cached = sizes.get(current)
    if (cached !== undefined) return cached
    const library = new Map(current.parts?.map(p => [p.id, p.circuit]))
    let size = current.nodes.length + current.wires.length
    for (const n of current.nodes) if (n.kind === 'Subcircuit') {
      const child = library.get(n.partId!)
      if (!child) throw Error('A subcircuit references a missing part definition.')
      size += expandedSize(child, depth + 1)
      if (size > 1_000_000) throw Error('Expanded subcircuit exceeds one million components and wires.')
    }
    sizes.set(current, size)
    return size
  }
  expandedSize(doc, 0)

  // Encode each path segment once per placement. The prefix ends just before
  // the final JSON array element, which varies with each local ID or label.
  function expand(current: CircuitDocument, prefix: string) {
    const scopedNodes = new Map<string, string | { prefix: string; ports: PartPorts }>()
    // Reuse each node's scoped ID for its wire ends. On sparse sheets, computing
    // the few endpoint IDs on demand avoids indexing mostly disconnected nodes.
    const indexNodeIds = current.wires.length * 2 >= current.nodes.length
    const library = new Map(current.parts?.map(p => [p.id, p]))
    for (const n of current.nodes) {
      if (n.kind === 'Subcircuit') {
        const definition = library.get(n.partId!)!
        const ports = interfacePorts(definition.circuit)
        const childPrefix = (prefix || scopedPrefix + '[') + JSON.stringify(n.id) + ','
        scopedNodes.set(n.id, { prefix: childPrefix, ports })
        expand(definition.circuit, childPrefix)
        if (!prefix) {
          for (const side of ['in', 'out'] as const) for (const [pin, port] of ports[side].entries()) {
            aliases.push({ contact: { node: n.id, pin }, side, flat: { node: localId(childPrefix, port.id, rootIds), pin: 0 } })
          }
        }
        continue
      }
      if (!prefix) { nodes.push(n); continue }
      const id = localId(prefix, n.id, rootIds)
      if (indexNodeIds) scopedNodes.set(n.id, id)
      if (n.kind === 'Input' || n.kind === 'Output') {
        boundaries.set(id, n.width)
        nodes.push({ id, kind: 'Bit Extender', width: n.width, inputWidth: n.width, extensionType: 'zero', label: n.label, x: 0, y: 0 })
      } else {
        const label = n.kind === 'Tunnel' && n.label.trim() ? localId(prefix, n.label, rootLabels) : n.label
        nodes.push({ ...n, id, label })
      }
    }
    function resolve<T extends Endpoint>(end: T, side: PinSide): T {
      const scoped = scopedNodes.get(end.node)
      if (!scoped) return prefix ? { ...end, node: localId(prefix, end.node, rootIds) } : end
      if (typeof scoped === 'string') return { ...end, node: scoped }
      const port = scoped.ports[side][end.pin]
      if (!port) throw Error('A wire references a missing subcircuit port.')
      return { ...end, node: localId(scoped.prefix, port.id, rootIds), pin: 0 }
    }
    for (const w of current.wires) wires.push({
      from: resolve(w.from, w.from.side ?? 'out'), to: resolve(w.to, w.to.side ?? 'in'), points: [],
    })
  }
  expand(doc, '')
  return { document: { version: 1 as const, name: doc.name, nodes, wires }, aliases, boundaries, rootIds }
}

/** Bypass port placeholders so that nesting doesn't add simulated gate delays.
 * Follow driver chains once, including an unconnected or purely circular chain. */
export function collapseBoundaries(circuit: EngineCircuit, boundaries: Map<string, number>) {
  const incoming = new Map(circuit.wires.filter(w => boundaries.has(w.to.node)).map(w => [w.to.node, w.from]))
  const resolved = new Map<string, Endpoint>()
  const nodes = circuit.nodes.filter(n => !boundaries.has(n.id))
  function sourceOf(start: Endpoint) {
    let source = start
    if (!boundaries.has(source.node)) return source
    const path = new Set<string>()
    while (boundaries.has(source.node)) {
      const cached = resolved.get(source.node)
      if (cached) { source = cached; break }
      const next = incoming.get(source.node)
      if (!next || path.has(source.node)) {
        const width = boundaries.get(source.node)!
        nodes.push({ id: source.node, kind: 'Input', width, value: 'X'.repeat(width) })
        resolved.set(source.node, source)
        break
      }
      path.add(source.node)
      source = next
    }
    for (const id of path) resolved.set(id, source)
    return source
  }
  const wires = circuit.wires.filter(w => !boundaries.has(w.to.node))
    .map(w => ({ from: sourceOf(w.from), to: w.to }))
  // Open outputs must have an observable value even with no downstream circuit.
  for (const node of boundaries.keys()) sourceOf({ node, pin: 0 })
  return { circuit: { nodes, wires }, sourceOf }
}

export function removePartDefinition(doc: CircuitDocument, partId: string): CircuitDocument {
  if (!doc.parts) return doc
  const parts = doc.parts.filter(part => part.id !== partId)
  if (parts.length === doc.parts.length) return doc
  const instances = new Set(doc.nodes.filter(node => node.partId === partId).map(node => node.id))
  const next: CircuitDocument = { ...removeComponents(doc, instances), parts }
  if (!parts.length) delete next.parts
  return next
}

export function replacePartDefinition(doc: CircuitDocument, partId: string, circuit: CircuitDocument): CircuitDocument {
  const previous = doc.parts?.find(part => part.id === partId)
  if (!previous) throw Error('This part is no longer in the library.')
  const parts = doc.parts!.map(part => part === previous ? { id: partId, circuit } : part)
  if (!doc.nodes.some(n => n.partId === partId)) {
    definitionPorts(circuit)
    return { ...doc, parts }
  }
  const before = interfacePorts(previous.circuit), after = interfacePorts(circuit)
  // An internal edit with the same public pins only replaces the library
  // entry. Preserve parent layout, wiring, and runtime binding identities.
  const sides = ['in', 'out'] as const
  const stablePins = sides.every(side => before[side].every((p, i) => {
    const q = after[side][i]
    return q && p.id === q.id && p.width === q.width
  }))
  const samePorts = stablePins && sides.every(side => before[side].length === after[side].length &&
    before[side].every((p, i) => p.label === after[side][i].label))
  if (samePorts && doc.nodes.every(n => n.partId !== partId || n[partPorts])) return { ...doc, parts }
  const nodes = doc.nodes.map(n => n.partId === partId ? { ...n, [partPorts]: after } : n)
  // Renames and appended pins change the instance symbol but preserve every
  // existing endpoint. Keep the parent's wires and observers shared with Undo.
  if (stablePins) return { ...doc, parts, nodes }
  const indices = {
    in: new Map(after.in.map((port, index) => [port.id, index])),
    out: new Map(after.out.map((port, index) => [port.id, index])),
  }
  const instances = new Set(doc.nodes.filter(n => n.partId === partId).map(n => n.id))
  function remap<T extends Endpoint>(end: T, side: PinSide): T {
    if (!instances.has(end.node)) return end
    const port = before[side][end.pin]
    const pin = indices[side].get(port.id)
    if (pin === undefined || after[side][pin].width !== port.width)
      throw Error(`Disconnect “${port.label}” before removing it or changing its width.`)
    return pin === end.pin ? end : { ...end, pin }
  }
  const runtime = doc.runtime && { ...doc.runtime }
  const output = (endpoint: Endpoint) => remap(endpoint, 'out')
  if (runtime?.display) {
    const { pixel, strobe, frame } = runtime.display
    runtime.display = { pixel: output(pixel), strobe: output(strobe), frame: output(frame) }
  }
  if (runtime?.trigger) runtime.trigger = { ...runtime.trigger, signal: output(runtime.trigger.signal) }
  if (runtime?.bus) {
    const { address, data, rw, strobe } = runtime.bus
    runtime.bus = { ...runtime.bus, address: output(address), data: output(data), rw: output(rw),
      ...(strobe && { strobe: output(strobe) }) }
  }
  let wires = doc.wires
  for (const [i, w] of doc.wires.entries()) {
    const from = remap(w.from, w.from.side ?? 'out'), to = remap(w.to, w.to.side ?? 'in')
    if (from === w.from && to === w.to) continue
    if (wires === doc.wires) wires = wires.slice()
    wires[i] = { ...w, from, to }
  }
  return { ...doc, ...(runtime && { runtime }), parts, nodes, wires }
}

/** Unwrap a diagnostic for a generated bus or a gate within an instance.
 * Look up literal document IDs before interpreting reserved prefixes. */
export function loopNodePath(id: string, rootIds: ReadonlySet<string>): string[] {
  if (rootIds.has(id)) return [id]
  let key = id.replace(/^#+/, '')
  if (key.startsWith('@resolved:')) {
    const [driver] = JSON.parse(key.slice('@resolved:'.length)) as [string, number, string]
    if (rootIds.has(driver)) return [driver]
    key = driver.replace(/^#+/, '')
  }
  return key.startsWith(scopedPrefix) ? JSON.parse(key.slice(scopedPrefix.length)) : []
}

/** Translate engine gate IDs in a fault report to the blocks on the current sheet. */
export function visibleLoopNodes(doc: CircuitDocument, loopNodes: string[]) {
  if (!doc.parts?.length || !loopNodes.length) return loopNodes
  const rootIds = new Set(doc.nodes.map(n => n.id))
  return [...new Set(loopNodes.map(id => loopNodePath(id, rootIds)[0]).filter(id => rootIds.has(id)))]
}
