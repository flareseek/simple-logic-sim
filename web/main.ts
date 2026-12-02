import './style.css'
import { CircuitCanvas, type CanvasMenuTarget } from './canvas'
import { closeCanvasMenu, openCanvasMenu, type MenuAction } from './context-menu'
import { icon } from './icons'
import { memoryDialog, openMemoryEditor } from './memory-editor'
import { exampleDocument } from './examples'
import {
  createWire, defaultComponentProperties, emptyCircuit, instantiatePart, kinds, moveComponents, normalizeValue, pinWidths, prepareDocument,
  rebasePoint, replaceComponent, replacePartDefinition, resizeComponent, rotateComponents, sameWireEndpoints, setGateLocation, topology, visibleLoopNodes,
} from './model'
import type { Component, CircuitDocument, Endpoint, Kind, PartDefinition, Point } from './model'
import { Simulation, type Result } from './simulation'

import { DocumentCommands } from './editor/commands'
import { cartridgeDialog, openRomImporter } from './editor/cartridge'
import { el, isDeleteShortcut } from './editor/dom'
import { bindFileControls, downloadCircuit } from './editor/files'
import { ComponentInspector } from './editor/inspector'
import { bindDrawers, renderPalette, setDrawer } from './editor/palette'
import { Playback } from './editor/playback'
import { RuntimePanel } from './editor/runtime-panel'
import { observerBindings, readRuntime } from './model/runtime'
import { bindPartFiles, importCopiedParts, readPartFile } from './editor/subcircuits'
import { deviceTools, isDeviceTool, portTemplates, type DeviceTool } from './editor/runtime-ports'
import { SignalMonitor } from './editor/signals'

document.querySelectorAll<HTMLElement>('[data-icon]').forEach((i) => {
  i.innerHTML = icon(i.dataset.icon!)
})
let doc = emptyCircuit()
let selected: ReadonlySet<string> = new Set()
// The inspector follows clicks immediately. Edits use the selection at
// their position in the command queue, even while a Worker reply is pending.
let commandSelection = selected
let selectionVersion = 0
type ComponentCopy = Pick<CircuitDocument, 'nodes' | 'wires' | 'parts'> & { origin: Point; lastPaste: Point }
let clipboard: ComponentCopy | undefined
let pendingCopy: Promise<boolean> | undefined
let tool: 'select' | 'wire' | 'pan' | Kind | DeviceTool = 'select'
let selectedPart: PartDefinition | undefined
let displayedParts: PartDefinition[] | undefined
let wireSources = new Map<string, Endpoint>()
const monitor = new SignalMonitor(id => selectNodes(new Set([id])))
let pendingOpen: CircuitDocument | undefined
let savedDocument = doc
let toastTimer: number | undefined
const commands = new DocumentCommands(
  () => ({ doc, selection: commandSelection }),
  error => {
    notice(error instanceof Error ? error.message : String(error), true)
    renderProperties()
  },
  updateEditControls,
)
const simulation = new Simulation(error => playback.unavailable(error))
const playback = new Playback(commands, () => doc, step, notice)
let controllerBits = '00000000'
const runtime = new RuntimePanel(() => doc, bindings => commands.edit(async () => {
  const checked = readRuntime(bindings, new Map(doc.nodes.map(node => [node.id, node])))
  if (JSON.stringify(checked) === JSON.stringify(doc.runtime)) return
  const next = { ...doc }
  if (checked) next.runtime = checked
  else delete next.runtime
  await installBindings(next)
}, 'runtime'), (node, value) => {
  void commands.inCurrentDocument(async () => {
    if (doc.runtime?.controller !== node || controllerBits === value) return
    const result = await simulation.send({ op: 'input', node, value, quiet: playback.fastRunning })
    controllerBits = value
    applyResult(result)
  })
})

