import './style.css'
import { CircuitCanvas, type CanvasMenuTarget } from './canvas'
import { closeCanvasMenu, openCanvasMenu, type MenuAction } from './context-menu'
import { icon } from './icons'
import { memoryDialog, openMemoryEditor, setMemoryEngineUnavailable } from './memory-editor'
import { exampleDocument } from './examples'
import {
  BIT_EXTENDER_DEFAULTS, MEMORY_DEFAULTS, TRANSISTOR_DEFAULTS,
  MAX_ADDRESS_BITS, MAX_DATA_BITS, MAX_GATE_INPUTS, MAX_SELECT_BITS, MAX_SIZE_PERCENT, MIN_SIZE_PERCENT,
  arithmeticKinds, createWire, defaultComponentProperties, emptyCircuit, extensionTypes, flipFlopTypes, isArithmetic, kinds, moveComponents,
  normalizeValue, pinWidths, rebasePoint, resizeComponent, resizeMemory, rotateComponents,
  prepareDocument, setGateLocation, setSelectBits, setTransistorType, shiftTypes, supportsInputCount, supportsSelectBits, terminalKey, topology,
} from './model'
import type { Component, CircuitDocument, Endpoint, Kind, Point } from './model'
import { MAX_STEP_EDGES, Simulation, type Result } from './simulation'

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T
}
function isImeKey(event: KeyboardEvent) {
  // The final key can still carry the IME key code after compositionend.
  return event.isComposing || event.keyCode === 229
}
document.querySelectorAll<HTMLElement>('[data-icon]').forEach((i) => {
  i.innerHTML = icon(i.dataset.icon!)
})
let doc = emptyCircuit()
let selected: ReadonlySet<string> = new Set()
// The inspector follows clicks immediately. Edits use the selection at
// their position in the command queue, even while a Worker reply is pending.
let commandSelection = selected
let selectionVersion = 0
type ComponentCopy = Pick<CircuitDocument, 'nodes' | 'wires'> & { origin: Point; lastPaste: Point }
let clipboard: ComponentCopy | undefined
let pendingCopy: Promise<boolean> | undefined
let tool: 'select' | 'wire' | 'pan' | Kind = 'select'
let values: Record<string, string[]> = Object.create(null)
let wireSources = new Map<string, Endpoint>()
const monitor = new Map<string, { row: HTMLButtonElement; label: HTMLElement; output: HTMLElement }>()
let lastResult: Result | undefined
let engineError: string | undefined
let pendingOpen: CircuitDocument | undefined
let edges = 0
let running = false
let savedDocument = doc
type EditEffect = 'layout' | 'topology' | { input: string }
type Revision = { doc: CircuitDocument; selection: ReadonlySet<string> }
type Edit = { before: Revision; after: Revision; effect: EditEffect }
const edits: Edit[] = []
let editIndex = 0
let timer: number | undefined
let runGeneration = 0
let toastTimer: number | undefined
let commands: Promise<boolean> | undefined
let pendingChanges = 0
let documentGeneration: { closed?: Revision } = {}
const simulation = new Simulation(engineUnavailable)

function notice(message: string, error = false) {
  const box = el('toast')
  clearTimeout(toastTimer)
  box.hidden = !message
  box.textContent = message
  box.classList.toggle('error', error)
  if (message)
    toastTimer = window.setTimeout(
      () => {
        box.hidden = true
      },
      error ? 6500 : 4000,
    )
}

function enqueue(action: () => void | Promise<void>) {
  const pending = (commands ?? Promise.resolve()).then(action).then(() => true, (error) => {
    notice(error instanceof Error ? error.message : String(error), true)
    renderProperties()
    return false
  })
  commands = pending
  void pending.then(() => { if (commands === pending) commands = undefined })
  return pending
}

// Commands issued on the outgoing canvas belong to that file, even if their
// Worker turn arrives after a different file with the same node IDs opens.
function inCurrentDocument(action: () => void | Promise<void>) {
  const generation = documentGeneration
  return enqueue(() => {
    if (generation === documentGeneration) return action()
  })
}

function queueDocumentChange(action: () => void | Promise<void>) {
  pendingChanges++
  return inCurrentDocument(action).finally(() => { pendingChanges-- })
}

function editCurrentDocument(action: () => void | Promise<void>, effect: EditEffect = 'layout') {
  return queueDocumentChange(async () => {
    const before = { doc, selection: commandSelection }
    await action()
    if (before.doc === doc) return
    const after = { doc, selection: commandSelection }
    edits.splice(editIndex, edits.length - editIndex, { before, after, effect })
    if (edits.length > 100) edits.shift()
    editIndex = edits.length
    updateEditControls()
  })
}

function hasInspectorDraft() {
  const field = document.activeElement
  return field instanceof HTMLInputElement && fieldsWithDrafts.has(field) && field.value !== field.defaultValue
}
function canUndo() {
  return editIndex > 0 || pendingInspectorEdits.size > 0 || hasInspectorDraft()
}
function canRedo() { return editIndex < edits.length }
function undoEdit() { return travelHistory(-1) }
function redoEdit() { return travelHistory(1) }

function travelHistory(direction: -1 | 1, drafts = captureInspectorEdits()) {
  const version = selectionVersion
  return queueDocumentChange(async () => {
    if (drafts.length && (await Promise.all(drafts)).includes(false)) return
    const edit = edits[direction < 0 ? editIndex - 1 : editIndex]
    if (!edit) return
    const target = direction < 0 ? edit.before : edit.after
    const previous = { doc, selection: commandSelection }
    // Show the restored selection immediately unless the user has since picked another one.
    if (version === selectionVersion) setSelection(target.selection)
    try {
      if (edit.effect === 'topology') {
        await installCircuit(target.doc, 'edit')
      } else if (typeof edit.effect === 'object') {
        const id = edit.effect.input
        const input = target.doc.nodes.find(n => n.id === id)!
        const result = await simulation.send({ op: 'input', node: id, value: input.value! })
        // Input history changes the stored value and live signals. Its pins,
        // wire paths and signal monitor rows are already in place.
        doc = target.doc
        applyResult(result)
        renderProperties()
      } else {
        doc = target.doc
        displayDocument(true)
        refreshOscillationDescription()
      }
    } catch (error) {
      if (version === selectionVersion) setSelection(previous.selection)
      throw error
    }
    commandSelection = target.selection
    if (edit.effect === 'topology' && version !== selectionVersion && selected.size) {
      // Keep newer clicks and pending placements, pruning only nodes this edit removed.
      const removed = new Set(previous.doc.nodes.filter(n => selected.has(n.id)).map(n => n.id))
      for (const n of doc.nodes) removed.delete(n.id)
      if (removed.size) setSelection(new Set([...selected].filter(id => !removed.has(id))))
    }
    editIndex += direction
    updateEditControls()
  })
}

function newComponentId() {
  return crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-')
}

function existingLabels() {
  return new Set(doc.nodes.map(n => n.kind === 'Tunnel' ? n.label : n.label || n.kind))
}

function availableLabel(base: string, labels: Set<string>, nextSuffix?: Map<string, number>) {
  let label = base
  if (labels.has(base)) {
    let number = nextSuffix?.get(base) ?? 2
    do { label = base + ' ' + number++ } while (labels.has(label))
    nextSuffix?.set(base, number)
  }
  labels.add(label)
  return label
}

