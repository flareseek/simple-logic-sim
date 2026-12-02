import {
  hasMemoryContents, isArithmetic, propertyDefaults, supportsInputCount, terminalKey,
  type CircuitDocument, type Component, type Endpoint, type Kind,
} from '../model'
import { el } from './dom'

const watchedKinds = new Set<Kind>(['Input', 'Output', 'Clock', 'Probe'])
const inspectorSignalKinds = new Set<Kind>([
  'Bit Extender', 'Transistor', 'Bit Selector', 'Multiplexer', 'Flip-Flop', 'Register', 'Controlled Buffer', 'LED',
])
const wideSignalKinds = new Set<Kind>(['Buffer', 'NOT', 'Joiner', 'Tunnel'])

function showsInspectorSignal(node: Component) {
  const { kind, width } = node
  return hasMemoryContents(kind) || inspectorSignalKinds.has(kind) || (isArithmetic(kind) && kind !== 'Comparator') ||
    (width > 32 && (supportsInputCount(kind) || wideSignalKinds.has(kind)))
}

export class SignalMonitor {
  values: Record<string, string[]> = Object.create(null)
  private rows = new Map<string, { row: HTMLButtonElement; label: HTMLElement; output: HTMLElement }>()

  constructor(private select: (id: string) => void) {}

  replaceValues(values: Record<string, string[]>) {
    this.values = Object.assign(Object.create(null), values)
  }

  clearRows() {
    this.rows.clear()
    el('signals').replaceChildren()
  }

  rename(id: string, label: string) {
    const entry = this.rows.get(id)
    if (entry) {
      entry.label.textContent = label
      entry.row.title = 'Inspect ' + label
    }
  }

  update(changes: Record<string, string[]>) {
    const ids = Object.keys(changes)
    if (!ids.length) return false
    for (const id of ids) {
      const pins = changes[id]
      const output = this.rows.get(id)?.output
      if (output && this.values[id]?.[0] !== pins[0]) output.textContent = pins[0]
      this.values[id] = pins
    }
    const signal = el<HTMLOutputElement>('component-signal')
    const inspected = signal.dataset.node
    if (inspected && Object.hasOwn(changes, inspected)) signal.value = changes[inspected][Number(signal.dataset.pin)]
    return true
  }

  showSelected(n: Component | undefined, wireSources: Map<string, Endpoint>) {
    const showSignal = n && showsInspectorSignal(n)
    const signal = el<HTMLOutputElement>('component-signal')
    el('selected-signal').hidden = !showSignal
    if (showSignal) {
      const terminal = { node: n.id, pin: 0 }
      const reading = wireSources.get(terminalKey(terminal, n.kind === 'LED' ? 'in' : 'out')) ?? terminal
      signal.dataset.node = reading.node
      signal.dataset.pin = String(reading.pin)
      const width = n.kind === 'Bit Selector' ? n.outputBits ?? propertyDefaults.outputBits : n.width
      signal.value = this.values[reading.node]?.[reading.pin] ?? 'X'.repeat(width)
    } else signal.dataset.node = ''
  }

  render(doc: CircuitDocument) {
    const container = el('signals')
    const watched = doc.nodes.filter(n => watchedKinds.has(n.kind))
    const ids = new Set(watched.map(n => n.id))
    for (const [id, entry] of this.rows) {
      if (!ids.has(id)) {
        entry.row.remove()
        this.rows.delete(id)
      }
    }
    if (!watched.length) {
      container.innerHTML = '<p>Add an input, output, clock, or probe to watch its value here.</p>'
      return
    }
    let list = container.querySelector('.signal-list')
    if (!list) {
      list = document.createElement('div')
      list.className = 'signal-list'
      container.replaceChildren(list)
    }
    // Preserve row identity during edits so a Worker reply cannot interrupt a click or keyboard focus.
    let next = list.firstElementChild
    for (const { id, label, kind, width } of watched) {
      let entry = this.rows.get(id)
      if (!entry) {
        const row = document.createElement('button')
        const name = document.createElement('span')
        const output = document.createElement('code')
        row.className = 'signal-row'
        row.onclick = () => this.select(id)
        output.className = 'value'
        output.dataset.signal = id
        row.append(name, output)
        entry = { row, label: name, output }
        this.rows.set(id, entry)
      }
      const name = label || kind
      if (entry.label.textContent !== name) this.rename(id, name)
      const value = this.values[id]?.[0] ?? 'X'.repeat(width)
      if (entry.output.textContent !== value) entry.output.textContent = value
      if (entry.row !== next) list.insertBefore(entry.row, next)
      next = entry.row.nextElementSibling
    }
  }
}
