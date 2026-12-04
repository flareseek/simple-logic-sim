import { icon } from '../icons'
import {
  BIT_EXTENDER_DEFAULTS, configureExtension, configureFlipFlop, configurePins, extensionTypes, flipFlopTypes, hasMemoryContents, MAX_ADDRESS_BITS, MAX_DATA_BITS, MAX_GATE_INPUTS,
  MAX_SELECT_BITS, MAX_SIZE_PERCENT, MEMORY_DEFAULTS, MIN_SIZE_PERCENT, partPorts, propertyDefaults, replaceComponent, setSelectBits, setTransistorType,
  shiftTypes, supportsInputCount, supportsSelectBits, TRANSISTOR_DEFAULTS,
  type Annotation, type CircuitDocument, type Component, type GateLocation,
} from '../model'
import { el, isImeKey } from './dom'

type Field = HTMLInputElement | HTMLSelectElement
type Refresh = (node: Component) => void

function showsDefaultValue(field: HTMLInputElement) {
  // Single-line inputs strip line breaks on display. Imported labels can retain them in defaultValue.
  return field.value === field.defaultValue.replace(/[\r\n]/g, '')
}

interface InspectorActions {
  nested(): boolean
  getDocument(): CircuitDocument
  pendingCommand(): Promise<boolean> | undefined
  updateEditControls(): void
  refresh(): void
  remove(ids?: ReadonlySet<string>): void
  rename(node: Component, value: string): void
  resize(id: string, percent: number): void
  input(id: string, value: string): void
  editMemory(id: string): void
  editText(id: string): void
  openPart(id: string): void
  savePart(id: string): void
  updatePart(id: string): void
  importRom(id: string): void
  moveGate(id: string, side: GateLocation): void
  editTopology(id: string, update: (doc: CircuitDocument, node: Component) => CircuitDocument): void
}

export class ComponentInspector {
  private selectionKey = ''
  private refreshFields?: Refresh
  private drafts = new WeakSet<HTMLInputElement>()
  private pending = new Map<Field, Promise<boolean>>()

  constructor(private actions: InspectorActions, private captureBoardDraft: () => Promise<boolean> | undefined) {}

  hasDraft() {
    const field = document.activeElement
    return field instanceof HTMLInputElement && this.drafts.has(field) && !showsDefaultValue(field)
  }

  hasPendingEdits() {
    return this.pending.size > 0 || this.hasDraft()
  }

  commitDraft() {
    const field = document.activeElement
    if (field instanceof HTMLInputElement && this.drafts.has(field)) field.blur()
  }

  captureEdits() {
    this.commitDraft()
    const edits = [...this.pending.values()]
    const boardDraft = this.captureBoardDraft()
    if (boardDraft) edits.push(boardDraft)
    return edits
  }

  onToolbarAction(button: HTMLElement, action: (drafts: Promise<boolean>[]) => void) {
    let pressedDrafts: Promise<boolean>[] = []
    // A toolbar press blurs the inspector, and validation may finish before click.
    button.onmousedown = event => {
      if (event.button === 0) pressedDrafts = this.captureEdits()
    }
    button.onclick = event => {
      const drafts = [...(event.detail ? pressedDrafts : []), ...this.captureEdits()]
      pressedDrafts = []
      action(drafts)
    }
  }

  setInputValue(value: string) {
    this.displayValue(el<Field>('component-value'), value)
  }

  private displayValue(field: Field, value: string) {
    // Preserve text typed while a Worker reply is pending.
    if (this.pending.has(field)) return
    if (field instanceof HTMLInputElement) {
      if (field.defaultValue !== value) field.defaultValue = value
      if (this.drafts.has(field)) return
    }
    if (field.value !== value) field.value = value
  }