const view = new CircuitCanvas(el<HTMLCanvasElement>('schematic'), {
  select: selectNodes,
  contextMenu: showCanvasActions,
  resize: setComponentSize,
  place(x, y, kind, tap) {
    const type = kind ?? (kinds.includes(tool as Kind) ? (tool as Kind) : undefined)
    if (!type) return
    const id = newComponentId()
    insertComponents(async () => {
      const label = type === 'Tunnel' ? '' : availableLabel(type, existingLabels())
      const n: Component = {
        id,
        kind: type,
        ...defaultComponentProperties(type),
        x,
        y,
        label,
        ...(type === 'Input' && { value: '0' }),
      }
      const next = { ...doc, nodes: [...doc.nodes, n] }
      if (tap) {
        const via = tap.via
        const source = doc.nodes.find(node => node.id === tap.from.node)
        const tappedWidth = source && pinWidths(source, tap.from.side === 'in' ? 'to' : 'from')[tap.from.pin]
        if (tappedWidth === undefined || (via && !doc.wires.some(w => w.from.node === tap.from.node &&
          w.from.pin === tap.from.pin && w.from.side === tap.from.side &&
          w.to.node === via.node && w.to.pin === via.pin && w.to.side === via.side)))
          throw Error(`This wire changed. Select ${type} and click it again.`)
        n.width = tappedWidth
        next.wires = [...doc.wires, createWire(tap.from, { node: id, pin: 0 }, tap.points)]
      }
      await loadTopology(next)
      return new Set([id])
    })
  },
  move(ids, dx, dy) {
    if (!dx && !dy) return
    const moving = new Set(ids)
    void editCurrentDocument(() => {
      try {
        if (doc.nodes.some(node => moving.has(node.id))) doc = moveComponents(doc, moving, dx, dy)
      } finally {
        view.setCircuit(doc, true)
      }
    })
  },
  connect(from, to, points) {
    notice('')
    void editCurrentDocument(async () => {
      const wire = createWire(from, to, points)
      await loadTopology({ ...doc, wires: [...doc.wires, wire] })
    }, 'topology')
  },
  toggle(id) {
    void editCurrentDocument(async () => {
      const n = doc.nodes.find((n) => n.id === id)
      if (n?.kind === 'Input' && n.width === 1) await changeValue(n, n.value === '1' ? '0' : '1')
    }, { input: id })
  },
  message: notice,
  zoom(percent) {
    el('zoom-label').textContent = percent + '%'
  },
  deleteWire(index) {
    const target = doc.wires[index]
    if (!target) return
    void editCurrentDocument(async () => {
      const wires = doc.wires.filter(
        (w) =>
          w.to.node !== target.to.node ||
          w.to.pin !== target.to.pin ||
          w.to.side !== target.to.side ||
          w.from.node !== target.from.node ||
          w.from.pin !== target.from.pin ||
          w.from.side !== target.from.side,
      )
      if (wires.length === doc.wires.length) return
      await loadTopology({ ...doc, wires })
      notice('')
    }, 'topology')
  },
})

function chooseTool(next: typeof tool) {
  tool = next
  view.setTool(next)
  document.querySelectorAll<HTMLElement>('[data-tool],[data-kind]').forEach((button) => {
    const active = (button.dataset.tool ?? button.dataset.kind) === next
    button.classList.toggle('active', active)
    button.setAttribute('aria-pressed', String(active))
  })
  el('empty').hidden = !!doc.nodes.length || tool !== 'select'
  if (kinds.includes(next as Kind)) {
    if (next === 'Tunnel') notice('Click a wire to attach a tunnel, or click the grid to place one.')
    else if (next === 'Probe') notice('Click a wire or output pin to read its signal, or click the grid to place a probe.')
    else notice('Click the grid to place ' + next + '.')
    if (el('library').classList.contains('drawer')) {
      setDrawer(null)
      el('schematic').focus({ preventScroll: true })
    }
  } else if (next === 'wire') notice('Click a pin to wire it, or click a wire to branch.')
  else if (next === 'pan') notice('Drag the grid to pan.')
  else notice('')
}

function selectNodes(ids: ReadonlySet<string>, allComponents = false) {
  const version = ++selectionVersion
  const generation = documentGeneration
  const visibleNodes = doc.nodes
  setSelection(ids)
  void enqueue(() => {
    const nodes = generation.closed?.doc.nodes ?? doc.nodes
    const next = visibleNodes === nodes ? ids
      : new Set(nodes.filter(node => allComponents || ids.has(node.id)).map(node => node.id))
    if (generation.closed) {
      // A pending Copy can still read this selection from the outgoing file.
      generation.closed.selection = next
      return
    }
    commandSelection = next
    if (version === selectionVersion && next !== ids) setSelection(next)
  })
}

function setSelection(ids: ReadonlySet<string>) {
  selected = ids
  view.setSelection(ids)
  renderProperties()
  updateEditControls()
}

function insertComponents(create: () => Promise<ReadonlySet<string> | undefined>) {
  const version = ++selectionVersion
  chooseTool('select')
  void editCurrentDocument(async () => {
    try {
      const ids = await create()
      if (ids) commandSelection = ids
    } finally {
      if (version === selectionVersion) setSelection(commandSelection)
    }
  }, 'topology')
}

const groups: [string, readonly Kind[]][] = [
  ['Inputs & outputs', ['Input', 'Output', 'Clock', 'Probe', 'LED']],
  ['Logic gates', ['AND', 'OR', 'Buffer', 'Controlled Buffer', 'NOT', 'NAND', 'NOR', 'XOR', 'XNOR']],
  ['Plexers', ['Multiplexer', 'Demultiplexer', 'Decoder', 'Bit Selector']],
  ['Arithmetic', arithmeticKinds],
  ['Wiring & bus tools', ['Tunnel', 'Splitter', 'Joiner', 'Bit Extender', 'Transistor']],
  ['Memory', ['Flip-Flop', 'Register', 'RAM', 'ROM']],
]
const paletteAliases: Partial<Record<Kind, string>> = { Multiplexer: 'mux', Demultiplexer: 'demux' }
function renderPalette() {
  const query = el<HTMLInputElement>('search').value.toLowerCase().trim()
  const palette = el('palette')
  palette.replaceChildren()
  for (const [label, parts] of groups) {
    const matches = parts.filter(p => (p + ' ' + label + ' ' + (paletteAliases[p] ?? '')).toLowerCase().includes(query))
    if (!matches.length) continue
    const group = document.createElement('section')
    group.className = 'palette-group'
    group.innerHTML = '<h3>' + label + '</h3><div class="palette-grid"></div>'
    for (const kind of matches) {
      const button = document.createElement('button')
      button.className = 'part'
      button.dataset.kind = kind
      button.title = 'Place ' + kind
      const name = kind === 'Demultiplexer' ? 'Demulti<wbr>plexer' : kind
      button.innerHTML = icon(kind, 30) + '<span>' + name + '</span>'
      button.classList.toggle('active', tool === kind)
      button.setAttribute('aria-pressed', String(tool === kind))
      button.onclick = () => chooseTool(kind)
      group.lastElementChild!.append(button)
    }
    palette.append(group)
  }
  if (!palette.children.length)
    palette.innerHTML = '<p class="palette-empty">No matching components.</p>'
}

let inspectedProperties = ''
const fieldsWithDrafts = new WeakSet<HTMLInputElement>()
const pendingInspectorEdits = new Map<Element, Promise<boolean>>()
// Keep the live controls when the same component is updated. A Worker reply
// can arrive after the user has tabbed into the next field and started typing.
function displayField(id: string, value: string) {
  const field = el<HTMLInputElement | HTMLSelectElement>(id)
  // A spinner or select can submit another value before its previous reply arrives.
  if (pendingInspectorEdits.has(field)) return
  if (field instanceof HTMLInputElement) {
    if (field.defaultValue !== value) field.defaultValue = value
    if (fieldsWithDrafts.has(field)) return
  }
  if (field.value !== value) field.value = value
}

