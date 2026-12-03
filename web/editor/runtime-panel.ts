import '../runtime.css'
import markup from './runtime-panel.html?raw'
import { normalizeValue, type CircuitDocument, type Endpoint } from '../model'
import { defaultControllerKeys } from '../model/controller-keys'
import { runtimePins, type RuntimeBindings, type RuntimePin } from '../model/runtime'
import type { Result } from '../simulation'
import { ControllerKeyEditor, controllerKeyHint } from './controller-key-editor'
import { el } from './dom'

// Standard gamepad button indices in controller bit order.
const padButtons = [0, 1, 8, 9, 12, 13, 14, 15]

function gamepadMask(pads: (Gamepad | null)[]) {
  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i]
    if (!pad?.connected || pad.mapping !== 'standard') continue
    let value = 0
    for (let bit = 0; bit < padButtons.length; bit++)
      if (pad.buttons[padButtons[bit]]?.pressed) value |= 1 << bit
    const x = pad.axes[0], y = pad.axes[1]
    if (x < -.5) value |= 1 << 6
    if (x > .5) value |= 1 << 7
    if (y < -.5) value |= 1 << 4
    if (y > .5) value |= 1 << 5
    return value
  }
  return 0
}

function busValue(bits: string) {
  return /^[01]+$/.test(bits)
    ? '0x' + BigInt('0b' + bits).toString(16).toUpperCase().padStart(Math.ceil(bits.length / 4), '0')
    : bits
}

const select = (id: string) => el<HTMLSelectElement>(id)
const field = (id: string) => el<HTMLInputElement>(id)

export class RuntimePanel {
  private bindings: RuntimeBindings = {}
  private dialog: HTMLDialogElement
  private canvas: HTMLCanvasElement
  private pixels?: ImageData
  private keyEditor: ControllerKeyEditor
  private keyGroups?: typeof defaultControllerKeys
  private keyMasks = new Map<string, number>()
  private keysDown = new Set<string>()
  private keyboard = 0
  private gamepad = 0
  private lastMask = 0
  private focused = false
  private pollId = 0
  private dialogPins: RuntimePin[] = []
  private initialFields = ''
  private transactions: NonNullable<Result['trace']> = []
  private traceVisible = false
  private traceDirty = false

  constructor(
    private getDocument: () => CircuitDocument,
    private configure: (bindings: RuntimeBindings) => Promise<boolean>,
    private input: (node: string, value: string) => void,
    toggleAudio: () => void,
  ) {
    const panel = el('runtime-panel')
    panel.innerHTML = markup
    el('audio-toggle').onclick = toggleAudio
    this.keyEditor = new ControllerKeyEditor()
    this.canvas = el<HTMLCanvasElement>('runtime-display')
    this.dialog = el<HTMLDialogElement>('runtime-dialog')
    const traceViewport = panel.querySelector('.trace-scroll')!
    new IntersectionObserver(([entry]) => {
      this.traceVisible = entry.isIntersecting
      if (this.traceVisible && this.traceDirty) this.renderTrace()
    }).observe(traceViewport)
    el('runtime-cancel').onclick = () => this.dialog.close()
    this.dialog.querySelector('form')!.onsubmit = event => {
      event.preventDefault()
      void this.apply()
    }
    this.dialog.oncancel = event => {
      if (el<HTMLButtonElement>('runtime-apply').disabled) event.preventDefault()
    }
    for (const id of ['break-enabled', 'bus-strobe', 'trigger-signal'])
      el(id).onchange = () => this.showFields()
    panel.onkeydown = event => {
      // Let the compact inspector handle Escape once its modal is closed.
      // Key releases still reach global handlers for gestures started elsewhere.
      if (event.key !== 'Escape' || this.dialog.open || !el('show-inspector').getClientRects().length)
        event.stopPropagation()
    }
    const surface = el('runtime-surface')
    const checkFocus = () => {
      if (surface.contains(document.activeElement) && document.hasFocus() && !document.hidden) this.startController()
      else this.releaseController()
    }
    surface.addEventListener('focusin', () => this.startController())
    surface.addEventListener('focusout', event => {
      if (!(event.relatedTarget instanceof Node) || !surface.contains(event.relatedTarget)) this.releaseController()
    })
    surface.onkeydown = event => this.key(event, true)
    surface.onkeyup = event => this.key(event, false)
    window.addEventListener('blur', () => this.releaseController())
    window.addEventListener('focus', checkFocus)
    document.addEventListener('visibilitychange', checkFocus)
  }

