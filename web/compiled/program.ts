import type { Transaction } from '../simulation.ts'
import { operation, mask, type Expr } from './expressions.ts'

export type Write = { data: Expr; enable: Expr } & ({ reg: number } | { memory: number; addr: Expr })
type Display = { frame: Expr; strobe: Expr; pixel: Expr; width: number }
type Speaker = { clock: Expr; sample: Expr; width: number; clockHz?: number }

type Bus = { address: Expr; addressWidth: number; data: Expr; dataWidth: number; rw: Expr; strobe?: Expr; falling: boolean }

// Match the strobe PCM batch size used by the four-state runtime.
const AUDIO_CHUNK = 512

class Block {
  lines: string[] = []
  seen = new Map<number, string>()
  parent?: Block
  owners: Map<number, Block>
  private readonly registerPrefix: string
  constructor(parent?: Block, registerPrefix = parent?.registerPrefix ?? 'r') {
    this.parent = parent
    this.owners = parent?.owners ?? new Map()
    this.registerPrefix = registerPrefix
  }
  // Schedule shared logic at the lowest branch that dominates all its uses.
  // Deep cones such as a memory read bus would otherwise be cloned inside
  // every register write that happens to select it.
  require(e: Expr) {
    if (e.constant !== undefined || !e.args.length) return
    const old = this.owners.get(e.id)
    let owner: Block = this
    if (old) {
      const ancestors = new Set<Block>()
      for (let b: Block | undefined = old; b; b = b.parent) ancestors.add(b)
      while (!ancestors.has(owner)) owner = owner.parent!
      if (old === owner) return
    }
    this.owners.set(e.id, owner)
    for (const a of e.args) owner.require(a)
  }
  get(id: number): string | undefined { return this.seen.get(id) ?? this.parent?.get(id) }
  value(e: Expr, phase = '0'): string {
    if (e.constant !== undefined) return String(e.constant)
    if (e.op === 'clock') return phase
    if (e.op === 'reg') return this.registerPrefix + e.param
    if (e.op === 'input') return operation(e.op, [], e.param)
    const owner = this.owners.get(e.id)
    if (owner && owner !== this) return owner.value(e, phase)
    const prior = this.get(e.id)
    if (prior) return prior
    const name = 'v' + e.id
    const code = operation(e.op, e.args.map(a => this.value(a, phase)), e.param)
    this.lines.push('const ' + name + '=' + code)
    this.seen.set(e.id, name)
    return name
  }
}

// Factor shared register enables. For example, a divide-by-three clock enable
// surrounding an entire CPU allows its data paths to sleep for two dots.
function conditions(expr: Expr): Expr[] {
  if (expr.constant === 1) return []
  if (expr.op === '&') return expr.args.flatMap(conditions)
  return [expr]
}
type Group = { writes: Write[]; branches: Map<Expr, Group>; block?: Block }
function organize(writes: Write[]) {
  const group = (): Group => ({ writes: [], branches: new Map() })
  const root = group()
  const predicates = writes.map(w => [...new Set(conditions(w.enable))])
  const frequency = new Map<Expr, number>()
  for (const row of predicates) for (const signal of row) frequency.set(signal, (frequency.get(signal) ?? 0) + 1)
  for (const [i, row] of predicates.entries()) {
    let level = root
    for (const signal of row.sort((a, b) => frequency.get(b)! - frequency.get(a)! || a.id - b.id)) {
      if (!level.branches.has(signal)) level.branches.set(signal, group())
      level = level.branches.get(signal)!
    }
    level.writes.push(writes[i])
  }
  return root
}

function schedule(block: Block, group: Group) {
  group.block = block
  for (const w of group.writes) {
    block.require(w.data)
    if ('addr' in w) block.require(w.addr)
  }
  for (const [guard, child] of group.branches) {
    block.require(guard)
    schedule(new Block(block), child)
  }
}

