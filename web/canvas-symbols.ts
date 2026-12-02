import { BIT_EXTENDER_DEFAULTS, componentScale, partPorts, isArithmetic, plexerChannelCount, propertyDefaults, type ArithmeticKind, type Component, type Point, type Rotation } from './model'
import {
  ARITHMETIC_HALF_WIDTH, SUBCIRCUIT_HALF_WIDTH, baseBodyHeight, flipLabelSide, hasArithmeticAuxPins, isMemory, isPlexer, LED_PIN_SIDE, LED_SIDE, MEMORY_HALF_WIDTH, PIN_SIDE, pinOffsetX, pinWidthLabel, rotateOffset, selectionHalfHeight, selectionHalfWidth, TRANSISTOR_PIN_OFFSET, tunnelLabel, tunnelShape, verticalPins, type Pin,
} from './canvas-geometry'

const INK = '#2c4241',
  PAPER = '#fffefa',
  ACCENT = '#147663',
  AMBER = '#98612a'
const MONO = '"IBM Plex Mono", ui-monospace, SFMono-Regular, Consolas, monospace'
const SANS = 'Geist, Inter, system-ui, sans-serif'
const LABEL_FONT = '550 11px ' + SANS
const WIDTH_FONT = '500 9px ' + MONO
const LABEL_WIDTH = 155

function labelLayout(node: Component) {
  // Above a four-sided part, leave the top contacts and their readouts clear.
  if (hasArithmeticAuxPins(node.kind)) {
    const right = !node.rotation || node.rotation === 90
    return { x: right ? (node.rotation === 90 ? 20 : 8) : -23, y: -baseBodyHeight(node) / 2 - 3,
      align: right ? 'left' : 'right', baseline: 'bottom' } as const
  }
  const vertical = verticalPins(node), flip = flipLabelSide(node)
  const bus = node.kind === 'Splitter' || node.kind === 'Joiner'
  const distance = baseBodyHeight(node) / 2 + (bus || isMemory(node.kind) || isPlexer(node.kind) || isArithmetic(node.kind) ? 3 : node.kind === 'Probe' ? 2 : 0)
  const offset = flip ? distance : -distance
  return {
    x: vertical ? offset : 0, y: vertical ? 0 : offset,
    align: vertical ? (flip ? 'left' : 'right') : 'center',
    baseline: vertical ? 'middle' : flip ? 'top' : 'bottom',
  } as const
}

export function hitsNodeLabel(ctx: CanvasRenderingContext2D, node: Component, point: Point): boolean {
  if (node.kind === 'LED' || node.kind === 'Tunnel') return false
  const layout = labelLayout(node), scale = componentScale(node)
  const x = (point.x - node.x) / scale - layout.x, y = (point.y - node.y) / scale - layout.y
  if (Math.abs(y) > 16 || Math.abs(x) > LABEL_WIDTH + 2) return false
  ctx.save()
  ctx.font = LABEL_FONT
  ctx.textAlign = layout.align
  ctx.textBaseline = layout.baseline
  const ink = ctx.measureText(node.label || node.kind)
  ctx.restore()
  const compression = Math.min(1, LABEL_WIDTH / ink.width)
  return x >= -ink.actualBoundingBoxLeft * compression - 2 && x <= ink.actualBoundingBoxRight * compression + 2 &&
    y >= -ink.actualBoundingBoxAscent - 2 && y <= ink.actualBoundingBoxDescent + 2
}

export function signalColor(value: string | undefined) {
  if (!value || value.includes('X')) return AMBER
  if (value.includes('Z')) return '#546a9b'
  return value.includes('1') ? ACCENT : '#73827c'
}

export function ledColor(value: string | undefined) {
  if (value === '1') return '#70e56b'
  if (value === '0') return '#24352d'
  if (value === 'Z') return '#c8d3e5'
  return '#c58b43'
}

