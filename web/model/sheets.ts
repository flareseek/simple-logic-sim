import { pinWidths, type CircuitDocument, type Component, type Endpoint, type PartDefinition, type PinSide } from './components.ts'
import { checkPartDepth, interfacePorts, loopNodePath, replacePartDefinition, scopedId, visibleLoopNodes } from './subcircuits.ts'
import { terminalKey } from './wiring.ts'

/** String steps identify placed instances. Library tabs identify their definition directly. */
export type SheetPath = readonly (string | { readonly part: string })[]

export function sameSheetPath(a: SheetPath, b: SheetPath) {
  return a.length === b.length && a.every((step, i) => {
    const other = b[i]
    return typeof step === 'string' ? step === other : typeof other !== 'string' && step.part === other.part
  })
}

function definitionAt(sheet: CircuitDocument, step: SheetPath[number]) {
  const instance = typeof step === 'string' ? sheet.nodes.find(n => n.id === step && n.kind === 'Subcircuit') : undefined
  const id = typeof step === 'string' ? instance?.partId : step.part
  const part = sheet.parts?.find(p => p.id === id)
  return part && { part, instance }
}

function walkSheet(root: CircuitDocument, path: SheetPath,
  visit?: (owner: CircuitDocument, part: PartDefinition, instance?: Component) => void,
): CircuitDocument | undefined {
  let sheet = root
  for (const step of path) {
    const entry = definitionAt(sheet, step)
    if (!entry) return
    visit?.(sheet, entry.part, entry.instance)
    sheet = entry.part.circuit
  }
  return sheet
}

export function sheetAt(root: CircuitDocument, path: SheetPath) {
  return walkSheet(root, path)
}

/** Keep the library address independent of which instance was open during Copy. */
export function sheetDefinitionPath(root: CircuitDocument, path: SheetPath): SheetPath | undefined {
  const definitions: { part: string }[] = []
  return walkSheet(root, path, (_, part) => { definitions.push({ part: part.id }) }) && definitions
}

export function sheetNames(root: CircuitDocument, path: SheetPath) {
  const names = [root.name]
  const sheet = walkSheet(root, path, (_, part, instance) => { names.push(instance?.label || part.circuit.name) })
  return sheet && names
}

/** A library definition has live board signals once an instance of it is placed. */
export function sheetInstancePath(root: CircuitDocument, path: SheetPath) {
  const ids: string[] = []
  const sheet = walkSheet(root, path, (owner, part, instance) => {
    const placed = instance ?? owner.nodes.find(n => n.kind === 'Subcircuit' && n.partId === part.id)
    if (placed) ids.push(placed.id)
  })
  return sheet && ids.length === path.length ? ids : undefined
}

/** A configured source in a shared definition drives one engine input per placement. */
export function sheetInputIds(root: CircuitDocument, path: SheetPath, id: string): string[] {
  if (!path.length) return [id]
  const placements: string[][] = []
  const sheet = walkSheet(root, path, (owner, part) => {
    placements.push(owner.nodes.filter(n => n.kind === 'Subcircuit' && n.partId === part.id).map(n => n.id))
  })
  if (!sheet || placements.some(level => !level.length)) return []

  const reserved = new Set(root.nodes.map(n => n.id))
  const result: string[] = []
  const instancePath: string[] = []
  function visit() {
    if (instancePath.length === placements.length) {
      result.push(scopedId(instancePath, id, reserved))
      return
    }
    for (const instance of placements[instancePath.length]) {
      instancePath.push(instance)
      visit()
      instancePath.pop()
    }
  }
  visit()
  return result
}

/** Rebuild the owning definitions from the leaf out. A rejected port change
 * leaves the original root, its wires and all other instances untouched. */
export function replaceSheet(root: CircuitDocument, path: SheetPath, next: CircuitDocument): CircuitDocument {
  function replace(owner: CircuitDocument, depth: number): CircuitDocument {
    if (depth === path.length) {
      // A saved file includes unplaced library definitions as well. Check a
      // changed library at its destination depth, without visiting gate lists.
      if (owner.parts !== next.parts) checkPartDepth(depth, next.parts)
      return next
    }
    const part = definitionAt(owner, path[depth])?.part
    if (!part) throw Error('This subcircuit is no longer on the sheet.')
    const updated = replace(part.circuit, depth + 1)
    return updated === part.circuit ? owner : replacePartDefinition(owner, part.id, updated)
  }
  return replace(root, 0)
}

type Values = Record<string, string[]>
type Reading = Endpoint & { width: number }

/** Build a lookup for just the sheet on screen. The simulation stays on the
 * root and produces values under flattened IDs. Physical wires may be driven
 * by a different instance, by a shared-bus resolver, or by another output pin. */
