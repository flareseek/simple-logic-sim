import { CircuitCanvas, type CanvasMenuTarget } from './canvas'
import { closeCanvasMenu, openCanvasMenu, type MenuAction } from './context-menu'
import { icon } from './icons'
import { memoryDialog, openMemoryEditor } from './memory-editor'
import { exampleDocument } from './examples'
import {
  canPlacePart, createWire, defaultComponentProperties, emptyCircuit, instantiatePart, kinds, mapAnnotationPoints, moveComponents,
  normalizeValue, pinWidths, prepareDocument, prepareDocumentEdit, rebasePoint, removeComponents, removePartDefinition,
  replaceComponent, replacePartDefinition, replaceSheet,
  resizeComponent, rotateComponents, sameSheetPath, sameWireEndpoints, setGateLocation, sheetAt, sheetDefinitionPath,
  sheetInputIds, sheetInstancePath, sheetSignals, topology, visibleLoopNodes,
} from './model'
import type { Annotation, Component, CircuitDocument, Endpoint, Kind, PartDefinition, Point, SheetPath } from './model'
import { nodesById } from './model/components'
import { checkCoordinates } from './model/validation'
import { Simulation, type Result, type RunOperation } from './simulation'

import { DocumentCommands, type EditEffect } from './editor/commands'
import { CircuitAutosave } from './editor/autosave'
import { annotationTextHasDraft, closeAnnotationText, editAnnotationText } from './editor/annotation-text'
import type { DraftRecord, ProjectInfo } from './editor/draft-store'
import { bindProjectPicker } from './editor/project-picker'
import { cartridgeDialog, openRomImporter } from './editor/cartridge'
import { el, isDeleteShortcut, newId } from './editor/dom'
import { bindFileControls, downloadCircuit } from './editor/files'
import { bindFastClockControl } from './editor/fast-clock-control'
import { ComponentInspector } from './editor/inspector'
import { bindNewSubcircuit } from './editor/new-subcircuit'
import { SheetTabs } from './editor/sheet-tabs'
import { bindDrawers, renderPalette, setDrawer } from './editor/palette'
import { openCircuitPlayer } from './editor/circuit-player'
import { Playback } from './editor/playback'
import { RuntimePanel } from './editor/runtime-panel'
import { observerBindings, readRuntime } from './model/runtime'
import { bindPartFiles, importCopiedParts, readPartFile, refreshCopiedParts } from './editor/subcircuits'
import { bindDevicePorts, deviceInfo, deviceTools, isDeviceTool, portTemplates, type DeviceTool } from './editor/runtime-ports'
import { SignalMonitor } from './editor/signals'

document.querySelectorAll<HTMLElement>('[data-icon]').forEach((i) => {
  i.innerHTML = icon(i.dataset.icon!)
})
// File operations, history and the simulator use the whole board. Canvas tools edit the visible sheet.
const autosave = new CircuitAutosave(el('autosave-status'))
const example = await exampleDocument(new URLSearchParams(location.search).get('example'))
const restored = example ? undefined : await autosave.restore()
const initialCircuit = restored?.circuit ?? prepareDocument(example ?? emptyCircuit())
let board = initialCircuit.document
let doc = board
const tabs: SheetTabs = new SheetTabs(requestNavigation, () => inspector.captureEdits())
let displayedTab = tabs.active
let selected: ReadonlySet<string> = new Set()
// The inspector follows clicks immediately. Edits use the selection at
// their position in the command queue, even while a Worker reply is pending.
let commandSelection = selected
let selectionVersion = 0
type SelectionCopy = {
  circuit: CircuitDocument
  library?: { path: SheetPath; inactiveProjectId?: string }
  origin: Point
  lastPaste: Point
}
let clipboard: SelectionCopy | undefined
let pendingCopy: Promise<boolean> | undefined
let tool: 'select' | 'wire' | 'pan' | Annotation['kind'] | Kind | DeviceTool = 'select'
let selectedPart: PartDefinition | undefined
let displayedParts: PartDefinition[] | undefined
let boardSources = initialCircuit.wireSources
let wireSources = boardSources
let engineValues: Record<string, string[]> = Object.create(null)
let engineLoops: string[] = []
let projection: ReturnType<typeof sheetSignals> | undefined
let unplaced = false
const monitor = new SignalMonitor(id => selectNodes(new Set([id])))
interface ProjectSession {
  document: CircuitDocument
  savedDocument?: CircuitDocument
  revision: string
  localOnly: boolean
  recoveryRevision?: string
  sheets: ReturnType<SheetTabs['snapshot']>
  history: ReturnType<DocumentCommands['history']>
}
interface OpenProject {
  id: string
  session?: ProjectSession
  record?: DraftRecord
  deletingCurrent?: boolean
  placeholder?: boolean
}
const sessions = new Map<string, ProjectSession>()
let initialPlaceholder = !restored && !example
let pendingOpen: (() => Promise<void>) | undefined
let savedDocument: CircuitDocument | undefined = restored?.needsExport ? undefined : board
let toastTimer: number | undefined
const commands = new DocumentCommands(
  () => ({ doc: board, path: tabs.active.path, selection: commandSelection }),
  error => {
    notice(error instanceof Error ? error.message : String(error), true)
    renderProperties()
  },
  updateEditControls,
  saveBrowserDraft,
)
const simulation = new Simulation(error => playback.unavailable(error))
const playback = new Playback(commands, () => board, step, notice, enabled => runtime.setAudioEnabled(enabled))
const fastClock = bindFastClockControl(() => board.clockHz, hz => {
  void commands.edit(() => {
    if (hz === board.clockHz) return
    const next = { ...board }
    if (hz === undefined) delete next.clockHz
    else next.clockHz = hz
    installClock(next)
  }, 'clock')
}, notice, updateEditControls, () => commands.pendingChanges > 0)
fastClock.openBoard(!!board.runtime?.display)
let controllerBits = '00000000'
const runtime = new RuntimePanel(() => board, bindings => commands.edit(async () => {
  const checked = readRuntime(bindings, nodesById(board.nodes))
  if (JSON.stringify(checked) === JSON.stringify(board.runtime)) return
  const next = { ...board }
  if (checked) next.runtime = checked
  else delete next.runtime
  await installBindings(next)
}, 'runtime'), (node, value) => {
  void commands.inCurrentDocument(async () => {
    if (board.runtime?.controller !== node || controllerBits === value) return
    const result = await simulation.send({ op: 'input', node, value, quiet: playback.fastRunning })
    controllerBits = value
    applyResult(result)
  })
}, () => playback.toggleSound())