function setComponentSize(id: string, percent: number, center?: Point) {
  void editCurrentDocument(() => {
    try {
      doc = resizeComponent(doc, id, percent, center)
    } finally {
      // End the corner-drag preview even if the new center is outside the grid.
      view.setCircuit(doc, true)
    }
    renderProperties()
  })
}

function editPinConfiguration(id: string, property: 'width' | 'inputWidth' | 'inputCount' | 'addressBits' | 'outputBits', value: number) {
  void editCurrentDocument(async () => {
    const node = doc.nodes.find(item => item.id === id)
    if (!node) return
    const isWidth = property !== 'inputCount'
    const minimum = isWidth ? 1 : 2
    const maximum = property === 'addressBits' ? MAX_ADDRESS_BITS : isWidth ? MAX_DATA_BITS : MAX_GATE_INPUTS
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
    const current = node[property] ?? defaults[property] ?? 2
    if (current === value) {
      renderProperties()
      return
    }
    if (property === 'inputCount') {
      const removed = connectedInputAtOrAbove(id, value)
      if (removed !== undefined) throw Error(`Disconnect input ${removed + 1} before reducing Number of Inputs.`)
    }
    const updated = node.kind === 'RAM' || node.kind === 'ROM'
      ? resizeMemory(node, property === 'width' ? value : node.width,
        property === 'addressBits' ? value : node.addressBits ?? MEMORY_DEFAULTS.addressBits)
      : { ...node, [property]: value }
    if (property === 'width' && node.kind === 'Input') updated.value = node.value!.slice(-value).padStart(value, '0')
    const nodes = doc.nodes.map(item => item.id === id ? updated : item)
    await loadTopology({ ...doc, nodes })
  }, 'topology')
}

function connectedInputAtOrAbove(id: string, minimum: number) {
  for (const { from, to } of doc.wires) {
    if (from.side === 'in' && from.node === id && from.pin >= minimum) return from.pin
    if (to.side !== 'out' && to.node === id && to.pin >= minimum) return to.pin
  }
}