  private watchDrafts(panel: HTMLElement) {
    for (const input of panel.querySelectorAll('input')) {
      input.addEventListener('input', () => {
        this.drafts.add(input)
        this.actions.updateEditControls()
      })
      input.addEventListener('change', () => this.drafts.delete(input), true)
      input.addEventListener('blur', () => {
        // Native change can be skipped if the user retyped the focus-time value.
        if (this.drafts.has(input)) input.dispatchEvent(new Event('change', { bubbles: true }))
      })
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !isImeKey(event)) input.blur()
      })
    }
    for (const field of panel.querySelectorAll<Field>('input, select')) {
      field.addEventListener('change', () => {
        const edit = this.actions.pendingCommand()
        if (!edit) return
        this.pending.set(field, edit)
        this.actions.updateEditControls()
        void edit.then(() => {
          if (this.pending.get(field) !== edit) return
          this.pending.delete(field)
          if (field.isConnected) this.actions.refresh()
          this.actions.updateEditControls()
        })
      })
    }
  }

  render(node: Component | undefined, selectedCount: number, drawing?: Annotation) {
    const singleDrawing = selectedCount === 1 ? drawing : undefined
    const key = JSON.stringify(node ? [node.id, node.kind, node.partId, node.kind === 'Input' && this.actions.nested()]
      : singleDrawing ? [singleDrawing.id, singleDrawing.kind] : [selectedCount, !!drawing])
    if (key === this.selectionKey) {
      if (node) this.refreshFields?.(node)
      return
    }
    this.selectionKey = key
    this.refreshFields = undefined
    const panel = el('properties')
    if (node) {
      this.refreshFields = mountComponentFields(panel, node, this.actions, (field, value) => this.displayValue(field, value))
      this.refreshFields(node)
      this.watchDrafts(panel)
    } else if (singleDrawing) {
      const { id, kind } = singleDrawing
      const title = { rectangle: 'Rectangle', line: 'Line', text: 'Text' }[kind]
      panel.innerHTML = '<div class="selection-title"><i>' + icon(kind, 24) + '</i><h3></h3></div>'
      panel.querySelector('h3')!.textContent = title
      if (kind === 'text') {
        const edit = document.createElement('button')
        edit.id = 'edit-annotation-text'
        edit.className = 'outline'
        edit.innerHTML = icon('edit') + 'Edit text'
        edit.onclick = () => this.actions.editText(id)
        const row = document.createElement('div')
        row.append(edit)
        panel.append(row)
      }
      appendRemoveButton(panel, 'Remove ' + kind, () => this.actions.remove(new Set([id])))
    } else if (selectedCount > 1) {
      const noun = drawing ? 'item' : 'component'
      panel.innerHTML =
        '<div class="no-selection"><i>' + icon('select', 24) + '</i><h3></h3><p>Drag a selected ' + noun + ' to move the group.</p></div>'
      panel.querySelector('h3')!.textContent = selectedCount + ' ' + noun + 's selected'
      appendRemoveButton(panel, 'Remove selected ' + noun + 's', () => this.actions.remove())
    } else {
      panel.innerHTML =
        '<div class="no-selection"><i>' + icon('target', 24) +
        '</i><h3>No selection</h3><p>Click a component or drawing to select it, or drag on the grid to select a group.</p></div>'
    }
  }
}

function appendRemoveButton(panel: HTMLElement, label: string, onRemove: () => void) {
  const remove = document.createElement('button')
  remove.id = 'delete-component'
  remove.innerHTML = icon('trash')
  remove.append(label)
  remove.onclick = onRemove
  panel.append(remove)
}

