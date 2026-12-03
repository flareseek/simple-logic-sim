import { partPorts, pinWidths, type Component, type Endpoint } from './components.ts'
import { readControllerKeys } from './controller-keys.ts'
import { isRecord } from './validation.ts'
import { terminalKey } from './wiring.ts'

export interface RuntimeBindings {
  display?: { pixel: Endpoint; strobe: Endpoint; frame: Endpoint }
  audio?: { sample: Endpoint; clock: Endpoint }
  bus?: { address: Endpoint; data: Endpoint; rw: Endpoint; strobe?: Endpoint; edge?: 'rising' | 'falling' }
  breakpoint?: { address: string; rw?: 'read' | 'write'; data?: string }
  trigger?: { signal: Endpoint; edge: 'rising' | 'falling' | 'change'; value?: string }
  controller?: string
  controllerKeys?: string[][]
}

export interface RuntimePin { endpoint: Endpoint; width: number; label: string }

export function disconnectRemovedNodes(bindings: RuntimeBindings, ids: ReadonlySet<string>): RuntimeBindings | undefined {
  const next = { ...bindings }
  const removed = (pin: Endpoint | undefined) => pin !== undefined && ids.has(pin.node)
  const { display, audio, bus, trigger, controller } = bindings
  if (display && [display.pixel, display.strobe, display.frame].some(removed)) delete next.display
  if (audio && (removed(audio.sample) || removed(audio.clock))) delete next.audio
  if (bus && [bus.address, bus.data, bus.rw, bus.strobe].some(removed)) {
    delete next.bus
    delete next.breakpoint
  }
  if (removed(trigger?.signal)) delete next.trigger
  if (controller !== undefined && ids.has(controller)) {
    delete next.controller
    delete next.controllerKeys
  }
  return Object.keys(next).length ? next : undefined
}

function readableWidths(node: Component) {
  return node.kind === 'Output' || node.kind === 'Probe' || node.kind === 'LED'
    ? [node.width] : pinWidths(node, 'from')
}

export function runtimePins(nodes: Component[]): RuntimePin[] {
  const pins: RuntimePin[] = []
  for (const node of nodes) {
    const widths = readableWidths(node)
    const prefix = (node.label || node.kind) + ' · '
    const outputs = node[partPorts]?.out
    for (let pin = 0; pin < widths.length; pin++) {
      const width = widths[pin]
      const name = outputs?.[pin]?.label ?? (widths.length > 1 ? 'Pin ' + pin : '')
      const label = prefix + (name ? name + ' · ' : '') + width + 'b'
      pins.push({ endpoint: { node: node.id, pin }, width, label })
    }
  }
  return pins
}