function renderProperties() {
  const panel = el('properties')
  const n = selected.size === 1 ? doc.nodes.find((node) => selected.has(node.id)) : undefined
  const extender = n?.kind === 'Bit Extender'
  const bitSelector = n?.kind === 'Bit Selector'
  const hasSelectBits = n && supportsSelectBits(n.kind)
  const modeProperty = n?.kind === 'Comparator' ? 'numericType' : n?.kind === 'Shifter' ? 'shiftType' : undefined
  const transistor = n?.kind === 'Transistor'
  const addressed = n?.kind === 'RAM' || n?.kind === 'ROM'
  const partIcon = transistor && n.transistorType === 'n' ? 'NMOS' : n?.kind
  const showSignal = n && (addressed || extender || transistor || bitSelector || n.kind === 'Multiplexer' ||
    (isArithmetic(n.kind) && n.kind !== 'Comparator') ||
    n.kind === 'Flip-Flop' || n.kind === 'Register' || n.kind === 'Controlled Buffer' || n.kind === 'LED' || (n.width > 32 &&
    (supportsInputCount(n.kind) || n.kind === 'Buffer' || n.kind === 'NOT' || n.kind === 'Joiner' || n.kind === 'Tunnel')))
  const signal = el<HTMLOutputElement>('component-signal')
  el('selected-signal').hidden = !showSignal
  if (showSignal) {
    const terminal = { node: n.id, pin: 0 }
    const reading = wireSources.get(terminalKey(terminal, n.kind === 'LED' ? 'in' : 'out')) ?? terminal
    signal.dataset.node = reading.node
    signal.dataset.pin = String(reading.pin)
    signal.value = values[reading.node]?.[reading.pin] ?? 'X'.repeat(bitSelector ? n.outputBits ?? 1 : n.width)
  } else signal.dataset.node = ''
  const signature = JSON.stringify(n ? [n.id, n.kind] : selected.size)
  if (signature === inspectedProperties) {
    if (n) {
      panel.querySelector('small')!.textContent = n.width + '-bit component'
      displayField('component-label', n.label)
      displayField('component-width', String(n.width))
      if (hasSelectBits) displayField('component-select-bits', String(n.selectBits ?? 1))
      if (bitSelector) displayField('component-output-bits', String(n.outputBits ?? 1))
      if (modeProperty) displayField('arithmetic-mode', n[modeProperty]!)
      if (addressed) displayField('address-bits', String(n.addressBits ?? MEMORY_DEFAULTS.addressBits))
      if (n.kind === 'Flip-Flop') displayField('flip-flop-type', n.flipFlopType ?? 'd')
      if (extender) {
        displayField('component-input-width', String(n.inputWidth ?? BIT_EXTENDER_DEFAULTS.inputWidth))
        displayField('component-extension-type', n.extensionType ?? BIT_EXTENDER_DEFAULTS.extensionType)
      }
      if (transistor) {
        panel.querySelector('.selection-title > i')!.innerHTML = icon(partIcon!, 24)
        displayField('component-transistor-type', n.transistorType ?? TRANSISTOR_DEFAULTS.transistorType)
        displayField('component-gate-location', n.gateLocation ?? TRANSISTOR_DEFAULTS.gateLocation)
      }
      displayField('component-size', String(n.sizePercent ?? 100))
      if (supportsInputCount(n.kind)) displayField('component-input-count', String(n.inputCount ?? 2))
      if (n.kind === 'Input') displayField('component-value', n.value!)
    }
    return
  }
  inspectedProperties = signature
  if (selected.size > 1) {
    panel.innerHTML =
      '<div class="no-selection"><i>' + icon('select', 24) + '</i><h3>' + selected.size +
      ' components selected</h3><p>Drag a selected component to move the group.</p></div>' +
      '<button id="delete-component">' + icon('trash') + 'Remove selected components</button>'
    el('delete-component').onclick = () => removeNodes(selected)
    return
  }
  if (!n) {
    panel.innerHTML =
      '<div class="no-selection"><i>' +
      icon('target', 24) +
      '</i><h3>No selection</h3><p>Click a component to edit it, or drag on the grid to select a group.</p></div>'
    return
  }
  panel.innerHTML =
    '<div class="selection-title"><i>' +
    icon(partIcon!, 24) +
    '</i><div><h3>' +
    n.kind +
    '</h3><small>' +
    n.width +
    '-bit component</small></div></div>' +
    '<label for="component-label">Label</label><input id="component-label" maxlength="120"' +
    (n.kind === 'Tunnel'
      ? ' list="tunnel-names" aria-describedby="tunnel-hint"><datalist id="tunnel-names"></datalist>' +
        '<p class="field-note" id="tunnel-hint">Tunnels with the same label and Data Bits share a signal. Labels are case-sensitive.</p>'
      : '>') +
    (extender ? `<label for="component-input-width">Input Bits</label><input id="component-input-width" type="number" min="1" max="${MAX_DATA_BITS}" step="1">` : '') +
    `<label for="component-width">${extender ? 'Output Bits' : 'Data Bits'}</label><input id="component-width" type="number" min="1" max="${MAX_DATA_BITS}" step="1">` +
    (hasSelectBits ? `<label for="component-select-bits">Select Bits</label><input id="component-select-bits" type="number" min="1" max="${MAX_SELECT_BITS}" step="1">` : '') +
    (bitSelector ? `<label for="component-output-bits">Output Bits</label><input id="component-output-bits" type="number" min="1" max="${MAX_DATA_BITS}" step="1">` : '') +
    (modeProperty ? `<label for="arithmetic-mode">${modeProperty === 'numericType' ? 'Numeric Type' : 'Shift Type'}</label><select id="arithmetic-mode"></select>` : '') +
    (extender ? '<label for="component-extension-type">Extension Type</label><select id="component-extension-type"></select>' : '') +
    (n.kind === 'Flip-Flop' ? '<label for="flip-flop-type">Flip-Flop Type</label><select id="flip-flop-type"></select>' : '') +
    (addressed ? `<label for="address-bits">Address Bits</label><input id="address-bits" type="number" min="1" max="${MAX_ADDRESS_BITS}" step="1">` +
      '<button id="edit-memory" class="outline">' + icon('edit') + (n.kind === 'RAM' ? 'Edit initial contents' : 'Edit contents') + '</button>' : '') +
    (transistor ?
      '<label for="component-transistor-type">Type</label><select id="component-transistor-type">' +
      '<option value="p">P-type (on at 0)</option><option value="n">N-type (on at 1)</option></select>' +
      '<label for="component-gate-location">Gate Location</label><select id="component-gate-location">' +
      '<option value="top">Top</option><option value="bottom">Bottom</option></select>' : '') +
    (n.kind === 'Probe' ? '<p class="field-note">Follows the connected signal’s width.</p>' : '') +
    (n.kind === 'Controlled Buffer' ? '<p class="field-note">EN = 1 drives the data onto the wire. EN = 0 releases it (Z).</p>' : '') +
    (supportsInputCount(n.kind)
      ? `<label for="component-input-count">Number of Inputs</label><input id="component-input-count" type="number" min="2" max="${MAX_GATE_INPUTS}" step="1">`
      : '') +
    (n.kind === 'Input'
      ? '<label for="component-value">Input value</label><input id="component-value" autocomplete="off" spellcheck="false"><p class="field-note">Binary (0, 1, X, Z) or hex with 0x.</p>'
      : '') +
    `<label for="component-size">Size (%)</label><input id="component-size" type="number" min="${MIN_SIZE_PERCENT}" max="${MAX_SIZE_PERCENT}" step="1">` +
    '<button id="delete-component">' +
    icon('trash') +
    'Remove component</button>'
  const name = el<HTMLInputElement>('component-label'),
    width = el<HTMLInputElement>('component-width')
  displayField('component-label', n.label)
  if (n.kind === 'Tunnel') {
    name.onfocus = () => {
      const names = new Set<string>()
      for (const node of doc.nodes) {
        if (node.kind === 'Tunnel' && node.id !== n.id && node.label) names.add(node.label)
      }
      const options = document.createDocumentFragment()
      for (const label of [...names].sort()) options.append(new Option(label, label))
      el('tunnel-names').replaceChildren(options)
    }
  }
  name.onchange = () => {
    const label = n.kind === 'Tunnel' ? (name.value.trim() ? name.value : '') : name.value.trim() || n.kind
    void editCurrentDocument(async () => {
      const target = doc.nodes.find((item) => item.id === n.id)
      if (!target) return
      if (target.label === label) {
        renderProperties()
        return
      }
      const next = { ...doc, nodes: doc.nodes.map(item => item === target ? { ...target, label } : item) }
      if (target.kind === 'Tunnel') {
        await loadTopology(next)
        return
      }
      doc = next
      view.setCircuit(doc, true)
      const entry = monitor.get(target.id)
      if (entry) {
        entry.label.textContent = label
        entry.row.title = 'Inspect ' + label
      }
      refreshOscillationDescription()
      renderProperties()
    }, n.kind === 'Tunnel' ? 'topology' : 'layout')
  }
  displayField('component-width', String(n.width))
  width.disabled = n.kind === 'Clock' || n.kind === 'Probe' || n.kind === 'LED' || n.kind === 'Flip-Flop' || n.kind === 'Decoder'
  width.onchange = () => editPinConfiguration(n.id, 'width', width.valueAsNumber)
  if (modeProperty) {
    const mode = el<HTMLSelectElement>('arithmetic-mode')
    const choices = modeProperty === 'numericType' ? ['unsigned', 'signed'] as const : shiftTypes
    for (const value of choices) {
      const label = value === 'signed' ? 'Signed (two’s complement)' : (value[0].toUpperCase() + value.slice(1)).replace('-', ' ')
      mode.add(new Option(label, value))
    }
    mode.value = n[modeProperty] ?? choices[0]
    mode.onchange = () => {
      const value = choices[mode.selectedIndex]
      void editCurrentDocument(async () => {
        const target = doc.nodes.find(item => item.id === n.id)
        if (!target || target[modeProperty] === value) return
        const nodes = doc.nodes.map(item => item === target ? { ...target, [modeProperty]: value } : item)
        await loadTopology({ ...doc, nodes })
      }, 'topology')
    }
  }
  if (hasSelectBits) {
    const field = el<HTMLInputElement>('component-select-bits')
    displayField(field.id, String(n.selectBits ?? 1))
    field.onchange = () => {
      const value = field.valueAsNumber
      void editCurrentDocument(async () => {
        const next = setSelectBits(doc, n.id, value)
        if (next !== doc) await loadTopology(next)
        else renderProperties()
      }, 'topology')
    }
  }
  if (bitSelector) {
    const field = el<HTMLInputElement>('component-output-bits')
    displayField(field.id, String(n.outputBits ?? 1))
    field.onchange = () => editPinConfiguration(n.id, 'outputBits', field.valueAsNumber)
  }
  if (addressed) {
    const addressBits = el<HTMLInputElement>('address-bits')
    displayField('address-bits', String(n.addressBits ?? MEMORY_DEFAULTS.addressBits))
    addressBits.onchange = () => editPinConfiguration(n.id, 'addressBits', addressBits.valueAsNumber)
    el('edit-memory').onclick = () => void inCurrentDocument(() => {
      const target = doc.nodes.find(node => node.id === n.id)
      if (!target || !selected.has(n.id)) return
      openMemoryEditor(target, (contents, restart) => editCurrentDocument(async () => {
        const current = doc.nodes.find(node => node.id === n.id)
        if (!current) return
        const mode = restart && engineError !== undefined ? 'restart' : 'edit'
        if (JSON.stringify(current.contents ?? {}) === JSON.stringify(contents)) {
          if (mode === 'restart') await installCircuit(doc, mode)
          return
        }
        const updated: Component = { ...current, contents }
        if (!Object.keys(contents).length) delete updated.contents
        await loadTopology({ ...doc, nodes: doc.nodes.map(node => node === current ? updated : node) }, mode)
      }, 'topology'))
    })
  }
  if (n.kind === 'Flip-Flop') {
    const type = el<HTMLSelectElement>('flip-flop-type')
    for (const mode of flipFlopTypes) type.add(new Option(mode.toUpperCase(), mode))
    type.value = n.flipFlopType ?? 'd'
    type.onchange = () => {
      const mode = flipFlopTypes[type.selectedIndex]
      void editCurrentDocument(async () => {
        const target = doc.nodes.find(node => node.id === n.id)
        if (!target || mode === (target.flipFlopType ?? 'd')) return
        if ((mode === 'd' || mode === 't') && connectedInputAtOrAbove(n.id, 3) !== undefined)
          throw Error('Disconnect the second data input before changing Flip-Flop Type.')
        await loadTopology({ ...doc, nodes: doc.nodes.map(node => node === target ? { ...target, flipFlopType: mode } : node) })
      }, 'topology')
    }
  }
  if (transistor) {
    const type = el<HTMLSelectElement>('component-transistor-type')
    type.value = n.transistorType ?? TRANSISTOR_DEFAULTS.transistorType
    type.onchange = () => {
      const polarity = type.value === 'p' ? 'p' : 'n'
      void editCurrentDocument(async () => {
        const next = setTransistorType(doc, n.id, polarity)
        if (next !== doc) await loadTopology(next)
      }, 'topology')
    }
    const location = el<HTMLSelectElement>('component-gate-location')
    location.value = n.gateLocation ?? TRANSISTOR_DEFAULTS.gateLocation
    location.onchange = () => {
      const side = location.value === 'top' ? 'top' : 'bottom'
      void editCurrentDocument(() => {
        doc = setGateLocation(doc, n.id, side)
        view.setCircuit(doc, true)
        renderProperties()
      })
    }
  }
  if (extender) {
    const inputWidth = el<HTMLInputElement>('component-input-width')
    displayField('component-input-width', String(n.inputWidth ?? BIT_EXTENDER_DEFAULTS.inputWidth))
    inputWidth.onchange = () => editPinConfiguration(n.id, 'inputWidth', inputWidth.valueAsNumber)
    const mode = el<HTMLSelectElement>('component-extension-type')
    for (const type of extensionTypes) mode.add(new Option(type[0].toUpperCase() + type.slice(1), type))
    mode.value = n.extensionType ?? BIT_EXTENDER_DEFAULTS.extensionType
    mode.onchange = () => {
      const extensionType = extensionTypes[mode.selectedIndex]
      void editCurrentDocument(async () => {
        const target = doc.nodes.find(node => node.id === n.id)
        if (!target || target.extensionType === extensionType) return
        if (extensionType !== 'input' && connectedInputAtOrAbove(n.id, 1) !== undefined)
          throw Error('Disconnect the fill input before changing Extension Type.')
        const nodes = doc.nodes.map(node => node === target ? { ...node, extensionType } : node)
        await loadTopology({ ...doc, nodes })
      }, 'topology')
    }
  }
  if (supportsInputCount(n.kind)) {
    const count = el<HTMLInputElement>('component-input-count')
    displayField('component-input-count', String(n.inputCount ?? 2))
    count.onchange = () => editPinConfiguration(n.id, 'inputCount', count.valueAsNumber)
  }
  const field = el<HTMLInputElement>('component-value')
  if (field) {
    displayField('component-value', n.value!)
    field.onchange = () => {
      const raw = field.value
      void editCurrentDocument(async () => {
        const target = doc.nodes.find((item) => item.id === n.id)
        if (target?.kind === 'Input') await changeValue(target, normalizeValue(raw, target.width))
      }, { input: n.id })
    }
  }
  const size = el<HTMLInputElement>('component-size')
  displayField('component-size', String(n.sizePercent ?? 100))
  size.onchange = () => setComponentSize(n.id, size.valueAsNumber)
  panel.querySelectorAll('input').forEach((input) => {
    input.addEventListener('input', () => {
      fieldsWithDrafts.add(input)
      updateEditControls()
    })
    input.addEventListener('change', () => fieldsWithDrafts.delete(input), true)
    input.addEventListener('blur', () => {
      // Native change can be skipped if the user retyped the focus-time value.
      if (fieldsWithDrafts.has(input)) input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !isImeKey(event)) input.blur()
    })
  })
  panel.querySelectorAll('input, select').forEach(control => {
    control.addEventListener('change', () => {
      const edit = commands
      if (!edit) return
      pendingInspectorEdits.set(control, edit)
      updateEditControls()
      void edit.then(() => {
        if (pendingInspectorEdits.get(control) === edit) {
          pendingInspectorEdits.delete(control)
          if (control.isConnected) renderProperties()
          updateEditControls()
        }
      })
    })
  })
  el('delete-component').onclick = () => removeNodes(new Set([n.id]))
}