function openPart(instanceId: string) {
  requestNavigation([...tabs.active.path, instanceId])
}

function requestNavigation(path: SheetPath, close = false, pressDrafts: Promise<boolean>[] = []) {
  const drafts = [...pressDrafts, ...inspector.captureEdits()]
  void commands.inCurrentDocument(async () => {
    if (drafts.length && (await Promise.all(drafts)).includes(false)) return
    navigate(path, close)
  })
}

function navigate(path: SheetPath, close = false) {
  const previous = tabs.active
  previous.viewport = view.getViewport()
  previous.selection = commandSelection
  previous.wire = view.getWireSelection()
  if (close) tabs.close(path, board)
  else tabs.activate(path, board)
  if (tabs.active === previous) return
  setDrawer(null)
  enterSheet()
  refreshSheetSignals()
  displayDocument(false)
  restoreSheetViewport()
  view.setValues(monitor.values, sheetLoops())
  if (!el('sheet-tabs').contains(document.activeElement)) view.focusForEditing()
}

// Capture the originating tab for events that may queue behind a navigation or worker reply.
function editSheet(action: () => void | Promise<void>, effect: EditEffect | (() => EditEffect) = 'layout') {
  const tab = displayedTab
  // An unused definition has no nodes in the board simulator, even when its own wiring changes.
  return commands.edit(() => { if (tabs.active === tab) return action() },
    () => unplaced ? 'layout' : typeof effect === 'function' ? effect() : effect)
}

function inCurrentSheet(action: () => void) {
  const tab = displayedTab
  return commands.inCurrentDocument(() => { if (tabs.active === tab) action() })
}

function setSheet(next: CircuitDocument) {
  if (next === doc) return
  board = replaceSheet(board, tabs.active.path, next)
  doc = next
  tabs.reconcile(board)
}

function sheetItemIds(sheet: CircuitDocument) {
  const ids = new Set(sheet.nodes.map(node => node.id))
  for (const item of sheet.annotations ?? []) ids.add(item.id)
  return ids
}

function sheetHasItems() {
  return doc.nodes.length > 0 || !!doc.annotations?.length
}

function enterSheet() {
  ++selectionVersion
  closeCanvasMenu()
  partFiles.cancel()
  newSubcircuit.close()
  closeAnnotationText()
  if (memoryDialog.open) memoryDialog.close()
  if (cartridgeDialog.open) cartridgeDialog.close()
  doc = sheetAt(board, tabs.active.path)!
  const present = sheetItemIds(doc)
  selected = new Set([...tabs.active.selection].filter(id => present.has(id)))
  commandSelection = selected
  // Unmounting an inspector may commit a draft. Its controls still belong to the outgoing tab.
  inspector.render(undefined, 0)
  displayedTab = tabs.active
  monitor.clearRows()
  chooseTool('select')
}

function restoreSheetViewport() {
  if (tabs.active.viewport) view.restoreViewport(tabs.active.viewport)
  else view.fit()
}

function refreshSheetSignals() {
  const instance = sheetInstancePath(board, tabs.active.path)
  unplaced = instance === undefined
  projection = instance?.length ? sheetSignals(board, instance, boardSources) : undefined
  wireSources = unplaced ? new Map() : projection?.wireSources ?? boardSources
  monitor.values = unplaced ? Object.create(null) : projection ? projection.project(engineValues, engineLoops).values : engineValues
  el('unplaced-signals').hidden = !unplaced
}

function sheetLoops() {
  if (unplaced || !engineLoops.length) return []
  return projection ? projection.loopNodes(engineLoops) : visibleLoopNodes(board, engineLoops)
}