/** Files are checked strictly. Editing a port only disconnects devices that lost a compatible pin. */
export function readRuntime(raw: unknown, nodes: ReadonlyMap<string, Component>, disconnect = false): RuntimeBindings | undefined {
  if (raw === undefined) return
  if (!isRecord(raw)) throw Error('Invalid runtime connections.')
  const result: RuntimeBindings = {}
  function port(value: unknown, accepts: (width: number) => boolean = () => true): Endpoint {
    if (!isRecord(value) || typeof value.node !== 'string' || !Number.isInteger(value.pin))
      throw Error('Choose a signal for each runtime connection.')
    const node = nodes.get(value.node)
    const width = node && readableWidths(node)[value.pin as number]
    if (!width || !accepts(width)) throw Error('A runtime signal is missing or has an incompatible width.')
    return { node: value.node, pin: value.pin as number }
  }
  function group(read: () => void) {
    try { read() } catch (error) { if (!disconnect) throw error }
  }
  const bit = (width: number) => width === 1
  if (raw.display !== undefined) group(() => {
    const d = raw.display
    if (!isRecord(d)) throw Error('Invalid raster display connections.')
    result.display = {
      pixel: port(d.pixel, w => w <= 8 || w === 16 || w === 24),
      strobe: port(d.strobe, bit), frame: port(d.frame, bit),
    }
  })
  if (raw.audio !== undefined) group(() => {
    const a = raw.audio
    if (!isRecord(a)) throw Error('Invalid speaker connections.')
    result.audio = { sample: port(a.sample, w => w <= 8), clock: port(a.clock, bit) }
  })
  if (raw.bus !== undefined) group(() => {
    const b = raw.bus
    if (!isRecord(b) || (b.edge !== undefined && b.edge !== 'rising' && b.edge !== 'falling'))
      throw Error('Invalid bus trace connections or sampling edge.')
    result.bus = {
      address: port(b.address), data: port(b.data), rw: port(b.rw, bit),
      ...(b.strobe === undefined ? {} : { strobe: port(b.strobe, bit) }),
      ...(b.edge === undefined ? {} : { edge: b.edge }),
    }
  })
  if (raw.breakpoint !== undefined) group(() => {
    const b = raw.breakpoint, bus = result.bus
    if (!isRecord(b) || !bus || (b.rw !== undefined && b.rw !== 'read' && b.rw !== 'write'))
      throw Error('A bus breakpoint requires a configured bus and a valid read/write condition.')
    function word(value: unknown, endpoint: Endpoint) {
      const width = readableWidths(nodes.get(endpoint.node)!)[endpoint.pin]
      if (typeof value !== 'string' || value.length !== width || !/^[01]+$/.test(value))
        throw Error('Breakpoint address and data must be known values matching their bus widths.')
      return value
    }
    result.breakpoint = { address: word(b.address, bus.address),
      ...(b.rw === undefined ? {} : { rw: b.rw }),
      ...(b.data === undefined ? {} : { data: word(b.data, bus.data) }) }
  })
  if (raw.trigger !== undefined) group(() => {
    const t = raw.trigger
    if (!isRecord(t) || (t.edge !== 'rising' && t.edge !== 'falling' && t.edge !== 'change'))
      throw Error('Choose a rising edge, falling edge or signal change for the trigger.')
    const signal = port(t.signal, t.edge === 'change' ? undefined : bit)
    const width = readableWidths(nodes.get(signal.node)!)[signal.pin]
    if (t.value !== undefined && (typeof t.value !== 'string' || t.value.length !== width || !/^[01XZ]+$/.test(t.value)))
      throw Error('The trigger value must match the selected pin width and use 0, 1, X or Z.')
    result.trigger = { signal, edge: t.edge, ...(t.value !== undefined && { value: t.value }) }
  })
  if (raw.controller !== undefined) group(() => {
    const node = typeof raw.controller === 'string' && nodes.get(raw.controller)
    if (!node || node.kind !== 'Input' || node.width !== 8) throw Error('A controller must drive an 8-bit Input.')
    result.controller = node.id
  })
  if (raw.controllerKeys !== undefined) group(() => {
    if (!result.controller) throw Error('Controller key mappings require a connected controller.')
    const keys = readControllerKeys(raw.controllerKeys)
    if (keys) result.controllerKeys = keys
  })
  return Object.keys(result).length ? result : undefined
}

export function mapObserverPins(bindings: RuntimeBindings | undefined, pin: (endpoint: Endpoint) => Endpoint) {
  const display = bindings?.display, audio = bindings?.audio, bus = bindings?.bus
  return {
    ...(display && { display: { pixel: pin(display.pixel), strobe: pin(display.strobe), frame: pin(display.frame) } }),
    ...(audio && { audio: { sample: pin(audio.sample), clock: pin(audio.clock) } }),
    ...(bus && { bus: { ...bus, address: pin(bus.address), data: pin(bus.data), rw: pin(bus.rw),
      ...(bus.strobe && { strobe: pin(bus.strobe) }) } }),
    ...(bindings?.breakpoint && { breakpoint: bindings.breakpoint }),
    ...(bindings?.trigger && { trigger: { ...bindings.trigger, signal: pin(bindings.trigger.signal) } }),
  }
}

/** Translate physical ports (including module boundaries) into compiled engine signals once. */
export function observerBindings(bindings: RuntimeBindings | undefined, sources: Map<string, Endpoint>) {
  return mapObserverPins(bindings, p => sources.get(terminalKey(p, 'out')) ?? p)
}