function renderMonitor() {
  const container = el('signals')
  const watched = doc.nodes.filter(n => ['Input', 'Output', 'Clock', 'Probe'].includes(n.kind))
  const ids = new Set(watched.map(n => n.id))
  for (const [id, entry] of monitor) {
    if (!ids.has(id)) {
      entry.row.remove()
      monitor.delete(id)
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
    let entry = monitor.get(id)
    if (!entry) {
      const row = document.createElement('button'), name = document.createElement('span'), output = document.createElement('code')
      row.className = 'signal-row'
      row.onclick = () => selectNodes(new Set([id]))
      output.className = 'value'
      output.dataset.signal = id
      row.append(name, output)
      entry = { row, label: name, output }
      monitor.set(id, entry)
    }
    const name = label || kind
    entry.row.title = 'Inspect ' + name
    entry.label.textContent = name
    entry.output.textContent = values[id]?.[0] ?? 'X'.repeat(width)
    if (entry.row !== next) list.insertBefore(entry.row, next)
    next = entry.row.nextElementSibling
  }
}

function refreshOscillationDescription() {
  if (lastResult?.status !== 'oscillating' || engineError !== undefined) return
  const active = new Set(lastResult.loopNodes)
  const gates = doc.nodes.filter(n => active.has(n.id))
  const selfDriven = new Set(doc.wires.filter(w => w.from.node === w.to.node &&
    (w.from.side ?? 'out') !== (w.to.side ?? 'in')).map(w => w.to.node))
  const nor = gates.find(n => n.kind === 'NOR' && selfDriven.has(n.id))
  const hint = nor && doc.nodes.some(n => n.kind === 'NOR' && n.id !== nor.id)
    ? `${nor.label || nor.kind} feeds its own input. For an SR latch, connect each NOR output to the other NOR’s input.`
    : 'Change an input to resume.'
  const description = `Oscillation detected in ${gates.map(n => n.label || n.kind).join(', ')}. ${hint}`
  const status = el('engine-status'), toast = el('toast')
  if (toast.classList.contains('error') && toast.textContent === status.title) toast.textContent = description
  status.title = description
}

function engineUnavailable(error: unknown) {
  engineError = error instanceof Error ? error.message : String(error)
  stopRunning()
  renderStatus()
  notice(engineError, true)
}

function renderStatus() {
  const oscillating = lastResult?.status === 'oscillating'
  const failed = engineError !== undefined
  setMemoryEngineUnavailable(failed)
  const badge = el('run-status')
  badge.classList.toggle('fault', failed || oscillating)
  badge.classList.toggle('running', running)
  badge.querySelector('span')!.textContent = failed ? 'Stopped' : oscillating ? 'Oscillating' : running ? 'Running' : 'Paused'
  const run = el<HTMLButtonElement>('run')
  const recover = el<HTMLButtonElement>('recover')
  run.hidden = failed
  recover.hidden = !failed
  if (failed) {
    recover.querySelector('span')!.textContent = lastResult ? 'Restart' : 'Retry'
    if (lastResult) recover.title = 'Restart from the current inputs and reset the clock and stored signals.'
    else recover.removeAttribute('title')
  }
  const action = running ? 'Pause' : 'Run'
  // Keep the pointer target attached if an edge completes while Pause is pressed.
  if (run.querySelector('span')!.textContent !== action)
    run.innerHTML = icon(running ? 'pause' : 'play', 17) + '<span>' + action + '</span>'
  el<HTMLButtonElement>('step').disabled = failed || running || !lastResult || oscillating
  run.disabled = failed || !lastResult || oscillating
  const status = el('engine-status'),
    indicator = el('engine-indicator')
  status.textContent = failed ? 'Engine unavailable' : oscillating
    ? 'Oscillation detected'
    : lastResult
      ? 'Engine ready'
      : 'Starting engine'
  if (!failed && oscillating) refreshOscillationDescription()
  else status.title = engineError ?? 'Rust simulation in a Web Worker'
  indicator.className = 'engine-indicator ' + (failed || oscillating ? 'fault' : lastResult ? 'ready' : '')
  el('edge-count').textContent = 'Edge ' + edges
}

function applyResult(result: Result) {
  if (engineError !== undefined || (lastResult?.status === 'oscillating' && result.status === 'stable')) notice('')
  engineError = undefined
  lastResult = result
  for (const id of Object.keys(result.changes)) {
    const pins = result.changes[id]
    values[id] = pins
    const display = monitor.get(id)?.output
    if (display) display.textContent = pins[0]
  }
  const signal = el<HTMLOutputElement>('component-signal')
  const inspected = signal.dataset.node
  if (inspected && Object.hasOwn(result.changes, inspected))
    signal.value = values[inspected][Number(signal.dataset.pin)]
  edges += result.edgesAdvanced
  if (result.status === 'oscillating') stopRunning()
  view.setValues(values, result.loopNodes)
  renderStatus()
  if (result.status === 'oscillating') notice(el('engine-status').title, true)
}

async function changeValue(n: Component, value: string) {
  if (n.value !== value) {
    const reply = await simulation.send({ op: 'input', node: n.id, value })
    doc = { ...doc, nodes: doc.nodes.map(item => item === n ? { ...n, value } : item) }
    applyResult(reply)
  }
  if (selected.size === 1 && selected.has(n.id)) displayField('component-value', value)
}

// Commit the editor document only after the Worker has prepared and settled
// its candidate. The old document and simulator survive malformed imports.
function loadTopology(next: CircuitDocument, mode: 'edit' | 'restart' = 'edit') {
  const prepared = prepareDocument(next)
  const checked = prepared.document
  // Internal edits already contain validated positions and routes. Share their
  // records across history and keep the validator's inferred Probe widths.
  checked.nodes = next.nodes.map((node, i) => node.width === checked.nodes[i].width ? node : checked.nodes[i])
  checked.wires = next.wires
  return installPreparedCircuit(prepared, mode)
}

function installCircuit(document: CircuitDocument, mode: 'initial' | 'edit' | 'restart') {
  const wireSources = new Map<string, Endpoint>()
  return installPreparedCircuit({ document, wireSources, circuit: topology(document, wireSources) }, mode)
}

async function installPreparedCircuit(
  { document: checked, wireSources: nextWireSources, circuit }: ReturnType<typeof prepareDocument>,
  mode: 'initial' | 'open' | 'edit' | 'restart',
) {
  let result: Result
  try {
    result = await simulation.send({ op: mode === 'edit' && lastResult ? 'edit' : 'load', circuit })
  } catch (error) {
    if (!lastResult && mode === 'open') pendingOpen = checked
    if (!lastResult || mode === 'restart') engineUnavailable(error)
    throw error
  }
  pendingOpen = undefined
  if (mode !== 'edit') {
    stopRunning()
    edges = 0
  }
  if (mode === 'open') {
    documentGeneration.closed = { doc, selection: commandSelection }
    monitor.clear()
    el('signals').replaceChildren()
    selected = new Set()
    commandSelection = selected
    closeCanvasMenu()
    if (rename.open) rename.close('cancel')
    if (memoryDialog.open) memoryDialog.close()
  }
  doc = checked
  wireSources = nextWireSources
  values = Object.create(null)
  displayDocument(mode !== 'open')
  // Removing a focused inspector field can synchronously commit its draft.
  // Keep those change handlers in the outgoing document until its controls are gone.
  if (mode === 'open') documentGeneration = {}
  applyResult(result)
  if (mode === 'initial' || mode === 'open') {
    edits.length = 0
    editIndex = 0
    savedDocument = doc
    updateEditControls()
  }
}

function displayDocument(preserveInteraction: boolean) {
  view.setCircuit(doc, preserveInteraction, wireSources)
  view.setSelection(selected)
  el('empty').hidden = !!doc.nodes.length || tool !== 'select'
  el('project-title').textContent = doc.name
  el('counts').textContent =
    doc.nodes.length +
    ' component' +
    (doc.nodes.length === 1 ? '' : 's') +
    ' · ' +
    doc.wires.length +
    ' wire' +
    (doc.wires.length === 1 ? '' : 's')
  renderMonitor()
  renderProperties()
}

function removeNodes(ids?: ReadonlySet<string>) {
  void editCurrentDocument(async () => {
    const removing = ids ?? commandSelection
    const nodes = doc.nodes.filter((node) => !removing.has(node.id))
    if (nodes.length === doc.nodes.length) return
    const wires = doc.wires.filter((wire) => !removing.has(wire.from.node) && !removing.has(wire.to.node))
    await loadTopology({ ...doc, nodes, wires })
    commandSelection = new Set([...commandSelection].filter(id => !removing.has(id)))
    setSelection(new Set([...selected].filter((id) => !removing.has(id))))
  }, 'topology')
}

function stopRunning() {
  running = false
  runGeneration++
  clearTimeout(timer)
}
async function step(count = 1) {
  const result = await simulation.send({ op: 'step', edges: count })
  applyResult(result)
  return result.edgesAdvanced
}
function scheduleEdges(generation: number, nextAt?: number) {
  if (!running || generation !== runGeneration) return
  const rate = Number(el<HTMLSelectElement>('speed').value)
  const period = 1000 / rate
  // Refresh roughly once per display frame. An odd batch lets a plain clock
  // visibly alternate even when we sample its level only once per batch.
  const limit = Math.min(MAX_STEP_EDGES, Math.ceil(rate / 60))
  const batch = limit % 2 === 0 ? limit - 1 : limit
  const interval = batch * period
  const deadline = nextAt ?? performance.now() + interval
  timer = window.setTimeout(() => {
    void inCurrentDocument(async () => {
      if (!running || generation !== runGeneration) return
      const started = performance.now()
      try {
        const advanced = await step(batch)
        // Carry fractional deadlines across timer callbacks. Discard long
        // pauses (e.g. a background tab), and pace by the work actually done.
        const anchor = started - deadline >= interval ? started : deadline
        scheduleEdges(generation, anchor + advanced * period)
      } catch (error) {
        stopRunning()
        renderStatus()
        throw error
      }
    })
  }, Math.max(0, Math.ceil(deadline - performance.now())))
}
el('recover').onclick = () => {
  void inCurrentDocument(async () => {
    if (engineError === undefined) return
    if (pendingOpen) await openCircuit(pendingOpen)
    else await installCircuit(doc, 'restart')
  })
}
function startRunning() {
  if (running || engineError !== undefined || lastResult?.status !== 'stable') return
  running = true
  scheduleEdges(++runGeneration)
  renderStatus()
}
onInspectorAction(el('run'), drafts => {
  if (running) {
    stopRunning()
    renderStatus()
  } else if (!drafts.length) startRunning()
  else {
    const generation = runGeneration
    void inCurrentDocument(async () => {
      if (!(await Promise.all(drafts)).includes(false) && generation === runGeneration) startRunning()
    })
  }
})
onInspectorAction(el('step'), drafts => {
  void inCurrentDocument(async () => {
    if (!(await Promise.all(drafts)).includes(false)) await step()
  })
})
el('speed').onchange = () => {
  if (running) {
    clearTimeout(timer)
    scheduleEdges(++runGeneration)
  }
}

async function openCircuit(next: unknown) {
  // Validate before asking to discard or changing execution state.
  const prepared = prepareDocument(next)
  if (doc !== savedDocument && !window.confirm('Replace this circuit? Save it first to keep your edits.')) return
  await installPreparedCircuit(prepared, 'open')
  chooseTool('select')
  view.fit()
}

// Some activations keep focus in the inspector. Queue its edit before the
// replacement so the unsaved-changes check sees the same revision as Save.
function requestOpen(read: () => unknown) {
  commitInspectorDraft()
  void enqueue(async () => openCircuit(await read()))
}

el('open').onclick = () => el<HTMLInputElement>('file').click()
el<HTMLInputElement>('file').onchange = (event) => {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0]
  input.value = ''
  if (file)
    requestOpen(async () => {
      try {
        return JSON.parse(await file.text())
      } catch {
        throw Error('Could not read this file as circuit JSON.')
      }
    })
}
function commitInspectorDraft() {
  const field = document.activeElement
  if (!(field instanceof HTMLInputElement) || !fieldsWithDrafts.has(field)) return
  field.blur()
}
function captureInspectorEdits() {
  commitInspectorDraft()
  return [...pendingInspectorEdits.values()]
}
function onInspectorAction(button: HTMLElement, action: (drafts: Promise<boolean>[]) => void) {
  let pressedDrafts: Promise<boolean>[] = []
  // A toolbar press blurs the inspector, and its validation may finish before click.
  button.onmousedown = event => {
    if (event.button === 0) pressedDrafts = captureInspectorEdits()
  }
  button.onclick = event => {
    const drafts = [...(event.detail ? pressedDrafts : []), ...captureInspectorEdits()]
    pressedDrafts = []
    action(drafts)
  }
}
onInspectorAction(el('save'), drafts => {
  const generation = documentGeneration
  void enqueue(async () => {
    if ((await Promise.all(drafts)).includes(false)) return
    // An open may finish before this download, after earlier edits to the visible file.
    const circuit = generation.closed?.doc ?? doc
    const link = document.createElement('a')
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(circuit, null, 2)], { type: 'application/json' }),
    )
    link.download = (circuit.name.replace(/[^\p{L}\p{N}_. -]/gu, '').trim() || 'circuit') + '.logic.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    if (generation === documentGeneration) savedDocument = circuit
    notice('Circuit saved.')
  })
})
el('new').onclick = () => requestOpen(emptyCircuit)
const menu = el('example-menu')
const examples = el('examples')
function showMenu(open: boolean) {
  menu.hidden = !open
  examples.setAttribute('aria-expanded', String(open))
}
examples.onclick = () => showMenu(menu.hidden)
function dismissExamplesOutside(e: Event) {
  if (!(e.target as HTMLElement).closest('#example-menu,#examples')) showMenu(false)
}
document.addEventListener('pointerdown', dismissExamplesOutside)
document.addEventListener('focusin', dismissExamplesOutside)
for (const surface of [examples, menu]) {
  surface.addEventListener('keydown', event => {
    if (menu.hidden) return
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      showMenu(false)
      examples.focus()
    }
  })
}
menu.querySelectorAll<HTMLElement>('[data-example]').forEach((button) => {
  button.onclick = () => {
    showMenu(false)
    examples.focus()
    const example = exampleDocument(button.dataset.example)
    if (example) requestOpen(() => example)
  }
})
const rename = el<HTMLDialogElement>('rename-dialog')
window.addEventListener('beforeunload', event => {
  const words = el<HTMLTextAreaElement>('memory-words')
  const renamed = rename.open && el<HTMLInputElement>('circuit-name').value.trim() !== doc.name
  if (doc === savedDocument && !pendingChanges && !hasInspectorDraft() && !renamed &&
    !(memoryDialog.open && words.value !== words.defaultValue)) return
  event.preventDefault()
  event.returnValue = true
})
for (const dialog of [rename, memoryDialog]) {
  dialog.addEventListener('keydown', event => {
    if (isImeKey(event) && (event.key === 'Escape' || (dialog === rename && event.key === 'Enter')))
      event.preventDefault()
  })
}
rename.querySelector('[value="cancel"]')!.addEventListener('click', () => rename.close())
el('rename').onclick = () => {
  el<HTMLInputElement>('circuit-name').value = doc.name
  rename.returnValue = ''
  rename.showModal()
  el<HTMLInputElement>('circuit-name').select()
}
rename.querySelector('form')!.onsubmit = () => {
  const name = el<HTMLInputElement>('circuit-name').value.trim()
  if (name)
    void editCurrentDocument(() => {
      if (doc.name === name) return
      doc = { ...doc, name }
      el('project-title').textContent = name
    })
}
el('search').oninput = renderPalette
el('place-input').onclick = () => chooseTool('Input')
document.querySelectorAll<HTMLElement>('[data-tool]').forEach((button) => {
  button.onclick = () => chooseTool(button.dataset.tool as typeof tool)
})
el('zoom-out').onclick = () => view.zoomBy(1 / 1.25)
el('zoom-in').onclick = () => view.zoomBy(1.25)
el('fit').onclick = () => view.fit()
const showPinWidths = el<HTMLInputElement>('show-pin-widths')
const pinWidthsKey = 'logicbench.showPinWidths'
try {
  showPinWidths.checked = localStorage.getItem(pinWidthsKey) !== 'false'
} catch { /* The checkbox still works when browser storage is unavailable. */ }
view.setShowPinWidths(showPinWidths.checked)
showPinWidths.onchange = () => {
  view.setShowPinWidths(showPinWidths.checked)
  try {
    localStorage.setItem(pinWidthsKey, String(showPinWidths.checked))
  } catch { /* Keep the preference for this session. */ }
}
const drawerSides = ['library', 'inspector'] as const
function setDrawer(open: typeof drawerSides[number] | null) {
  for (const side of drawerSides) {
    el(side).classList.toggle('drawer', side === open)
    el('show-' + side).setAttribute('aria-expanded', String(side === open))
  }
}
for (const side of drawerSides) {
  const trigger = el('show-' + side)
  const close = el(side).querySelector<HTMLButtonElement>('[data-close]')!
  trigger.onclick = () => {
    const opening = !el(side).classList.contains('drawer')
    setDrawer(opening ? side : null)
    if (opening) close.focus()
  }
  const dismiss = () => {
    setDrawer(null)
    trigger.focus()
  }
  close.onclick = dismiss
  el(side).addEventListener('keydown', event => {
    if (event.key === 'Escape' && !isImeKey(event) && el(side).classList.contains('drawer') && trigger.getClientRects().length) {
      event.preventDefault()
      dismiss()
    }
  })
}
window.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || rename.open || memoryDialog.open || event.altKey) return
  const target = event.target as HTMLElement
  if (target.closest('input:not([type="checkbox"]),textarea,[contenteditable="true"]')) return
  // Prefer the printed shortcut on Latin layouts (e.g. QWERTZ). An IME
  // or non-Latin layout can report a jamo or "Process" for that letter.
  const localizedLetter = /^\p{Letter}$/u.test(event.key) && !/^[a-z]$/i.test(event.key)
  const useKeyPosition = localizedLetter || event.key === 'Process' || event.key === 'Unidentified'
  const key = (useKeyPosition && /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : event.key).toLowerCase()
  const modifier = event.ctrlKey || event.metaKey
  const historyShortcut = modifier && (key === 'z' || (key === 'y' && !event.shiftKey))
  if (target.closest('select') && !historyShortcut) return
  const mayHaveSelection = selected.size > 0 || commands !== undefined
  const menu = el('canvas-menu')
  if (!menu.hidden && key !== 'shift' && key !== 'control' && key !== 'meta') {
    const pasteHere = modifier && key === 'v' && !event.shiftKey
      ? menu.querySelector<HTMLButtonElement>('[aria-label="Paste"]:enabled') : null
    if (pasteHere) {
      event.preventDefault()
      pasteHere.click()
      return
    }
    closeCanvasMenu(true)
  }
  if (modifier) {
    if (historyShortcut) {
      event.preventDefault()
      if (key === 'z' && !event.shiftKey) void undoEdit()
      else void redoEdit()
    } else if (key === 'c' && !event.shiftKey && mayHaveSelection && !window.getSelection()?.toString()) {
      event.preventDefault()
      copySelection()
    } else if (key === 'v' && !event.shiftKey) {
      event.preventDefault()
      pasteSelection()
    } else if (key === 'a' && !event.shiftKey && (doc.nodes.length || commands)) {
      event.preventDefault()
      selectAll()
    }
    return
  }
  switch (key) {
    case 'r':
      if (mayHaveSelection) {
        event.preventDefault()
        rotateSelection(event.shiftKey ? -90 : 90)
      }
      break
    case 'v':
      chooseTool('select')
      break
    case 'w':
      chooseTool('wire')
      break
    case 'h':
      chooseTool('pan')
      break
    case 'f':
      view.fit()
      break
    case '/':
      event.preventDefault()
      if (!el('search').getClientRects().length) setDrawer('library')
      el<HTMLInputElement>('search').focus()
      break
    case 'escape':
      showMenu(false)
      if (tool === 'wire') {
        view.setTool('wire')
        notice('')
      } else chooseTool('select')
      break
    case 'delete':
    case 'backspace':
      if (view.deleteSelectedWire()) event.preventDefault()
      else if (mayHaveSelection) {
        event.preventDefault()
        removeNodes()
      }
  }
})