  reset() {
    // A replacement document may reuse an input ID from the old circuit.
    // Discard held controls without sending an input into the new document.
    this.releaseController(false)
    this.bindings = {}
    if (this.dialog.open) this.dialog.close()
    this.clearDisplay()
    this.clearTrace()
    this.showSurface()
  }

  bindDocument(doc: CircuitDocument, resetObservers = true) {
    const next = doc.runtime ?? {}
    if (this.bindings.controller !== next.controller) {
      this.releaseController(doc.nodes.some(n => n.id === this.bindings.controller && n.kind === 'Input' && n.width === 8))
    }
    if (resetObservers) {
      if (this.bindings.display || next.display) this.clearDisplay()
      this.clearTrace()
    }
    this.bindings = next
    this.showSurface()
  }

  accept(result: Result) {
    if (this.bindings.display && result.frame?.length === this.canvas.width * this.canvas.height * 4) {
      const context = this.canvas.getContext('2d')!
      this.pixels ??= context.createImageData(this.canvas.width, this.canvas.height)
      this.pixels.data.set(result.frame)
      context.putImageData(this.pixels, 0, 0)
    }
    if (this.bindings.bus && result.trace?.length) {
      this.transactions = this.transactions.concat(result.trace).slice(-256)
      this.traceDirty = true
      if (this.traceVisible || result.stopReason) this.renderTrace()
    }
    const reason = el('runtime-stop-reason')
    if (result.stopReason) {
      reason.textContent = result.stopReason === 'breakpoint' ? 'Paused at bus breakpoint' : 'Paused at signal trigger'
      reason.hidden = false
    } else if (result.edgesAdvanced && !reason.hidden) reason.hidden = true
  }

  setAudioEnabled(enabled: boolean) {
    const toggle = el('audio-toggle')
    toggle.textContent = enabled ? 'Mute sound' : 'Enable sound'
    toggle.setAttribute('aria-pressed', String(enabled))
  }

  private clearDisplay() {
    this.canvas.getContext('2d')?.clearRect(0, 0, this.canvas.width, this.canvas.height)
  }

  private clearTrace() {
    this.transactions = []
    this.traceDirty = false
    el('bus-trace').replaceChildren()
    el('runtime-stop-reason').hidden = true
  }

  private renderTrace() {
    const body = el<HTMLTableSectionElement>('bus-trace')
    const scroll = body.closest('.trace-scroll')!
    // Once the table fills, its row count stays fixed. Update existing text
    // in place without detaching rows or measuring the layout each refresh.
    let follow = false
    if (body.rows.length < this.transactions.length) {
      const height = scroll.clientHeight
      // A breakpoint in a closed drawer has no scroll geometry. Leave the
      // trace dirty so reopening it can follow the latest transaction.
      if (!height) return
      follow = scroll.scrollHeight - scroll.scrollTop - height < 3
    }
    this.traceDirty = false
    const formatted = new Map<string, string>()
    const word = (bits: string) => {
      const cached = formatted.get(bits)
      if (cached !== undefined) return cached
      const value = busValue(bits)
      formatted.set(bits, value)
      return value
    }
    for (const [i, row] of this.transactions.entries()) {
      const tr = body.rows[i] ?? body.insertRow()
      const values = [String(row.edge), word(row.address), word(row.data),
        row.rw === '1' ? 'R' : row.rw === '0' ? 'W' : row.rw]
      for (const [column, value] of values.entries()) {
        const cell = tr.cells[column] ?? tr.insertCell()
        if (cell.textContent !== value) cell.textContent = value
      }
    }
    if (follow) scroll.scrollTop = scroll.scrollHeight
  }