function drawLed(ctx: CanvasRenderingContext2D, node: Component, value: string | undefined, hovered: boolean) {
  const half = LED_SIDE / 2
  ctx.fillStyle = INK
  ctx.fillRect(-half, -half, LED_SIDE, LED_SIDE)
  ctx.fillStyle = ledColor(value)
  ctx.fillRect(-half + 1, -half + 1, LED_SIDE - 2, LED_SIDE - 2)
  if (value === 'Z') {
    ctx.save()
    if (node.rotation) ctx.rotate(-node.rotation * Math.PI / 180)
    ctx.strokeStyle = signalColor(value)
    ctx.lineWidth = 1.25
    trace(ctx, [{ x: -3, y: -3 }, { x: 3, y: -3 }, { x: -3, y: 3 }, { x: 3, y: 3 }])
    ctx.restore()
  } else if (value !== '0' && value !== '1') {
    ctx.strokeStyle = '#674624'
    ctx.lineWidth = 1.25
    trace(ctx, [{ x: -3, y: -3 }, { x: 3, y: 3 }])
    trace(ctx, [{ x: -3, y: 3 }, { x: 3, y: -3 }])
  }
  const pinX = pinOffsetX(node, 'in')
  if (hovered) {
    ctx.fillStyle = '#b8dcca'
    ctx.fillRect(pinX - 3, -3, 6, 6)
  }
  ctx.fillStyle = INK
  ctx.fillRect(pinX - LED_PIN_SIDE / 2, -LED_PIN_SIDE / 2, LED_PIN_SIDE, LED_PIN_SIDE)
}

function trace(ctx: CanvasRenderingContext2D, path: Point[]) {
  if (!path.length) return
  ctx.beginPath()
  ctx.moveTo(path[0].x, path[0].y)
  for (let i = 1; i < path.length; i++) ctx.lineTo(path[i].x, path[i].y)
  ctx.stroke()
}

export function drawWire(
  ctx: CanvasRenderingContext2D,
  path: Point[],
  value: string | undefined,
  selected: boolean,
) {
  if (selected) {
    ctx.strokeStyle = '#b1dfd0'
    ctx.lineWidth = 7
    trace(ctx, path)
  }
  ctx.lineWidth = value && value.length > 1 ? 2.8 : 1.8
  ctx.strokeStyle = signalColor(value)
  trace(ctx, path)
}

function gate(ctx: CanvasRenderingContext2D, kind: Component['kind'], height: number) {
  const isOr = ['OR', 'XOR', 'NOR', 'XNOR'].includes(kind)
  const edge = height / 2 - 3
  ctx.beginPath()
  if (kind === 'Buffer' || kind === 'Controlled Buffer' || kind === 'NOT') {
    ctx.moveTo(-30, -22)
    ctx.lineTo(kind === 'NOT' ? 24 : 30, 0)
    ctx.lineTo(-30, 22)
    ctx.closePath()
  } else if (isOr) {
    ctx.moveTo(-31, -edge)
    ctx.bezierCurveTo(-6, -edge - 1, 15, -edge + 1, 30, 0)
    ctx.bezierCurveTo(15, edge - 1, -6, edge + 1, -31, edge)
    ctx.quadraticCurveTo(-12, 0, -31, -edge)
    ctx.closePath()
  } else {
    ctx.moveTo(-27, -edge)
    ctx.lineTo(4, -edge)
    ctx.bezierCurveTo(34, -edge, 34, edge, 4, edge)
    ctx.lineTo(-27, edge)
    ctx.closePath()
  }
  ctx.fillStyle = PAPER
  ctx.fill()
  ctx.stroke()
  if (kind === 'XOR' || kind === 'XNOR') {
    ctx.beginPath()
    ctx.moveTo(-39, -edge)
    ctx.quadraticCurveTo(-20, 0, -39, edge)
    ctx.stroke()
  }
  if (['NAND', 'NOR', 'NOT', 'XNOR'].includes(kind)) {
    const x = kind === 'NOT' ? 29 : 35
    ctx.beginPath()
    ctx.arc(x, 0, 4.5, 0, 2 * Math.PI)
    ctx.fillStyle = PAPER
    ctx.fill()
    ctx.stroke()
  }
}