const inspector = new ComponentInspector({
  getDocument: () => doc,
  pendingCommand: () => commands.pending,
  updateEditControls,
  refresh: renderProperties,
  remove: ids => removeNodes(ids ?? selected),
  resize: setComponentSize,
  rename: renameComponent,
  editMemory,
  savePart(id) {
    const part = doc.parts?.find(part => part.id === id)
    if (part) downloadCircuit(part.circuit)
  },
  updatePart(id) { partFiles.chooseFile(id) },
  importRom(id) {
    void commands.inCurrentDocument(() => {
      const target = doc.nodes.find(node => node.id === id)
      if (!target || (target.kind !== 'ROM' && target.kind !== 'Subcircuit') || !selected.has(id)) return
      const original = doc
      openRomImporter(original, target, next => commands.edit(async () => {
        if (doc !== original) throw Error('The circuit changed. Reopen the importer to choose the current targets.')
        await loadTopology(next)
      }, 'topology'))
    })
  },
  moveGate(id, side) {
    void commands.edit(() => {
      doc = setGateLocation(doc, id, side)
      view.setCircuit(doc, true)
      renderProperties()
    })
  },
  input(id, raw) {
    void commands.edit(async () => {
      const target = doc.nodes.find(node => node.id === id)
      if (target?.kind === 'Input') await changeValue(target, normalizeValue(raw, target.width))
    }, { input: id })
  },
  editTopology(id, update) {
    void commands.edit(async () => {
      const target = doc.nodes.find(node => node.id === id)
      if (!target) return
      const next = update(doc, target)
      if (next !== doc) await loadTopology(next)
      else renderProperties()
    }, 'topology')
  },
})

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

function canUndo() {
  return commands.canUndo || inspector.hasPendingEdits()
}
function undoEdit() { return travelHistory(-1) }
function redoEdit() { return travelHistory(1) }