  private showSurface() {
    this.canvas.hidden = !this.bindings.display
    this.canvas.tabIndex = this.bindings.controller ? 0 : -1
    el('runtime-surface').hidden = !this.bindings.display && !this.bindings.controller
    el('runtime-controller').hidden = !this.bindings.controller
    el('runtime-audio').hidden = !this.bindings.audio
    el('runtime-bus').hidden = !this.bindings.bus
    if (!this.bindings.controller) return
    const keys = this.bindings.controllerKeys ?? defaultControllerKeys
    const previous = this.keyGroups
    this.keyGroups = keys
    if (keys === previous || previous?.every((codes, bit) =>
      codes.length === keys[bit].length && codes.every((code, i) => code === keys[bit][i]))) return
    this.keyMasks.clear()
    for (const [bit, codes] of keys.entries())
      for (const code of codes) this.keyMasks.set(code, 1 << bit)
    el('controller-keys').textContent = controllerKeyHint(keys)
    this.updateKeyboard()
  }

  private key(event: KeyboardEvent, pressed: boolean) {
    if (!this.focused || !this.keyMasks.has(event.code)) return
    event.preventDefault()
    if (this.keysDown.has(event.code) === pressed) return
    if (pressed) this.keysDown.add(event.code)
    else this.keysDown.delete(event.code)
    this.updateKeyboard()
  }

  private updateKeyboard() {
    this.keyboard = 0
    for (const code of this.keysDown) {
      const mask = this.keyMasks.get(code)
      if (mask === undefined) this.keysDown.delete(code)
      else this.keyboard |= mask
    }
    if (this.focused) this.sendMask()
  }

  private startController() {
    if (!this.bindings.controller || this.focused) return
    this.focused = true
    this.lastMask = -1
    this.poll()
  }

  private poll = () => {
    if (!this.focused) return
    try {
      this.gamepad = gamepadMask(navigator.getGamepads())
      this.pollId = requestAnimationFrame(this.poll)
    } catch {
      // Some embedding contexts disable the Gamepad API. Keyboard input still works.
      this.gamepad = 0
    }
    this.sendMask()
  }

  private releaseController(send = true) {
    cancelAnimationFrame(this.pollId)
    this.focused = false
    this.keysDown.clear()
    this.keyboard = 0
    this.gamepad = 0
    if (send) this.sendMask()
    if (this.lastMask !== 0) {
      this.lastMask = 0
      el('controller-byte').textContent = '00000000'
    }
  }

  private sendMask() {
    const node = this.bindings.controller
    if (!node) return
    const mask = this.gamepad | this.keyboard
    if (mask === this.lastMask) return
    this.lastMask = mask
    const bits = mask.toString(2).padStart(8, '0')
    el('controller-byte').textContent = bits
    this.input(node, bits)
  }