function bus(ctx: CanvasRenderingContext2D, node: Component) {
  const h = baseBodyHeight(node), split = node.kind === 'Splitter'
  ctx.fillStyle = '#f4f8f2'
  ctx.beginPath()
  ctx.roundRect(-31, -h / 2, 62, h, 4)
  ctx.fill()
  ctx.stroke()
  const sign = split ? 1 : -1
  ctx.strokeStyle = '#587566'
  ctx.lineWidth = 2.2
  ctx.beginPath()
  ctx.moveTo(-15 * sign, 0)
  ctx.lineTo(0, 0)
  const span = (node.width - 1) * 12
  ctx.moveTo(0, -span)
  ctx.lineTo(0, span)
  ctx.stroke()
  ctx.font = '10px ' + MONO
  ctx.fillStyle = INK
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (let pin = 0; pin < node.width; pin++) {
    const y = pin * 24 - span
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(8 * sign, y)
    ctx.stroke()
    ctx.save()
    ctx.translate(20 * sign, y)
    if (node.rotation) ctx.rotate(-node.rotation * Math.PI / 180)
    ctx.fillText(String(pin), 0, 0)
    ctx.restore()
  }
}

function bitExtender(ctx: CanvasRenderingContext2D, node: Component) {
  ctx.beginPath()
  ctx.moveTo(-32, -12)
  ctx.lineTo(-12, -21)
  ctx.lineTo(32, -21)
  ctx.lineTo(32, 21)
  ctx.lineTo(-12, 21)
  ctx.lineTo(-32, 12)
  ctx.closePath()
  ctx.fillStyle = '#f4f8f2'
  ctx.fill()
  ctx.stroke()
  if (node.rotation) ctx.rotate(-node.rotation * Math.PI / 180)
  const textWidth = verticalPins(node) ? 33 : 56
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = INK
  ctx.font = '600 12px ' + MONO
  ctx.fillText(`${node.inputWidth ?? BIT_EXTENDER_DEFAULTS.inputWidth}→${node.width}`, 0, -6, textWidth)
  ctx.fillStyle = '#587566'
  ctx.font = '500 10px ' + SANS
  ctx.fillText((node.extensionType ?? BIT_EXTENDER_DEFAULTS.extensionType).toUpperCase(), 0, 8, textWidth)
}

const plexerNames = { Multiplexer: 'MUX', Demultiplexer: 'DEMUX', Decoder: 'DEC', 'Bit Selector': 'BITS' } as const

function plexer(ctx: CanvasRenderingContext2D, node: Component, kind: keyof typeof plexerNames) {
  const half = baseBodyHeight(node) / 2
  const left = kind === 'Demultiplexer' ? half - 8 : half
  const right = kind === 'Multiplexer' ? half - 8 : half
  ctx.beginPath()
  ctx.moveTo(-32, -left)
  ctx.lineTo(32, -right)
  ctx.lineTo(32, right)
  ctx.lineTo(-32, left)
  ctx.closePath()
  ctx.fillStyle = '#f3f7f0'
  ctx.fill()
  ctx.stroke()

  const upright = -(node.rotation ?? 0) * Math.PI / 180
  function legend(text: string, x: number, y: number) {
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(upright)
    ctx.fillText(text, 0, 0)
    ctx.restore()
  }
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = '600 11px ' + MONO
  ctx.fillStyle = ACCENT
  legend(plexerNames[kind], 0, 0)
  ctx.font = '500 9px ' + MONO
  ctx.fillStyle = INK
  // Stagger the upright S and title when both fall on the same horizontal row.
  const selectY = (left + right) / 2 - 7
  legend('S', verticalPins(node) ? -11 : 0, selectY)
  if (kind === 'Bit Selector') return
  const lanes = plexerChannelCount(node)
  for (let channel = 0; channel < lanes; channel++)
    legend(String(channel), kind === 'Multiplexer' ? -21 : 21, (channel - (lanes - 1) / 2) * 24)
}

function transistor(ctx: CanvasRenderingContext2D, node: Component) {
  // Draw in top-gate coordinates. Reflection swaps the gate side without reversing data flow.
  if (node.gateLocation === 'bottom') ctx.scale(1, -1)
  for (const sign of [-1, 1]) {
    trace(ctx, [{ x: sign * TRANSISTOR_PIN_OFFSET, y: 0 }, { x: sign * 10, y: 0 }, { x: sign * 10, y: -6 }])
  }
  trace(ctx, [{ x: -14, y: -6 }, { x: 14, y: -6 }])
  trace(ctx, [{ x: -11, y: -11 }, { x: 11, y: -11 }])
  const pType = node.transistorType !== 'n'
  trace(ctx, [{ x: 0, y: -TRANSISTOR_PIN_OFFSET }, { x: 0, y: pType ? -18 : -11 }])
  if (pType) {
    ctx.beginPath()
    ctx.arc(0, -14.5, 3.5, 0, 2 * Math.PI)
    ctx.fillStyle = PAPER
    ctx.fill()
    ctx.stroke()
  }
  ctx.lineWidth = 1.35
  trace(ctx, [{ x: -2, y: -2 }, { x: 2, y: 1 }, { x: -2, y: 4 }])
}