export function sheetSignals(root: CircuitDocument, path: readonly string[], rootSources: Map<string, Endpoint>) {
  if (!path.length) return {
    wireSources: rootSources,
    changes: (delta: Values, _all: Values) => delta,
    loopNodes: (loops: string[]) => visibleLoopNodes(root, loops),
    project: (values: Values, loops: string[]) => ({ values, loopNodes: visibleLoopNodes(root, loops) }),
  }
  const sheet = sheetAt(root, path)
  if (!sheet) throw Error('This subcircuit instance is no longer on the sheet.')
  const wireSources = new Map<string, Endpoint>()
  const rootIds = new Set(root.nodes.map(n => n.id))
  const localIds = new Set<string>()
  const localByEngine = new Map<string, string>()
  const portReadings = new Map<string, Reading[]>()
  const library = new Map(sheet.parts?.map(p => [p.id, p.circuit]))
  const isPort = (n: Component) => n.kind === 'Input' || n.kind === 'Output'
  // Reserve real node IDs before assigning aliases, and reuse each scoped ID
  // when resolving the sheet's pins below.
  const flatIds = sheet.nodes.map(n => {
    localIds.add(n.id)
    if (n.kind === 'Subcircuit') return
    const flat = scopedId(path, n.id, rootIds)
    if (!isPort(n)) localByEngine.set(flat, n.id)
    return flat
  })

  // Keep actual component IDs available for signal rows, even if a node on
  // this sheet has the same ID as the external driver of one of its wires.
  let aliasNumber = 0
  function localSource(source: Endpoint) {
    let id = localByEngine.get(source.node)
    if (id === undefined) {
      do { id = '@signal:' + aliasNumber++ } while (localIds.has(id))
      localByEngine.set(source.node, id)
    }
    return { node: id, pin: source.pin }
  }

  function boundarySource(id: string, side: PinSide) {
    const pin = { node: id, pin: 0 }
    // An unconnected output has no outgoing wire to index. Its incoming wire
    // still names its driver, or the engine materializes an open port as X.
    return rootSources.get(terminalKey(pin, side)) ?? rootSources.get(terminalKey(pin, 'in')) ?? pin
  }
  for (const [i, n] of sheet.nodes.entries()) {
    if (n.kind === 'Subcircuit') {
      const ports = interfacePorts(library.get(n.partId!)!)
      const childPath = [...path, n.id]
      const outputs: Reading[] = []
      for (const side of ['in', 'out'] as const) for (const [pin, port] of ports[side].entries()) {
        const source = boundarySource(scopedId(childPath, port.id, rootIds), side)
        wireSources.set(terminalKey({ node: n.id, pin }, side), localSource(source))
        if (side === 'out') outputs.push({ ...source, width: port.width })
      }
      portReadings.set(n.id, outputs)
      continue
    }
    const flat = flatIds[i]!
    if (isPort(n)) portReadings.set(n.id, [{ ...boundarySource(flat, 'in'), width: n.width }])
    for (const side of ['in', 'out'] as const) {
      const widths = pinWidths(n, side === 'in' ? 'to' : 'from')
      for (let pin = 0; pin < widths.length; pin++) {
        const key = terminalKey({ node: flat, pin }, side)
        const source = rootSources.get(key)
        if (source) wireSources.set(terminalKey({ node: n.id, pin }, side), localSource(source))
      }
    }
  }
  function loopNodes(loops: string[]) {
    const visible = new Set<string>()
    for (const id of loops) {
      const origin = loopNodePath(id, rootIds)
      const local = origin[path.length]
      if (localIds.has(local) && path.every((step, i) => step === origin[i])) visible.add(local)
    }
    return [...visible]
  }
  function readPorts(local: string, all: Values) {
    return portReadings.get(local)!.map(({ node, pin, width }) =>
      (Object.hasOwn(all, node) && all[node][pin]) || 'X'.repeat(width))
  }
  // A change in a sibling instance usually has no consumer here. Index
  // port readouts once, then propagate only the affected local rows.
  const consumers = new Map<string, Set<string>>()
  for (const [local, readings] of portReadings) for (const source of readings) {
    let rows = consumers.get(source.node)
    if (!rows) consumers.set(source.node, rows = new Set())
    rows.add(local)
  }
  return {
    wireSources, loopNodes,
    changes(delta: Values, all: Values) {
      const values: Values = Object.create(null)
      const affected = new Set<string>()
      for (const engine of Object.keys(delta)) {
        const local = localByEngine.get(engine)
        if (local !== undefined) values[local] = delta[engine]
        for (const row of consumers.get(engine) ?? []) affected.add(row)
      }
      for (const row of affected) values[row] = readPorts(row, all)
      return values
    },
    project(all: Values, loops: string[]) {
      const values: Values = Object.create(null)
      for (const [engine, local] of localByEngine) {
        if (Object.hasOwn(all, engine)) values[local] = all[engine]
      }
      for (const local of portReadings.keys()) values[local] = readPorts(local, all)
      return { values, loopNodes: loopNodes(loops) }
    },
  }
}