  open() {
    const doc = this.getDocument()
    const cfg = doc.runtime ?? {}
    this.dialogPins = []
    const display = field('display-enabled'), audio = field('audio-enabled')
    const bus = field('bus-enabled'), trigger = field('trigger-enabled')
    display.checked = !!cfg.display
    audio.checked = !!cfg.audio
    bus.checked = !!cfg.bus
    field('break-enabled').checked = !!cfg.breakpoint
    trigger.checked = !!cfg.trigger
    const filter = field('runtime-filter')
    filter.value = ''
    const signals = [
      { group: trigger, id: 'trigger-signal', selected: cfg.trigger?.signal },
      { group: display, id: 'display-pixel', selected: cfg.display?.pixel, accepts: (w: number) => w <= 8 || w === 16 || w === 24 },
      { group: display, id: 'display-strobe', selected: cfg.display?.strobe, accepts: (w: number) => w === 1 },
      { group: display, id: 'display-frame', selected: cfg.display?.frame, accepts: (w: number) => w === 1 },
      { group: audio, id: 'audio-sample', selected: cfg.audio?.sample, accepts: (w: number) => w <= 8 },
      { group: audio, id: 'audio-clock', selected: cfg.audio?.clock, accepts: (w: number) => w === 1 },
      { group: bus, id: 'bus-address', selected: cfg.bus?.address },
      { group: bus, id: 'bus-data', selected: cfg.bus?.data },
      { group: bus, id: 'bus-rw', selected: cfg.bus?.rw, accepts: (w: number) => w === 1 },
      { group: bus, id: 'bus-strobe', selected: cfg.bus?.strobe, accepts: (w: number) => w === 1, empty: 'Every clock edge' },
    ]
    for (const { group, id } of signals)
      if (!group.checked) select(id).replaceChildren()
    // A controller-only edit needs no signal list. Build each group's options
    // on demand, preserving its draft selection when the filter changes.
    const rendered = new Map<string, { query: string; pins: RuntimePin[] }>()
    const duplicates = new Set<string>()
    const fillSignals = () => {
      const filterLabel = el('runtime-filter-label')
      if (!display.checked && !audio.checked && !bus.checked && !trigger.checked) {
        filterLabel.hidden = true
        return
      }
      if (!rendered.size) {
        this.dialogPins = runtimePins(this.getDocument().nodes)
        const labels = new Set<string>()
        for (const {label} of this.dialogPins) {
          if (labels.has(label)) duplicates.add(label)
          labels.add(label)
        }
      }
      filterLabel.hidden = this.dialogPins.length <= 200
      const query = filter.value.trim().toLocaleLowerCase()
      const pending = signals.filter(s => s.group.checked && rendered.get(s.id)?.query !== query)
        .map(signal => ({ ...signal, pins: [] as RuntimePin[] }))
      if (!pending.length) return
      // A sparse width (such as a single-bit strobe) may need matches past
      // the first 200. Stop once every requested selector and the count are full.
      let remaining = pending.length, count = 0
      for (const pin of this.dialogPins) {
        if (query && !pin.label.toLocaleLowerCase().includes(query) &&
            !pin.endpoint.node.toLocaleLowerCase().includes(query)) continue
        count++
        for (const { accepts, pins } of pending) {
          if (pins.length === 200 || (accepts && !accepts(pin.width))) continue
          pins.push(pin)
          if (pins.length === 200) remaining--
        }
        if (!remaining && count > 200) break
      }
      for (const { id, selected, empty, pins } of pending) {
        const previous = rendered.get(id)
        const selector = select(id)
        const chosen = previous ? previous.pins[selector.selectedIndex - 1] : selected &&
          this.dialogPins.find(p => p.endpoint.node === selected.node && p.endpoint.pin === selected.pin)
        if (chosen && !pins.includes(chosen)) pins.push(chosen)
        rendered.set(id, { query, pins })
        // Successive keystrokes can leave all 200 visible options unchanged.
        if (previous?.pins.length === pins.length && pins.every((pin, i) => pin === previous.pins[i])) continue
        const options = document.createDocumentFragment()
        options.append(new Option(empty ?? 'Select signal', ''))
        for (const pin of pins) {
          const label = duplicates.has(pin.label) ? pin.label + ' · ' + pin.endpoint.node : pin.label
          options.append(new Option(label, JSON.stringify(pin.endpoint)))
        }
        selector.replaceChildren(options)
        selector.selectedIndex = chosen ? pins.indexOf(chosen) + 1 : 0
      }
      el('runtime-filter-count').textContent = count > 200
        ? 'Showing up to 200 pins per selector. Narrow the search to see more.'
        : count + (count === 1 ? ' matching pin' : ' matching pins')
    }
    fillSignals()
    filter.oninput = fillSignals
    for (const group of [display, audio, bus, trigger]) group.onchange = () => {
      fillSignals()
      this.showFields()
    }
    select('bus-edge').value = cfg.bus?.edge ?? 'rising'
    field('break-address').value = cfg.breakpoint ? busValue(cfg.breakpoint.address) : ''
    field('break-data').value = cfg.breakpoint?.data ? busValue(cfg.breakpoint.data) : ''
    select('break-rw').value = cfg.breakpoint?.rw ?? ''
    select('trigger-edge').value = cfg.trigger?.edge ?? 'rising'
    field('trigger-value').value = cfg.trigger?.value ? busValue(cfg.trigger.value) : ''
    const controller = select('controller-binding')
    controller.replaceChildren(new Option('Disconnected', ''))
    for (const node of doc.nodes)
      if (node.kind === 'Input' && node.width === 8) controller.add(new Option(node.label || node.id, node.id))
    controller.value = cfg.controller ?? ''
    this.keyEditor.open(cfg.controllerKeys)
    this.showFields()
    this.initialFields = JSON.stringify(this.readFields())
    el('runtime-error').hidden = true
    this.dialog.showModal()
  }