const flipFlopInputs = {
  d: ['D', 'CLK', 'CLR'], t: ['T', 'CLK', 'CLR'],
  jk: ['J', 'CLK', 'CLR', 'K'], sr: ['S', 'CLK', 'CLR', 'R'],
} as const

const arithmeticSymbols = {
  Adder: ['+', ['A', 'B', 'Cin'], ['Sum', 'Cout']],
  Subtractor: ['−', ['A', 'B', 'Bin'], ['Diff', 'Bout']],
  Multiplier: ['×', ['A', 'B', 'Cin'], ['Lo', 'Hi']],
  Divider: ['÷', ['A', 'B', 'Upper'], ['Q', 'Rem']],
  Comparator: ['CMP', ['A', 'B'], ['>', '=', '<']],
  Shifter: ['LSL', ['D', 'Dist'], []],
  Negator: ['−x', [], []],
  Absolute: ['|x|', [], []],
} as const
const shiftSymbols = {
  'logical-left': 'LSL', 'logical-right': 'LSR', 'arithmetic-right': 'ASR', 'rotate-left': 'ROL', 'rotate-right': 'ROR',
} as const

function arithmetic(ctx: CanvasRenderingContext2D, node: Component, kind: ArithmeticKind, nodePins: Pin[]) {
  const half = ARITHMETIC_HALF_WIDTH, height = baseBodyHeight(node)
  ctx.fillStyle = '#f3f7f0'
  ctx.beginPath()
  ctx.roundRect(-half, -height / 2, half * 2, height, 3)
  ctx.fill()
  ctx.stroke()
  const [symbol, inputs, outputs] = arithmeticSymbols[kind]
  const title = kind === 'Shifter' ? shiftSymbols[node.shiftType ?? propertyDefaults.shiftType] : symbol
  if (node.rotation) ctx.rotate(-node.rotation * Math.PI / 180)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = ACCENT
  ctx.font = '600 ' + (title.length === 1 ? 18 : 12) + 'px ' + MONO
  ctx.fillText(title, 0, kind === 'Comparator' ? -6 : 0)
  if (kind === 'Comparator') {
    ctx.font = '500 9px ' + SANS
    ctx.fillText(node.numericType ?? propertyDefaults.numericType, 0, 7)
  }
  ctx.fillStyle = INK
  ctx.font = '500 9px ' + MONO
  const scale = componentScale(node)
  for (const pin of nodePins) {
    const input = pin.side === 'in'
    const label = (input ? inputs : outputs)[pin.pin]
    if (!label) continue
    const inward = rotateOffset({ x: input ? 1 : -1, y: 0 }, pin.rotation)
    // Place upright labels inside their own edge after any rotation.
    const inset = 12 + (inward.x ? ctx.measureText(label).width / 2 + 4 : 7)
    ctx.fillText(label, (pin.x - node.x) / scale + inward.x * inset, (pin.y - node.y) / scale + inward.y * inset)
  }
}