function travelHistory(direction: -1 | 1, drafts = inspector.captureEdits()) {
  const version = selectionVersion
  return commands.travel(direction, drafts, async (target, effect) => {
    const previous = { doc, selection: commandSelection }
    // Show the restored selection immediately unless the user has since picked another one.
    if (version === selectionVersion) setSelection(target.selection)
    try {
      if (effect === 'topology') {
        await installCircuit(target.doc, 'edit')
      } else if (effect === 'runtime') {
        await installBindings(target.doc)
      } else if (typeof effect === 'object') {
        const id = effect.input
        const input = target.doc.nodes.find(n => n.id === id)!
        const result = await simulation.send({ op: 'input', node: id, value: doc.runtime?.controller === id ? controllerBits : input.value! })
        // Input history changes the stored value and live signals. Its pins,
        // wire paths and signal monitor rows are already in place.
        doc = target.doc
        applyResult(result)
        renderProperties()
      } else {
        doc = target.doc
        displayDocument(true)
        playback.refreshOscillationDescription()
      }
    } catch (error) {
      if (version === selectionVersion) setSelection(previous.selection)
      throw error
    }
    commandSelection = target.selection
    if (effect === 'topology' && version !== selectionVersion && selected.size) {
      // Keep newer clicks and pending placements, pruning only nodes this edit removed.
      const removed = new Set(previous.doc.nodes.filter(n => selected.has(n.id)).map(n => n.id))
      for (const n of doc.nodes) removed.delete(n.id)
      if (removed.size) setSelection(new Set([...selected].filter(id => !removed.has(id))))
    }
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
    if (isDeviceTool(tool)) {
      placeRuntimePorts(tool, { x, y })
      return
    }
    const type = kind ?? (kinds.includes(tool as Kind) ? (tool as Kind) : undefined)
    if (!type) return
    const id = newComponentId(), partId = selectedPart?.id
    insertComponents(async () => {
      const part = type === 'Subcircuit' ? doc.parts?.find(p => p.id === partId) : undefined
      if (type === 'Subcircuit' && !part) throw Error('Choose a subcircuit from the current library.')
      const label = type === 'Tunnel' ? '' : availableLabel(part?.circuit.name ?? type, existingLabels())
      const n: Component = part ? instantiatePart(part, id, { x, y }, label) : {
        id,
        kind: type,
        ...defaultComponentProperties(type),
        x,
        y,
        label,
      }
      const next = { ...doc, nodes: [...doc.nodes, n] }
      if (tap) {
        const tappedWire = tap.via && { from: tap.from, to: tap.via }
        const source = doc.nodes.find(node => node.id === tap.from.node)
        const tappedWidth = source && pinWidths(source, tap.from.side === 'in' ? 'to' : 'from')[tap.from.pin]
        if (tappedWidth === undefined || (tappedWire && !doc.wires.some(w => sameWireEndpoints(w, tappedWire))))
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
    void commands.edit(() => {
      try {
        if (doc.nodes.some(node => moving.has(node.id))) doc = moveComponents(doc, moving, dx, dy)
      } finally {
        view.setCircuit(doc, true)
      }
    })
  },
  connect(from, to, points) {
    notice('')
    void commands.edit(async () => {
      const wire = createWire(from, to, points)
      await loadTopology({ ...doc, wires: [...doc.wires, wire] })
    }, 'topology')
  },
  toggle(id) {
    void commands.edit(async () => {
      const n = doc.nodes.find((n) => n.id === id)
      if (n?.kind === 'Input' && n.width === 1) await changeValue(n, n.value === '1' ? '0' : '1')
    }, { input: id })
  },
  message: notice,
  zoom(percent) {
    el('zoom-label').textContent = percent + '%'
  },
  deleteWire(index, source) {
    const target = doc.wires[index]
    if (!target) return
    void commands.edit(async () => {
      // Paste or Undo may have selected components since the key was pressed.
      if (source === 'keyboard' && commandSelection.size) return deleteComponents(commandSelection)
      const wires = doc.wires.filter(wire => !sameWireEndpoints(wire, target))
      if (wires.length === doc.wires.length) return
      await loadTopology({ ...doc, wires })
      notice('')
    }, 'topology')
  },
})

function placeRuntimePorts(device: DeviceTool, point: Point) {
  insertComponents(async () => {
    const key = device === 'Add controller' ? 'controller' : 'display'
    if (doc.runtime?.[key]) throw Error('This device is already connected. Use Runtime I/O to change its signals.')
    const labels = existingLabels()
    const nodes = portTemplates(device).map(template => ({ ...template, id: newComponentId(),
      label: availableLabel(template.label, labels), x: point.x + template.x, y: point.y + template.y,
    }))
    const [first, strobe, frame] = nodes
    const pin = (node: Component) => ({ node: node.id, pin: 0 })
    const binding = key === 'controller' ? { controller: first.id }
      : { display: { pixel: pin(first), strobe: pin(strobe), frame: pin(frame) } }
    await loadTopology({ ...doc, nodes: [...doc.nodes, ...nodes], runtime: { ...doc.runtime, ...binding } })
    return new Set(nodes.map(n => n.id))
  })
}

function chooseTool(next: typeof tool, part?: PartDefinition) {
  tool = next
  selectedPart = part
  if (isDeviceTool(next)) {
    const templates = portTemplates(next)
    view.setTool(templates[0].kind, templates)
  } else view.setTool(next, part && [instantiatePart(part, '', { x: 0, y: 0 })])
  document.querySelectorAll<HTMLElement>('[data-tool],[data-kind],[data-device]').forEach((button) => {
    const active = (button.dataset.tool ?? button.dataset.kind ?? button.dataset.device) === next && button.dataset.partId === part?.id
    button.classList.toggle('active', active)
    button.setAttribute('aria-pressed', String(active))
  })
  el('empty').hidden = !!doc.nodes.length || tool !== 'select'
  if (isDeviceTool(next) || kinds.includes(next as Kind)) {
    if (isDeviceTool(next)) notice(next === 'Add display pins'
      ? 'Click the grid to place the pixel, pixel strobe and frame sync pins.' : 'Click the grid to place the controller input.')
    else if (next === 'Tunnel') notice('Click a wire to attach a tunnel, or click the grid to place one.')
    else if (next === 'Probe') notice('Click a wire or output pin to read its signal, or click the grid to place a probe.')
    else notice('Click the grid to place ' + (part?.circuit.name ?? next) + '.')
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
  const generation = commands.generation
  const visibleNodes = doc.nodes
  setSelection(ids)
  void commands.enqueue(() => {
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
  void commands.edit(async () => {
    try {
      const ids = await create()
      if (ids) commandSelection = ids
    } finally {
      if (version === selectionVersion) setSelection(commandSelection)
    }
  }, 'topology')
}

function setComponentSize(id: string, percent: number, center?: Point) {
  void commands.edit(() => {
    try {
      doc = resizeComponent(doc, id, percent, center)
    } finally {
      // End the corner-drag preview even if the new center is outside the grid.
      view.setCircuit(doc, true)
    }
    renderProperties()
  })
}

function renderProperties() {
  const node = selected.size === 1 ? doc.nodes.find(node => selected.has(node.id)) : undefined
  monitor.showSelected(node, wireSources)
  inspector.render(node, selected.size)
}

function renameComponent(node: Component, raw: string) {
  const trimmed = raw.trim()
  void commands.edit(async () => {
    const target = doc.nodes.find(item => item.id === node.id)
    if (!target) return
    const fallback = target.label ? target.kind : ''
    const label = target.kind === 'Tunnel' ? (trimmed ? raw : '') : trimmed || fallback
    if (target.label === raw || target.label === label) {
      renderProperties()
      return
    }
    const next = replaceComponent(doc, target, { ...target, label })
    if (target.kind === 'Tunnel') {
      await loadTopology(next)
      return
    }
    doc = next
    view.setCircuit(doc, true)
    monitor.rename(target.id, label)
    playback.refreshOscillationDescription()
    renderProperties()
  }, node.kind === 'Tunnel' ? 'topology' : 'layout')
}

function editMemory(id: string) {
  void commands.inCurrentDocument(() => {
    const target = doc.nodes.find(node => node.id === id)
    if (!target || !selected.has(id)) return
    openMemoryEditor(target, (contents, restart) => commands.edit(async () => {
      const current = doc.nodes.find(node => node.id === id)
      if (!current) return
      const mode = restart && playback.error !== undefined ? 'restart' : 'edit'
      if (JSON.stringify(current.contents ?? {}) === JSON.stringify(contents)) {
        if (mode === 'restart') await installCircuit(doc, mode)
        return
      }
      const updated: Component = { ...current, contents }
      if (!Object.keys(contents).length) delete updated.contents
      await loadTopology(replaceComponent(doc, current, updated), mode)
    }, 'topology'))
  })
}

function applyResult(result: Result) {
  const signalsChanged = monitor.update(result.changes)
  // Clearing an oscillation highlight also repaints the board, even with no signal delta.
  const hasHighlights = Boolean(result.loopNodes.length || playback.result?.loopNodes.length)
  displaySimulation(result, signalsChanged || hasHighlights)
}

function displaySimulation(result: Result, redraw = true) {
  if (result.loopNodes.length && doc.parts?.length)
    result = { ...result, loopNodes: visibleLoopNodes(doc, result.loopNodes) }
  runtime.accept(result)
  playback.accept(result)
  if (redraw) view.setValues(monitor.values, result.loopNodes)
  playback.render()
  if (result.status === 'oscillating') notice(el('engine-status').title, true)
}

async function changeValue(n: Component, value: string) {
  if (n.value !== value) {
    const reply = await simulation.send({ op: 'input', node: n.id, value: doc.runtime?.controller === n.id ? controllerBits : value })
    doc = replaceComponent(doc, n, { ...n, value })
    applyResult(reply)
  }
  if (selected.size === 1 && selected.has(n.id)) inspector.setInputValue(value)
}

// Commit the editor document only after the Worker has prepared and settled
// its candidate. The old document and simulator survive malformed imports.
function loadTopology(next: CircuitDocument, mode: 'edit' | 'restart' = 'edit') {
  const prepared = prepareDocument(next, true)
  const checked = prepared.document
  // Internal edits already contain validated positions and routes. Share their
  // records across history and keep the validator's inferred Probe widths.
  checked.nodes = next.nodes.map((node, i) => node.width === checked.nodes[i].width ? node : checked.nodes[i])
  if (next.parts) checked.parts = next.parts
  checked.wires = next.wires
  return installPreparedCircuit(prepared, mode)
}

async function installBindings(next: CircuitDocument) {
  // Changing the controller also restores the released Input's configured value.
  // Observing different output pins only changes Rust's capture settings.
  if (doc.runtime?.controller !== next.runtime?.controller || playback.error !== undefined) {
    await installCircuit(next, 'edit')
    return
  }
  const reply = await simulation.send({ op: 'observe', observers: observerBindings(next.runtime, wireSources) })
  doc = next
  runtime.bindDocument(doc)
  updateDeviceButtons()
  applyResult(reply)
}

function installCircuit(document: CircuitDocument, mode: 'initial' | 'edit' | 'restart') {
  const wireSources = new Map<string, Endpoint>()
  return installPreparedCircuit({ document, wireSources, circuit: topology(document, wireSources) }, mode)
}

async function installPreparedCircuit(
  { document: checked, wireSources: nextWireSources, circuit }: ReturnType<typeof prepareDocument>,
  mode: 'initial' | 'open' | 'edit' | 'restart',
) {
  const controller = checked.runtime?.controller
  const liveValue = mode === 'edit' && controller === doc.runtime?.controller ? controllerBits : '00000000'
  let result: Result
  try {
    result = await simulation.send({ op: mode === 'edit' && playback.result ? 'edit' : 'load', circuit,
      observers: observerBindings(checked.runtime, nextWireSources),
      ...(controller && { liveInput: { node: controller, value: liveValue } }) })
  } catch (error) {
    if (!playback.result && mode === 'open') pendingOpen = checked
    if (!playback.result || mode === 'restart') playback.unavailable(error)
    throw error
  }
  pendingOpen = undefined
  if (mode !== 'edit') {
    playback.reset()
    runtime.reset()
  }
  controllerBits = liveValue
  if (mode === 'open') {
    commands.generation.closed = { doc, selection: commandSelection }
    monitor.clearRows()
    selected = new Set()
    commandSelection = selected
    closeCanvasMenu()
    partFiles.cancel()
    if (fileControls.renameDialog.open) fileControls.renameDialog.close('cancel')
    if (memoryDialog.open) memoryDialog.close()
    if (cartridgeDialog.open) cartridgeDialog.close()
  }
  doc = checked
  runtime.bindDocument(doc)
  wireSources = nextWireSources
  // A newly installed simulator reports every output. Render the rows with their settled values.
  monitor.replaceValues(result.changes)
  displayDocument(mode !== 'open')
  // Removing a focused inspector field can synchronously commit its draft.
  // Keep those change handlers in the outgoing document until its controls are gone.
  if (mode === 'open') commands.generation = {}
  displaySimulation(result)
  if (mode === 'initial' || mode === 'open') {
    commands.clearHistory()
    savedDocument = doc
    updateEditControls()
  }
}

function displayDocument(preserveInteraction: boolean) {
  if (doc.parts !== displayedParts) {
    displayedParts = doc.parts
    if (selectedPart) {
      const part = doc.parts?.find(p => p.id === selectedPart!.id)
      chooseTool(part ? 'Subcircuit' : 'select', part)
    }
    refreshPalette()
  }
  updateDeviceButtons()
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
  monitor.render(doc)
  renderProperties()
}

function removeNodes(ids?: ReadonlySet<string>) {
  void commands.edit(() => deleteComponents(ids ?? commandSelection), 'topology')
}

async function deleteComponents(removing: ReadonlySet<string>) {
  const nodes = doc.nodes.filter((node) => !removing.has(node.id))
  if (nodes.length === doc.nodes.length) return
  const wires = doc.wires.filter((wire) => !removing.has(wire.from.node) && !removing.has(wire.to.node))
  await loadTopology({ ...doc, nodes, wires })
  commandSelection = new Set([...commandSelection].filter(id => !removing.has(id)))
  setSelection(new Set([...selected].filter((id) => !removing.has(id))))
}

async function step(count: number | 'fast' | 'sync' = 1) {
  const result = await simulation.send(typeof count === 'number' ? { op: 'step', edges: count } : { op: count })
  applyResult(result)
  return result.edgesAdvanced
}
el('recover').onclick = () => {
  void commands.inCurrentDocument(async () => {
    if (playback.error === undefined) return
    if (pendingOpen) await openCircuit(pendingOpen)
    else await installCircuit(doc, 'restart')
  })
}
playback.bindControls(inspector)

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
  inspector.commitDraft()
  void commands.enqueue(async () => openCircuit(await read()))
}

function saveCircuit(drafts: Promise<boolean>[]) {
  const generation = commands.generation
  void commands.enqueue(async () => {
    if ((await Promise.all(drafts)).includes(false)) return
    // An open may finish before this download, after earlier edits to the visible file.
    const circuit = generation.closed?.doc ?? doc
    downloadCircuit(circuit)
    if (generation === commands.generation) savedDocument = circuit
    notice('Circuit saved.')
  })
}

const fileControls = bindFileControls(inspector, {
  requestOpen,
  save: saveCircuit,
  name: () => doc.name,
  hasUnsavedChanges: () => doc !== savedDocument || commands.pendingChanges > 0,
  rename(name) {
    void commands.edit(() => {
      if (doc.name === name) return
      doc = { ...doc, name }
      el('project-title').textContent = name
    })
  },
})
const partFiles = bindPartFiles((file, replaceId) => {
  inspector.commitDraft()
  void commands.edit(async () => {
    const circuit = await readPartFile(file)
    if (replaceId) {
      await loadTopology(replacePartDefinition(doc, replaceId, circuit))
      notice('Subcircuit definition updated.')
    } else {
      const names = new Set(doc.parts?.map(part => part.circuit.name))
      const part = { id: newComponentId(), circuit: { ...circuit, name: availableLabel(circuit.name.trim() || 'Untitled part', names) } }
      doc = { ...doc, parts: [...doc.parts ?? [], part] }
      displayDocument(true)
      chooseTool('Subcircuit', part)
    }
  }, replaceId ? 'topology' : 'layout')
})
function updateDeviceButtons() {
  for (const button of el('palette').querySelectorAll<HTMLButtonElement>('[data-device]')) {
    const isController = button.dataset.device === 'Add controller'
    button.disabled = Boolean(isController ? doc.runtime?.controller : doc.runtime?.display)
    button.title = button.disabled ? 'Already connected. Configure signals in Runtime I/O.'
      : isController ? 'Place an 8-bit controller input' : 'Place pixel, pixel strobe and frame sync output pins'
  }
}

function refreshPalette() {
  el('component-count').textContent = String(kinds.length - 1 + deviceTools.length + (doc.parts?.length ?? 0))
  renderPalette(tool, chooseTool, doc.parts, selectedPart?.id)
  updateDeviceButtons()
}
el('search').oninput = refreshPalette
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
bindDrawers()
window.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || document.querySelector('dialog[open]') || event.altKey) return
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
  const mayHaveSelection = selected.size > 0 || commands.pending !== undefined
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
    } else if (key === 'a' && !event.shiftKey && (doc.nodes.length || commands.pending)) {
      event.preventDefault()
      selectAll()
    }
    return
  }
  if (isDeleteShortcut(event)) {
    if (view.deleteSelectedWire()) event.preventDefault()
    else if (mayHaveSelection) {
      event.preventDefault()
      removeNodes()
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
      fileControls.closeExamples()
      if (tool === 'wire') {
        view.setTool('wire')
        notice('')
      } else chooseTool('select')
      break
  }
})

function selectAll() {
  chooseTool('select')
  selectNodes(new Set(doc.nodes.map(node => node.id)), true)
  view.focusForEditing()
}

function rotateSelection(degrees: 90 | -90) {
  if (selected.size) chooseTool('select')
  void commands.edit(() => {
    if (!commandSelection.size) return
    doc = rotateComponents(doc, commandSelection, degrees)
    view.setCircuit(doc, true)
    renderProperties()
  })
}

function copySelection() {
  const generation = commands.generation
  const request = commands.enqueue(() => {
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
    const usedParts = new Set(nodes.map(n => n.partId))
    clipboard = { nodes, wires, parts: source.parts?.filter(p => usedParts.has(p.id)), origin, lastPaste: origin }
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
    const target = at ?? view.keyboardPasteAnchor(contents.nodes, contents.wires, contents.origin, contents.lastPaste)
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
    const shared = importCopiedParts(doc, nodes, contents.parts ?? [])
    await loadTopology({ ...shared.doc, nodes: [...doc.nodes, ...shared.nodes], wires: [...doc.wires, ...wires] })
    contents.lastPaste = target
    return new Set(copies.values())
  })
}

const modKey = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'
function updateEditControls() {
  el<HTMLButtonElement>('undo').disabled = !canUndo()
  el<HTMLButtonElement>('redo').disabled = !commands.canRedo
  el<HTMLButtonElement>('rotate').disabled = !selected.size
  for (const action of ['Undo', 'Redo']) {
    const entry = el('canvas-menu').querySelector<HTMLButtonElement>(`[aria-label="${action}"]`)
    if (entry) entry.disabled = action === 'Undo' ? !canUndo() : !commands.canRedo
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
    { label: 'Redo', icon: 'redo', shortcut: modKey + 'Shift+Z', run: redoEdit, disabled: !commands.canRedo },
  ]])
}

inspector.onToolbarAction(el('undo'), drafts => travelHistory(-1, drafts))
inspector.onToolbarAction(el('redo'), drafts => travelHistory(1, drafts))
el('undo').title = 'Undo (' + modKey + 'Z)'
el('redo').title = 'Redo (' + modKey + 'Shift+Z)'
el('rotate').onclick = event => rotateSelection(event.shiftKey ? -90 : 90)
updateEditControls()
refreshPalette()
playback.render()
renderProperties()
monitor.render(doc)
const initialExample = exampleDocument(new URLSearchParams(location.search).get('example'))
void commands.enqueue(() => initialExample ? openCircuit(initialExample) : installCircuit(doc, 'initial'))