  hasDraft() {
    if (!this.dialog.open) return false
    try {
      return JSON.stringify(this.readFields()) !== this.initialFields
    } catch {
      // Partially configured ports and unfinished values also need protection.
      return true
    }
  }

  private showFields() {
    el('display-fields').hidden = !field('display-enabled').checked
    el('audio-fields').hidden = !field('audio-enabled').checked
    el('bus-fields').hidden = !field('bus-enabled').checked
    el('break-fields').hidden = !field('break-enabled').checked
    select('bus-edge').disabled = !select('bus-strobe').value
    el('trigger-fields').hidden = !field('trigger-enabled').checked
    const signal = select('trigger-signal').value
    const wide = signal !== '' && this.pinWidth(JSON.parse(signal)) > 1
    const edge = select('trigger-edge')
    for (const option of edge.options) option.disabled = wide && option.value !== 'change'
    if (wide) edge.value = 'change'
  }

  private pinWidth(port: Endpoint) {
    return this.dialogPins.find(p => p.endpoint.node === port.node && p.endpoint.pin === port.pin)!.width
  }

  private readFields(onMissingSignal?: (field: HTMLSelectElement) => void): RuntimeBindings {
    const cfg: RuntimeBindings = {}
    const signal = (id: string) => {
      const selector = select(id)
      if (!selector.value) {
        onMissingSignal?.(selector)
        throw Error('Choose a signal for each enabled connection.')
      }
      return JSON.parse(selector.value) as Endpoint
    }
    if (field('display-enabled').checked) cfg.display = {
      pixel: signal('display-pixel'), strobe: signal('display-strobe'), frame: signal('display-frame'),
    }
    if (field('audio-enabled').checked) cfg.audio = {
      sample: signal('audio-sample'), clock: signal('audio-clock'),
    }
    if (field('bus-enabled').checked) {
      cfg.bus = { address: signal('bus-address'), data: signal('bus-data'), rw: signal('bus-rw') }
      const previous = this.bindings.bus
      if (select('bus-strobe').value) {
        cfg.bus.strobe = signal('bus-strobe')
        const edge = select('bus-edge').value === 'falling' ? 'falling' : 'rising'
        // Imported strobes may use the implicit rising edge.
        if (!previous?.strobe || previous.edge || edge === 'falling') cfg.bus.edge = edge
      } else if (previous?.edge && !previous.strobe) cfg.bus.edge = previous.edge
      if (field('break-enabled').checked) {
        const word = (id: string, port: Endpoint) => {
          const bits = normalizeValue(field(id).value, this.pinWidth(port))
          if (!/^[01]+$/.test(bits)) throw Error('Use a known binary or hexadecimal breakpoint value.')
          return bits
        }
        cfg.breakpoint = { address: word('break-address', cfg.bus.address) }
        const rw = select('break-rw').value
        if (rw === 'read' || rw === 'write') cfg.breakpoint.rw = rw
        if (field('break-data').value.trim()) cfg.breakpoint.data = word('break-data', cfg.bus.data)
      }
    }
    if (field('trigger-enabled').checked) {
      const port = signal('trigger-signal'), choice = select('trigger-edge').value
      const edge = choice === 'rising' || choice === 'falling' ? choice : 'change'
      cfg.trigger = { signal: port, edge }
      const value = field('trigger-value').value.trim()
      if (value) cfg.trigger.value = normalizeValue(value, this.pinWidth(port))
    }
    if (select('controller-binding').value) {
      cfg.controller = select('controller-binding').value
      cfg.controllerKeys = this.keyEditor.read()
    }
    return cfg
  }

  private async apply() {
    const error = el('runtime-error')
    const apply = el<HTMLButtonElement>('runtime-apply'), cancel = el<HTMLButtonElement>('runtime-cancel')
    if (apply.disabled) return
    try {
      error.hidden = true
      const cfg = this.readFields(field => field.focus())
      apply.disabled = cancel.disabled = true
      if (!await this.configure(cfg)) throw Error('Could not apply the runtime connections.')
      this.dialog.close()
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : String(cause)
      error.hidden = false
    } finally {
      apply.disabled = cancel.disabled = false
    }
  }
}