function memory(ctx: CanvasRenderingContext2D, node: Component, nodePins: Pin[]) {
  const h = baseBodyHeight(node), w = MEMORY_HALF_WIDTH
  ctx.fillStyle = '#f3f7f0'
  ctx.fillRect(-w, -h / 2, 2 * w, h)
  ctx.strokeRect(-w, -h / 2, 2 * w, h)
  const flipFlop = node.kind === 'Flip-Flop', subtype = node.flipFlopType ?? propertyDefaults.flipFlopType
  const inputs = flipFlop ? flipFlopInputs[subtype]
    : node.kind === 'Register' ? ['D', 'CLK', 'EN', 'CLR']
    : node.kind === 'RAM' ? ['A', 'D', 'CLK', 'WE'] : ['A']
  const title = flipFlop ? subtype.toUpperCase() + ' FF' : node.kind === 'Register' ? 'REG' : node.kind
  const upright = -(node.rotation ?? 0) * Math.PI / 180
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = ACCENT
  ctx.font = '600 12px ' + MONO
  ctx.save()
  ctx.rotate(upright)
  ctx.fillText(title, 0, 0)
  ctx.restore()

  const rowAxis = rotateOffset({ x: 0, y: 1 }, node.rotation), scale = componentScale(node)
  ctx.font = '500 10px ' + MONO
  ctx.fillStyle = INK
  for (const pin of nodePins) {
    const isInput = pin.side === 'in'
    const label = isInput ? inputs[pin.pin] : node.kind === 'ROM' ? 'D' : pin.pin === 0 ? 'Q' : '/Q'
    const y = ((pin.x - node.x) * rowAxis.x + (pin.y - node.y) * rowAxis.y) / scale
    const clock = isInput && label === 'CLK'
    if (clock) trace(ctx, [{ x: -w, y: y - 5 }, { x: -w + 6, y }, { x: -w, y: y + 5 }])
    ctx.save()
    ctx.translate((isInput ? -1 : 1) * (w - (clock ? 19 : 13)), y)
    ctx.rotate(upright)
    ctx.fillText(label, 0, 0)
    ctx.restore()
  }
}

function subcircuit(ctx: CanvasRenderingContext2D, node: Component, pins: Pin[]) {
  const half = SUBCIRCUIT_HALF_WIDTH, height = baseBodyHeight(node)
  ctx.fillStyle = '#edf4f1'
  ctx.fillRect(-half, -height / 2, 2 * half, height)
  ctx.strokeRect(-half, -height / 2, 2 * half, height)
  if (node.rotation) ctx.rotate(-node.rotation * Math.PI / 180)
  ctx.font = '500 10px ' + MONO
  ctx.fillStyle = INK
  ctx.textBaseline = 'middle'
  const scale = componentScale(node)
  for (const pin of pins) {
    const inward = rotateOffset({ x: pin.side === 'in' ? 1 : -1, y: 0 }, node.rotation)
    ctx.textAlign = inward.x > 0 ? 'left' : inward.x < 0 ? 'right' : 'center'
    ctx.fillText(node[partPorts]?.[pin.side][pin.pin].label ?? '',
      (pin.x - node.x) / scale + inward.x * 18, (pin.y - node.y) / scale + inward.y * 21,
      inward.x ? half - 9 : 21)
  }
}

function wideBusText(bits: string): string {
  const digits: string[] = []
  for (let end = bits.length; end > 0; end -= 4) {
    const nibble = bits.slice(Math.max(0, end - 4), end)
    if (/[XZ]/.test(nibble)) {
      // Only a complete, uniform nibble can use a single X or Z hex digit.
      if (nibble !== 'XXXX' && nibble !== 'ZZZZ')
        return bits.length <= 36 ? bits : bits.slice(0, 4) + '…' + bits.slice(-4)
      digits.push(nibble[0])
    } else digits.push(parseInt(nibble, 2).toString(16).toUpperCase())
  }
  return '0x' + digits.reverse().join('')
}

