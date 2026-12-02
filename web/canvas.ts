import type { Kind, Endpoint, WireSource, WireTarget, Point, CircuitDocument, Component, Wire } from './model'
import { componentScale, defaultComponentProperties, isArithmetic, terminalKey, MIN_SIZE_PERCENT, MAX_SIZE_PERCENT } from './model'
import {
  GRID,
  LED_PIN_SIDE,
  LED_SIDE,
  PIN_SIDE,
  snap,
  same,
  compact,
  componentBounds,
  hasArithmeticAuxPins,
  isMemory,
  isPlexer,
  symbolFootprint,
  selectionBounds,
  selectionHalfHeight,
  selectionHalfWidth,
  flipLabelSide,
  tunnelShape,
  verticalPins,
  bendPath,
  pinLeg,
  pinOffsetX,
  pinWidthLabel,
  pins,
  route,
  translatedWirePoints,
  hitSegment,
  compileBranches,
  fitViewport,
  type Bounds,
  type Pin,
  type Junction,
} from './canvas-geometry'
import { autoBranch, autoRoute, betweenTaps, crossesBody, fromPin, joinBranch, reattachWire, toPin, toWaypoint, WireBodyIndex, type RoutingBounds } from './wire-routing'
import { drawNode, drawWire, hitsNodeLabel, ledColor, signalColor } from './canvas-symbols'

type Tool = 'select' | 'pan' | 'wire' | Kind
type WireTap = { from: WireSource; points: Point[]; via?: WireTarget }
export type CanvasMenuTarget =
  | { kind: 'components'; addProbe?: () => void }
  | { kind: 'wire'; addProbe(): void; remove(): void }
  | { kind: 'grid'; point: Point; placeInput(): void }
export interface CanvasCallbacks {
  select(ids: ReadonlySet<string>): void
  place(x: number, y: number, kind?: Kind, tap?: WireTap): void
  move(ids: ReadonlySet<string>, dx: number, dy: number): void
  resize(id: string, sizePercent: number, center: Point): void
  connect(from: WireSource, to: WireTarget, points: Point[]): void
  toggle(id: string): void
  message(message: string): void
  zoom(percent: number): void
  deleteWire(index: number): void
  contextMenu?(client: Point, target: CanvasMenuTarget): void
}
type Placed = { node: Component; pins: Pin[]; bounds: Bounds; outputSignals?: Endpoint[] }
type Trace = { source: Endpoint; path: Point[]; bounds: Bounds }
type Line = Trace & { wire: Wire; index: number; bodyDetour: boolean }
type Hit = { line: Line; segment: number; at: Point; junction?: Junction }
type Draft = { start: Pin; path: Point[]; axis: 'h' | 'v'; trunk?: Point[]; tappedLine?: Line }
type Placement = { node: Component; branch?: { draft: Draft; path: Point[] } }
type MoveGesture = {
  type: 'move'
  start: Point
  ids: ReadonlySet<string>
  nodes: Component[]
  delta: Point
  moved: boolean
}
type ResizeHandle = { node: Component; corner: Point }
type ResizeGesture = ResizeHandle & { type: 'resize'; start: Point; sizePercent: number }
type Gesture =
  | { type: 'pan'; start: Point; origin: Point }
  | { type: 'tap' }
  | MoveGesture
  | ResizeGesture
  | { type: 'marquee'; start: Point; box: Bounds | null; additive: boolean }
  | { type: 'startWire'; start: Point }
const endpoint = (p: Endpoint): Endpoint => ({ node: p.node, pin: p.pin })
const intersects = (a: Bounds, b: Bounds) =>
  a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top
const inBox = (p: Point, b: Bounds) => p.x >= b.left && p.x <= b.right && p.y >= b.top && p.y <= b.bottom
const samePin = (a: Endpoint, b: Endpoint) => a.node === b.node && a.pin === b.pin
const asSource = (p: Pin): WireSource => p.side === 'in' ? { ...endpoint(p), side: 'in' } : endpoint(p)
const asTarget = (p: Pin): WireTarget => p.side === 'out' ? { ...endpoint(p), side: 'out' } : endpoint(p)
const sameWire = (a: Wire, b: Wire) => samePin(a.from, b.from) && samePin(a.to, b.to) &&
  a.from.side === b.from.side && a.to.side === b.to.side
const signalKey = (e: Endpoint) => JSON.stringify([e.node, e.pin])
const JUNCTION_RADIUS = 3.8
const OVERVIEW_NODE_COLOR = '#405b50'

function lineBounds(path: Point[]): Bounds {
  const b = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (const p of path) {
    b.left = Math.min(b.left, p.x)
    b.right = Math.max(b.right, p.x)
    b.top = Math.min(b.top, p.y)
    b.bottom = Math.max(b.bottom, p.y)
  }
  return b
}

function elbow(a: Point, b: Point, axis: 'h' | 'v'): Point {
  return axis === 'h' ? { x: b.x, y: a.y } : { x: a.x, y: b.y }
}

function bodyBounds(node: Component, halfWidth: number): Bounds {
  if (isMemory(node.kind) || isPlexer(node.kind) || isArithmetic(node.kind)) return symbolFootprint(node)
  if (node.kind === 'LED') return componentBounds(node, LED_SIDE / 2)
  if (node.kind === 'Tunnel') {
    const { halfLength, halfHeight } = tunnelShape(node)
    return componentBounds(node, halfLength + 2, halfHeight + 2)
  }
  const box = componentBounds(node, halfWidth), scale = componentScale(node)
  // Keep half a grid clear at each pin while enclosing the full body on a pinless side.
  const inputInset = node.kind === 'Input' || node.kind === 'Clock' ? 0
    : Math.max(0, halfWidth + pinOffsetX(node, 'in') + GRID / 2) * scale
  const outputInset = node.kind === 'Output' || node.kind === 'Probe' ? 0
    : Math.max(0, halfWidth - pinOffsetX(node, 'out') + GRID / 2) * scale
  switch (node.rotation) {
    case 90:
      box.top += inputInset
      box.bottom -= outputInset
      break
    case 180:
      box.right -= inputInset
      box.left += outputInset
      break
    case 270:
      box.bottom -= inputInset
      box.top += outputInset
      break
    default:
      box.left += inputInset
      box.right -= outputInset
  }
  return box
}

// Leave clearance around the symbol and its label, with the pin ends accessible.
function routingBounds(node: Component): RoutingBounds {
  const box: RoutingBounds = bodyBounds(node, 48), scale = componentScale(node)
  box.component = node
  if (node.kind === 'Tunnel' || node.kind === 'LED') return box
  const flip = flipLabelSide(node)
  const before = (flip ? 6 : 24) * scale
  const after = (flip ? 24 : 6) * scale
  if (verticalPins(node)) {
    box.left -= before
    box.right += after
  } else {
    box.top -= before
    box.bottom += after
  }
  return box
}

function resizeCorners(node: Component): Point[] {
  const { left, right, top, bottom } = selectionBounds(node)
  return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
}

function resizeCursor({ node, corner }: ResizeHandle) {
  return (corner.x < node.x) === (corner.y < node.y) ? 'nwse-resize' : 'nesw-resize'
}

export class CircuitCanvas {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private callbacks: CanvasCallbacks
  private doc: CircuitDocument = { version: 1, name: '', nodes: [], wires: [] }
  private items = new Map<string, Placed>()
  private routingObstacles: RoutingBounds[] | null = null
  private tapPreview: { pos: Point; placement: Placement } | null = null
  private autoWire: { from: Pin; to: Pin; start: Point; axis?: Draft['axis']; path: Point[] } | null = null
  private lines: Line[] = []
  private traces: Trace[] = []
  private sharedPaintOrder = new Map<string, number>()
  private junctions: Junction[] = []
  private sources = new Map<string, Endpoint>()
  private wireSources: ReadonlyMap<string, Endpoint> = new Map()
  private fixedWidthProbes: Set<string> | null = null
  private visibleNodes: Placed[] = []
  private visibleLines: Line[] = []
  private visibleTraces: Trace[] = []
  private visibleDots: Junction[] = []
  private overview: { image: HTMLCanvasElement; leds: { id: string; x: number; y: number; side: number }[] } | null = null
  private values: Record<string, string[]> = {}
  private loops = new Set<string>()
  private selection: ReadonlySet<string> = new Set()
  private selectedWire: number | null = null
  private showPinWidths = true
  private tool: Tool = 'select'
  private scale = 1
  private origin: Point = { x: 0, y: 0 }
  private width = 0
  private height = 0
  private dpr = 1
  private viewDirty = true
  private pointerScreen: Point | null = null
  private hover: Pin | null = null
  private draft: Draft | null = null
  private shiftDown = false
  private gesture: Gesture | null = null
  private pinch: { startZoom: number; anchor: Point; touchDistance?: number } | null = null
  private space = false
  private activePointer: number | null = null
  private pendingTouchSelection: (() => void) | null = null

