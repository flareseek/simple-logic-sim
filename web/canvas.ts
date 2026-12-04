import type { Annotation, Kind, Endpoint, Wire, WireSource, WireTarget, Point, CircuitDocument, Component } from './model'
import { componentScale, defaultComponentProperties, isArithmetic, partPorts, rebasePoint, samePin, sameWireEndpoints, MIN_SIZE_PERCENT, MAX_SIZE_PERCENT } from './model'
import { isDeleteShortcut } from './editor/dom'
import {
  GRID,
  LED_PIN_SIDE,
  LED_SIDE,
  PIN_SIDE,
  snap,
  same,
  compact,
  componentBounds,
  isMemory,
  symbolFootprint,
  selectionBounds,
  selectionHalfHeight,
  selectionHalfWidth,
  verticalPins,
  bendPath,
  pinLeg,
  pins,
  hitSegment,
  fitViewport,
  type Bounds,
  type Pin,
  type Junction,
} from './canvas-geometry'
import { autoBranch, autoRoute, betweenTaps, fromPin, joinBranch, toPin, toWaypoint } from './wire-routing'
import { drawNode, drawWire, hitsNodeLabel, ledColor, signalColor } from './canvas-symbols'
import { annotationDistance, drawAnnotation, layoutAnnotation, type AnnotationLayout } from './canvas-annotations'
import {
  CanvasLayout, bodyBounds, endpoint, inBox, includeBounds, intersects, lineBounds, routingBounds, signalKey,
  type Line, type Placed, type Trace,
} from './canvas-layout'

type Tool = 'select' | 'pan' | 'wire' | Annotation['kind'] | Kind
const annotationTool = (tool: Tool): tool is Annotation['kind'] =>
  tool === 'rectangle' || tool === 'line' || tool === 'text'
const snapped = (p: Point): Point => ({ x: snap(p.x), y: snap(p.y) })
type Overview = {
  image: HTMLCanvasElement
  leds: { id: string; x: number; y: number; side: number }[]
  nearby?: { center: Point; nodes: Placed[] }
}
type WireTap = { from: WireSource; points: Point[]; via?: WireTarget }
export type CanvasMenuTarget =
  | { kind: 'components'; addProbe?: () => void }
  | { kind: 'wire'; addProbe(): void; remove(): void }
  | { kind: 'grid'; point: Point; placeInput(): void }
export type CanvasViewport = { scale: number; origin: Point }
type WireContact = { node: string; side: Pin['side']; pin: number | string }
export type WireSelection = { from: WireContact; to: WireContact }

export interface CanvasCallbacks {
  openPart?(instanceId: string): void
  drawShape?(kind: 'rectangle' | 'line', start: Point, end: Point): void
  editText?(start: Point, id?: string): void
  select(ids: ReadonlySet<string>): void
  place(x: number, y: number, kind?: Kind, tap?: WireTap): void
  move(ids: ReadonlySet<string>, dx: number, dy: number): void
  resize(id: string, sizePercent: number, center: Point): void
  connect(from: WireSource, to: WireTarget, points: Point[]): void
  toggle(id: string): void
  message(message: string): void
  zoom(percent: number): void
  deleteWire(index: number, source: 'keyboard' | 'menu'): void
  contextMenu?(client: Point, target: CanvasMenuTarget): void
}
type Hit = { line: Line; segment: number; at: Point; junction?: Junction }
type Draft = { start: Pin; path: Point[]; axis: 'h' | 'v'; trunk?: Point[]; tappedLine?: Line }
type Placement = { node: Component; branch?: { draft: Draft; path: Point[] } }
type MoveGesture = {
  type: 'move'
  start: Point
  ids: ReadonlySet<string>
  pressed: string
  nodes: Component[]
  delta: Point
  moved: boolean
}
type ResizeHandle = { node: Component; corner: Point }
type ResizeGesture = ResizeHandle & { type: 'resize'; start: Point; sizePercent: number }
type Gesture =
  | { type: 'pan'; start: Point; origin: Point }
  | { type: 'shape'; kind: 'rectangle' | 'line'; start: Point }
  | { type: 'tap' }
  | MoveGesture
  | ResizeGesture
  | { type: 'marquee'; start: Point; box: Bounds | null; additive: boolean }
  | { type: 'startWire'; start: Point }
const asSource = (p: Pin): WireSource => p.side === 'in' ? { ...endpoint(p), side: 'in' } : endpoint(p)
const asTarget = (p: Pin): WireTarget => p.side === 'out' ? { ...endpoint(p), side: 'out' } : endpoint(p)
const JUNCTION_RADIUS = 3.8
const OVERVIEW_NODE_COLOR = '#405b50'
const OVERVIEW_PICK_RADIUS = 2
const ANNOTATION_LAYER_MIN_ITEMS = 1000