function mountComponentFields(
  panel: HTMLElement,
  node: Component,
  actions: InspectorActions,
  display: (field: Field, value: string) => void,
): Refresh {
  const { id, kind } = node
  const refresh: Refresh[] = []
  const partIcon = (n: Component) => icon(n.kind === 'Transistor' && n.transistorType === 'n' ? 'NMOS' : n.kind, 24)
  panel.innerHTML = '<div class="selection-title"><i>' + partIcon(node) +
    '</i><div><h3>' + kind + '</h3><small></small></div></div>'
  const detail = panel.querySelector('small')!
  refresh.push(n => { detail.textContent = kind === 'Subcircuit'
    ? actions.getDocument().parts?.find(p => p.id === n.partId)?.circuit.name ?? ''
    : n.width + '-bit component' })
  if (kind === 'Transistor') {
    const symbol = panel.querySelector('.selection-title > i')!
    refresh.push(n => { symbol.innerHTML = partIcon(n) })
  }

  function addField(field: Field, id: string, label: string, read: (n: Component) => string | number) {
    const caption = document.createElement('label')
    caption.htmlFor = field.id = id
    caption.textContent = label
    panel.append(caption, field)
    refresh.push(n => display(field, String(read(n))))
  }
  function numberField(
    id: string, label: string, min: number, max: number, read: (n: Component) => number, change: (value: number) => void,
  ) {
    const field = document.createElement('input')
    field.type = 'number'
    field.min = String(min)
    field.max = String(max)
    field.step = '1'
    field.onchange = () => change(field.valueAsNumber)
    addField(field, id, label, read)
    return field
  }
  function choice<T extends string>(
    id: string, label: string, options: readonly T[], describe: (value: T) => string,
    read: (n: Component) => T, change: (value: T) => void,
  ) {
    const field = document.createElement('select')
    for (const value of options) field.add(new Option(describe(value), value))
    field.onchange = () => change(options[field.selectedIndex])
    addField(field, id, label, read)
  }
  function note(text: string) {
    const note = document.createElement('p')
    note.className = 'field-note'
    note.textContent = text
    panel.append(note)
    return note
  }
  const edit = (update: (doc: CircuitDocument, node: Component) => CircuitDocument) => actions.editTopology(id, update)
  const titleCase = (value: string) => (value[0].toUpperCase() + value.slice(1)).replace('-', ' ')

  const name = document.createElement('input')
  name.maxLength = 120
  addField(name, 'component-label', 'Label', n => n.label)
  name.onchange = () => actions.rename(node, showsDefaultValue(name) ? name.defaultValue : name.value)
  if (kind === 'Tunnel') {
    const names = document.createElement('datalist')
    names.id = 'tunnel-names'
    panel.append(names)
    name.setAttribute('list', names.id)
    const hint = note('Tunnels with the same label and Data Bits share a signal. Labels are case-sensitive.')
    hint.id = 'tunnel-hint'
    name.setAttribute('aria-describedby', hint.id)
    name.onfocus = () => {
      const labels = actions.getDocument().nodes
        .filter(n => n.kind === 'Tunnel' && n.id !== id && n.label)
        .map(n => n.label)
      const options = document.createDocumentFragment()
      for (const label of [...new Set(labels)].sort()) options.append(new Option(label, label))
      names.replaceChildren(options)
    }
  }
  if (kind === 'Bit Extender') {
    numberField('component-input-width', 'Input Bits', 1, MAX_DATA_BITS,
      n => n.inputWidth ?? BIT_EXTENDER_DEFAULTS.inputWidth, value => edit((doc, n) => configurePins(doc, n, 'inputWidth', value)))
  }
  if (kind === 'Subcircuit') {
    const list = document.createElement('ul')
    list.className = 'part-ports'
    panel.append(list)
    let previous: Component[typeof partPorts]
    refresh.push(n => {
      const ports = n[partPorts]
      if (ports === previous || !ports) return
      previous = ports
      list.replaceChildren()
      for (const side of ['in', 'out'] as const) for (const port of ports[side]) {
        const row = document.createElement('li')
        row.textContent = `${side === 'in' ? 'Input' : 'Output'} · ${port.label} · ${port.width}b`
        list.append(row)
      }
    })
    const buttons = document.createElement('div')
    buttons.className = 'part-actions'
    for (const [label, action] of [
      ['Edit subcircuit', () => actions.openPart(id)],
      ['Save part source', () => actions.savePart(node.partId!)],
      ['Update all instances', () => actions.updatePart(node.partId!)],
    ] as const) {
      const button = document.createElement('button')
      button.className = 'outline'
      button.textContent = label
      button.onclick = action
      buttons.append(button)
    }
    panel.append(buttons)
  } else {
    const width = numberField('component-width', kind === 'Bit Extender' ? 'Output Bits' : 'Data Bits', 1, MAX_DATA_BITS,
      n => n.width, value => edit((doc, n) => configurePins(doc, n, 'width', value)))
    width.disabled = ['Clock', 'Switch', 'Probe', 'LED', 'Flip-Flop', 'Decoder'].includes(kind)
  }
  if (supportsSelectBits(kind)) {
    numberField('component-select-bits', 'Select Bits', 1, MAX_SELECT_BITS,
      n => n.selectBits ?? propertyDefaults.selectBits, value => edit(doc => setSelectBits(doc, id, value)))
  }
  if (kind === 'Bit Selector') {
    numberField('component-output-bits', 'Output Bits', 1, MAX_DATA_BITS,
      n => n.outputBits ?? propertyDefaults.outputBits, value => edit((doc, n) => configurePins(doc, n, 'outputBits', value)))
  }
  if (kind === 'Comparator') {
    choice('arithmetic-mode', 'Numeric Type', ['unsigned', 'signed'] as const,
      value => value === 'signed' ? 'Signed (two’s complement)' : 'Unsigned', n => n.numericType ?? propertyDefaults.numericType,
      value => edit((doc, n) => n.numericType === value ? doc : replaceComponent(doc, n, { ...n, numericType: value })))
  }
  if (kind === 'Shifter') {
    choice('arithmetic-mode', 'Shift Type', shiftTypes, titleCase, n => n.shiftType ?? propertyDefaults.shiftType,
      value => edit((doc, n) => n.shiftType === value ? doc : replaceComponent(doc, n, { ...n, shiftType: value })))
  }
  if (kind === 'Bit Extender') {
    choice('component-extension-type', 'Extension Type', extensionTypes, titleCase,
      n => n.extensionType ?? BIT_EXTENDER_DEFAULTS.extensionType, value => edit((doc, n) => configureExtension(doc, n, value)))
  }
  if (kind === 'Flip-Flop') {
    choice('flip-flop-type', 'Flip-Flop Type', flipFlopTypes, value => value.toUpperCase(),
      n => n.flipFlopType ?? propertyDefaults.flipFlopType, value => edit((doc, n) => configureFlipFlop(doc, n, value)))
  }
  if (hasMemoryContents(kind)) {
    numberField('address-bits', 'Address Bits', 1, MAX_ADDRESS_BITS, n => n.addressBits ?? MEMORY_DEFAULTS.addressBits,
      value => edit((doc, n) => configurePins(doc, n, 'addressBits', value)))
    const memory = document.createElement('button')
    memory.id = 'edit-memory'
    memory.className = 'outline'
    memory.innerHTML = icon('edit') + (kind === 'RAM' ? 'Edit initial contents' : 'Edit contents')
    memory.onclick = () => actions.editMemory(id)
    panel.append(memory)
  }
  if (kind === 'ROM' || kind === 'Subcircuit') {
    const load = document.createElement('button')
    load.className = 'outline import-rom'
    load.innerHTML = icon('open') + 'Import ROM image'
    load.onclick = () => actions.importRom(id)
    panel.append(load)
  }
  if (kind === 'Transistor') {
    choice('component-transistor-type', 'Type', ['p', 'n'] as const,
      value => value === 'p' ? 'P-type (on at 0)' : 'N-type (on at 1)',
      n => n.transistorType ?? TRANSISTOR_DEFAULTS.transistorType, value => edit(doc => setTransistorType(doc, id, value)))
    choice('component-gate-location', 'Gate Location', ['top', 'bottom'] as const, titleCase,
      n => n.gateLocation ?? TRANSISTOR_DEFAULTS.gateLocation, value => actions.moveGate(id, value))
  }
  if (kind === 'Probe') note('Follows the connected signal’s width.')
  if (kind === 'Controlled Buffer') note('EN = 1 drives the data onto the wire. EN = 0 releases it (Z).')
  if (supportsInputCount(kind)) {
    numberField('component-input-count', 'Number of Inputs', 2, MAX_GATE_INPUTS, n => n.inputCount ?? propertyDefaults.inputCount,
      value => edit((doc, n) => configurePins(doc, n, 'inputCount', value)))
  }
  if (kind === 'Switch') {
    choice('component-value', 'Switch position', ['0', '1'], v => v === '0' ? 'Off (0)' : 'On (1)',
      n => n.value === '1' ? '1' : '0', v => actions.input(id, v))
  } else if (kind === 'Input') {
    const value = document.createElement('input')
    value.autocomplete = 'off'
    value.spellcheck = false
    if (actions.nested()) {
      note('This input is driven by the parent circuit. Its live value appears in the signal monitor.')
    } else {
      addField(value, 'component-value', 'Input value', n => n.value!)
      value.onchange = () => actions.input(id, value.value)
      note('Binary (0, 1, X, Z) or hex with 0x.')
    }
  }
  numberField('component-size', 'Size (%)', MIN_SIZE_PERCENT, MAX_SIZE_PERCENT,
    n => n.sizePercent ?? 100, value => actions.resize(id, value))
  appendRemoveButton(panel, 'Remove component', () => actions.remove(new Set([id])))
  return n => { for (const update of refresh) update(n) }
}