function selectAll() {
  chooseTool('select')
  selectNodes(new Set(doc.nodes.map(node => node.id)), true)
  view.focusForEditing()
}

function rotateSelection(degrees: 90 | -90) {
  if (selected.size) chooseTool('select')
  void editCurrentDocument(() => {
    if (!commandSelection.size) return
    doc = rotateComponents(doc, commandSelection, degrees)
    view.setCircuit(doc, true)
    renderProperties()
  })
}

function copySelection() {
  const generation = documentGeneration
  const request = enqueue(() => {
    const source = generation.closed?.doc ?? doc
    const ids = generation.closed?.selection ?? commandSelection
    if (!ids.size) return
    const nodes = source.nodes.filter(n => ids.has(n.id))
    if (nodes.length !== ids.size) return
    const wires = source.wires.filter(w => ids.has(w.from.node) && ids.has(w.to.node))
    const origin = { x: nodes[0].x, y: nodes[0].y }
    for (const n of nodes) {
      origin.x = Math.min(origin.x, n.x)
      origin.y = Math.min(origin.y, n.y)
    }
    clipboard = { nodes, wires, origin, lastPaste: origin }
    notice(nodes.length === 1 ? 'Component copied.' : nodes.length + ' components copied.')
  })
  pendingCopy = request
  void request.then(() => { if (pendingCopy === request) pendingCopy = undefined })
}