function readout(
  ctx: CanvasRenderingContext2D, value: string, x: number, y: number,
  align: 'left' | 'center' | 'right', rotation: Rotation = 0,
  caption?: { halfWidth: number; bottom: number },
  outputBank = false,
) {
  const center = align === 'center'
  const vertical = rotation === 90 || rotation === 270
  const narrow = center && vertical
  const wide = value.length > 32 || (outputBank && value.length > 8)
  let word = wide ? wideBusText(value) : value
  if (outputBank && word.length > 10) word = word.slice(0, 5) + '…' + word.slice(-4)
  // Keep each channel's live value within its own 24-unit row or column.
  const columns = outputBank ? (vertical ? 3 : word.length) : (narrow ? 5 : 8) + (wide ? 1 : 0)
  const rows = Math.ceil(word.length / columns)
  const size = center && rows === 1 && !wide ? (word.length === 1 ? 19 : narrow ? 11 : 13) : 10
  ctx.font = '600 ' + size + 'px ' + MONO
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  const step = wide ? size : size + 1
  const top = center ? y - (rows - 1) * step / 2 : rotation === 90 ? y : y - (rows - 1) * step
  if (caption && top - step / 2 <= caption.bottom + 2) {
    // Keep a multiline value aligned as one column outside the caption's ink.
    const edge = caption.halfWidth + 4
    x = align === 'right' ? Math.min(x, -edge) : Math.max(x, edge)
  }
  for (let i = 0; i < rows; i++) {
    const line = word.slice(i * columns, (i + 1) * columns)
    const ly = top + i * step
    if (!center) {
      ctx.fillStyle = '#fafbf6'
      const width = ctx.measureText(line).width
      ctx.fillRect(x - (align === 'right' ? width : 0) - 1, ly - step / 2, width + 2, step)
    }
    ctx.fillStyle = signalColor(value)
    ctx.fillText(line, x, ly)
  }
}

function drawSwitch(ctx: CanvasRenderingContext2D, node: Component, on: boolean) {
  ctx.beginPath()
  ctx.roundRect(-34, -21, 68, 42, 21)
  ctx.fillStyle = on ? '#b1dfd0' : '#e3e9e2'
  ctx.fill()
  ctx.stroke()

  ctx.translate(on ? 13 : -13, 0)
  ctx.beginPath()
  ctx.arc(0, 0, 15, 0, 2 * Math.PI)
  ctx.fillStyle = PAPER
  ctx.fill()
  ctx.stroke()
  if (node.rotation) ctx.rotate(-node.rotation * Math.PI / 180)
  ctx.fillStyle = INK
  ctx.font = '600 17px ' + MONO
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(on ? '1' : '0', 0, 0)
}

function terminal(ctx: CanvasRenderingContext2D, node: Component) {
  ctx.fillStyle = node.kind === 'Input' ? '#edf5ec' : PAPER
  ctx.beginPath()
  if (node.kind === 'Input') {
    ctx.moveTo(-42, -21)
    ctx.lineTo(31, -21)
    ctx.lineTo(43, 0)
    ctx.lineTo(31, 21)
    ctx.lineTo(-42, 21)
    ctx.closePath()
  } else if (node.kind === 'Output') {
    ctx.moveTo(-43, 0)
    ctx.lineTo(-31, -21)
    ctx.lineTo(42, -21)
    ctx.lineTo(42, 21)
    ctx.lineTo(-31, 21)
    ctx.closePath()
  } else if (node.kind === 'Probe') {
    ctx.roundRect(-42, -23, 84, 46, 8)
  } else {
    ctx.roundRect(-34, -21, 68, 42, 4)
  }
  ctx.fill()
  ctx.stroke()
  if (node.kind === 'Clock') {
    ctx.strokeStyle = INK
    ctx.lineWidth = 1.8
    trace(ctx, [
      { x: -24, y: 6 },
      { x: -18, y: 6 },
      { x: -18, y: -6 },
      { x: -9, y: -6 },
      { x: -9, y: 6 },
      { x: -3, y: 6 },
    ])
  }
}

function drawTunnel(ctx: CanvasRenderingContext2D, node: Component, value: string | undefined, hovered: boolean) {
  const { halfLength, halfHeight } = tunnelShape(node)
  const pinX = pinOffsetX(node, 'in')
  trace(ctx, [{ x: pinX, y: 0 }, { x: -halfLength, y: 0 }])
  ctx.beginPath()
  ctx.moveTo(-halfLength, 0)
  ctx.lineTo(-halfLength + 9, -halfHeight)
  ctx.lineTo(halfLength, -halfHeight)
  ctx.lineTo(halfLength, halfHeight)
  ctx.lineTo(-halfLength + 9, halfHeight)
  ctx.closePath()
  ctx.fillStyle = '#eff5ef'
  ctx.fill()
  ctx.stroke()
  if (hovered) {
    ctx.fillStyle = '#b8dcca'
    ctx.fillRect(pinX - 7, -7, 14, 14)
  }
  ctx.fillStyle = signalColor(value)
  ctx.fillRect(pinX - PIN_SIDE / 2, -PIN_SIDE / 2, PIN_SIDE, PIN_SIDE)
  ctx.translate(4, 0)
  if (node.rotation) ctx.rotate(-node.rotation * Math.PI / 180)
  ctx.fillStyle = node.label.trim() ? INK : '#657871'
  ctx.font = '500 11px ' + MONO
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(tunnelLabel(node), 0, 0, 2 * (verticalPins(node) ? halfHeight : halfLength - 5) - 8)
}