  constructor(canvas: HTMLCanvasElement, callbacks: CanvasCallbacks) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')!
    this.callbacks = callbacks
    canvas.tabIndex = 0
    canvas.style.touchAction = 'none'
    canvas.addEventListener('pointerdown', this.down)
    canvas.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      this.openContextMenu(this.screen(event))
    })
    canvas.addEventListener('pointermove', this.move)
    canvas.addEventListener('pointerup', this.up)
    const cancelPointer = (event: PointerEvent) => {
      if (event.pointerId === this.activePointer) this.cancelGesture()
    }
    canvas.addEventListener('pointercancel', cancelPointer)
    canvas.addEventListener('lostpointercapture', cancelPointer)
    canvas.addEventListener('pointerleave', () => {
      if (this.activePointer === null) {
        this.pointerScreen = null
        this.hover = null
        this.render()
      }
    })
    canvas.addEventListener('wheel', this.wheel, { passive: false })
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const)
      canvas.addEventListener(type, this.touchPinch, { passive: false })
    canvas.addEventListener('gesturestart', this.startPinch, { passive: false })
    canvas.addEventListener('keydown', this.keyDown)
    const blur = () => {
      this.space = false
      this.shiftDown = false
      this.cancelActiveGestures()
      this.cursor()
      if (this.draft) this.render()
    }
    canvas.addEventListener('blur', () => {
      canvas.classList.remove('pointer-focus')
      blur()
    })
    window.addEventListener('blur', blur)
    window.addEventListener('keydown', e => {
      if (e.code !== 'Space' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
      if (e.target === canvas) e.preventDefault()
      // Space-drag also works after using a board control. Let Space alone
      // keep its native button or checkbox activation.
      else if (e.target !== document.body && !(e.target instanceof HTMLButtonElement) &&
          !(e.target instanceof HTMLInputElement && e.target.type === 'checkbox')) return
      if (!this.space) {
        this.space = true
        this.cursor()
      }
    })
    window.addEventListener('keyup', (e) => {
      if (e.key === 'Shift' && this.shiftDown) {
        this.shiftDown = false
        if (this.draft) this.render()
      }
      if (e.code === 'Space' && this.space) {
        this.space = false
        this.cursor()
      }
    })
    new ResizeObserver(() => this.render()).observe(canvas)
    this.cursor()
    this.render()
  }

  setCircuit(doc: CircuitDocument, preserveInteraction = false, wireSources?: ReadonlyMap<string, Endpoint>) {
    const selected =
      preserveInteraction && this.selectedWire !== null
        ? this.lines.find((line) => line.index === this.selectedWire)?.wire
        : undefined
    this.doc = doc
    this.fixedWidthProbes = null
    if (wireSources) this.wireSources = wireSources
    else if (!preserveInteraction) this.wireSources = new Map()
    this.items.clear()
    for (const node of doc.nodes) this.items.set(node.id, this.makeItem(node))
    this.selectedWire = null
    if (preserveInteraction) {
      if ([...this.selection].some(id => !this.items.has(id)))
        this.selection = new Set([...this.selection].filter(id => this.items.has(id)))
      if (selected) {
        const index = doc.wires.findIndex(w => sameWire(w, selected))
        if (index >= 0) this.selectedWire = index
      }
      const g = this.gesture
      if (g?.type === 'move') {
        if (g.nodes.some(node => !this.items.has(node.id))) this.releaseGesture()
        else {
          g.nodes = g.nodes.map(node => this.items.get(node.id)!.node)
          if (g.moved) this.previewNodes(g)
        }
      } else if (g?.type === 'resize') {
        const node = this.items.get(g.node.id)?.node
        if (!node || !same(node, g.node) || node.kind !== g.node.kind || node.rotation !== g.node.rotation ||
            componentScale(node) !== componentScale(g.node) || selectionHalfHeight(node) !== selectionHalfHeight(g.node) ||
            selectionHalfWidth(node) !== selectionHalfWidth(g.node)) {
          this.releaseGesture()
        } else {
          g.node = { ...node }
          this.previewResize(g)
        }
      }
      if (this.hover) {
        const pin = this.getPin(this.hover, this.hover.side)
        const pointer = this.pointer
        this.hover =
          pin && pointer && Math.hypot(pin.x - pointer.x, pin.y - pointer.y) * this.scale <= 9
            ? pin
            : null
      }
    } else {
      this.releaseGesture()
      this.endPinch()
      this.selection = new Set()
      this.draft = null
      this.hover = null
    }
    this.rebuildLines()
    if (this.draft) {
      const { start, path, tappedLine } = this.draft
      const pin = this.getPin(start, start.side)
      const current = tappedLine && this.lines.find(({ wire }) => sameWire(wire, tappedLine.wire))
      const lostTrunk = tappedLine && (!current || current.path.length !== tappedLine.path.length ||
        current.path.some((p, i) => !same(p, tappedLine.path[i])))
      if (!pin || pin.width !== start.width || pin.rotation !== start.rotation || lostTrunk)
        this.draft = null
      else {
        this.draft.start = pin
        this.draft.tappedLine = current
        if (path.length === 1) this.draft.path = [pin]
        else if (!same(start, pin)) {
          const lead = pin.rotation ? fromPin(pin, path[1], [routingBounds(this.items.get(pin.node)!.node)])
            : [pin, elbow(pin, path[1], 'h'), path[1]]
          this.draft.path = compact([...lead, ...path.slice(2)])
        }
      }
    }
    this.render()
  }

  private releaseGesture() {
    const id = this.activePointer
    this.gesture = null
    this.activePointer = null
    this.pendingTouchSelection = null
    if (id !== null && this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id)
  }

  setValues(values: Record<string, string[]>, loopNodes: string[]) {
    this.values = values
    this.loops = new Set(loopNodes)
    this.render()
  }

  setShowPinWidths(visible: boolean) {
    if (this.showPinWidths === visible) return
    this.showPinWidths = visible
    this.render()
  }

  setSelection(ids: ReadonlySet<string>) {
    this.selection = new Set([...ids].filter(id => this.items.has(id)))
    const g = this.gesture
    if (g?.type === 'resize' && (this.selection.size !== 1 || !this.selection.has(g.node.id)))
      this.cancelGesture()
    if (this.selection.size) this.selectedWire = null
    this.render()
  }

  private selectNodes(ids: ReadonlySet<string>) {
    this.selection = ids
    this.callbacks.select(ids)
  }

  setTool(tool: Tool) {
    if (this.gesture || this.pendingTouchSelection) this.cancelGesture()
    this.tool = tool
    this.draft = null
    this.hover = null
    this.cursor()
    this.render()
  }

  private cancelActiveGestures() {
    if (this.activePointer !== null) this.cancelGesture()
    this.endPinch()
  }

  zoomBy(factor: number) {
    this.cancelActiveGestures()
    this.zoomAt(this.scale * factor, { x: this.width / 2, y: this.height / 2 })
  }

  keyboardPasteAnchor(nodes: readonly Point[], origin: Point, lastPaste: Point): Point {
    const next = { x: lastPaste.x + 4 * GRID, y: lastPaste.y + 6 * GRID }
    const leftTop = this.world({ x: 0, y: 0 })
    const rightBottom = this.world({ x: this.width, y: this.height })
    let width = 0, height = 0
    for (const node of nodes) {
      const dx = node.x - origin.x, dy = node.y - origin.y
      const x = next.x + dx, y = next.y + dy
      if (x >= leftTop.x && x <= rightBottom.x && y >= leftTop.y && y <= rightBottom.y) return next
      width = Math.max(width, dx)
      height = Math.max(height, dy)
    }
    // Center a group that fits. For a very large group, keep a real component in view.
    const center = this.world({ x: this.width / 2, y: this.height / 2 })
    const dx = width <= rightBottom.x - leftTop.x ? width / 2 : nodes[0].x - origin.x
    const dy = height <= rightBottom.y - leftTop.y ? height / 2 : nodes[0].y - origin.y
    return { x: snap(center.x - dx), y: snap(center.y - dy) }
  }

  fit() {
    this.cancelActiveGestures()
    if (!this.items.size) {
      this.scale = 1
      this.origin = { x: 0, y: 0 }
    } else {
      let left = Infinity,
        top = Infinity,
        right = -Infinity,
        bottom = -Infinity
      const include = (b: Bounds) => {
        left = Math.min(left, b.left)
        right = Math.max(right, b.right)
        top = Math.min(top, b.top)
        bottom = Math.max(bottom, b.bottom)
      }
      for (const item of this.items.values()) include(item.bounds)
      for (const line of this.lines) include(line.bounds)
      const view = fitViewport({ left, top, right, bottom }, this.width, this.height)
      this.scale = view.scale
      this.origin = view.origin
    }
    this.callbacks.zoom(Number((this.scale * 100).toPrecision(3)))
    this.viewDirty = true
    this.render()
  }

  private symbolBounds(node: Component): Bounds {
    if (node.kind === 'Tunnel' || node.kind === 'LED') return selectionBounds(node)
    const bounds = componentBounds(node, 60), scale = componentScale(node)
    if (hasArithmeticAuxPins(node.kind)) {
      // Four-sided symbols have an offset caption and a value at either output.
      const caption = Math.min(155, (node.label || node.kind).length * 12)
      const right = !node.rotation || node.rotation === 90
      bounds.left -= (right ? 65 : Math.max(65, caption)) * scale
      bounds.right += (right ? Math.max(65, caption) : 65) * scale
      bounds.top -= 62 * scale
      bounds.bottom += 62 * scale
      return bounds
    }
    const flip = flipLabelSide(node)
    if (verticalPins(node)) {
      // The label sits beside the body; upright pin readouts extend beyond its end.
      const labelWidth = 12 + Math.min(155, (node.label || node.kind).length * 12)
      bounds.left -= (flip ? 18 : labelWidth) * scale
      bounds.right += (flip ? Math.max(60, labelWidth) : 60) * scale
      bounds.top -= (node.rotation === 270 ? 54 : 14) * scale
      bounds.bottom += (node.rotation === 90 ? 54 : 14) * scale
    } else {
      // Multiline bus values can start just past the edge of a long caption.
      const outputPadding = node.width > 8 ? 80 : 65
      bounds.left -= (node.rotation === 180 ? outputPadding : 22) * scale
      bounds.right += (node.rotation === 180 ? 22 : outputPadding) * scale
      bounds.top -= 56 * scale
      const extraLead = (node.kind === 'Bit Extender' && node.extensionType === 'input') || isPlexer(node.kind)
      bounds.bottom += (extraLead ? 22 : 10) * scale
    }
    return bounds
  }

  private makeItem(node: Component): Placed {
    const nodePins = pins(node), scale = componentScale(node), bounds = this.symbolBounds(node)
    for (const pin of nodePins) {
      if (node.kind === 'Tunnel' && pin.side === 'out') continue
      const { x, y, align, maxWidth } = pinWidthLabel(node, pin, scale)
      const width = maxWidth * scale
      const left = align === 'left' ? x : align === 'right' ? x - width : x - width / 2
      bounds.left = Math.min(bounds.left, left - 2 * scale)
      bounds.right = Math.max(bounds.right, left + width + 2 * scale)
      bounds.top = Math.min(bounds.top, y - 7 * scale)
      bounds.bottom = Math.max(bounds.bottom, y + 7 * scale)
    }
    const outputs = this.wireSources.size ? nodePins.filter(p => p.side === 'out') : []
    const outputSignals = outputs.map(pin => this.netSource(pin))
    return { node, pins: nodePins, bounds,
      outputSignals: outputSignals.some((signal, i) => !samePin(signal, outputs[i])) ? outputSignals : undefined }
  }

  private getPin(p: Endpoint, side: Pin['side']) {
    return this.items.get(p.node)?.pins.find((pin) => pin.side === side && pin.pin === p.pin)
  }

  private netSource(pin: Pin): Endpoint {
    return this.wireSources.get(terminalKey(pin, pin.side)) ?? pin
  }

  private pinValue(pin: Pin): string | undefined {
    const signal = this.wireSources.get(terminalKey(pin, pin.side)) ??
      (pin.side === 'out' || this.items.get(pin.node)?.node.kind === 'Tunnel' ? pin : undefined)
    return signal && this.values[signal.node]?.[signal.pin]
  }

  private sameContact(a: Pin, b: Pin) {
    return samePin(a, b) && (a.side === b.side || this.items.get(a.node)?.node.kind === 'Tunnel')
  }

  // Return the contact whose width the joined net will use. Prefer a when both agree.
  private connectionPin(a: Pin, b: Pin): Pin | null {
    if (a.width === b.width) return a
    const isProbe = (id: string) => this.items.get(id)?.node.kind === 'Probe'
    if (!isProbe(a.node) && !isProbe(b.node)) return null
    if (!this.fixedWidthProbes) {
      // Only probe-only nets can adopt another width. Follow probe-to-probe
      // links from every probe touching a fixed-width terminal.
      const fixed = new Set<string>(), neighbors = new Map<string, string[]>()
      for (const { from, to } of this.doc.wires) {
        const left = isProbe(from.node), right = isProbe(to.node)
        if (left && right) {
          for (const [id, other] of [[from.node, to.node], [to.node, from.node]]) {
            const adjacent = neighbors.get(id)
            if (adjacent) adjacent.push(other)
            else neighbors.set(id, [other])
          }
        } else if (left || right) fixed.add(left ? from.node : to.node)
      }
      for (const id of fixed) for (const other of neighbors.get(id) ?? []) fixed.add(other)
      this.fixedWidthProbes = fixed
    }
    const flexibleA = isProbe(a.node) && !this.fixedWidthProbes.has(a.node)
    const flexibleB = isProbe(b.node) && !this.fixedWidthProbes.has(b.node)
    if (flexibleA && flexibleB) return a.width > b.width ? a : b
    if (flexibleA) return b
    return flexibleB ? a : null
  }

  private get obstacles() {
    return this.routingObstacles ??= Array.from(this.items.values(), ({ node }) => routingBounds(node))
  }

  private previewNodes(g: MoveGesture) {
    for (const node of g.nodes) {
      const placed = { ...node, x: node.x + g.delta.x, y: node.y + g.delta.y }
      this.items.set(node.id, this.makeItem(placed))
    }
  }

  private previewResize(g: ResizeGesture) {
    const node = g.node
    const growth = g.sizePercent / (node.sizePercent ?? 100) - 1
    const resized = { ...node, sizePercent: g.sizePercent,
      x: node.x + (g.corner.x - node.x) * growth,
      y: node.y + (g.corner.y - node.y) * growth,
    }
    this.items.set(node.id, this.makeItem(resized))
  }

  private wirePath(from: Pin, to: Pin, points: Point[]) {
    const endpointBodies = [
      routingBounds(this.items.get(from.node)!.node), routingBounds(this.items.get(to.node)!.node),
    ]
    if (!from.rotation && !to.rotation && from.side === 'out' && to.side === 'in') {
      const path = route(from, to, points)
      const first = path[1], last = path.at(-2)
      if ((!first || !last || (first.x > from.x && first.y === from.y && last.x < to.x && last.y === to.y)) &&
          !endpointBodies.some(box => crossesBody(path, box)))
        return path
    }
    return reattachWire(from, to, points, endpointBodies)
  }

  private clearAutomaticPath(path: Point[], from: Pin, to: Pin, index: WireBodyIndex) {
    const blocked = index.blockers(path, from.node, to.node)
    if (!blocked) return path
    const ends = [routingBounds(this.items.get(from.node)!.node), routingBounds(this.items.get(to.node)!.node)]
    // A detour can reach another component outside the original path.
    // Only retry when we add a previously unseen obstacle.
    let count
    do {
      count = blocked.size
      path = autoRoute(from, to, ends.concat(Array.from(blocked, routingBounds)))
      index.blockers(path, from.node, to.node, blocked)
    } while (blocked.size > count)
    return path
  }

  private rebuildLines(changedNodes?: ReadonlySet<string>) {
    this.routingObstacles = null
    this.autoWire = null
    this.viewDirty = true
    let bodyIndex: WireBodyIndex | undefined
    const layout = (wire: Wire, from: Pin, to: Pin) => {
      const g = this.gesture
      const points = g?.type === 'move' && g.moved
        ? translatedWirePoints(wire, g.ids, g.delta.x, g.delta.y)
        : wire.points
      const initial = this.wirePath(from, to, points)
      let path = initial
      if (!points.length && this.items.size > (from.node === to.node ? 1 : 2)) {
        bodyIndex ??= new WireBodyIndex(Array.from(this.items.values(), item => item.node))
        path = this.clearAutomaticPath(initial, from, to, bodyIndex)
      }
      return { path, bounds: lineBounds(path), bodyDetour: path !== initial }
    }

    if (changedNodes) {
      const area = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
      for (const id of changedNodes) {
        const body = symbolFootprint(this.items.get(id)!.node)
        area.left = Math.min(area.left, body.left)
        area.top = Math.min(area.top, body.top)
        area.right = Math.max(area.right, body.right)
        area.bottom = Math.max(area.bottom, body.bottom)
      }
      let sharedChanged = false
      for (const line of this.lines) {
        const { wire } = line
        // A previously clear automatic path only changes if a body lands on it.
        // Retry all previous detours since a body may have vacated an earlier candidate.
        if (!line.bodyDetour && !changedNodes.has(wire.from.node) && !changedNodes.has(wire.to.node)) {
          if (wire.points.length || !intersects(area, line.bounds) || !crossesBody(line.path, area)) continue
        }
        const from = this.getPin(wire.from, wire.from.side ?? 'out')!
        const to = this.getPin(wire.to, wire.to.side ?? 'in')!
        Object.assign(line, layout(wire, from, to))
        if (this.sharedPaintOrder.size && this.sharedPaintOrder.has(signalKey(line.source))) sharedChanged = true
      }
      // Unbranched traces already reference their individual lines.
      if (!sharedChanged) return
    } else {
      this.lines = []
      for (const [index, wire] of this.doc.wires.entries()) {
        const from = this.getPin(wire.from, wire.from.side ?? 'out')
        const to = this.getPin(wire.to, wire.to.side ?? 'in')
        if (!from || !to) continue
        this.lines.push({ index, wire, source: endpoint(this.netSource(from)), ...layout(wire, from, to) })
      }
    }
    this.rebuildTraces()
  }

  private rebuildTraces() {
    const nets = new Map<string, Point[][]>()
    this.sources.clear()
    for (const { source, path } of this.lines) {
      const key = signalKey(source)
      const net = nets.get(key)
      if (net) net.push(path)
      else {
        nets.set(key, [path])
        this.sources.set(key, source)
      }
    }
    const { shared, junctions } = compileBranches(nets)
    this.junctions = junctions
    // Individual wires stay selectable, while a common trunk is painted only once.
    this.traces = this.lines.filter(line => !shared.has(signalKey(line.source)))
    this.sharedPaintOrder.clear()
    for (const [net, paths] of shared) {
      this.sharedPaintOrder.set(net, this.doc.wires.length + this.sharedPaintOrder.size)
      const source = this.sources.get(net)!
      for (const path of paths) this.traces.push({ source, path, bounds: lineBounds(path) })
    }
  }

  private screen(e: Pick<MouseEvent, 'clientX' | 'clientY'>): Point {
    const b = this.canvas.getBoundingClientRect()
    return { x: e.clientX - b.left, y: e.clientY - b.top }
  }
  private world(p: Point): Point {
    return { x: (p.x - this.origin.x) / this.scale, y: (p.y - this.origin.y) / this.scale }
  }
  private get pointer(): Point | null {
    return this.pointerScreen && this.world(this.pointerScreen)
  }
  private pinAt(point: Point): Pin | null {
    const tol = Math.max(5, Math.min(14, 9 / this.scale))
    const start = this.draft?.start
    let nearest: Pin | null = null
    let distance = Infinity
    for (let i = this.visibleNodes.length - 1; i >= 0; i--) {
      const item = this.visibleNodes[i]
      if (!inBox(point, item.bounds)) continue
      const scale = componentScale(item.node)
      const halfPin = (item.node.kind === 'LED' ? LED_PIN_SIDE : PIN_SIDE) * scale / 2
      let radius = Math.max(tol, 4.5 * scale)
      // Keep the body center and the separate pins selectable on compact symbols.
      if (item.node.kind === 'LED') radius = 4.5 * scale
      if (item.node.kind === 'Transistor') radius = Math.min(radius, GRID * scale)
      for (const pin of item.pins) {
        const dx = pin.x - point.x, dy = pin.y - point.y
        const d = Math.hypot(dx, dy)
        const pinRadius = item.node.kind === 'Controlled Buffer' && pin.side === 'in' && pin.pin === 1
          ? Math.min(radius, GRID * scale) : radius
        if (d > distance || (d > pinRadius && Math.max(Math.abs(dx), Math.abs(dy)) > halfPin)) continue
        if (d === distance && nearest) {
          // Coincident contacts are independently reachable once a wire starts.
          if (!start || this.sameContact(start, pin)) continue
          if (!this.sameContact(start, nearest)) {
            if (!this.connectionPin(start, pin)) continue
            if (this.connectionPin(start, nearest) &&
                (pin.side === start.side || nearest.side !== start.side)) continue
          }
        }
        nearest = pin
        distance = d
      }
      // The foreground symbol and its caption cover pins on components behind them.
      if (inBox(point, bodyBounds(item.node, 49)) || (!this.overview && hitsNodeLabel(this.ctx, item.node, point))) break
    }
    return nearest
  }
  private nodeAt(point: Point): Component | null {
    for (let i = this.visibleNodes.length - 1; i >= 0; i--) {
      const item = this.visibleNodes[i]
      if (!inBox(point, item.bounds)) continue
      const n = item.node, scale = componentScale(n), body = bodyBounds(n, 49)
      if (n.kind === 'Tunnel' || n.kind === 'LED') {
        if (inBox(point, body)) return n
        continue
      }
      if (verticalPins(n)) {
        body.left -= 4 * scale
        body.right += 4 * scale
      } else {
        body.top -= 4 * scale
        body.bottom += 4 * scale
      }
      if (inBox(point, body) || (!this.overview && hitsNodeLabel(this.ctx, n, point))) return n
    }
    if (this.overview) {
      // Tiny gates are drawn as at least one screen pixel in the overview.
      let nearest: Component | null = null, distance = 2 / this.scale
      for (const { node } of this.visibleNodes) {
        const d = Math.hypot(node.x - point.x, node.y - point.y)
        if (d < distance) {
          nearest = node
          distance = d
        }
      }
      return nearest
    }
    return null
  }

  private get visibleSelection() {
    const drag = this.gesture
    return drag?.type === 'move' && drag.moved ? drag.ids : this.selection
  }

  private resizableNode() {
    const ids = this.visibleSelection
    if (this.tool !== 'select' || this.draft || this.gesture?.type === 'marquee' || ids.size !== 1)
      return null
    const [id] = ids
    return this.items.get(id)?.node
  }

  private resizeHandleSide(node: Component) {
    return node.kind === 'LED' ? Math.min(7, GRID / 2 * componentScale(node) * this.scale) : 7
  }

  private resizeHandleAt(pos: Point, pin: Pin | null): ResizeHandle | null {
    const node = this.resizableNode()
    if (!node || this.shiftDown) return null
    // At small zoom levels the hit areas can overlap a pin or the body center.
    // Give the nearest target the gesture, leaving even small symbols movable.
    let distance = Math.hypot(pos.x - node.x, pos.y - node.y)
    if (pin) distance = Math.min(distance, Math.hypot(pos.x - pin.x, pos.y - pin.y))
    const radius = node.kind === 'LED' ? Math.min(10 / this.scale, GRID / 2 * componentScale(node)) : 10 / this.scale
    let handle: ResizeHandle | null = null
    for (const corner of resizeCorners(node)) {
      const d = Math.hypot(pos.x - corner.x, pos.y - corner.y)
      if (d < distance && d <= radius) {
        handle = { node, corner }
        distance = d
      }
    }
    if (handle) {
      const side = this.resizeHandleSide(node)
      const halfGrip = (side + Math.min(1.5, side / 2)) / 2
      const offset = Math.max(Math.abs(pos.x - handle.corner.x), Math.abs(pos.y - handle.corner.y)) * this.scale
      if (offset > halfGrip) {
        const body = this.nodeAt(pos)
        if (body && body.id !== node.id) return null
      }
    }
    return handle
  }
  private wireAt(point: Point): Hit | null {
    let junction: Junction | undefined
    for (let i = this.visibleDots.length - 1; i >= 0; i--) {
      const dot = this.visibleDots[i]
      if (Math.hypot(point.x - dot.x, point.y - dot.y) <= JUNCTION_RADIUS) {
        junction = dot
        break
      }
    }
    const target = junction ?? point
    const tol = Math.max(2, Math.min(16 * this.scale, 6)) / this.scale
    const box = { left: target.x - tol, right: target.x + tol, top: target.y - tol, bottom: target.y + tol }
    const paintOrder = (line: Line) => line.index === this.selectedWire ? Infinity
      : this.sharedPaintOrder.get(signalKey(line.source)) ?? line.index
    let best: Hit | null = null,
      distance = Infinity
    for (let i = this.visibleLines.length - 1; i >= 0; i--) {
      const line = this.visibleLines[i]
      if (!intersects(box, line.bounds) || (junction && signalKey(line.source) !== junction.net)) continue
      const hit = hitSegment(line.path, target, junction ? 0 : tol)
      if (hit && (hit.distance < distance ||
          (hit.distance === distance && best && paintOrder(line) > paintOrder(best.line)))) {
        best = { line, at: hit.at, segment: hit.segment, junction }
        distance = hit.distance
      }
    }
    return best
  }

  private zoomAt(scale: number, center: Point, anchor = this.world(center)) {
    this.scale = Math.max(Math.min(0.000001, this.scale), Math.min(4, scale))
    this.origin = { x: center.x - anchor.x * this.scale, y: center.y - anchor.y * this.scale }
    this.callbacks.zoom(Number((this.scale * 100).toPrecision(3)))
    this.viewDirty = true
    this.render()
  }

  private wheel = (e: WheelEvent) => {
    e.preventDefault()
    if (this.pinch || this.activePointer !== null) return
    const mode = e.deltaMode
    const line = mode === WheelEvent.DOM_DELTA_LINE
    const page = mode === WheelEvent.DOM_DELTA_PAGE
    const dx = e.deltaX * (page ? this.width : line ? 16 : 1)
    const dy = e.deltaY * (page ? this.height : line ? 16 : 1)
    const center = this.screen(e)
    this.pointerScreen = center
    if (e.ctrlKey) {
      const factor = Math.exp(-Math.max(-50, Math.min(50, dy)) / 100)
      this.zoomAt(this.scale * factor, center)
    } else {
      this.origin.x -= e.shiftKey ? dx || dy : dx
      if (!e.shiftKey) this.origin.y -= dy
      this.viewDirty = true
      this.render()
    }
  }

  private touchPinch = (event: TouchEvent) => {
    const [a, b] = event.targetTouches
    if (!b) {
      if (this.pinch?.touchDistance !== undefined) this.endPinch()
      return
    }
    event.preventDefault()
    const center = this.screen({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 })
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
    if (event.type !== 'touchmove') {
      this.cancelActiveGestures()
      this.pinch = { startZoom: this.scale, anchor: this.world(center), touchDistance: Math.max(1, distance) }
    } else if (this.pinch?.touchDistance && distance > 0) {
      this.pointerScreen = center
      this.zoomAt(this.pinch.startZoom * distance / this.pinch.touchDistance, center, this.pinch.anchor)
    }
  }

  // WebKit reports the total magnification since gesturestart. Keep one world
  // point under the gesture center, even if the center moves during the pinch.
  private startPinch = (event: Event) => {
    event.preventDefault()
    if (this.activePointer !== null || this.pinch) return
    const e = event as MouseEvent & { scale: number }
    const center = this.screen(e)
    this.pinch = { startZoom: this.scale, anchor: this.world(center) }
    window.addEventListener('gesturechange', this.changePinch, { passive: false })
    window.addEventListener('gestureend', this.changePinch, { passive: false })
    window.addEventListener('blur', this.endPinch)
    this.changePinch(event)
  }

  private changePinch = (event: Event) => {
    if (!this.pinch) return
    event.preventDefault()
    const e = event as MouseEvent & { scale: number }
    if (Number.isFinite(e.scale) && e.scale > 0) {
      this.pointerScreen = this.screen(e)
      this.zoomAt(this.pinch.startZoom * e.scale, this.pointerScreen, this.pinch.anchor)
    }
    if (e.type === 'gestureend') this.endPinch()
  }

  private endPinch = () => {
    this.pinch = null
    window.removeEventListener('gesturechange', this.changePinch)
    window.removeEventListener('gestureend', this.changePinch)
    window.removeEventListener('blur', this.endPinch)
  }

  focusForEditing() {
    // Selecting components gives the next Copy to the circuit, even when a
    // monitor reading was highlighted before the click or keyboard shortcut.
    window.getSelection()?.removeAllRanges()
    this.canvas.focus({ preventScroll: true })
  }

  // A second finger can turn a component or wire press into a pinch.
  private selectOnPress(event: PointerEvent, ids?: ReadonlySet<string>, line?: Line) {
    const doc = this.doc
    const apply = () => {
      if (ids && ids !== this.selection)
        this.selectNodes(doc === this.doc ? ids : new Set([...ids].filter(id => this.items.has(id))))
      const current = line && (doc === this.doc ? line : this.lines.find(({ wire }) => sameWire(wire, line.wire)))
      this.selectedWire = current?.index ?? null
      if (current) this.callbacks.message('Wire selected. Press Delete to remove it.')
    }
    if (event.pointerType === 'touch') this.pendingTouchSelection = apply
    else apply()
  }

  private down = (e: PointerEvent) => {
    // R and other editing shortcuts can activate :focus-visible after a pointer click.
    this.canvas.classList.add('pointer-focus')
    if (e.ctrlKey && e.button === 0 && !this.pinch && this.activePointer === null) {
      e.preventDefault()
      this.openContextMenu(this.screen(e))
      return
    }
    if (this.pinch || this.activePointer !== null || (e.button !== 0 && e.button !== 1)) return
    e.preventDefault()
    this.focusForEditing()
    this.activePointer = e.pointerId
    this.shiftDown = e.shiftKey
    this.canvas.setPointerCapture(e.pointerId)
    const screen = this.screen(e),
      pos = this.world(screen)
    this.pointerScreen = screen
    if (this.tool === 'pan' || this.space || e.button === 1 || e.altKey) {
      this.gesture = { type: 'pan', start: screen, origin: { ...this.origin } }
    } else if ((this.tool !== 'select' && this.tool !== 'wire') || this.draft) {
      // A second finger can turn this contact into a pinch. Commit touch edits on release.
      if (e.pointerType === 'touch') this.gesture = { type: 'tap' }
      else this.commitTap(pos, e.shiftKey)
    } else {
      const pin = this.pinAt(pos)
      this.hover = pin
      const handle = this.resizeHandleAt(pos, pin)
      if (handle) {
        this.hover = null
        this.gesture = {
          type: 'resize', node: { ...handle.node }, corner: handle.corner, start: pos,
          sizePercent: handle.node.sizePercent ?? 100,
        }
      } else if (pin) {
        this.draft = { start: pin, path: [pin], axis: 'h' }
        this.selectOnPress(e)
        this.gesture = { type: 'startWire', start: screen }
        this.callbacks.message('Choose a pin or wire. Click the grid to add a bend.')
      } else {
        const node = this.nodeAt(pos)
        const hit = node ? null : this.wireAt(pos)
        if (hit && (this.tool === 'wire' || e.shiftKey)) {
          this.draft = this.branch(hit)
          this.selectOnPress(e)
          this.gesture = { type: 'startWire', start: screen }
          this.callbacks.message('Branch started. Choose a pin or wire.')
        } else if (this.tool === 'select' && node) {
          if (e.shiftKey) {
            const ids = new Set(this.selection)
            if (!ids.delete(node.id)) ids.add(node.id)
            this.selectOnPress(e, ids)
          } else {
            const ids = this.selection.has(node.id) ? this.selection : new Set([node.id])
            this.selectOnPress(e, ids)
            const nodes = [node]
            for (const id of ids) {
              if (id !== node.id) nodes.push(this.items.get(id)!.node)
            }
            this.gesture = {
              type: 'move', start: pos, ids, nodes, delta: { x: 0, y: 0 }, moved: false,
            }
          }
        } else if (hit && this.tool === 'select') {
          this.selectOnPress(e, new Set(), hit.line)
        } else if (this.tool === 'select') {
          this.gesture = { type: 'marquee', start: pos, box: null, additive: e.shiftKey }
        } else {
          this.selectOnPress(e, new Set())
          this.callbacks.message('Start at a pin or click an existing wire to branch.')
        }
      }
    }
    this.cursor()
    this.render()
  }

  private commitTap(pos: Point, shift: boolean) {
    if (this.tool !== 'select' && this.tool !== 'wire' && this.tool !== 'pan') {
      this.placeComponent(this.placement(this.tool, pos))
    } else if (this.draft) {
      this.hover = this.pinAt(pos)
      if (this.hover) this.finishWire(this.hover)
      else {
        const hit = !shift && !this.nodeAt(pos) && this.wireAt(pos)
        if (hit) this.finishOnWire(hit)
        else this.addBend(pos)
      }
    }
  }

  private updateDrag(g: Extract<Gesture, { type: 'move' | 'marquee' | 'resize' }>, pos: Point) {
    const dx = pos.x - g.start.x, dy = pos.y - g.start.y
    const dragged = Math.hypot(dx, dy) * this.scale > 4
    if (g.type === 'marquee') {
      if (!dragged && !g.box) return false
      g.box = lineBounds([g.start, pos])
      return true
    }
    if (g.type === 'resize') {
      const original = g.node.sizePercent ?? 100
      if (!dragged && g.sizePercent === original) return false
      // Project the drag onto the selection diagonal to preserve the aspect ratio.
      const width = 2 * (g.corner.x - g.node.x), height = 2 * (g.corner.y - g.node.y)
      const growth = (dx * width + dy * height) / (width * width + height * height)
      const percent = Math.max(MIN_SIZE_PERCENT, Math.min(MAX_SIZE_PERCENT, Math.round(original * (1 + growth))))
      if (percent === g.sizePercent) return false
      g.sizePercent = percent
      this.previewResize(g)
      this.rebuildLines(new Set([g.node.id]))
      return true
    }
    if (!g.moved && !dragged) return false
    const started = !g.moved
    g.moved = true
    // A group keeps every relative offset, even when imported parts came off-grid.
    const anchor = g.nodes.length === 1 ? g.nodes[0] : { x: 0, y: 0 }
    const delta = { x: snap(anchor.x + dx) - anchor.x, y: snap(anchor.y + dy) - anchor.y }
    if (!same(delta, g.delta)) {
      g.delta = delta
      this.previewNodes(g)
      this.rebuildLines(g.ids)
      return true
    }
    return started
  }

  private trackPointer(screen: Point): Point {
    this.pointerScreen = screen
    const g = this.gesture
    if (g?.type === 'pan') {
      this.origin = { x: g.origin.x + screen.x - g.start.x, y: g.origin.y + screen.y - g.start.y }
      this.viewDirty = true
    }
    return this.world(screen)
  }

  private move = (e: PointerEvent) => {
    if (this.pinch || (this.activePointer !== null && this.activePointer !== e.pointerId)) return
    this.shiftDown = e.shiftKey
    const pos = this.trackPointer(this.screen(e))
    const g = this.gesture
    let repaint: boolean
    if (g?.type === 'move' || g?.type === 'marquee' || g?.type === 'resize') {
      repaint = this.updateDrag(g, pos)
    } else {
      const pin = this.pinAt(pos)
      repaint = pin !== this.hover || this.draft !== null ||
        (this.tool !== 'select' && this.tool !== 'pan' && this.tool !== 'wire')
      this.hover = pin
    }
    this.cursor()
    if (repaint || this.viewDirty) this.render()
  }

  private up = (e: PointerEvent) => {
    if (this.activePointer !== e.pointerId) return
    const screen = this.screen(e),
      pos = this.trackPointer(screen),
      g = this.gesture
    if (g?.type === 'move' || g?.type === 'marquee' || g?.type === 'resize') this.updateDrag(g, pos)
    this.gesture = null
    this.activePointer = null
    const pick = this.pendingTouchSelection
    this.pendingTouchSelection = null
    pick?.()
    if (g?.type === 'tap') {
      if (document.elementFromPoint(e.clientX, e.clientY) === this.canvas) this.commitTap(pos, e.shiftKey)
    } else if (g?.type === 'move') {
      const node = g.nodes[0]
      if (g.moved) {
        if (g.delta.x || g.delta.y) this.callbacks.move(g.ids, g.delta.x, g.delta.y)
      } else if (g.ids.size > 1) {
        this.selectNodes(new Set([node.id]))
      } else if (node.kind === 'Input' && node.width === 1) {
        this.callbacks.toggle(node.id)
      }
    } else if (g?.type === 'resize') {
      if (g.sizePercent !== (g.node.sizePercent ?? 100)) {
        const { x, y } = this.items.get(g.node.id)!.node
        this.callbacks.resize(g.node.id, g.sizePercent, { x, y })
      }
    } else if (g?.type === 'marquee') {
      this.selectedWire = null
      const ids = new Set(g.additive ? this.selection : [])
      if (g.box)
        for (const { node } of this.items.values()) if (inBox(node, g.box)) ids.add(node.id)
      this.selectNodes(ids)
    } else if (
      g?.type === 'startWire' && this.draft && !same(screen, g.start) &&
      document.elementFromPoint(e.clientX, e.clientY) === this.canvas
    ) {
      const pin = this.pinAt(pos)
      // Adjacent contacts can be closer than the normal drag threshold.
      const dragged = Math.hypot(g.start.x - screen.x, g.start.y - screen.y) > 5
      if (pin && (dragged || (!this.draft.tappedLine && !same(pin, this.draft.start)))) this.finishWire(pin)
      else if (!pin && dragged && !e.shiftKey && !this.nodeAt(pos)) {
        const hit = this.wireAt(pos)
        if (hit) this.finishOnWire(hit)
      }
    }
    this.canvas.releasePointerCapture(e.pointerId)
    this.cursor()
    this.render()
  }

  private cancelGesture() {
    const g = this.gesture
    this.releaseGesture()
    if (g?.type === 'move' && g.moved) {
      for (const node of g.nodes) this.items.set(node.id, this.makeItem(node))
      this.rebuildLines(g.ids)
    } else if (g?.type === 'resize') {
      const node = this.doc.nodes.find(node => node.id === g.node.id)
      if (node) this.items.set(node.id, this.makeItem(node))
      this.rebuildLines(new Set([g.node.id]))
    } else if (g?.type === 'startWire' && this.draft) {
      this.draft = null
      this.callbacks.message('')
    }
    this.cursor()
    this.render()
  }

  private keyDown = (e: KeyboardEvent) => {
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault()
      const selected = this.selection.values().next().value
      const node = selected ? this.items.get(selected)?.node : undefined
      const line = this.selectedWire === null ? undefined : this.lines.find(l => l.index === this.selectedWire)
      const path = line?.path
      const middle = path && path.length > 1 && {
        x: (path[0].x + path[1].x) / 2, y: (path[0].y + path[1].y) / 2,
      }
      const wire = line && middle ? { line, at: middle, segment: 0 } : undefined
      const anchor = node || middle
      this.openContextMenu(anchor
        ? { x: anchor.x * this.scale + this.origin.x, y: anchor.y * this.scale + this.origin.y }
        : this.pointerScreen ?? { x: this.width / 2, y: this.height / 2 }, anchor ? { node, wire } : undefined)
      return
    }
    if (e.key === 'Shift' && this.draft && !this.shiftDown) {
      this.shiftDown = true
      this.render()
    }
    if (e.key === 'Escape') {
      this.draft = null
      this.hover = null
      this.cancelGesture()
      this.callbacks.message('')
      return
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.deleteSelectedWire()) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  deleteSelectedWire() {
    if (this.selectedWire === null) return false
    const index = this.selectedWire
    this.selectedWire = null
    this.callbacks.deleteWire(index)
    return true
  }

  private placeComponent({ node, branch }: Placement) {
    this.callbacks.place(node.x, node.y, node.kind, branch && {
      from: asSource(branch.draft.start), via: branch.draft.tappedLine?.wire.to, points: branch.path.slice(1, -1),
    })
  }

  private openContextMenu(screen: Point, selected?: { node?: Component; wire?: Hit }) {
    if (!this.callbacks.contextMenu) return
    this.cancelActiveGestures()
    this.draft = null
    this.pointerScreen = screen
    this.focusForEditing()
    const pos = this.world(screen)
    const pin = selected ? null : this.pinAt(pos)
    const node = selected ? selected.node : pin ? this.items.get(pin.node)?.node : this.nodeAt(pos)
    const hit = selected ? selected.wire : node ? null : this.wireAt(pos)
    this.selectedWire = hit?.line.index ?? null
    this.selectNodes(node ? (this.selection.has(node.id) ? this.selection : new Set([node.id])) : new Set())
    let target: CanvasMenuTarget
    if (node) {
      const probe = pin && this.placement('Probe', pos)
      target = { kind: 'components', addProbe: probe?.branch ? () => this.placeComponent(probe) : undefined }
    } else if (hit) {
      const wire = hit.line.wire
      const probe = this.tapPlacement(this.branch(hit), 'Probe')
      target = {
        kind: 'wire',
        addProbe: () => this.placeComponent(probe),
        remove: () => {
          const index = this.doc.wires.findIndex(w => sameWire(w, wire))
          if (index >= 0) this.callbacks.deleteWire(index)
        },
      }
    } else target = { kind: 'grid', point: { x: snap(pos.x), y: snap(pos.y) },
      placeInput: () => this.placeComponent(this.placement('Input', pos)) }
    this.render()
    const bounds = this.canvas.getBoundingClientRect()
    this.callbacks.contextMenu({ x: bounds.left + screen.x, y: bounds.top + screen.y }, target)
  }

  private branch(hit: Hit): Draft {
    const { line, segment } = hit,
      a = line.path[segment],
      b = line.path[segment + 1]
    const horizontal = a.y === b.y
    const clamp = (v: number, a: number, b: number) => Math.max(Math.min(a, b), Math.min(v, Math.max(a, b)))
    const tap = hit.junction ?? (horizontal
      ? { x: clamp(snap(hit.at.x), a.x, b.x), y: a.y }
      : { x: a.x, y: clamp(snap(hit.at.y), a.y, b.y) })
    return {
      start: this.getPin(line.wire.from, line.wire.from.side ?? 'out')!,
      path: compact([...line.path.slice(0, segment + 1), tap]),
      axis: horizontal ? 'v' : 'h',
      trunk: line.path,
      tappedLine: line,
    }
  }

  private tapSource(pos: Point): Draft | null {
    let pin = this.pinAt(pos)
    if (pin && this.items.get(pin.node)?.node.kind === 'Tunnel') pin = this.getPin(pin, 'out')!
    if (pin?.side === 'out') return { start: pin, path: [pin], axis: 'h' }
    if (pin) {
      const line = this.lines.find(line => line.wire.to.side !== 'out' && samePin(line.wire.to, pin))
      if (!line) return { start: pin, path: [pin], axis: 'h' }
      return {
        start: this.getPin(line.wire.from, line.wire.from.side ?? 'out')!, path: line.path, trunk: line.path, tappedLine: line,
        axis: line.path.at(-2)?.x === pin.x ? 'h' : 'v',
      }
    }
    const hit = !this.nodeAt(pos) && this.wireAt(pos)
    return hit ? this.branch(hit) : null
  }

  private tapPosition(tap: Point, node: Component): Point {
    const body = routingBounds({ ...node, x: 0, y: 0 })
    const tl = this.world({ x: 0, y: 0 }), br = this.world({ x: this.width, y: this.height })
    let best = { x: 0, y: 0, cost: Infinity }
    for (const dx of [8 * GRID, -8 * GRID]) {
      const x = snap(tap.x + dx)
      // In each nearby column, jump to the first free grid row above and below the tap.
      const blocked = this.obstacles.filter(box => x + body.right >= box.left && x + body.left <= box.right)
        .sort((a, b) => a.top - b.top)
      let below = snap(tap.y + 7 * GRID), above = snap(tap.y - 7 * GRID)
      for (const box of blocked) {
        if (below + body.bottom >= box.top && below + body.top <= box.bottom)
          below = (Math.floor((box.bottom - body.top) / GRID) + 1) * GRID
      }
      for (const box of blocked.reverse()) {
        if (above + body.top <= box.bottom && above + body.bottom >= box.top)
          above = (Math.ceil((box.top - body.bottom) / GRID) - 1) * GRID
      }
      for (const y of [below, above]) {
        const clipped = Math.max(0, tl.x - x - body.left, x + body.right - br.x) +
          Math.max(0, tl.y - y - body.top, y + body.bottom - br.y)
        const cost = Math.abs(y - tap.y) + 2 * clipped
        if (cost < best.cost) best = { x, y, cost }
      }
    }
    return { x: best.x, y: best.y }
  }

  private tapPlacement(draft: Draft, kind: 'Probe' | 'Tunnel'): Placement {
    const node: Component = { id: '', kind, label: kind === 'Tunnel' ? '' : kind, width: draft.start.width, x: 0, y: 0 }
    Object.assign(node, this.tapPosition(draft.path.at(-1)!, node))
    return { node, branch: { draft, path: this.pathToPin(draft, pins(node)[0], node) } }
  }

  private placement(kind: Kind, pos: Point): Placement {
    if (this.tapPreview?.placement.node.kind === kind && same(pos, this.tapPreview.pos))
      return this.tapPreview.placement
    const node: Component = {
      id: '', kind, label: kind === 'Tunnel' ? '' : kind, ...defaultComponentProperties(kind),
      x: snap(pos.x), y: snap(pos.y),
    }
    if (kind !== 'Probe' && kind !== 'Tunnel') return { node }
    const draft = this.tapSource(pos)
    const placement = draft ? this.tapPlacement(draft, kind) : { node }
    this.tapPreview = { pos, placement }
    return placement
  }

  private addBend(pos: Point) {
    const draft = this.draft!
    const path = this.pathToBend(draft, pos)
    const end = path[path.length - 1]
    if (same(draft.path[draft.path.length - 1], end)) return
    draft.path = path
    draft.trunk = undefined
    const last = path.at(-2)
    draft.axis = last && last.x === end.x ? 'h' : 'v'
    this.callbacks.message('Bend added. Choose a pin to finish.')
  }

  private pathToBend(draft: Draft, pos: Point): Point[] {
    const node = this.items.get(draft.start.node)!.node
    const start = draft.path.length === 1 ? { side: draft.start.side, bounds: routingBounds(node) } : undefined
    const leg = bendPath([draft.path.at(-1)!], draft.axis, pos, start)
    const waypoint = leg.at(-1)!
    if (draft.trunk) return joinBranch(draft.path, draft.axis, draft.trunk, [waypoint], this.obstacles)
    if (start && draft.start.rotation) return fromPin(draft.start, waypoint, this.obstacles)
    return compact([...draft.path, ...toWaypoint(leg, start ? draft.start : draft.axis, this.obstacles).slice(1)])
  }

  private pathToPin(draft: Draft, target: Pin, placed?: Component): Point[] {
    // Route ordinary connections in the canonical output-to-input direction so
    // drawing backwards previews the exact same bends. A branch always starts at its tap.
    const reverse = !draft.trunk && draft.start.side === 'in' && target.side === 'out'
    if (draft.path.length > 1 && !draft.trunk) {
      const bounds = routingBounds(this.items.get(target.node)!.node)
      const preferred = target.rotation || draft.start.rotation || draft.start.side === target.side
        ? undefined : pinLeg(draft.path.at(-1)!, draft.path.at(-2), draft.axis, target, target.side === 'in' ? 1 : -1, bounds)
      const path = toPin(draft.path, target, this.obstacles, preferred)
      return this.attachDrawnPath(draft.start, target, path)
    }
    const from = reverse ? target : draft.start
    const to = reverse ? draft.start : target
    const start = draft.trunk ? draft.path[draft.path.length - 1] : from
    const axis = draft.trunk ? draft.axis : undefined
    if (this.autoWire?.from !== from || this.autoWire.to !== to || this.autoWire.axis !== axis ||
        !same(this.autoWire.start, start)) {
      const driver = this.netSource(from)
      const tracks = this.traces.filter(trace => axis || !samePin(trace.source, driver)).map(trace => trace.path)
      const obstacles = placed ? [...this.obstacles, routingBounds(placed)] : this.obstacles
      const path = axis
        ? autoBranch(start, axis, to, obstacles, tracks)
        : autoRoute(from, to, obstacles, tracks)
      this.autoWire = { from, to, start, axis, path }
    }
    if (draft.trunk) return compact([...draft.path, ...this.autoWire.path.slice(1)])
    return reverse ? this.autoWire.path.slice().reverse() : this.autoWire.path
  }

  private attachDrawnPath(start: Pin, end: Pin, path: Point[]) {
    const points = path.slice(1, -1)
    return start.side === 'in' && end.side === 'out' ? this.wirePath(end, start, points.reverse()).reverse()
      : this.wirePath(start, end, points)
  }

  // Return the path starting at the endpoint of the target wire and finishing at the initial pin.
  private branchPath(branch: Draft, initial: Draft): Point[] {
    if (initial.path.length === 1 && !initial.trunk) return this.pathToPin(branch, initial.start)
    const tail = initial.path.slice().reverse()
    if (initial.trunk) {
      const bridge = betweenTaps(branch.path.at(-1)!, branch.axis, tail[0], initial.axis,
        this.obstacles, this.traces.map(trace => trace.path))
      return compact([...branch.path, ...bridge.slice(1), ...tail.slice(1)])
    }
    const path = joinBranch(branch.path, branch.axis, branch.trunk!, tail, this.obstacles)
    return this.attachDrawnPath(branch.start, initial.start, path)
  }

  private finishOnWire(hit: Hit) {
    const initial = this.draft!, branch = this.branch(hit)
    if (initial.tappedLine?.index === hit.line.index) {
      this.callbacks.message('Choose a different wire or pin to join.')
      return
    }
    this.finishWire(initial.start, branch, this.branchPath(branch, initial))
  }

  private finishWire(pin: Pin, d = this.draft!, path?: Point[]) {
    if (this.sameContact(d.start, pin)) {
      this.callbacks.message('Choose a different pin to connect.')
      return
    }
    d = this.draftForTarget(d, pin)
    if (!this.connectionPin(d.start, pin)) {
      this.callbacks.message(
        'Pin widths differ (' + d.start.width + ' and ' + pin.width + ' bits). Use a splitter or joiner.',
      )
      return
    }
    const reverse = d.start.side === 'in' && pin.side === 'out'
    const from = reverse ? pin : d.start, to = reverse ? d.start : pin
    const connection = path ?? this.pathToPin(d, pin)
    const ordered = reverse ? connection.slice().reverse() : connection
    const defaultRoute = this.wirePath(from, to, [])
    const automatic = !d.trunk && d.path.length === 1 && ordered.length === defaultRoute.length &&
      ordered.every((point, i) => same(point, defaultRoute[i]))
    this.draft = null
    this.callbacks.connect(asSource(from), asTarget(to), automatic ? [] : ordered.slice(1, -1))
  }

  // A tunnel has one physical contact. Keep its historical document orientation
  // when we can express the same connection as an ordinary output-to-input wire.
  private draftForTarget(draft: Draft, target: Pin): Draft {
    if (draft.start.side !== target.side || draft.tappedLine || this.items.get(draft.start.node)?.node.kind !== 'Tunnel')
      return draft
    const start = this.getPin(draft.start, target.side === 'in' ? 'out' : 'in')!
    return { ...draft, start }
  }

  private cursor() {
    let style = 'default'
    if (this.gesture?.type === 'resize') style = resizeCursor(this.gesture)
    else if (this.gesture?.type === 'pan' || (this.gesture?.type === 'move' && this.gesture.moved)) style = 'grabbing'
    else if (this.tool === 'pan' || this.space) style = 'grab'
    else if (this.tool !== 'select' || this.draft || this.gesture?.type === 'marquee') style = 'crosshair'
    else if (this.pointer) {
      const handle = this.resizeHandleAt(this.pointer, this.hover)
      if (handle) style = resizeCursor(handle)
      else if (this.hover) style = 'crosshair'
      else {
        const node = this.nodeAt(this.pointer)
        if (node) style = this.selection.size > 1 && this.selection.has(node.id) ? 'grab' : 'pointer'
      }
    }
    this.canvas.style.cursor = style
  }

  private grid() {
    const ctx = this.ctx
    ctx.fillStyle = '#fafbf7'
    ctx.fillRect(0, 0, this.width, this.height)
    let step = GRID * this.scale
    while (step < 10) step *= 2
    const offset = (v: number) => ((v % step) + step) % step
    ctx.fillStyle = '#c7cdc4'
    for (let x = offset(this.origin.x); x < this.width; x += step) {
      for (let y = offset(this.origin.y); y < this.height; y += step)
        ctx.fillRect(Math.floor(x), Math.floor(y), 1, 1)
    }
  }

  private viewportPoint({ x, y }: Point): Point {
    return { x: this.origin.x + x * this.scale, y: this.origin.y + y * this.scale }
  }

  private overviewNodeRect(node: Component): [number, number, number, number] {
    if (node.kind === 'LED') {
      const side = Math.max(1, Math.round(LED_SIDE * componentScale(node) * this.scale))
      const { x, y } = this.viewportPoint(node)
      return [Math.round(x - side / 2), Math.round(y - side / 2), side, side]
    }
    const box = isMemory(node.kind) || isArithmetic(node.kind) ? symbolFootprint(node) : componentBounds(node, 40)
    return [this.origin.x + box.left * this.scale, this.origin.y + box.top * this.scale,
      Math.max(1, (box.right - box.left) * this.scale), Math.max(1, (box.bottom - box.top) * this.scale)]
  }

  /** Below a few pixels per gate, rasterize the visible geometry once per viewport. */
  private makeOverview() {
    if (this.scale >= 0.04 || this.visibleNodes.length < 1000) return null
    const image = document.createElement('canvas')
    image.width = this.width
    image.height = this.height
    const ctx = image.getContext('2d')!
    const x = (value: number) => value * this.scale + this.origin.x
    const y = (value: number) => value * this.scale + this.origin.y
    ctx.strokeStyle = '#9aa9a0'
    ctx.lineWidth = 0.75
    ctx.beginPath()
    for (const { path } of this.visibleTraces) {
      ctx.moveTo(x(path[0].x), y(path[0].y))
      for (let i = 1; i < path.length; i++) ctx.lineTo(x(path[i].x), y(path[i].y))
    }
    ctx.stroke()
    ctx.fillStyle = OVERVIEW_NODE_COLOR
    const leds = []
    for (const { node } of this.visibleNodes) {
      const rect = this.overviewNodeRect(node)
      if (node.kind === 'LED') {
        const [x, y, side] = rect
        leds.push({ id: node.id, x, y, side })
      } else ctx.fillRect(...rect)
    }
    return { image, leds }
  }

  private isSelected(node: Component) {
    const g = this.gesture
    if (g?.type === 'marquee' && g.box) return inBox(node, g.box) || (g.additive && this.selection.has(node.id))
    return this.visibleSelection.has(node.id)
  }

  private drawResizeHandles() {
    const node = this.resizableNode()
    if (!node) return
    const ctx = this.ctx
    ctx.save()
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.fillStyle = '#fffefa'
    ctx.strokeStyle = '#21816b'
    const side = this.resizeHandleSide(node)
    ctx.lineWidth = Math.min(1.5, side / 2)
    for (const corner of resizeCorners(node)) {
      const x = this.origin.x + corner.x * this.scale - side / 2
      const y = this.origin.y + corner.y * this.scale - side / 2
      ctx.fillRect(x, y, side, side)
      ctx.strokeRect(x, y, side, side)
    }
    ctx.restore()
  }

  private drawMarquee() {
    const g = this.gesture
    if (g?.type !== 'marquee' || !g.box) return
    const { left, top, right, bottom } = g.box
    const ctx = this.ctx
    ctx.save()
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.beginPath()
    ctx.rect(left * this.scale + this.origin.x, top * this.scale + this.origin.y,
      (right - left) * this.scale, (bottom - top) * this.scale)
    ctx.fillStyle = 'rgba(33, 129, 107, 0.09)'
    ctx.fill()
    ctx.strokeStyle = '#21816b'
    ctx.lineWidth = 1
    ctx.setLineDash([5, 3])
    ctx.stroke()
    ctx.restore()
  }

  private drawWirePreview(path: Point[], value: string, tap?: Point) {
    const ctx = this.ctx
    ctx.save()
    ctx.setLineDash([5, 4])
    drawWire(ctx, this.overview ? path.map(p => this.viewportPoint(p)) : path, value, false)
    ctx.restore()
    if (tap) {
      ctx.fillStyle = signalColor(value)
      ctx.beginPath()
      const point = this.overview ? this.viewportPoint(tap) : tap
      ctx.arc(point.x, point.y, JUNCTION_RADIUS, 0, 2 * Math.PI)
      ctx.fill()
    }
  }

  private drawSelectedWire() {
    if (this.selectedWire === null || (this.gesture?.type === 'move' && this.gesture.moved)) return
    const line = this.visibleLines.find(line => line.index === this.selectedWire)
    if (!line) return
    const path = this.overview ? line.path.map(p => this.viewportPoint(p)) : line.path
    drawWire(this.ctx, path, this.values[line.source.node]?.[line.source.pin], true)
  }

  render() {
    const w = this.canvas.clientWidth,
      h = this.canvas.clientHeight
    if (!w || !h) return
    const dpr = window.devicePixelRatio || 1
    if (w !== this.width || h !== this.height || dpr !== this.dpr) {
      this.width = w
      this.height = h
      this.dpr = dpr
      this.canvas.width = Math.round(w * dpr)
      this.canvas.height = Math.round(h * dpr)
      this.viewDirty = true
    }
    const ctx = this.ctx
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    this.grid()
    const pointer = this.pointer
    if (this.viewDirty) {
      this.tapPreview = null
      const tl = this.world({ x: -10, y: -10 }),
        br = this.world({ x: w + 10, y: h + 10 })
      const box = { left: tl.x, right: br.x, top: tl.y, bottom: br.y }
      this.visibleNodes = [...this.items.values()].filter((item) => intersects(item.bounds, box))
      this.visibleTraces = this.traces.filter((trace) => intersects(trace.bounds, box))
      this.visibleLines = this.lines.filter((line) => intersects(line.bounds, box))
      this.visibleDots = this.junctions.filter((dot) => inBox(dot, box))
      this.overview = this.makeOverview()
      this.viewDirty = false
      if (!this.gesture && pointer) {
        this.hover = this.pinAt(pointer)
        this.cursor()
      }
    }
    if (this.overview) {
      ctx.drawImage(this.overview.image, 0, 0)
      this.drawSelectedWire()
      for (const { id, x, y, side } of this.overview.leds) {
        ctx.fillStyle = ledColor(this.values[id]?.[0])
        ctx.fillRect(x, y, side, side)
      }
      if (this.visibleSelection.size || this.gesture?.type === 'marquee') {
        ctx.fillStyle = '#21816b'
        for (const { node } of this.visibleNodes) {
          if (this.isSelected(node))
            ctx.fillRect(this.origin.x + node.x * this.scale - 1, this.origin.y + node.y * this.scale - 1, 3, 3)
        }
      }
      for (const id of this.loops) {
        const node = this.items.get(id)?.node
        if (node) {
          ctx.fillStyle = '#bf662e'
          ctx.fillRect(this.origin.x + node.x * this.scale - 2, this.origin.y + node.y * this.scale - 2, 4, 4)
        }
      }
      this.drawEditPreview(pointer)
      this.drawMarquee()
      this.drawResizeHandles()
      return
    }
    ctx.translate(this.origin.x, this.origin.y)
    ctx.scale(this.scale, this.scale)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const { source, path } of this.visibleTraces) {
      drawWire(ctx, path, this.values[source.node]?.[source.pin], false)
    }
    this.drawSelectedWire()
    for (const j of this.visibleDots) {
      const source = this.sources.get(j.net)!
      ctx.fillStyle = signalColor(this.values[source.node]?.[source.pin])
      ctx.beginPath()
      ctx.arc(j.x, j.y, JUNCTION_RADIUS, 0, Math.PI * 2)
      ctx.fill()
    }
    for (const { node, pins, outputSignals } of this.visibleNodes) {
      drawNode(
        ctx,
        node,
        pins,
        this.values[node.id],
        this.isSelected(node),
        this.loops.has(node.id),
        this.hover,
        outputSignals?.map(signal => this.values[signal.node]?.[signal.pin]),
        this.showPinWidths,
      )
    }
    this.drawEditPreview(pointer)
    this.drawMarquee()
    this.drawResizeHandles()
  }

  private drawEditPreview(pointer: Point | null) {
    const ctx = this.ctx
    if (this.draft && pointer) {
      const draft = this.hover ? this.draftForTarget(this.draft, this.hover) : this.draft
      let path: Point[]
      let source = draft.start
      let tap = draft.trunk ? draft.path.at(-1) : undefined
      const hoverSignal = this.hover && (this.hover.side === 'out' || this.pinValue(source) === undefined
        ? this.connectionPin(this.hover, source) : this.connectionPin(source, this.hover))
      if (this.hover && hoverSignal) {
        path = this.pathToPin(draft, this.hover)
        source = hoverSignal
      } else {
        const hit = !this.hover && !this.shiftDown && !this.nodeAt(pointer) ? this.wireAt(pointer) : null
        const branch = hit && this.branch(hit)
        const branchSignal = branch && this.connectionPin(branch.start, draft.start)
        if (branch && branchSignal) {
          source = branchSignal
          tap = branch.path.at(-1)
          path = this.branchPath(branch, draft)
        } else {
          path = this.pathToBend(draft, pointer)
        }
      }
      const value = this.pinValue(source) ?? 'X'.repeat(source.width)
      this.drawWirePreview(path, value, tap)
    } else if (pointer && this.tool !== 'pan' && this.tool !== 'select' && this.tool !== 'wire') {
      const { node, branch } = this.placement(this.tool, pointer)
      ctx.save()
      ctx.globalAlpha = 0.52
      let values: string[] | undefined
      if (branch) {
        const { start } = branch.draft
        values = [this.pinValue(start) ?? 'X'.repeat(start.width)]
        this.drawWirePreview(branch.path, values[0], branch.draft.trunk ? branch.draft.path.at(-1) : undefined)
      }
      if (this.overview) {
        ctx.fillStyle = node.kind === 'LED' ? ledColor(values?.[0]) : OVERVIEW_NODE_COLOR
        ctx.fillRect(...this.overviewNodeRect(node))
      } else drawNode(ctx, node, pins(node), values, false, false, null, values, this.showPinWidths)
      ctx.restore()
    }
  }
}