function pasteSelection(at?: Point) {
  if (!pendingCopy && !clipboard) return
  insertComponents(async () => {
    const contents = clipboard
    if (!contents) return
    const copies = new Map(contents.nodes.map(node => [node.id, newComponentId()]))
    const target = at ?? view.keyboardPasteAnchor(contents.nodes, contents.origin, contents.lastPaste)
    const labels = existingLabels()
    const nextSuffix = new Map<string, number>()
    const place = (point: Point) => rebasePoint(point, contents.origin, target)
    const nodes = contents.nodes.map(n => ({
      ...n, ...place(n), id: copies.get(n.id)!,
      label: n.kind === 'Tunnel' ? n.label : availableLabel(n.label || n.kind, labels, nextSuffix),
    }))
    const wires = contents.wires.map(w => ({
      from: { ...w.from, node: copies.get(w.from.node)! }, to: { ...w.to, node: copies.get(w.to.node)! },
      points: w.points.map(place),
    }))
    await loadTopology({ ...doc, nodes: [...doc.nodes, ...nodes], wires: [...doc.wires, ...wires] })
    contents.lastPaste = target
    return new Set(copies.values())
  })
}

const modKey = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'
function updateEditControls() {
  el<HTMLButtonElement>('undo').disabled = !canUndo()
  el<HTMLButtonElement>('redo').disabled = !canRedo()
  el<HTMLButtonElement>('rotate').disabled = !selected.size
  for (const action of ['Undo', 'Redo']) {
    const entry = el('canvas-menu').querySelector<HTMLButtonElement>(`[aria-label="${action}"]`)
    if (entry) entry.disabled = action === 'Undo' ? !canUndo() : !canRedo()
  }
}