function drawPinWidths(ctx: CanvasRenderingContext2D, node: Component, nodePins: Pin[], scale: number) {
  ctx.fillStyle = '#53665e'
  ctx.textBaseline = 'middle'
  const pixel = node.kind === 'LED'
  ctx.font = pixel ? '600 6px ' + MONO : WIDTH_FONT
  ctx.strokeStyle = PAPER
  ctx.lineWidth = pixel ? 1 : 2
  for (const pin of nodePins) {
    if (node.kind === 'Tunnel' && pin.side === 'out') continue // One bidirectional contact.
    const label = pinWidthLabel(node, pin, scale)
    const x = (label.x - node.x) / scale, y = (label.y - node.y) / scale
    ctx.textAlign = label.align
    const text = pin.width + 'b'
    ctx.strokeText(text, x, y, label.maxWidth)
    ctx.fillText(text, x, y, label.maxWidth)
  }
}

export function drawNode(
  ctx: CanvasRenderingContext2D,
  node: Component,
  nodePins: Pin[],
  values: string[] | undefined,
  selected: boolean,
  oscillating: boolean,
  hover: Pin | null,
  pinValues: (string | undefined)[] | undefined = values,
  showPinWidths = true,
) {
  const h = baseBodyHeight(node)
  const scale = componentScale(node)
  ctx.save()
  ctx.translate(node.x, node.y)
  ctx.scale(scale, scale)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.save()
  if (node.rotation) ctx.rotate(node.rotation * Math.PI / 180)
  if (selected || oscillating) {
    ctx.strokeStyle = oscillating ? '#bf662e' : '#21816b'
    ctx.fillStyle = oscillating ? '#fbecde' : '#e8f4ec'
    ctx.lineWidth = 1
    ctx.beginPath()
    const halfHeight = selectionHalfHeight(node)
    const halfWidth = selectionHalfWidth(node)
    ctx.roundRect(-halfWidth, -halfHeight, 2 * halfWidth, 2 * halfHeight, 5)
    ctx.fill()
    ctx.setLineDash([4, 3])
    ctx.stroke()
    ctx.setLineDash([])
  }
  ctx.strokeStyle = INK
  ctx.lineWidth = 1.7
  if (node.kind === 'Tunnel' || node.kind === 'LED') {
    const draw = node.kind === 'LED' ? drawLed : drawTunnel
    draw(ctx, node, values?.[0], hover?.node === node.id)
    ctx.restore()
    if (showPinWidths) drawPinWidths(ctx, node, nodePins, scale)
    ctx.restore()
    return
  }
  const rowAxis = rotateOffset({ x: 0, y: 1 }, node.rotation)
  const plexerKind = isPlexer(node.kind) ? node.kind : undefined
  const arithmeticKind = isArithmetic(node.kind) ? node.kind : undefined
  const auxiliary = hasArithmeticAuxPins(node.kind)
  for (const pin of nodePins) {
    if (node.kind === 'Transistor') break // Its three leads are part of the symbol.
    const y = ((pin.x - node.x) * rowAxis.x + (pin.y - node.y) * rowAxis.y) / scale
    const isInput = pin.side === 'in'
    if (auxiliary && (isInput ? pin.pin === 2 : pin.pin === 1)) {
      trace(ctx, [{ x: 0, y }, { x: 0, y: (isInput ? -1 : 1) * h / 2 }])
      continue
    }
    if (plexerKind && isInput && (pin.rotation ?? 0) !== (node.rotation ?? 0)) {
      trace(ctx, [{ x: 0, y }, { x: 0, y: h / 2 - 5 }])
      continue
    }
    if ((node.kind === 'Bit Extender' || node.kind === 'Controlled Buffer') && isInput && pin.pin === 1) {
      trace(ctx, [{ x: 0, y }, { x: 0, y: node.kind === 'Controlled Buffer' ? 11 : -21 }])
      continue
    }
    const inside =
      node.kind === 'Joiner' || node.kind === 'Splitter'
        ? 31
        : node.kind === 'Output' || node.kind === 'Input' || node.kind === 'Probe'
          ? 42
          : node.kind === 'Clock' || node.kind === 'Switch'
            ? 34
            : 21
    trace(ctx, [
      { x: pinOffsetX(node, pin.side), y },
      { x: (isInput ? -1 : 1) * inside, y },
    ])
  }
  const isTerminal = node.kind === 'Input' || node.kind === 'Output' || node.kind === 'Clock' || node.kind === 'Probe'
  const isBus = node.kind === 'Splitter' || node.kind === 'Joiner'
  if (isTerminal) terminal(ctx, node)
  else if (node.kind === 'Switch') drawSwitch(ctx, node, (values?.[0] ?? node.value) === '1')
  else if (node.kind === 'Subcircuit') subcircuit(ctx, node, nodePins)
  else if (isBus) bus(ctx, node)
  else if (node.kind === 'Transistor') transistor(ctx, node)
  else if (node.kind === 'Bit Extender') bitExtender(ctx, node)
  else if (plexerKind) plexer(ctx, node, plexerKind)
  else if (arithmeticKind) arithmetic(ctx, node, arithmeticKind, nodePins)
  else if (isMemory(node.kind)) memory(ctx, node, nodePins)
  else {
    gate(ctx, node.kind, h)
    if (node.kind === 'Controlled Buffer') {
      ctx.translate(-7, 2)
      if (node.rotation) ctx.rotate(-node.rotation * Math.PI / 180)
      ctx.font = '600 10px ' + MONO
      ctx.fillStyle = INK
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('EN', 0, 0)
    }
  }
  ctx.restore()

  if (isTerminal) {
    const reading = values?.[0] ?? (node.kind === 'Input' ? node.value : undefined) ?? 'X'.repeat(node.width)
    const offset = rotateOffset({ x: node.kind === 'Clock' ? 15 : 0, y: 0 }, node.rotation)
    readout(ctx, reading, offset.x, offset.y, 'center', node.rotation)
  }

  const layout = labelLayout(node)
  ctx.font = LABEL_FONT
  ctx.fillStyle = INK
  ctx.textAlign = layout.align
  ctx.textBaseline = layout.baseline
  const label = node.label || node.kind
  if (selected || oscillating) {
    // Keep the label legible where the dashed border runs behind it.
    ctx.strokeStyle = PAPER
    ctx.lineWidth = 3
    ctx.strokeText(label, layout.x, layout.y, LABEL_WIDTH)
  }
  ctx.fillText(label, layout.x, layout.y, LABEL_WIDTH)
  const caption = node.width > 8 && !isTerminal && !isBus && layout.align === 'center' && layout.baseline === 'bottom'
    ? { halfWidth: Math.min(LABEL_WIDTH, ctx.measureText(label).width) / 2, bottom: layout.y } : undefined
  if (showPinWidths) drawPinWidths(ctx, node, nodePins, scale)
  for (const pin of nodePins) {
    const px = (pin.x - node.x) / scale,
      py = (pin.y - node.y) / scale
    if (hover?.side === pin.side && hover.pin === pin.pin && hover.node === pin.node) {
      ctx.fillStyle = '#b8dcca'
      ctx.fillRect(px - 7, py - 7, 14, 14)
    }
    const val = pinValues?.[pin.pin] ?? 'X'.repeat(pin.width)
    ctx.fillStyle = pin.side === 'in' ? INK : signalColor(val)
    ctx.fillRect(px - PIN_SIDE / 2, py - PIN_SIDE / 2, PIN_SIDE, PIN_SIDE)
    if (pin.side === 'out' && node.kind !== 'Input' && node.kind !== 'Clock' && node.kind !== 'Switch') {
      const left = pin.rotation === 180
      const y = pin.rotation === 90 ? py + 8 : py - 8
      readout(ctx, val, px + (left ? -5 : 5), y, left ? 'right' : 'left', pin.rotation, caption, node.kind === 'Demultiplexer' || node.kind === 'Subcircuit' || auxiliary)
    }
  }
  ctx.restore()
}