function elbow(a: Point, b: Point, axis: 'h' | 'v'): Point {
  return axis === 'h' ? { x: b.x, y: a.y } : { x: a.x, y: b.y }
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
  private readonly layout = new CanvasLayout()
  private annotations = new Map<string, AnnotationLayout>()
  private tapPreview: { pos: Point; selectedWire: number | null; placement: Placement } | null = null
  private autoWire: { from: Pin; to: Pin; start: Point; axis?: Draft['axis']; path: Point[] } | null = null
  private visibleNodes: Placed[] = []
  private visibleLines: Line[] = []
  private visibleTraces: Trace[] = []
  private visibleDots: Junction[] = []
  private viewportBounds: Bounds = { left: 0, top: 0, right: 0, bottom: 0 }
  private annotationCandidates: AnnotationLayout[] = []
  private annotationViewDirty = true
  private annotationDrag?: MoveGesture
  private annotationLayer?: HTMLCanvasElement
  private layerSelection?: ReadonlySet<string>
  private overview: Overview | null = null
  private values: Record<string, string[]> = {}
  private loops = new Set<string>()
  private selection: ReadonlySet<string> = new Set()
  private selectedWire: number | null = null
  private showPinWidths = true
  private tool: Tool = 'select'
  private placementTemplates?: Component[]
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
    canvas.addEventListener('dblclick', e => {
      if (e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || this.space ||
          this.draft || this.pinch || this.tool !== 'select') return
      const pos = this.world(this.screen(e))
      const node = this.nodeAt(pos)
      if (node?.kind === 'Subcircuit' && !this.pinAt(pos)) {
        e.preventDefault()
        callbacks.openPart?.(node.id)
      } else if (!node && !this.pinAt(pos) && !this.wireAt(pos)) {
        const mark = this.annotationAt(pos)
        if (mark?.kind === 'text') {
          e.preventDefault()
          callbacks.editText?.(mark.start, mark.id)
        }
      }
    })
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
      if (e.code !== 'Space' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey ||
          (e.target instanceof Element && e.target.closest('dialog, [role="tablist"]'))) return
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
    document.fonts.addEventListener('loadingdone', () => {
      if (!this.annotations.size) return
      for (const [id, item] of this.annotations)
        if (item.mark.kind === 'text') this.annotations.set(id, layoutAnnotation(this.ctx, item.mark))
      this.annotationViewDirty = true
      this.render()
    })
    new ResizeObserver(() => this.render()).observe(canvas)
    this.cursor()
    this.render()
  }

  // Port IDs follow the same physical connection when a shared definition reorders its pins.
  private contactPin(end: Endpoint, side: Pin['side']) {
    return this.layout.items.get(end.node)?.node[partPorts]?.[side][end.pin]?.id ?? end.pin
  }

  getWireSelection(): WireSelection | undefined {
    if (this.selectedWire === null) return
    const wire = this.layout.lines.find(line => line.index === this.selectedWire)?.wire
    if (!wire) return
    const contact = (end: Endpoint, side: Pin['side']) => ({ node: end.node, side, pin: this.contactPin(end, side) })
    return { from: contact(wire.from, wire.from.side ?? 'out'), to: contact(wire.to, wire.to.side ?? 'in') }
  }

  setCircuit(doc: CircuitDocument, preserveInteraction = false, wireSources?: ReadonlyMap<string, Endpoint>,
    tabWire?: WireSelection) {
    const previous = this.layout.doc
    const changedAnnotations = doc.annotations !== previous.annotations
    if (changedAnnotations) {
      const marks = doc.annotations ?? []
      const sameOrder = marks.length === this.annotations.size && marks.every((mark, i) => mark.id === previous.annotations?.[i].id)
      const items = sameOrder ? this.annotations : new Map<string, AnnotationLayout>()
      for (let i = 0; i < marks.length; i++) {
        const mark = marks[i]
        if (sameOrder && mark === previous.annotations?.[i]) continue
        const prior = this.annotations.get(mark.id)
        items.set(mark.id, prior?.mark === mark ? prior : layoutAnnotation(this.ctx, mark, prior))
      }
      this.annotations = items
      this.annotationViewDirty = true
    }
    // A drawing edit leaves wire routes, including any active wire draft, intact.
    if (changedAnnotations && preserveInteraction && !wireSources && doc.nodes === previous.nodes && doc.wires === previous.wires) {
      this.layout.doc = doc
      this.selection = this.presentIds(this.selection)
      const drag = this.gesture
      if (drag?.type === 'move' && this.presentIds(drag.ids).size !== drag.ids.size) this.cancelGesture()
      this.render()
      return
    }
    const selected = preserveInteraction ? this.getWireSelection() : tabWire
    const changed = this.layout.setDocument(doc, preserveInteraction, wireSources)
    this.selectedWire = null
    if (selected) {
      const matches = (saved: WireContact, end: Endpoint, side: Pin['side']) =>
        saved.node === end.node && saved.side === side && saved.pin === this.contactPin(end, side)
      const index = doc.wires.findIndex(({ from, to }) =>
        matches(selected.from, from, from.side ?? 'out') && matches(selected.to, to, to.side ?? 'in'))
      if (index >= 0) this.selectedWire = index
    }
    if (preserveInteraction) {
      this.selection = this.presentIds(this.selection)
      const g = this.gesture
      if (g?.type === 'move') {
        if (this.presentIds(g.ids).size !== g.ids.size) this.releaseGesture()
        else {
          g.nodes = g.nodes.map(node => this.layout.items.get(node.id)!.node)
          if (g.moved) this.previewNodes(g)
        }
      } else if (g?.type === 'resize') {
        const node = this.layout.items.get(g.node.id)?.node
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
        const pin = this.layout.getPin(this.hover, this.hover.side)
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
    // A live draft compares its old trunk with the rebuilt path; keep that snapshot intact.
    this.rebuildLines(this.draft || this.gesture ? undefined : changed)
    if (this.draft) {
      const { start, path, tappedLine } = this.draft
      const pin = this.layout.getPin(start, start.side)
      const current = tappedLine && this.layout.lines.find(({ wire }) => sameWireEndpoints(wire, tappedLine.wire))
      const lostTrunk = tappedLine && (!current || current.path.length !== tappedLine.path.length ||
        current.path.some((p, i) => !same(p, tappedLine.path[i])))
      if (!pin || pin.width !== start.width || pin.rotation !== start.rotation || lostTrunk)
        this.draft = null
      else {
        this.draft.start = pin
        this.draft.tappedLine = current
        if (path.length === 1) this.draft.path = [pin]
        else if (!same(start, pin)) {
          const lead = pin.rotation ? fromPin(pin, path[1], [routingBounds(this.layout.items.get(pin.node)!.node)])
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
    this.selection = this.presentIds(ids)
    const g = this.gesture
    if (g?.type === 'resize' && (this.selection.size !== 1 || !this.selection.has(g.node.id)))
      this.cancelGesture()
    if (this.selection.size) this.selectedWire = null
    this.render()
  }

  private presentIds(ids: ReadonlySet<string>) {
    return new Set([...ids].filter(id => this.layout.items.has(id) || this.annotations.has(id)))
  }

  private selectNodes(ids: ReadonlySet<string>) {
    this.selection = ids
    this.callbacks.select(ids)
  }

  setTool(tool: Tool, templates?: Component[]) {
    this.placementTemplates = templates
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

  keyboardPasteAnchor(nodes: readonly Point[], wires: readonly Wire[], origin: Point, lastPaste: Point): Point {
    const step = { x: 4 * GRID, y: 6 * GRID }
    let target = { x: lastPaste.x + step.x, y: lastPaste.y + step.y }
    const leftTop = this.world({ x: 0, y: 0 })
    const rightBottom = this.world({ x: this.width, y: this.height })
    const viewport = { left: leftTop.x, top: leftTop.y, right: rightBottom.x, bottom: rightBottom.y }
    const bounds = lineBounds(nodes)
    if (!nodes.some(node => inBox(rebasePoint(node, origin, target), viewport))) {
      // Center a group that fits. For a very large group, keep a real component in view.
      const center = this.world({ x: this.width / 2, y: this.height / 2 })
      const width = bounds.right - bounds.left, height = bounds.bottom - bounds.top
      const dx = width <= viewport.right - viewport.left ? width / 2 : nodes[0].x - origin.x
      const dy = height <= viewport.bottom - viewport.top ? height / 2 : nodes[0].y - origin.y
      target = { x: snap(center.x - dx), y: snap(center.y - dy) }
    }
    // Saved bends can extend beyond the components. Leave room for the entire copy.
    for (const wire of wires) includeBounds(bounds, lineBounds(wire.points))
    const limit = Number.MAX_SAFE_INTEGER
    const excess = (low: number, high: number) => low < -limit ? low + limit : Math.max(0, high - limit)
    const overflow = (anchor: Point) => {
      const low = rebasePoint({ x: bounds.left, y: bounds.top }, origin, anchor)
      const high = rebasePoint({ x: bounds.right, y: bounds.bottom }, origin, anchor)
      return { x: excess(low.x, high.x), y: excess(low.y, high.y) }
    }
    const outside = overflow(target)
    if (outside.x || outside.y) {
      target.x -= outside.x + Math.sign(outside.x) * step.x
      target.y -= outside.y + Math.sign(outside.y) * step.y
      // A group spanning the grid may have no room for an inward step on one axis.
      const remaining = overflow(target)
      if (remaining.x) target.x = lastPaste.x
      if (remaining.y) target.y = lastPaste.y
    }
    return target
  }

  getViewport(): CanvasViewport {
    return { scale: this.scale, origin: { ...this.origin } }
  }

  restoreViewport(view?: CanvasViewport) {
    this.cancelActiveGestures()
    if (!view) {
      const bounds = this.layout.bounds()
      for (const item of this.annotations.values()) includeBounds(bounds, item.bounds)
      view = this.layout.items.size || this.annotations.size
        ? fitViewport(bounds, this.canvas.clientWidth, this.canvas.clientHeight)
        : { scale: 1, origin: { x: 0, y: 0 } }
    }
    this.scale = view.scale
    this.origin = { ...view.origin }
    this.callbacks.zoom(Number((this.scale * 100).toPrecision(3)))
    this.viewDirty = true
    this.render()
  }

  fit() {
    this.restoreViewport()
  }

  private pinValue(pin: Pin): string | undefined {
    const signal = this.layout.signalFor(pin)
    return signal && this.values[signal.node]?.[signal.pin]
  }

  private previewNodes(g: MoveGesture) {
    for (const node of g.nodes) {
      const placed = { ...node, x: node.x + g.delta.x, y: node.y + g.delta.y }
      this.layout.placeNode(placed)
    }
  }

  private previewResize(g: ResizeGesture) {
    const node = g.node
    const growth = g.sizePercent / (node.sizePercent ?? 100) - 1
    const resized = { ...node, sizePercent: g.sizePercent,
      x: node.x + (g.corner.x - node.x) * growth,
      y: node.y + (g.corner.y - node.y) * growth,
    }
    this.layout.placeNode(resized)
  }

  private rebuildLines(changedNodes?: ReadonlySet<string>) {
    this.autoWire = null
    this.viewDirty = true
    const move = this.gesture?.type === 'move' && this.gesture.moved ? this.gesture : undefined
    this.layout.rebuildLines(changedNodes, move)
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
  private nodesNear(point: Point) {
    if (!this.overview) return this.visibleNodes
    // Reuse nearby symbols as the pointer moves across a fitted board. Filtering
    // in paint order keeps coincident pins and foreground components selectable.
    const radius = 32 / this.scale, nearby = this.overview.nearby
    if (nearby && Math.abs(point.x - nearby.center.x) <= radius && Math.abs(point.y - nearby.center.y) <= radius)
      return nearby.nodes
    const reach = radius + OVERVIEW_PICK_RADIUS / this.scale
    const box = { left: point.x - reach, right: point.x + reach, top: point.y - reach, bottom: point.y + reach }
    const nodes = this.visibleNodes.filter(item => intersects(item.bounds, box))
    this.overview.nearby = { center: point, nodes }
    return nodes
  }
  private pinAt(point: Point): Pin | null {
    const tol = Math.max(5, Math.min(14, 9 / this.scale))
    const start = this.draft?.start
    let nearest: Pin | null = null
    let distance = Infinity
    const nodes = this.nodesNear(point)
    for (let i = nodes.length - 1; i >= 0; i--) {
      const item = nodes[i]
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
          if (!start || this.layout.sameContact(start, pin)) continue
          if (!this.layout.sameContact(start, nearest)) {
            if (!this.layout.connectionPin(start, pin)) continue
            if (this.layout.connectionPin(start, nearest) &&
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
    const nodes = this.nodesNear(point)
    for (let i = nodes.length - 1; i >= 0; i--) {
      const item = nodes[i]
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
      let nearest: Component | null = null, distance = OVERVIEW_PICK_RADIUS / this.scale
      for (const { node } of nodes) {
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

  private annotationAt(pos: Point, touch = false) {
    let distance = (touch ? 10 : 5) / this.scale
    let hit: Annotation | null = null
    for (const { mark, bounds } of this.annotationCandidates) {
      const next = annotationDistance(mark, bounds, pos, distance)
      if (next <= distance) {
        hit = mark
        distance = next
      }
    }
    return hit
  }

  private resizableNode() {
    const ids = this.visibleSelection
    if (this.tool !== 'select' || this.draft || this.gesture?.type === 'marquee' || ids.size !== 1)
      return null
    const [id] = ids
    return this.layout.items.get(id)?.node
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
      : this.layout.sharedPaintOrder.get(signalKey(line.source)) ?? line.index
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
    const doc = this.layout.doc
    const apply = () => {
      // A queued paste or undo can change the selection before the next command runs.
      if (ids)
        this.selectNodes(doc === this.layout.doc ? ids : this.presentIds(ids))
      const current = line && (doc === this.layout.doc ? line : this.layout.lines.find(({ wire }) => sameWireEndpoints(wire, line.wire)))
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
    } else if (this.tool === 'rectangle' || this.tool === 'line') {
      this.gesture = { type: 'shape', kind: this.tool, start: pos }
    } else if (this.tool === 'text') {
      this.gesture = { type: 'tap' }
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
        const item = node ?? (!hit && this.tool === 'select' ? this.annotationAt(pos, e.pointerType === 'touch') : null)
        if (hit && (this.tool === 'wire' || e.shiftKey)) {
          this.draft = this.branch(hit)
          this.selectOnPress(e)
          this.gesture = { type: 'startWire', start: screen }
          this.callbacks.message('Branch started. Choose a pin or wire.')
        } else if (this.tool === 'select' && item) {
          if (e.shiftKey) {
            const ids = new Set(this.selection)
            if (!ids.delete(item.id)) ids.add(item.id)
            this.selectOnPress(e, ids)
          } else {
            const ids = this.selection.has(item.id) ? this.selection : new Set([item.id])
            this.selectOnPress(e, ids)
            const nodes: Component[] = []
            for (const id of ids) {
              const placed = this.layout.items.get(id)
              if (placed) nodes.push(placed.node)
            }
            this.gesture = {
              type: 'move', start: pos, ids, pressed: item.id, nodes, delta: { x: 0, y: 0 }, moved: false,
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
    if (this.tool === 'text') {
      this.callbacks.editText?.(snapped(pos))
    } else if (!annotationTool(this.tool) && this.tool !== 'select' && this.tool !== 'wire' && this.tool !== 'pan') {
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
    const anchor = g.ids.size === 1 ? g.nodes[0] ?? this.annotations.get(g.pressed)!.mark.start : { x: 0, y: 0 }
    const delta = { x: snap(anchor.x + dx) - anchor.x, y: snap(anchor.y + dy) - anchor.y }
    if (!same(delta, g.delta)) {
      g.delta = delta
      this.previewNodes(g)
      if (g.nodes.length) this.rebuildLines(new Set(g.nodes.map(node => node.id)))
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
      const pin = annotationTool(this.tool) ? null : this.pinAt(pos)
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
    // Pointer capture also delivers releases over toolbar buttons. Only a drag can finish there.
    const onCanvas = document.elementFromPoint(e.clientX, e.clientY) === this.canvas
    if (onCanvas || (g?.type === 'move' && g.moved)) pick?.()
    if (g?.type === 'shape') {
      const shape = this.draggedShape(g, pos)
      if (onCanvas && shape) this.callbacks.drawShape?.(shape.kind, shape.start, shape.end)
    } else if (g?.type === 'tap') {
      if (onCanvas) this.commitTap(pos, e.shiftKey)
    } else if (g?.type === 'move' && (g.moved || onCanvas)) {
      const node = this.layout.items.get(g.pressed)?.node
      if (g.moved) {
        if (g.delta.x || g.delta.y) this.callbacks.move(g.ids, g.delta.x, g.delta.y)
      } else if (g.ids.size > 1) {
        this.selectNodes(new Set([g.pressed]))
      } else if (node?.kind === 'Switch' || (node?.kind === 'Input' && node.width === 1)) {
        this.callbacks.toggle(node.id)
      }
    } else if (g?.type === 'resize') {
      if (g.sizePercent !== (g.node.sizePercent ?? 100)) {
        const { x, y } = this.layout.items.get(g.node.id)!.node
        this.callbacks.resize(g.node.id, g.sizePercent, { x, y })
      }
    } else if (g?.type === 'marquee' && (g.box || onCanvas)) {
      this.selectedWire = null
      const ids = new Set(g.additive ? this.selection : [])
      if (g.box) {
        for (const { node } of this.layout.items.values()) if (inBox(node, g.box)) ids.add(node.id)
        for (const [id, { bounds }] of this.annotations)
          if (this.encloses(g.box, bounds)) ids.add(id)
      }
      this.selectNodes(ids)
    } else if (g?.type === 'startWire' && this.draft && !same(screen, g.start) && onCanvas) {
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
      for (const node of g.nodes) this.layout.placeNode(node)
      if (g.nodes.length) this.rebuildLines(new Set(g.nodes.map(node => node.id)))
    } else if (g?.type === 'resize') {
      const node = this.layout.doc.nodes.find(node => node.id === g.node.id)
      if (node) this.layout.placeNode(node)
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
      const node = selected ? this.layout.items.get(selected)?.node : undefined
      const annotation = selected ? this.annotations.get(selected)?.mark : undefined
      const line = this.selectedWire === null ? undefined : this.layout.lines.find(l => l.index === this.selectedWire)
      const path = line?.path
      const middle = path && path.length > 1 && {
        x: (path[0].x + path[1].x) / 2, y: (path[0].y + path[1].y) / 2,
      }
      const wire = line && middle ? { line, at: middle, segment: 0 } : undefined
      const anchor = node ?? annotation?.start ?? middle
      this.openContextMenu(anchor
        ? { x: anchor.x * this.scale + this.origin.x, y: anchor.y * this.scale + this.origin.y }
        : this.pointerScreen ?? { x: this.width / 2, y: this.height / 2 }, anchor ? { node, annotation, wire } : undefined)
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
    if (isDeleteShortcut(e) && this.deleteSelectedWire()) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  deleteSelectedWire() {
    if (this.selectedWire === null) return false
    const index = this.selectedWire
    this.selectedWire = null
    this.callbacks.deleteWire(index, 'keyboard')
    return true
  }

  private placeComponent({ node, branch }: Placement) {
    this.callbacks.place(node.x, node.y, node.kind, branch && {
      from: asSource(branch.draft.start), via: branch.draft.tappedLine?.wire.to, points: branch.path.slice(1, -1),
    })
  }

  private openContextMenu(screen: Point, selected?: { node?: Component; annotation?: Annotation; wire?: Hit }) {
    if (!this.callbacks.contextMenu) return
    this.cancelActiveGestures()
    this.draft = null
    this.pointerScreen = screen
    this.focusForEditing()
    const pos = this.world(screen)
    const pin = selected ? null : this.pinAt(pos)
    const node = selected ? selected.node : pin ? this.layout.items.get(pin.node)?.node : this.nodeAt(pos)
    const hit = selected ? selected.wire : node ? null : this.wireAt(pos)
    const item = node ?? (selected ? selected.annotation : !hit && this.annotationAt(pos))
    this.selectedWire = hit?.line.index ?? null
    this.selectNodes(item ? (this.selection.has(item.id) ? this.selection : new Set([item.id])) : new Set())
    let target: CanvasMenuTarget
    if (item) {
      const probe = pin && this.placement('Probe', pos)
      target = { kind: 'components', addProbe: probe?.branch ? () => this.placeComponent(probe) : undefined }
    } else if (hit) {
      const wire = hit.line.wire
      const probe = this.tapPlacement(this.branch(hit), 'Probe')
      target = {
        kind: 'wire',
        addProbe: () => this.placeComponent(probe),
        remove: () => {
          const index = this.layout.doc.wires.findIndex(w => sameWireEndpoints(w, wire))
          if (index >= 0) this.callbacks.deleteWire(index, 'menu')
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
      start: this.layout.getPin(line.wire.from, line.wire.from.side ?? 'out')!,
      path: compact([...line.path.slice(0, segment + 1), tap]),
      axis: horizontal ? 'v' : 'h',
      trunk: line.path,
      tappedLine: line,
    }
  }

  private tapSource(pos: Point): Draft | null {
    let pin = this.pinAt(pos)
    if (pin && this.layout.items.get(pin.node)?.node.kind === 'Tunnel') pin = this.layout.getPin(pin, 'out')!
    if (pin?.side === 'out') return { start: pin, path: [pin], axis: 'h' }
    if (pin) {
      const line = this.layout.lines.find(line => line.wire.to.side !== 'out' && samePin(line.wire.to, pin))
      if (!line) return { start: pin, path: [pin], axis: 'h' }
      return {
        start: this.layout.getPin(line.wire.from, line.wire.from.side ?? 'out')!, path: line.path, trunk: line.path, tappedLine: line,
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
      const blocked = this.layout.obstacles.filter(box => x + body.right >= box.left && x + body.left <= box.right)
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
    const first = this.placementTemplates?.[0]
    if (first?.kind === kind)
      return { node: { ...first, x: snap(pos.x), y: snap(pos.y) } }
    if (this.tapPreview?.placement.node.kind === kind && this.tapPreview.selectedWire === this.selectedWire &&
        same(pos, this.tapPreview.pos))
      return this.tapPreview.placement
    const node: Component = {
      id: '', kind, label: kind === 'Tunnel' ? '' : kind, ...defaultComponentProperties(kind),
      x: snap(pos.x), y: snap(pos.y),
    }
    if (kind !== 'Probe' && kind !== 'Tunnel') return { node }
    const draft = this.tapSource(pos)
    const placement = draft ? this.tapPlacement(draft, kind) : { node }
    this.tapPreview = { pos, selectedWire: this.selectedWire, placement }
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
    const node = this.layout.items.get(draft.start.node)!.node
    const start = draft.path.length === 1 ? { side: draft.start.side, bounds: routingBounds(node) } : undefined
    const leg = bendPath([draft.path.at(-1)!], draft.axis, pos, start)
    const waypoint = leg.at(-1)!
    if (draft.trunk) return joinBranch(draft.path, draft.axis, draft.trunk, [waypoint], this.layout.obstacles)
    if (start && draft.start.rotation) return fromPin(draft.start, waypoint, this.layout.obstacles)
    return compact([...draft.path, ...toWaypoint(leg, start ? draft.start : draft.axis, this.layout.obstacles).slice(1)])
  }

  private pathToPin(draft: Draft, target: Pin, placed?: Component): Point[] {
    // Route ordinary connections in the canonical output-to-input direction so
    // drawing backwards previews the exact same bends. A branch always starts at its tap.
    const reverse = !draft.trunk && draft.start.side === 'in' && target.side === 'out'
    if (draft.path.length > 1 && !draft.trunk) {
      const bounds = routingBounds(this.layout.items.get(target.node)!.node)
      const preferred = target.rotation || draft.start.rotation || draft.start.side === target.side
        ? undefined : pinLeg(draft.path.at(-1)!, draft.path.at(-2), draft.axis, target, target.side === 'in' ? 1 : -1, bounds)
      const path = toPin(draft.path, target, this.layout.obstacles, preferred)
      return this.attachDrawnPath(draft.start, target, path)
    }
    const from = reverse ? target : draft.start
    const to = reverse ? draft.start : target
    const start = draft.trunk ? draft.path[draft.path.length - 1] : from
    const axis = draft.trunk ? draft.axis : undefined
    if (this.autoWire?.from !== from || this.autoWire.to !== to || this.autoWire.axis !== axis ||
        !same(this.autoWire.start, start)) {
      const driver = this.layout.netSource(from)
      const tracks = this.layout.traces.filter(trace => axis || !samePin(trace.source, driver)).map(trace => trace.path)
      const obstacles = placed ? [...this.layout.obstacles, routingBounds(placed)] : this.layout.obstacles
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
    return start.side === 'in' && end.side === 'out' ? this.layout.wirePath(end, start, points.reverse()).reverse()
      : this.layout.wirePath(start, end, points)
  }

  // Return the path starting at the endpoint of the target wire and finishing at the initial pin.
  private branchPath(branch: Draft, initial: Draft): Point[] {
    if (initial.path.length === 1 && !initial.trunk) return this.pathToPin(branch, initial.start)
    const tail = initial.path.slice().reverse()
    if (initial.trunk) {
      const bridge = betweenTaps(branch.path.at(-1)!, branch.axis, tail[0], initial.axis,
        this.layout.obstacles, this.layout.traces.map(trace => trace.path))
      return compact([...branch.path, ...bridge.slice(1), ...tail.slice(1)])
    }
    const path = joinBranch(branch.path, branch.axis, branch.trunk!, tail, this.layout.obstacles)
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
    if (this.layout.sameContact(d.start, pin)) {
      this.callbacks.message('Choose a different pin to connect.')
      return
    }
    d = this.draftForTarget(d, pin)
    if (!this.layout.connectionPin(d.start, pin)) {
      this.callbacks.message(
        'Pin widths differ (' + d.start.width + ' and ' + pin.width + ' bits). Use a splitter or joiner.',
      )
      return
    }
    const reverse = d.start.side === 'in' && pin.side === 'out'
    const from = reverse ? pin : d.start, to = reverse ? d.start : pin
    const connection = path ?? this.pathToPin(d, pin)
    const ordered = reverse ? connection.slice().reverse() : connection
    const defaultRoute = this.layout.wirePath(from, to, [])
    const automatic = !d.trunk && d.path.length === 1 && ordered.length === defaultRoute.length &&
      ordered.every((point, i) => same(point, defaultRoute[i]))
    this.draft = null
    this.callbacks.connect(asSource(from), asTarget(to), automatic ? [] : ordered.slice(1, -1))
  }

  // A tunnel has one physical contact. Keep its historical document orientation
  // when we can express the same connection as an ordinary output-to-input wire.
  private draftForTarget(draft: Draft, target: Pin): Draft {
    if (draft.start.side !== target.side || draft.tappedLine || this.layout.items.get(draft.start.node)?.node.kind !== 'Tunnel')
      return draft
    const start = this.layout.getPin(draft.start, target.side === 'in' ? 'out' : 'in')!
    return { ...draft, start }
  }

  private cursor() {
    let style = 'default'
    if (this.gesture?.type === 'resize') style = resizeCursor(this.gesture)
    else if (this.gesture?.type === 'pan' || (this.gesture?.type === 'move' && this.gesture.moved)) style = 'grabbing'
    else if (this.tool === 'pan' || this.space) style = 'grab'
    else if (this.tool === 'text') style = 'text'
    else if (this.tool !== 'select' || this.draft || this.gesture?.type === 'marquee') style = 'crosshair'
    else if (this.pointer) {
      const handle = this.resizeHandleAt(this.pointer, this.hover)
      if (handle) style = resizeCursor(handle)
      else if (this.hover) style = 'crosshair'
      else {
        const item = this.nodeAt(this.pointer) ?? this.annotationAt(this.pointer)
        if (item && (!annotationTool(item.kind) || !this.wireAt(this.pointer)))
          style = this.selection.size > 1 && this.selection.has(item.id) ? 'grab' : 'pointer'
      }
    }
    this.canvas.style.cursor = style
  }

  private grid(ctx: CanvasRenderingContext2D) {
    ctx.fillStyle = '#fafbf7'
    ctx.fillRect(0, 0, this.width, this.height)
    let step = GRID * this.scale
    while (step < 10) step *= 2
    const offset = (v: number) => ((v % step) + step) % step
    ctx.fillStyle = '#c7cdc4'
    // A path and fillRect have different edge coverage at fractional device pixel ratios.
    if (!Number.isInteger(this.dpr)) {
      for (let x = offset(this.origin.x); x < this.width; x += step)
        for (let y = offset(this.origin.y); y < this.height; y += step)
          ctx.fillRect(Math.floor(x), Math.floor(y), 1, 1)
      return
    }
    const row = new Path2D()
    for (let x = offset(this.origin.x); x < this.width; x += step)
      row.rect(Math.floor(x), 0, 1, 1)
    for (let y = offset(this.origin.y); y < this.height; y += step) {
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, Math.floor(y) * this.dpr)
      ctx.fill(row)
    }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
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
    const box = node.kind === 'Subcircuit' || isMemory(node.kind) || isArithmetic(node.kind) ? symbolFootprint(node) : componentBounds(node, 40)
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

  private encloses(outer: Bounds, inner: Bounds) {
    return inner.left >= outer.left && inner.top >= outer.top && inner.right <= outer.right && inner.bottom <= outer.bottom
  }

  private draggedShape(g: Extract<Gesture, { type: 'shape' }>, pos: Point) {
    if (Math.hypot(pos.x - g.start.x, pos.y - g.start.y) * this.scale <= 4) return
    const start = snapped(g.start), end = snapped(pos)
    if (same(start, end) || (g.kind === 'rectangle' && (start.x === end.x || start.y === end.y))) return
    return { id: '', kind: g.kind, start, end }
  }

  private drawAnnotations(ctx: CanvasRenderingContext2D, pointer: Point | null) {
    const g = this.gesture
    if (!this.annotationCandidates.length && g?.type !== 'shape') return
    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.translate(this.origin.x, this.origin.y)
    ctx.scale(this.scale, this.scale)
    const selection = this.visibleSelection
    const drag = this.annotationDrag
    // Test moving marks in their original coordinates against a translated viewport.
    const box = this.viewportBounds
    const dragBox = drag ? { left: box.left - drag.delta.x, right: box.right - drag.delta.x,
      top: box.top - drag.delta.y, bottom: box.bottom - drag.delta.y } : box
    for (const item of this.annotationCandidates) {
      const { bounds, mark: { id } } = item
      const selected = g?.type === 'marquee' && g.box
        ? this.encloses(g.box, bounds) || (g.additive && selection.has(id)) : selection.has(id)
      const moving = drag && drag.ids.has(id)
      if (moving) {
        if (!intersects(item.paintBounds ?? bounds, dragBox)) continue
        ctx.save()
        ctx.translate(drag.delta.x, drag.delta.y)
      }
      drawAnnotation(ctx, item, selected, this.scale)
      if (moving) ctx.restore()
    }
    if (g?.type === 'shape' && pointer) {
      const shape = this.draggedShape(g, pointer)
      if (shape) {
        ctx.setLineDash([5 / this.scale, 4 / this.scale])
        drawAnnotation(ctx, { mark: shape, bounds: lineBounds([shape.start, shape.end]) }, true, this.scale)
      }
    }
    ctx.restore()
  }

  private drawBackground(pointer: Point | null) {
    const ctx = this.ctx
    const gesture = this.gesture
    if (this.annotationCandidates.length < ANNOTATION_LAYER_MIN_ITEMS || this.annotationDrag ||
        gesture?.type === 'shape' || gesture?.type === 'marquee' || gesture?.type === 'pan') {
      this.grid(ctx)
      this.drawAnnotations(ctx, pointer)
      return
    }
    // Signal updates reuse the grid and dense, stationary drawings at the current device resolution.
    const layer = this.annotationLayer ??= document.createElement('canvas')
    const selection = this.visibleSelection
    if (this.layerSelection !== selection) {
      if (layer.width !== this.canvas.width) layer.width = this.canvas.width
      if (layer.height !== this.canvas.height) layer.height = this.canvas.height
      const background = layer.getContext('2d', ctx.getContextAttributes?.())
      if (!background) {
        this.grid(ctx)
        this.drawAnnotations(ctx, pointer)
        return
      }
      background.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
      this.grid(background)
      this.drawAnnotations(background, pointer)
      this.layerSelection = selection
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(layer, 0, 0)
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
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
      this.annotationViewDirty = true
    }
    const ctx = this.ctx
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const pointer = this.pointer
    if (this.viewDirty) {
      const tl = this.world({ x: -10, y: -10 }),
        br = this.world({ x: w + 10, y: h + 10 })
      const box = this.viewportBounds
      if (tl.x !== box.left || tl.y !== box.top || br.x !== box.right || br.y !== box.bottom) {
        this.viewportBounds = { left: tl.x, right: br.x, top: tl.y, bottom: br.y }
        this.annotationViewDirty = true
      }
    }
    const gesture = this.gesture
    const drag = gesture?.type === 'move' && gesture.moved && gesture.ids.size > gesture.nodes.length ? gesture : undefined
    if (this.annotationViewDirty || drag !== this.annotationDrag) {
      this.annotationDrag = drag
      this.annotationViewDirty = false
      this.annotationCandidates.length = 0
      // Keep document paint order, including selected items a drag can bring into view.
      for (const item of this.annotations.values()) {
        if (intersects(item.paintBounds ?? item.bounds, this.viewportBounds) || drag?.ids.has(item.mark.id))
          this.annotationCandidates.push(item)
      }
      this.layerSelection = undefined
      if (this.annotationCandidates.length < ANNOTATION_LAYER_MIN_ITEMS) this.annotationLayer = undefined
    }
    if (this.viewDirty) {
      this.tapPreview = null
      const box = this.viewportBounds
      this.visibleNodes = [...this.layout.items.values()].filter((item) => intersects(item.bounds, box))
      this.visibleTraces = this.layout.traces.filter((trace) => intersects(trace.bounds, box))
      this.visibleLines = this.layout.lines.filter((line) => intersects(line.bounds, box))
      this.visibleDots = this.layout.junctions.filter((dot) => inBox(dot, box))
      this.overview = this.makeOverview()
      this.viewDirty = false
      if (!this.gesture && pointer) {
        this.hover = annotationTool(this.tool) ? null : this.pinAt(pointer)
        this.cursor()
      }
    }
    this.drawBackground(pointer)
    if (this.overview) this.drawOverview(this.overview)
    else this.drawSchematic()
    this.drawEditPreview(pointer)
    this.drawMarquee()
    this.drawResizeHandles()
  }

  private drawOverview(overview: Overview) {
    const ctx = this.ctx
    ctx.drawImage(overview.image, 0, 0)
    this.drawSelectedWire()
    for (const { id, x, y, side } of overview.leds) {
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
      const node = this.layout.items.get(id)?.node
      if (node) {
        ctx.fillStyle = '#bf662e'
        ctx.fillRect(this.origin.x + node.x * this.scale - 2, this.origin.y + node.y * this.scale - 2, 4, 4)
      }
    }
  }

  private drawSchematic() {
    const ctx = this.ctx
    ctx.translate(this.origin.x, this.origin.y)
    ctx.scale(this.scale, this.scale)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const { source, path } of this.visibleTraces) {
      drawWire(ctx, path, this.values[source.node]?.[source.pin], false)
    }
    this.drawSelectedWire()
    for (const j of this.visibleDots) {
      const source = this.layout.sources.get(j.net)!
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
  }

  private drawEditPreview(pointer: Point | null) {
    const ctx = this.ctx
    if (this.draft && pointer) {
      const draft = this.hover ? this.draftForTarget(this.draft, this.hover) : this.draft
      let path: Point[]
      let source = draft.start
      let tap = draft.trunk ? draft.path.at(-1) : undefined
      const hoverSignal = this.hover && (this.hover.side === 'out' || this.pinValue(source) === undefined
        ? this.layout.connectionPin(this.hover, source) : this.layout.connectionPin(source, this.hover))
      if (this.hover && hoverSignal) {
        path = this.pathToPin(draft, this.hover)
        source = hoverSignal
      } else {
        const hit = !this.hover && !this.shiftDown && !this.nodeAt(pointer) ? this.wireAt(pointer) : null
        const branch = hit && this.branch(hit)
        const branchSignal = branch && this.layout.connectionPin(branch.start, draft.start)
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
    } else if (pointer && !annotationTool(this.tool) && this.tool !== 'pan' && this.tool !== 'select' && this.tool !== 'wire') {
      const { node, branch } = this.placement(this.tool, pointer)
      ctx.save()
      ctx.globalAlpha = 0.52
      let values: string[] | undefined
      if (branch) {
        const { start } = branch.draft
        values = [this.pinValue(start) ?? 'X'.repeat(start.width)]
        this.drawWirePreview(branch.path, values[0], branch.draft.trunk ? branch.draft.path.at(-1) : undefined)
      } else if (node.value !== undefined) values = [node.value]
      const preview = (part: Component, signals?: string[]) => {
        if (this.overview) {
          ctx.fillStyle = part.kind === 'LED' ? ledColor(signals?.[0]) : OVERVIEW_NODE_COLOR
          ctx.fillRect(...this.overviewNodeRect(part))
        } else drawNode(ctx, part, pins(part), signals, false, false, null, signals, this.showPinWidths)
      }
      preview(node, values)
      for (const template of this.placementTemplates?.slice(1) ?? [])
        preview({ ...template, x: node.x + template.x, y: node.y + template.y })
      ctx.restore()
    }
  }
}