function showCanvasActions(client: Point, target: CanvasMenuTarget) {
  chooseTool('select')
  const actions: MenuAction[] = []
  if (target.kind === 'components') {
    actions.push(
      { label: 'Rotate clockwise', icon: 'rotate', shortcut: 'R', run: () => rotateSelection(90) },
      { label: 'Rotate counterclockwise', icon: 'rotateBack', shortcut: 'Shift+R', run: () => rotateSelection(-90) },
      { label: 'Copy', icon: 'copy', shortcut: modKey + 'C', run: copySelection },
      { label: 'Delete', icon: 'trash', shortcut: 'Del', run: () => removeNodes(selected) },
    )
    if (target.addProbe) actions.push({ label: 'Add probe', icon: 'Probe', run: target.addProbe })
  } else if (target.kind === 'wire') {
    actions.push({ label: 'Add probe', icon: 'Probe', run: target.addProbe },
      { label: 'Delete wire', icon: 'trash', shortcut: 'Del', run: target.remove })
  } else {
    actions.push({ label: 'Paste', icon: 'paste', shortcut: modKey + 'V', run: () => pasteSelection(target.point), disabled: !pendingCopy && !clipboard },
      { label: 'Place input', icon: 'Input', run: target.placeInput },
      { label: 'Select all', icon: 'select', shortcut: modKey + 'A', run: selectAll, disabled: !doc.nodes.length },
      { label: 'Fit circuit', icon: 'fit', shortcut: 'F', run: () => view.fit(), disabled: !doc.nodes.length })
  }
  openCanvasMenu(client, [actions, [
    { label: 'Undo', icon: 'undo', shortcut: modKey + 'Z', run: undoEdit, disabled: !canUndo() },
    { label: 'Redo', icon: 'redo', shortcut: modKey + 'Shift+Z', run: redoEdit, disabled: !canRedo() },
  ]])
}

onInspectorAction(el('undo'), drafts => travelHistory(-1, drafts))
onInspectorAction(el('redo'), drafts => travelHistory(1, drafts))
el('undo').title = 'Undo (' + modKey + 'Z)'
el('redo').title = 'Redo (' + modKey + 'Shift+Z)'
el('rotate').onclick = event => rotateSelection(event.shiftKey ? -90 : 90)
updateEditControls()
el('component-count').textContent = String(kinds.length)
renderPalette()
renderStatus()
renderProperties()
renderMonitor()
const initialExample = exampleDocument(new URLSearchParams(location.search).get('example'))
void enqueue(() => initialExample ? openCircuit(initialExample) : installCircuit(doc, 'initial'))