const inspector = new ComponentInspector({
  getDocument: () => doc,
  nested: () => !!tabs.active.path.length && !unplaced,
  pendingCommand: () => commands.pending,
  updateEditControls,
  refresh: renderProperties,
  remove: ids => removeNodes(ids ?? selected),
  resize: setComponentSize,
  rename: renameComponent,
  editMemory,
  editText(id) {
    const item = doc.annotations?.find(annotation => annotation.id === id)
    if (item?.kind === 'text') editCanvasText(item.start, id)
  },
  openPart,
  savePart(id) {
    saveCircuit(inspector.captureEdits(), { path: displayedTab.path, id })
  },
  updatePart(id) { partFiles.chooseFile(id) },
  importRom(id) {
    void inCurrentSheet(() => {
      const target = doc.nodes.find(node => node.id === id)
      if (!target || (target.kind !== 'ROM' && target.kind !== 'Subcircuit') || !selected.has(id)) return
      const original = board, owner = tabs.active
      // A placed socket can share a cartridge with a memory elsewhere on the board.
      // A spare definition only programs its own memories until placed.
      const scope = unplaced ? doc : board
      const ownerPath = unplaced ? [] : sheetDefinitionPath(board, owner.path)!.map(step => step.part)
      const resetByDefault = unplaced ? undefined : !!(board.runtime?.display || board.runtime?.controller)
      openRomImporter(scope, target, ownerPath, resetByDefault, (next, restart) => editSheet(async () => {
        if (board !== original || tabs.active !== owner) throw Error('The circuit changed. Reopen the importer to choose the current targets.')
        const mode = restart ? 'restart' : 'edit'
        if (unplaced || !owner.path.length) await loadTopology(next, mode)
        else await installCircuit(next, mode)
      }, 'topology'))
    })
  },
  moveGate(id, side) {
    void editSheet(() => {
      setSheet(setGateLocation(doc, id, side))
      view.setCircuit(doc, true)
      renderProperties()
    })
  },
  input: editInput,
  editTopology(id, update) {
    void editSheet(async () => {
      const target = doc.nodes.find(node => node.id === id)
      if (!target) return
      const next = update(doc, target)
      if (next !== doc) await loadTopology(next)
      else renderProperties()
    }, 'topology')
  },
}, () => {
  if (!fastClock.hasDraft()) return
  return fastClock.commitDraft() ? commands.pending : Promise.resolve(false)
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
  return commands.canUndo || inspector.hasPendingEdits() || fastClock.hasDraft()
}
function undoEdit() { return travelHistory(-1) }
function redoEdit() { return travelHistory(1) }

function travelHistory(direction: -1 | 1, drafts = inspector.captureEdits()) {
  const version = selectionVersion
  return commands.travel(direction, drafts, async (target, effect) => {
    const previousSelection = commandSelection
    const sameSheet = sameSheetPath(target.path, tabs.active.path)
    if (sameSheet && version === selectionVersion) setSelection(target.selection)
    try {
      if (effect === 'topology') {
        await installCircuit(target.doc, 'edit')
      } else if (effect === 'runtime') {
        await installBindings(target.doc)
      } else if (effect === 'clock') {
        installClock(target.doc)
      } else if (typeof effect === 'object') {
        const id = effect.input
        const input = sheetAt(target.doc, target.path)!.nodes.find(n => n.id === id)!
        const result = await driveInput(target.path, id, input.value!)
        board = target.doc
        doc = sheetAt(board, tabs.active.path)!
        applyResult(result)
        // A live input edit can replace a shared part definition while its pins and wires stay in place.
        refreshPartLibrary()
        renderProperties()
      } else {
        const previousTab = tabs.active
        board = target.doc
        tabs.reconcile(board)
        const switched = tabs.active !== previousTab
        if (switched) enterSheet()
        else doc = sheetAt(board, tabs.active.path)!
        refreshSheetSignals()
        displayDocument(!switched)
        if (switched) restoreSheetViewport()
        view.setValues(monitor.values, sheetLoops())
        playback.refreshOscillationDescription()
      }
    } catch (error) {
      if (sameSheet && version === selectionVersion) setSelection(previousSelection)
      throw error
    }
    if (sameSheetPath(target.path, tabs.active.path)) commandSelection = target.selection
    if ((effect === 'topology' || effect === 'layout') && (!sameSheet || version !== selectionVersion) && selected.size) {
      // History can remove nodes while a newer selection or a sibling instance is visible.
      const present = sheetItemIds(doc)
      if ([...selected].some(id => !present.has(id))) setSelection(new Set([...selected].filter(id => present.has(id))))
      if (!sameSheet) commandSelection = selected
    }
  })
}

function placementLabel(n: Component) {
  // Imported part ports retain their spelling, but their names must be unique after trimming.
  if (tabs.active.path.length && (n.kind === 'Input' || n.kind === 'Output')) return n.label.trim() || n.kind
  return n.kind === 'Tunnel' ? n.label : n.label || n.kind
}

function existingLabels() {
  return new Set(doc.nodes.map(placementLabel))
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
  openPart,
  drawShape: (kind, start, end) => addAnnotation({ id: newId(), kind, start, end }),
  editText: editCanvasText,
  contextMenu: showCanvasActions,
  resize: setComponentSize,
  place(x, y, kind, tap) {
    if (isDeviceTool(tool)) {
      placeRuntimePorts(tool, { x, y })
      return
    }
    const type = kind ?? (kinds.includes(tool as Kind) ? (tool as Kind) : undefined)
    if (!type) return
    const id = newId(), partId = selectedPart?.id
    insertItems(async () => {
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
    void editSheet(() => {
      try {
        setSheet(moveComponents(doc, moving, dx, dy))
      } finally {
        view.setCircuit(doc, true)
      }
    })
  },
  connect(from, to, points) {
    notice('')
    void editSheet(async () => {
      const wire = createWire(from, to, points)
      await loadTopology({ ...doc, wires: [...doc.wires, wire] })
    }, 'topology')
  },
  toggle: editInput,
  message: notice,
  zoom(percent) {
    el('zoom-label').textContent = percent + '%'
  },
  deleteWire(index, source) {
    const target = doc.wires[index]
    if (!target) return
    void editSheet(async () => {
      // Paste or Undo may have changed the selection since the key was pressed.
      if (source === 'keyboard' && commandSelection.size) return deleteComponents(commandSelection)
      const wires = doc.wires.filter(wire => !sameWireEndpoints(wire, target))
      if (wires.length === doc.wires.length) return
      await loadTopology({ ...doc, wires })
      notice('')
    }, () => source === 'keyboard' && commandSelection.size ? removalEffect(commandSelection) : 'topology')
  },
})

function placeRuntimePorts(device: DeviceTool, point: Point) {
  insertItems(async () => {
    const key = deviceInfo[device].binding
    if (doc.runtime?.[key]) throw Error('This device is already connected. Use Runtime I/O to change its signals.')
    const labels = existingLabels()
    const nodes = portTemplates(device).map(template => ({ ...template, id: newId(),
      label: availableLabel(template.label, labels), x: point.x + template.x, y: point.y + template.y,
    }))
    const binding = bindDevicePorts(device, nodes)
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
  el('empty').hidden = sheetHasItems() || tool !== 'select'
  if (isDeviceTool(next) || kinds.includes(next as Kind)) {
    if (isDeviceTool(next)) notice(deviceInfo[next].description + ' by clicking the grid.')
    else if (next === 'Tunnel') notice('Click a wire to attach a tunnel, or click the grid to place one.')
    else if (next === 'Probe') notice('Click a wire or output pin to read its signal, or click the grid to place a probe.')
    else notice('Click the grid to place ' + (part?.circuit.name ?? next) + '.')
    if (el('library').classList.contains('drawer')) {
      setDrawer(null)
      el('schematic').focus({ preventScroll: true })
    }
  } else if (next === 'wire') notice('Click a pin to wire it, or click a wire to branch.')
  else if (next === 'pan') notice('Drag the grid to pan.')
  else if (next === 'rectangle') notice('Drag between opposite corners to draw a rectangle.')
  else if (next === 'line') notice('Drag from the start of the line to its end.')
  else if (next === 'text') notice('Click the grid to add text.')
  else notice('')
}

function selectNodes(ids: ReadonlySet<string>, allItems = false) {
  const version = ++selectionVersion
  const generation = commands.generation
  const tab = tabs.active
  const visible = doc
  setSelection(ids)
  void commands.enqueue(() => {
    const source = sheetAt(generation.closed?.doc ?? board, tab.path)
    let next = ids
    if (!source) next = new Set()
    else if (visible.nodes !== source.nodes || visible.annotations !== source.annotations) {
      const present = sheetItemIds(source)
      next = allItems ? present : new Set([...ids].filter(id => present.has(id)))
    }
    tab.selection = next
    if (generation.closed || tab !== tabs.active) return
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

function insertItems(create: () => ReadonlySet<string> | undefined | Promise<ReadonlySet<string> | undefined>,
  effect: EditEffect | (() => EditEffect) = 'topology') {
  const version = ++selectionVersion
  chooseTool('select')
  void editSheet(async () => {
    try {
      const ids = await create()
      if (ids) commandSelection = ids
    } finally {
      if (version === selectionVersion) setSelection(commandSelection)
    }
  }, effect)
}

function displayAnnotations() {
  view.setCircuit(doc, true)
  el('empty').hidden = sheetHasItems() || tool !== 'select'
}

function setAnnotations(annotations: Annotation[]) {
  setSheet({ ...doc, annotations })
  displayAnnotations()
}

function addAnnotation(annotation: Annotation) {
  insertItems(() => {
    checkCoordinates(annotation.start)
    if (annotation.kind !== 'text') checkCoordinates(annotation.end)
    setAnnotations([...doc.annotations ?? [], annotation])
    return new Set([annotation.id])
  }, 'layout')
}

function editCanvasText(start: Point, id?: string) {
  void inCurrentSheet(() => {
    const item = doc.annotations?.find(annotation => annotation.id === id)
    if (id && item?.kind !== 'text') return
    editAnnotationText(item?.kind === 'text' ? item.text : '', text => {
      if (!id) return addAnnotation({ id: newId(), kind: 'text', start, text })
      void editSheet(() => {
        const current = doc.annotations?.find(annotation => annotation.id === id)
        if (current?.kind !== 'text' || current.text === text) return
        setAnnotations(doc.annotations!.map(annotation => annotation === current ? { ...current, text } : annotation))
      })
    })
  })
}

function setComponentSize(id: string, percent: number, center?: Point) {
  void editSheet(() => {
    try {
      setSheet(resizeComponent(doc, id, percent, center))
    } finally {
      // End the corner-drag preview even if the new center is outside the grid.
      view.setCircuit(doc, true)
    }
    renderProperties()
  })
}

function renderProperties() {
  const node = selected.size === 1 ? doc.nodes.find(node => selected.has(node.id)) : undefined
  monitor.showSelected(unplaced ? undefined : node, wireSources)
  const drawing = doc.annotations?.find(item => selected.has(item.id))
  inspector.render(node, selected.size, drawing)
}

function renameComponent(node: Component, raw: string) {
  const trimmed = raw.trim()
  void editSheet(async () => {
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
    setSheet(next)
    view.setCircuit(doc, true)
    monitor.rename(target.id, label)
    playback.refreshOscillationDescription()
    renderProperties()
  }, node.kind === 'Tunnel' ? 'topology' : 'layout')
}

function editMemory(id: string) {
  void inCurrentSheet(() => {
    const target = doc.nodes.find(node => node.id === id)
    if (!target || !selected.has(id)) return
    openMemoryEditor(target, (contents, restart) => editSheet(async () => {
      const current = doc.nodes.find(node => node.id === id)
      if (!current) return
      const mode = restart && playback.error !== undefined ? 'restart' : 'edit'
      if (JSON.stringify(current.contents ?? {}) === JSON.stringify(contents)) {
        if (mode === 'restart') await installCircuit(board, mode)
        return
      }
      const updated: Component = { ...current, contents }
      if (!Object.keys(contents).length) delete updated.contents
      await loadTopology(replaceComponent(doc, current, updated), mode)
    }, 'topology'))
  })
}

function applyResult(result: Result) {
  const hasHighlights = Boolean(result.loopNodes.length || engineLoops.length)
  engineLoops = result.loopNodes
  let signalsChanged = false
  if (unplaced) Object.assign(engineValues, result.changes)
  else if (!projection) signalsChanged = monitor.update(result.changes)
  else {
    Object.assign(engineValues, result.changes)
    signalsChanged = monitor.update(projection.changes(result.changes, engineValues))
  }
  displaySimulation(result, signalsChanged || hasHighlights)
}

function displaySimulation(result: Result, redraw = true) {
  if (result.loopNodes.length && board.parts?.length)
    result = { ...result, loopNodes: visibleLoopNodes(board, result.loopNodes) }
  runtime.accept(result)
  playback.accept(result)
  if (redraw) view.setValues(monitor.values, sheetLoops())
  playback.render()
  if (result.status === 'oscillating') notice(el('engine-status').title, true)
}

// Read the position in the edit queue so rapid clicks each flip the previous value.
function editInput(id: string, raw?: string) {
  void editSheet(async () => {
    const node = doc.nodes.find(n => n.id === id)
    if (node?.kind !== 'Input' && node?.kind !== 'Switch') return
    if (raw === undefined && node.width !== 1) return
    const value = raw === undefined ? (node.value === '1' ? '0' : '1') : normalizeValue(raw, node.width)
    await changeValue(node, value)
  }, { input: id })
}

function driveInput(path: SheetPath, id: string, value: string) {
  const node = path.length ? sheetInputIds(board, path, id) : id
  const liveValue = !path.length && board.runtime?.controller === id ? controllerBits : value
  return simulation.send({ op: 'input', node, value: liveValue })
}

async function changeValue(n: Component, value: string) {
  if (unplaced) {
    if (n.value !== value) setSheet(replaceComponent(doc, n, { ...n, value }))
    displayDocument(true)
    return
  }
  if (tabs.active.path.length && n.kind === 'Input') {
    notice('This input is driven by the parent circuit.')
    return
  }
  if (n.value !== value) {
    const reply = await driveInput(tabs.active.path, n.id, value)
    setSheet(replaceComponent(doc, n, { ...n, value }))
    applyResult(reply)
  }
  if (selected.size === 1 && selected.has(n.id)) inspector.setInputValue(value)
}

// Commit the editor document only after the Worker has prepared and settled
// its candidate. The old document and simulator survive malformed imports.
function loadTopology(next: CircuitDocument, mode: 'edit' | 'restart' = 'edit') {
  const prepared = prepareDocumentEdit(next, doc)
  const checked = prepared.document
  // Internal edits already contain validated positions and routes. Share their
  // records across history and keep the validator's inferred Probe widths.
  checked.nodes = next.nodes.map((node, i) => node.width === checked.nodes[i].width ? node : checked.nodes[i])
  if (next.parts) checked.parts = next.parts
  checked.wires = next.wires
  if (unplaced && mode === 'edit') {
    setSheet(checked)
    displayDocument(true)
    return
  }
  if (tabs.active.path.length) return installCircuit(replaceSheet(board, tabs.active.path, checked), mode)
  return installPreparedCircuit(prepared, mode)
}

function installClock(next: CircuitDocument) {
  board = next
  doc = sheetAt(board, tabs.active.path)!
  fastClock.refresh()
  if (playback.fastRunning) playback.retime()
}

async function installBindings(next: CircuitDocument) {
  // Changing the controller also restores the released Input's configured value.
  // Observing different output pins only changes Rust's capture settings.
  if (board.runtime?.controller !== next.runtime?.controller || playback.error !== undefined) {
    await installCircuit(next, 'edit')
    return
  }
  const observers = observerBindings(next.runtime, boardSources)
  const current = observerBindings(board.runtime, boardSources)
  // Keyboard mappings are handled by the editor. Keep the current trace and frame when the pins stay the same.
  const reply = JSON.stringify(observers) === JSON.stringify(current)
    ? undefined : await simulation.send({ op: 'observe', observers })
  if (board.runtime?.audio && !next.runtime?.audio) playback.muteSound()
  else if (reply) playback.clearSound()
  board = next
  doc = sheetAt(board, tabs.active.path)!
  runtime.bindDocument(board, reply !== undefined)
  updateDeviceButtons()
  if (reply) applyResult(reply)
}

function installCircuit(document: CircuitDocument, mode: 'edit' | 'restart' | OpenProject) {
  const wireSources = new Map<string, Endpoint>()
  return installPreparedCircuit({ document, wireSources, circuit: topology(document, wireSources) }, mode)
}

async function installPreparedCircuit(
  prepared: ReturnType<typeof prepareDocument>,
  mode: 'initial' | 'edit' | 'restart' | OpenProject,
) {
  const { document: checked, wireSources: nextWireSources, circuit } = prepared
  const project = typeof mode === 'object' ? mode : undefined
  const controller = checked.runtime?.controller
  const liveValue = mode === 'edit' && controller === board.runtime?.controller ? controllerBits : '00000000'
  let result: Result
  try {
    result = await simulation.send({ op: mode === 'edit' && playback.result ? 'edit' : 'load', circuit,
      observers: observerBindings(checked.runtime, nextWireSources),
      ...(controller && { liveInput: { node: controller, value: liveValue } }) })
  } catch (error) {
    if (!playback.result && project && !project.deletingCurrent) pendingOpen = () => installPreparedCircuit(prepared, project)
    if (!playback.result || (mode === 'restart' && playback.error !== undefined)) playback.unavailable(error)
    throw error
  }
  pendingOpen = undefined
  if (project || !checked.runtime?.audio) playback.muteSound()
  else playback.clearSound()
  if (mode !== 'edit') {
    playback.reset()
    runtime.reset()
  }
  controllerBits = liveValue
  const previousTab = tabs.active
  if (project) {
    previousTab.viewport = view.getViewport()
    previousTab.wire = view.getWireSelection()
    previousTab.selection = commandSelection
    if (!initialPlaceholder) {
      // Keep the outgoing editor available until its deletion is committed.
      const draft = project.deletingCurrent ? autosave.snapshot(board) : await autosave.retain(board, board !== savedDocument)
      if (draft) sessions.set(draft.id, { document: board, savedDocument, ...draft,
        sheets: tabs.snapshot(), history: commands.history() })
    }
    initialPlaceholder = !!project.placeholder
    commands.generation.closed = { projectId: autosave.projectId, doc: board, path: previousTab.path, selection: commandSelection }
    if (clipboard?.library) {
      // A concurrent save can fork the active project's storage ID. Capture it when leaving.
      const sourceId = clipboard.library.inactiveProjectId ?? autosave.projectId
      clipboard.library.inactiveProjectId = sourceId === project.id ? undefined : sourceId
    }
    tabs.reset(checked, project.session?.sheets)
    if (fileControls.renameDialog.open) fileControls.renameDialog.close('cancel')
  } else tabs.reconcile(checked)
  board = checked
  if (project) fastClock.openBoard(!!board.runtime?.display)
  const switched = previousTab !== tabs.active || !!project
  if (switched) enterSheet()
  else doc = sheetAt(board, tabs.active.path)!
  runtime.bindDocument(board)
  boardSources = nextWireSources
  engineValues = Object.assign(Object.create(null), result.changes)
  engineLoops = result.loopNodes
  refreshSheetSignals()
  displayDocument(!switched)
  if (switched) restoreSheetViewport()
  // Removing a focused inspector field can synchronously commit its draft.
  // Keep those change handlers in the outgoing document until its controls are gone.
  if (project) commands.generation = {}
  displaySimulation(result)
  if (mode === 'initial' || project) {
    commands.restoreHistory(project?.session?.history)
    if (project) {
      if (project.record?.needsExport === false) savedDocument = board
      else if (project.session) savedDocument = project.session.savedDocument
      else savedDocument = project.record ? undefined : board
      sessions.delete(project.id)
      clearExampleLink()
      if (project.placeholder) autosave.reset(project.id)
      else await autosave.open(project.id, board, board !== savedDocument, project.record, project.session?.recoveryRevision)
    }
    updateEditControls()
  }
}

function refreshPartLibrary() {
  if (doc.parts === displayedParts) return
  displayedParts = doc.parts
  if (selectedPart) {
    const part = doc.parts?.find(p => p.id === selectedPart!.id && canPlacePart(p))
    chooseTool(part ? 'Subcircuit' : 'select', part)
  }
  refreshPalette()
}

function displayDocument(preserveInteraction: boolean) {
  refreshPartLibrary()
  updateDeviceButtons()
  view.setCircuit(doc, preserveInteraction, wireSources, tabs.active.wire)
  view.setSelection(selected)
  el('empty').hidden = sheetHasItems() || tool !== 'select'
  el('project-title').textContent = board.name
  el('counts').textContent =
    doc.nodes.length +
    ' component' +
    (doc.nodes.length === 1 ? '' : 's') +
    ' · ' +
    doc.wires.length +
    ' wire' +
    (doc.wires.length === 1 ? '' : 's')
  monitor.render(doc, !unplaced)
  renderProperties()
}

function removalEffect(ids: ReadonlySet<string>): EditEffect {
  return doc.nodes.some(node => ids.has(node.id)) ? 'topology' : 'layout'
}

function removeNodes(ids?: ReadonlySet<string>) {
  void editSheet(() => deleteComponents(ids ?? commandSelection),
    () => removalEffect(ids ?? commandSelection))
}

function deleteComponents(removing: ReadonlySet<string>) {
  return applyRemoval(removeComponents(doc, removing))
}

async function applyRemoval(next: CircuitDocument) {
  if (next === doc) return
  if (next.nodes === doc.nodes) {
    const drawingsChanged = next.annotations !== doc.annotations
    setSheet(next)
    if (drawingsChanged) displayAnnotations()
    else displayDocument(true)
  } else await loadTopology(next)
  const present = sheetItemIds(doc)
  commandSelection = new Set([...commandSelection].filter(id => present.has(id)))
  setSelection(new Set([...selected].filter(id => present.has(id))))
}

async function step(operation: RunOperation) {
  const result = await simulation.send(operation)
  applyResult(result)
  return result
}
el('recover').onclick = () => {
  void commands.inCurrentDocument(async () => {
    if (playback.error === undefined) return
    if (pendingOpen) await pendingOpen()
    else await installCircuit(board, 'restart')
  })
}
playback.bindControls(inspector)
inspector.onToolbarAction(el('player-open'), drafts => {
  void commands.inCurrentDocument(async () => {
    if ((await Promise.all(drafts)).includes(false)) return
    await playback.pauseForPlayer()
    openCircuitPlayer(board)
  })
})
inspector.onToolbarAction(el('runtime-setup'), drafts => {
  void commands.inCurrentDocument(async () => {
    if (!(await Promise.all(drafts)).includes(false)) runtime.open()
  })
})

// Finish the originating inspector's edits before archiving its project.
let pendingReplacements = 0
function queueOpen(open: () => Promise<void>, pressDrafts: Promise<boolean>[]) {
  const drafts = [...pressDrafts, ...inspector.captureEdits()]
  // A replacement resets the placement tool and changes the destination sheet.
  // Expose the palette and grid again once the last queued file has settled.
  pendingReplacements++
  el('palette').inert = el('schematic').inert = true
  el('sheet-panel').setAttribute('aria-busy', 'true')
  let performed = false
  return commands.enqueue(async () => {
    try {
      if (!(await Promise.all(drafts)).includes(false)) {
        await open()
        performed = true
      }
    } finally {
      if (--pendingReplacements === 0) {
        el('palette').inert = el('schematic').inert = false
        el('sheet-panel').removeAttribute('aria-busy')
      }
    }
  }).then(ok => ok && performed)
}

function clearExampleLink() {
  const url = new URL(location.href)
  if (url.searchParams.has('example')) {
    url.searchParams.delete('example')
    history.replaceState(history.state, '', url)
  }
}

function saveBrowserDraft(circuit: CircuitDocument) {
  initialPlaceholder = false
  clearExampleLink()
  autosave.save(circuit, circuit !== savedDocument)
}

function saveCircuit(drafts: Promise<boolean>[], part?: { path: SheetPath; id: string }) {
  const generation = commands.generation
  function download() {
    // An open may finish before this download, after earlier edits to the visible file.
    const circuit = generation.closed?.doc ?? board
    if (part) {
      const source = sheetAt(circuit, part.path)?.parts?.find(entry => entry.id === part.id)
      if (!source) throw Error('This part is no longer in the library.')
      downloadCircuit(source.circuit)
      return
    }
    downloadCircuit(circuit)
    if (generation.closed) {
      const id = generation.closed.projectId
      const session = sessions.get(id)
      if (session?.document === circuit) {
        session.savedDocument = circuit
        if (!session.localOnly) void autosave.markExported(session.revision, id)
      }
    } else if (savedDocument !== circuit) {
      savedDocument = circuit
      autosave.exported(circuit)
    }
    notice('Circuit downloaded.')
  }
  // Starting the simulator leaves the initial document intact. Earlier edits and drafts still go first.
  if (commands.pending === initialLoad && !drafts.length) download()
  else void commands.enqueue(async () => {
    if (!(await Promise.all(drafts)).includes(false)) download()
  })
}

const fileControls = bindFileControls(inspector, {
  requestOpen: (read, drafts) => queueOpen(async () =>
    installPreparedCircuit(prepareDocument(await read()), { id: newId() }), drafts),
  save: saveCircuit,
  name: () => board.name,
  hasUnsavedChanges: () => commands.pendingChanges > 0 || (board !== savedDocument && !autosave.isSaved(board))
    || [...sessions.values()].some(session => session.localOnly && session.document !== session.savedDocument)
    || fastClock.hasDraft() || runtime.hasDraft() || newSubcircuit.hasDraft() || annotationTextHasDraft(),
  rename(name) {
    void commands.edit(() => {
      if (board.name === name) return
      board = { ...board, name }
      doc = sheetAt(board, tabs.active.path)!
      tabs.reconcile(board)
      el('project-title').textContent = name
    })
  },
})

const renderProjects = bindProjectPicker(inspector,
  (id, drafts) => queueOpen(() => switchProject(id), drafts), refreshProjects,
  (id, drafts) => queueOpen(() => deleteProject(id), drafts))

let projectListRequest = 0
async function refreshProjects() {
  const request = ++projectListRequest
  await commands.pending
  await autosave.settled
  const names = await projectNames()
  if (request === projectListRequest) renderProjects(Array.from(names, ([id, name]) => ({ id, name })), autosave.projectId)
}

async function projectNames() {
  let projects: ProjectInfo[] | undefined
  try { projects = await autosave.store.list() }
  catch { notice('Could not read saved projects. Showing projects from this tab.', true) }
  const names = new Map(projects?.map(project => [project.id, project.name]))
  for (const [id, session] of sessions) {
    if (session.localOnly || !projects) names.set(id, session.document.name)
    else if (!names.has(id)) sessions.delete(id)
  }
  if (!initialPlaceholder && (!projects || names.has(autosave.projectId) || autosave.hasLocalRevision))
    names.set(autosave.projectId, board.name)
  return names
}

async function switchProject(id: string, deletingCurrent = false) {
  if (id === autosave.projectId) return
  const session = sessions.get(id)
  let record: DraftRecord | undefined
  if (!session?.localOnly) {
    try { record = await autosave.store.read(id) }
    catch (error) {
      if (!session) throw error
      record = { document: session.document, revision: session.revision, needsExport: session.document !== session.savedDocument }
    }
  }
  if (session && (session.localOnly || session.revision === record?.revision)) {
    await installCircuit(session.document, { id, record, session, deletingCurrent })
  } else {
    if (!record) throw Error('The saved project could not be found.')
    await installPreparedCircuit(prepareDocument(record.document), { id, record, deletingCurrent })
  }
}

async function deleteProject(id: string) {
  await autosave.settled
  const current = id === autosave.projectId
  const target = current ? autosave.snapshot(board) : sessions.get(id)
  const memoryOnly = target?.localOnly && !target.recoveryRevision
  // A failed local save can share an ID with another tab's newer durable revision.
  const expectedRevision = target?.localOnly ? target.recoveryRevision : current ? target?.revision : undefined
  if (current) {
    const remaining = await projectNames()
    remaining.delete(id)
    const next = [...sessions.keys()].reverse().find(key => remaining.has(key)) ?? remaining.keys().next().value
    if (next) await switchProject(next, true)
    else await installPreparedCircuit(prepareDocument(emptyCircuit()), { id: newId(), deletingCurrent: true, placeholder: true })
  }
  let removed = true
  try {
    if (!memoryOnly) removed = await autosave.remove(id, expectedRevision)
  } catch (error) {
    if (current) await switchProject(id)
    throw error
  }
  sessions.delete(id)
  if (!removed && await autosave.store.has(id)) {
    if (initialPlaceholder) await switchProject(id)
    notice('Local copy deleted. A newer version was saved in another tab.')
  }
}

const newSubcircuit = bindNewSubcircuit()
inspector.onToolbarAction(newSubcircuit.button, drafts => {
  const owner = displayedTab
  void commands.inCurrentDocument(async () => {
    if ((await Promise.all(drafts)).includes(false) || tabs.active !== owner) return
    const names = new Set(doc.parts?.map(part => part.circuit.name))
    const taken = (name: string) => !!doc.parts?.some(part => part.circuit.name === name)
    newSubcircuit.open(availableLabel('Untitled subcircuit', names), name => {
      if (tabs.active !== owner) return
      void editSheet(() => {
        if (taken(name)) throw Error('A subcircuit with this name is already in the library.')
        const part = { id: newId(), circuit: { ...emptyCircuit(), name } }
        setSheet({ ...doc, parts: [...doc.parts ?? [], part] })
        navigate([...owner.path, { part: part.id }])
      })
    }, taken)
  })
})

const partFiles = bindPartFiles((file, replaceId) => {
  inspector.commitDraft()
  void editSheet(async () => {
    const circuit = await readPartFile(file)
    if (replaceId) {
      await loadTopology(replacePartDefinition(doc, replaceId, circuit))
      notice('Subcircuit definition updated.')
    } else {
      const names = new Set(doc.parts?.map(part => part.circuit.name))
      const part = { id: newId(), circuit: { ...circuit, name: availableLabel(circuit.name.trim() || 'Untitled part', names) } }
      setSheet({ ...doc, parts: [...doc.parts ?? [], part] })
      displayDocument(true)
      chooseTool('Subcircuit', part)
    }
  }, replaceId ? 'topology' : 'layout')
})

function requestPartDeletion(id: string, drafts: Promise<boolean>[]) {
  void editSheet(async () => {
    if ((await Promise.all(drafts)).includes(false)) return
    const part = doc.parts?.find(part => part.id === id)
    if (!part) return
    const next = removePartDefinition(doc, id)
    const count = doc.nodes.length - next.nodes.length
    let message = 'Delete “' + part.circuit.name + '” and its contents from this library?'
    if (count) {
      const instances = count === 1 ? '1 placed instance' : count + ' placed instances'
      message += '\n\nThis also removes ' + instances + ' on this sheet, including attached wires and runtime connections.'
      if (tabs.active.path.length) message += ' This affects every instance of “' + doc.name + '”.'
    }
    if (!window.confirm(message)) return
    await applyRemoval(next)
    notice('Subcircuit deleted.')
  }, () => doc.nodes.some(node => node.partId === id) ? 'topology' : 'layout')
}

function updateDeviceButtons() {
  for (const button of el('palette').querySelectorAll<HTMLButtonElement>('[data-device]')) {
    const device = deviceInfo[button.dataset.device as DeviceTool]
    button.disabled = !!tabs.active.path.length || Boolean(board.runtime?.[device.binding])
    button.title = tabs.active.path.length ? 'Place runtime devices on the main board.' : button.disabled ? 'Already connected. Configure signals in Runtime I/O.'
      : device.description
  }
}

function refreshPalette() {
  el('component-count').textContent = String(kinds.length - 1 + deviceTools.length + (doc.parts?.length ?? 0))
  renderPalette(tool, chooseTool, doc.parts ?? [], selectedPart?.id, (button, part, action) => {
    inspector.onToolbarAction(button, drafts => {
      if (action === 'Delete') requestPartDeletion(part, drafts)
      else requestNavigation([...tabs.active.path, { part }], false, drafts)
    })
  })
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
    } else if (key === 'a' && !event.shiftKey && (sheetHasItems() || commands.pending)) {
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
  selectNodes(sheetItemIds(doc), true)
  view.focusForEditing()
}

function canRotate(ids: ReadonlySet<string>) {
  return ids.size > 0 && !doc.annotations?.some(item => ids.has(item.id))
}

function rotateSelection(degrees: 90 | -90) {
  if (selected.size) chooseTool('select')
  void editSheet(() => {
    if (!canRotate(commandSelection)) return
    setSheet(rotateComponents(doc, commandSelection, degrees))
    view.setCircuit(doc, true)
    renderProperties()
  })
}

function clipboardPoints(nodes: Component[], annotations: Annotation[] | undefined): readonly Point[] {
  if (!annotations?.length) return nodes
  const points: Point[] = [...nodes]
  for (const annotation of annotations) {
    points.push(annotation.start)
    if (annotation.kind !== 'text') points.push(annotation.end)
  }
  return points
}

function copySelection() {
  const generation = commands.generation
  const tab = tabs.active
  const request = commands.enqueue(() => {
    const root = generation.closed?.doc ?? board
    const source = sheetAt(root, tab.path)
    if (!source) return
    const ids = generation.closed || tabs.active !== tab ? tab.selection : commandSelection
    if (!ids.size) return
    const nodes = source.nodes.filter(n => ids.has(n.id))
    const annotations = source.annotations?.filter(item => ids.has(item.id))
    if (nodes.length + (annotations?.length ?? 0) !== ids.size) return
    const wires = source.wires.filter(w => ids.has(w.from.node) && ids.has(w.to.node))
    const points = clipboardPoints(nodes, annotations)
    const origin = { x: points[0].x, y: points[0].y }
    for (const point of points) {
      origin.x = Math.min(origin.x, point.x)
      origin.y = Math.min(origin.y, point.y)
    }
    const usedParts = new Set(nodes.map(n => n.partId))
    const parts = source.parts?.filter(p => usedParts.has(p.id))
    const path = parts?.length ? sheetDefinitionPath(root, tab.path) : undefined
    clipboard = { circuit: { version: 1, name: source.name, nodes, wires, parts, annotations }, origin, lastPaste: origin,
      library: path ? { path, inactiveProjectId: generation.closed?.projectId } : undefined }
    notice(annotations?.length ? (ids.size === 1 ? 'Drawing copied.' : ids.size + ' items copied.') :
      nodes.length === 1 ? 'Component copied.' : nodes.length + ' components copied.')
  })
  pendingCopy = request
  void request.then(() => { if (pendingCopy === request) pendingCopy = undefined })
}

function pasteSelection(at?: Point) {
  if (!pendingCopy && !clipboard) return
  insertItems(async () => {
    const contents = clipboard
    if (!contents) return
    const library = contents.library
    const sameProject = library && (library.inactiveProjectId === undefined || library.inactiveProjectId === autosave.projectId)
    const destination = sameProject && sheetDefinitionPath(board, tabs.active.path)
    const source = destination && sameSheetPath(library.path, destination)
      ? refreshCopiedParts(contents.circuit, doc) : contents.circuit
    const copies = new Map(source.nodes.map(node => [node.id, newId()]))
    const target = at ?? view.keyboardPasteAnchor(clipboardPoints(source.nodes, source.annotations), source.wires, contents.origin, contents.lastPaste)
    const labels = existingLabels()
    const nextSuffix = new Map<string, number>()
    const place = (point: Point) => rebasePoint(point, contents.origin, target)
    const nodes = source.nodes.map(n => ({
      ...n, ...place(n), id: copies.get(n.id)!,
      label: n.kind === 'Tunnel' ? n.label : availableLabel(placementLabel(n), labels, nextSuffix),
    }))
    const wires = source.wires.map(w => ({
      from: { ...w.from, node: copies.get(w.from.node)! }, to: { ...w.to, node: copies.get(w.to.node)! },
      points: w.points.map(place),
    }))
    const annotations = source.annotations?.map(item => ({ ...mapAnnotationPoints(item, place), id: newId() })) ?? []
    if (nodes.length) {
      const shared = importCopiedParts(doc, nodes, source.parts ?? [])
      const withDrawings = annotations.length ? { ...shared.doc, annotations: [...shared.doc.annotations ?? [], ...annotations] } : shared.doc
      await loadTopology({ ...withDrawings,
        nodes: [...doc.nodes, ...shared.nodes], wires: [...doc.wires, ...wires] })
    } else setAnnotations([...doc.annotations ?? [], ...annotations])
    contents.lastPaste = target
    return new Set([...copies.values(), ...annotations.map(item => item.id)])
  }, () => clipboard?.circuit.nodes.length ? 'topology' : 'layout')
}

const modKey = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'
function updateEditControls() {
  el<HTMLButtonElement>('undo').disabled = !canUndo()
  el<HTMLButtonElement>('redo').disabled = !commands.canRedo
  el<HTMLButtonElement>('rotate').disabled = !canRotate(selected)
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
      { label: 'Rotate clockwise', icon: 'rotate', shortcut: 'R', run: () => rotateSelection(90), disabled: !canRotate(selected) },
      { label: 'Rotate counterclockwise', icon: 'rotateBack', shortcut: 'Shift+R', run: () => rotateSelection(-90), disabled: !canRotate(selected) },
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
      { label: 'Select all', icon: 'select', shortcut: modKey + 'A', run: selectAll, disabled: !sheetHasItems() },
      { label: 'Fit circuit', icon: 'fit', shortcut: 'F', run: () => view.fit(), disabled: !sheetHasItems() })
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
displayDocument(false)
if (sheetHasItems()) view.fit()
const initialLoad = commands.enqueue(() => installPreparedCircuit(initialCircuit, 'initial'))
document.querySelectorAll<HTMLElement>('body > [inert]').forEach(surface => { surface.inert = false })
