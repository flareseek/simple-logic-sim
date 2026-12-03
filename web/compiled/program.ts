import { operation, mask, type Expr } from './expressions.ts'

export type Write = { data: Expr; enable: Expr } & ({ reg: number } | { memory: number; addr: Expr })
type Display = { frame: Expr; strobe: Expr; pixel: Expr; width: number }
type Speaker = { clock: Expr; sample: Expr; width: number; clockHz?: number }

class Block {
  lines: string[] = []
  seen = new Map<number, string>()
  parent?: Block
  owners: Map<number, Block>
  constructor(parent?: Block) { this.parent = parent; this.owners = parent?.owners ?? new Map() }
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
    if (e.op === 'input' || e.op === 'reg') return operation(e.op, [], e.param)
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
    } else block.lines.push('q' + write.reg + '=' + block.value(write.data))
  }
  for (const [guard, child] of group.branches) {
    if (guard.constant === 0) continue
    const test = block.value(guard), nested = child.block!
    emitUpdates(nested, child)
    block.lines.push('if(' + test + '){', ...nested.lines, '}')
  }
}

export function emitMachine(memories: (Uint8Array | Uint16Array | Uint32Array)[], regs: Uint32Array, inputs: number[],
  writes: Write[], watched: Expr[], display?: Display, audio?: Speaker) {
  const declarations = [
    ...memories.map((_, i) => 'const m' + i + '=memory[' + i + ']'),
    ...inputs.map((_, i) => 'const i' + i + '=input[' + i + ']'),
    ...Array.from(regs, (_, i) => 'let r' + i + '=state[' + i + ']'),
  ]
  const readBlock = new Block()
  const probes = watched.map(e => readBlock.value(e))
  const getProbes = Function('memory','input','state',
    [...declarations, ...readBlock.lines, 'return [' + probes.join(',') + ']'].join('\n')) as
    (m: typeof memories, i: number[], s: Uint32Array) => number[]

  const capture = {
    previousFrame: 0, previousStrobe: 0, previousSample: 0,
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
    return '{\n' + block.lines.join('\n') + '\n}'
  }

  const baseline = 'let pf=port.previousFrame,ps=port.previousStrobe,pa=port.previousSample'
  const saveBaseline = 'port.previousFrame=pf;port.previousStrobe=ps;port.previousSample=pa'
  const sampleInput = Function('memory', 'input', 'state', 'port', 'sound',
    [...declarations, baseline, observe('0', false, false), saveBaseline].join('\n')) as
    (m: typeof memories, i: number[], s: Uint32Array, p: typeof capture, sound: boolean) => void

  const updates = new Block()
  const groups = organize(writes)
  schedule(updates, groups)
  emitUpdates(updates, groups)
  const program = [
    '"use strict"', ...declarations,
    baseline,
    'if(setup)' + observe('0', true),
    'let advanced=0;const first=port.scans',
    'while(advanced<cycles){',
    ...writes.map(w => 'addr' in w ? 'let a' + w.memory + '=-1,d' + w.memory + '=0' : 'let q' + w.reg + '=r' + w.reg),
    ...updates.lines,
    ...writes.map(w => 'addr' in w ? 'if(a' + w.memory + '>=0)m' + w.memory + '[a' + w.memory + ']=d' + w.memory : 'r' + w.reg + '=q' + w.reg),
    observe('1', false), observe('0', false),
    'advanced++;if(stop&&first!==port.scans)break', '}',
    ...Array.from(regs, (_, i) => 'state[' + i + ']=r' + i),
    saveBaseline,
    'return advanced',
  ]
  const run = Function('memory','input','state','port','cycles','setup','stop','sound',program.join('\n')) as
    (m: typeof memories, i: number[], s: Uint32Array, p: typeof capture, n: number, init: boolean, stop: boolean, sound: boolean) => number
  run(memories, inputs, regs, capture, 0, true, false, false)
  let capturingAudio = false
  return {
    settle() { sampleInput(memories, inputs, regs, capture, capturingAudio) },
    step(cycles: number, stopOnFrame = false, sound = false) {
      if (!Number.isSafeInteger(cycles) || cycles < 0) throw Error('Cycle count must be a nonnegative integer.')
      capturingAudio = sound
      return run(memories, inputs, regs, capture, cycles, false, stopOnFrame, sound)
    },
    read(index: number) {
      if (!Number.isInteger(index) || index < 0 || index >= watched.length) throw Error('Unknown compiled probe.')
      return getProbes(memories, inputs, regs)[index] >>> 0
    },
    frames() { return capture.scans },
    takeFrame() {
      if (!capture.dirty) return
      capture.dirty = false
      return capture.shown.slice()
    },
    takeAudio() {
      const samples = Uint8Array.from(capture.pcm)
      capture.pcm.length = 0
      return samples
    },
  }
}