function emitUpdates(block: Block, group: Group) {
  for (const write of group.writes) {
    if ('addr' in write) {
      block.lines.push('a' + write.memory + '=' + block.value(write.addr))
      block.lines.push('d' + write.memory + '=' + block.value(write.data))
    } else block.lines.push('r' + write.reg + '=' + block.value(write.data))
  }
  for (const [guard, child] of group.branches) {
    if (guard.constant === 0) continue
    const test = block.value(guard), nested = child.block!
    emitUpdates(nested, child)
    block.lines.push('if(' + test + '){', ...nested.lines, '}')
  }
}

export function emitMachine(memories: (Uint8Array | Uint16Array | Uint32Array)[], regs: Uint32Array, inputs: number[],
  writes: Write[], watched: Expr[], display?: Display, audio?: Speaker, bus?: Bus) {
  const declarations = [
    ...memories.map((_, i) => 'const m' + i + '=memory[' + i + ']'),
    ...inputs.map((_, i) => 'const i' + i + '=input[' + i + ']'),
    ...Array.from(regs, (_, i) => 'let r' + i + '=state[' + i + ']'),
  ]
  const readBlock = new Block()
  const probes = watched.map(e => readBlock.value(e, 'high') + '>>>0')
  const getProbes = Function('memory','input','state','high',
    [...declarations, ...readBlock.lines, 'return [' + probes.join(',') + ']'].join('\n')) as
    (m: typeof memories, i: number[], s: Uint32Array, high: number) => number[]

  const capture = {
    high: false, edges: 0, previousFrame: 0, previousStrobe: 0, previousSample: 0, previousBus: 0,
    trace: bus && { edge: new Float64Array(256), address: new Uint32Array(256), data: new Uint32Array(256),
      rw: new Uint8Array(256), next: 0, size: 0 },
    position: 0, scans: 0, dirty: false, held: 128, phase: 0,
    drawing: new Uint32Array(256 * 240), shown: new Uint32Array(256 * 240), pcm: [] as number[],
  }
  function observe(phase: string, setup: boolean, masterEdge = true): string {
    const block = new Block()
    if (display) {
      const frame = block.value(display.frame, phase), strobe = block.value(display.strobe, phase)
      if (!setup) {
        block.lines.push('if(' + frame + '&&!pf){',
          'const swap=port.shown;port.shown=port.drawing;port.drawing=swap',
          'port.shown.fill(0,port.position);port.position=0;port.scans++;port.dirty=true', '}')
        const pixel = new Block(block)
        const data = pixel.value(display.pixel, phase)
        let rgb = data
        if (display.width === 16) rgb = '((((' + data + '>>>11)*255/31|0)<<16)|((((' + data + '>>>5)&63)*255/63|0)<<8)|((' + data + '&31)*255/31|0))'
        else if (display.width !== 24) rgb = '((' + data + '*255/' + mask(display.width) + '|0)*65793)'
        block.lines.push('if(' + strobe + '&&!ps&&port.position<61440){', ...pixel.lines,
          'port.drawing[port.position++]=' + rgb, '}')
      }
      block.lines.push('pf=' + frame, 'ps=' + strobe)
    }
    if (audio) {
      const strobe = block.value(audio.clock, phase)
      if (!setup) {
        const sample = new Block(block), data = sample.value(audio.sample, phase)
        if (audio.clockHz && masterEdge) block.lines.push('const before=port.held')
        block.lines.push('if(' + strobe + '&&!pa){', ...sample.lines,
          'port.held=' + data + '*255/' + mask(audio.width) + '|0')
        if (!audio.clockHz) block.lines.push('if(sound)port.pcm.push(port.held)')
        block.lines.push('}')
        if (audio.clockHz && masterEdge) {
          const rate = 2 * audio.clockHz
          block.lines.push('port.phase+=48000',
            'while(port.phase>=' + rate + '){port.phase-=' + rate + ';if(sound)port.pcm.push(port.phase?before:port.held)}')
        }
      }
      block.lines.push('pa=' + strobe)
    }
    if (bus) {
      const strobe = bus.strobe && block.value(bus.strobe, phase)
      if (!setup && (strobe || masterEdge)) {
        const active = strobe ? (bus.falling ? '!(' + strobe + ')&&pb' : strobe + '&&!pb') : 'true'
        const sample = new Block(block)
        const address = sample.value(bus.address, phase), data = sample.value(bus.data, phase), rw = sample.value(bus.rw, phase)
        block.lines.push('if(' + active + '){', ...sample.lines,
          'const t=port.trace,j=t.next;t.edge[j]=edge;t.address[j]=' + address + ';t.data[j]=' + data + ';t.rw[j]=' + rw,
          't.next=(j+1)&255;if(t.size<256)t.size++', '}')
      }
      if (strobe) block.lines.push('pb=' + strobe)
    }
    return '{\n' + block.lines.join('\n') + '\n}'
  }

  const baseline = 'let pf=port.previousFrame,ps=port.previousStrobe,pa=port.previousSample,pb=port.previousBus'
  const saveBaseline = 'port.previousFrame=pf;port.previousStrobe=ps;port.previousSample=pa;port.previousBus=pb'
  const sampleInput = Function('memory', 'input', 'state', 'port', 'sound', 'setup',
    [...declarations, baseline, 'const high=Number(port.high),edge=port.edges',
      'if(setup)' + observe('high', true) + 'else' + observe('high', false, false), saveBaseline].join('\n')) as
    (m: typeof memories, i: number[], s: Uint32Array, p: typeof capture, sound: boolean, setup: boolean) => void

  // All storage samples the state before the rising edge. Snapshot registers
  // once so a disabled register avoids a write on every simulated cycle.
  const updates = new Block(undefined, 'old')
  const ramWrites = writes.filter(w => 'addr' in w)
  const groups = organize(writes)
  schedule(updates, groups)
  emitUpdates(updates, groups)
  const program = [
    '"use strict"', ...declarations,
    baseline,
    'let high=port.high,edge=port.edges; const end=edge+count,first=port.scans',
    // Keep the control loop small. Browser optimizers otherwise carry the integer
    // relationships of an entire CPU, PPU and bus through every loop backedge.
    'function updateStorage(){',
    ...Array.from(regs, (_, i) => 'const old' + i + '=r' + i),
    ...ramWrites.map(w => 'let a' + w.memory + '=-1,d' + w.memory + '=0'),
    ...updates.lines,
    ...ramWrites.map(w => 'if(a' + w.memory + '>=0)m' + w.memory + '[a' + w.memory + ']=d' + w.memory),
    // A player cycle ends in its starting phase. Workbench batches can stop on either edge.
    '}', 'function sampleEdge(level)' + observe('level', false),
    'while(edge<end){if(!high)updateStorage();high=!high;edge++;sampleEdge(Number(high))',
    'if(stop&&first!==port.scans&&(halfEdges||high===port.high))break',
    ...(audio && !audio.clockHz ? ['if(audioLimit&&port.pcm.length>=audioLimit)break'] : []), '}',
    ...Array.from(regs, (_, i) => 'state[' + i + ']=r' + i),
    saveBaseline, 'const advanced=edge-port.edges;port.edges=edge;port.high=high;return advanced',
  ]
  const run = Function('memory','input','state','port','count','halfEdges','stop','sound','audioLimit',program.join('\n')) as
    (m: typeof memories, i: number[], s: Uint32Array, p: typeof capture, n: number, halfEdges: boolean, stop: boolean, sound: boolean, audioLimit: number) => number
  let capturingAudio = false
  sampleInput(memories, inputs, regs, capture, false, true)
  function advance(edges: number, halfEdges: boolean, stop: boolean, sound: boolean, audioLimit = 0) {
    if (!Number.isSafeInteger(edges) || edges < 0 || !Number.isSafeInteger(capture.edges + edges))
      throw Error('Edge count exceeds the supported range.')
    capturingAudio = sound
    return run(memories, inputs, regs, capture, edges, halfEdges, stop, sound, audioLimit)
  }
  const readAll = () => getProbes(memories, inputs, regs, Number(capture.high))
  return {
    settle() { sampleInput(memories, inputs, regs, capture, capturingAudio, false) },
    clock() { return { high: capture.high, edges: capture.edges } },
    restoreClock(high: boolean, edges: number) {
      capture.high = high
      capture.edges = edges
      capture.dirty = false
      capture.position = 0
      capture.scans = 0
      capture.phase = 0
      capture.pcm.length = 0
      capture.held = 128
      if (capture.trace) {
        capture.trace.next = 0
        capture.trace.size = 0
      }
      sampleInput(memories, inputs, regs, capture, false, true)
    },
    step(cycles: number, stopOnFrame = false, sound = false) {
      if (!Number.isSafeInteger(cycles) || cycles < 0) throw Error('Cycle count must be a nonnegative integer.')
      return advance(2 * cycles, false, stopOnFrame, sound) / 2
    },
    stepEdges(edges: number, stopOnFrame = false, sound = false) {
      return advance(edges, true, stopOnFrame, sound)
    },
    stepToOutput(edges: number, sound: boolean) {
      if (capture.dirty || (sound && capture.pcm.length >= AUDIO_CHUNK)) return 0
      return advance(edges, true, true, sound, sound ? AUDIO_CHUNK : 0)
    },
    readAll,
    read(index: number) {
      if (!Number.isInteger(index) || index < 0 || index >= watched.length) throw Error('Unknown compiled probe.')
      return readAll()[index]
    },
    takeTrace(): Transaction[] {
      const trace = capture.trace
      if (!trace || !bus) return []
      const rows = Array.from({length: trace.size}, (_, i) => {
        const j = (trace.next - trace.size + i) & 255
        return { edge: trace.edge[j], address: trace.address[j].toString(2).padStart(bus.addressWidth, '0'),
          data: trace.data[j].toString(2).padStart(bus.dataWidth, '0'), rw: String(trace.rw[j]) }
      })
      trace.size = 0
      return rows
    },
    partialRaster() { return capture.drawing.slice(0, capture.position) },
    restorePartialRaster(prefix: Uint32Array) {
      if (prefix.length > (display ? capture.drawing.length : 0) || prefix.some(rgb => rgb > 0xffffff))
        throw Error('Invalid partial raster.')
      capture.drawing.set(prefix)
      capture.position = prefix.length
    },
    audioTimeline() { return Float64Array.from(audio ? [capture.held, capture.phase, audio.clockHz ?? 0] : []) },
    restoreAudioTimeline(timeline: Float64Array) {
      if (!audio && timeline.length === 0) return
      const [held, phase, hz] = timeline
      if (!audio || timeline.length !== 3 || !Number.isInteger(held) || held < 0 || held > 255
          || !Number.isSafeInteger(hz) || hz < 0 || !Number.isSafeInteger(phase) || phase < 0 || phase >= Math.max(1, 2 * hz))
        throw Error('Invalid audio timeline.')
      capture.held = held
      capture.phase = hz === (audio.clockHz ?? 0) ? phase : 0
    },
    frames() { return capture.scans },
    takeFrame() {
      if (!capture.dirty) return
      capture.dirty = false
      return capture.shown.slice()
    },
    takeFrameRgba() {
      if (!capture.dirty) return
      capture.dirty = false
      const colors = capture.shown
      const rgba = new Uint32Array(colors.length)
      if (littleEndian) {
        for (let i = 0; i < colors.length; i++) {
          const rgb = colors[i]
          rgba[i] = 0xff000000 | ((rgb & 0xff) << 16) | (rgb & 0xff00) | (rgb >>> 16)
        }
      } else {
        for (let i = 0; i < colors.length; i++) rgba[i] = (colors[i] << 8) | 0xff
      }
      return new Uint8Array(rgba.buffer)
    },
    takeAudio() {
      const samples = Uint8Array.from(capture.pcm)
      capture.pcm.length = 0
      return samples
    },
  }
}

const littleEndian = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1
