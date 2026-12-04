// Compile a flattened, fully driven synchronous circuit. The ordinary engine
// remains responsible for four-state signals, feedback and gate propagation.
import type { EngineCircuit } from '../model/topology.ts'
import type { Endpoint } from '../model/components.ts'
import type { RuntimeBindings } from '../model/runtime.ts'
import { samePin } from '../model/wiring.ts'
import { Expressions, mask, type Expr } from './expressions.ts'
import { emitMachine, type Write } from './program.ts'

type Node = EngineCircuit['nodes'][number]
type Memory = Uint8Array | Uint16Array | Uint32Array
export type PlayerBindings = Pick<RuntimeBindings, 'display' | 'audio' | 'bus'> & { clockHz?: number }

export interface BinaryState {
  high: boolean
  edges: number
  registers: Record<string, number>
  ram: Record<string, Record<string, number>>
  inputs: Record<string, number>
}

const binaryBytes = new Map(Array.from({ length: 256 }, (_, byte) => [byte.toString(2).padStart(8, '0'), byte]))

function binary(word: string | undefined) {
  const byte = word?.length === 8 ? binaryBytes.get(word) : undefined
  if (byte !== undefined) return byte
  if (!word || !/^[01]+$/.test(word)) throw Error('The compiled player requires known binary input and memory values.')
  return Number.parseInt(word, 2)
}

export function compileNetlist(circuit: EngineCircuit, watched: Endpoint[] = [], liveInputs: string[] = [], io: PlayerBindings = {}) {
  const math = new Expressions()
  const nodes = new Map(circuit.nodes.map(n => [n.id, n]))
  const inputs = new Map<string, Endpoint[]>()
  for (const { from, to } of circuit.wires) {
    const pins = inputs.get(to.node) ?? []
    pins[to.pin] = from
    inputs.set(to.node, pins)
  }
  const regIndex = new Map<string, number>()
  const memIndex = new Map<string, number>()
  const live = new Map(liveInputs.map((s, i) => [s, i]))
  const memories: Memory[] = []
  let memoryBytes = 0
  for (const n of circuit.nodes) {
    if (Math.max(n.width, n.outputBits ?? 0, n.inputWidth ?? 0) > 32) throw Error('The compiled player supports buses up to 32 bits.')
    if (n.kind === 'Register' || n.kind === 'Flip-Flop') regIndex.set(n.id, regIndex.size)
    if (n.kind !== 'ROM' && n.kind !== 'RAM') continue
    const ArrayType = n.width <= 8 ? Uint8Array : n.width <= 16 ? Uint16Array : Uint32Array
    const size = 2 ** (n.addressBits ?? 8)
    memoryBytes += size * ArrayType.BYTES_PER_ELEMENT
    if (memoryBytes > 96 * 1024 ** 2) throw Error('Memory images exceed the compiled player capacity.')
    const image = new ArrayType(size)
    const contents = n.contents ?? {}
    for (const addr of Object.keys(contents)) image[Number(addr)] = binary(contents[addr])
    memIndex.set(n.id, memories.push(image) - 1)
  }

  const cache = new Map<Node, (Expr | null)[]>()
  const clock = math.make('clock')
  const lit = (x: number) => math.lit(x)
  const calc = (op: string, ...args: Expr[]) => math.calc(op, args)
  const input = (n: Node, pin: number, fallback?: number): Expr => {
    const source = inputs.get(n.id)?.[pin]
    if (source) return resolve(source)
    if (fallback !== undefined) return lit(fallback)
    throw Error('The compiled player needs a binary signal at ' + n.id + ' input ' + pin + '.')
  }

  function resolve(end: Endpoint): Expr {
    const n = nodes.get(end.node)
    if (!n) throw Error('Missing circuit node ' + end.node)
    const pins = cache.get(n) ?? []
    if (pins[end.pin] === null) throw Error('Combinational loop at ' + n.id + '. Use Run to inspect propagation.')
    if (pins[end.pin]) return pins[end.pin]!
    cache.set(n, pins)
    pins[end.pin] = null
    const result = expression(n, end.pin)
    pins[end.pin] = result
    return result
  }

  function expression(n: Node, pin: number): Expr {
    const w = n.width, read = (i: number, fallback?: number) => input(n, i, fallback)
    const wrap = (x: Expr) => math.slice(x, 0, w)
    const inv = (x: Expr) => math.calc('not', [x], w)
    const signed = (x: Expr) => math.calc('sign', [x], w)
    switch (n.kind) {
      case 'Input': return live.has(n.id) ? math.make('input', [], live.get(n.id)!) : lit(binary(n.value))
      case 'Clock': return clock
      case 'Output': case 'LED': case 'Probe': case 'Buffer': return read(0)
      case 'Register': case 'Flip-Flop': {
        const q = math.make('reg', [], regIndex.get(n.id)!)
        return pin ? inv(q) : q
      }
      case 'ROM': case 'RAM': {
        const index = memIndex.get(n.id)!, addr = read(0)
        if (n.kind === 'ROM' && addr.constant !== undefined) return lit(memories[index][addr.constant])
        return math.make('memory', [addr], index)
      }
      case 'Splitter': return math.slice(read(0), pin, 1)
      case 'Joiner': {
        const joined = math.join(Array.from({ length: w }, (_, i) => read(i)))
        return w === 32 ? wrap(joined) : joined
      }
      case 'Bit Extender': {
        const x = read(0), from = n.inputWidth ?? 8
        if (from >= w) return wrap(x)
        const ext = n.extensionType ?? 'sign'
        if (ext === 'zero') return x
        const fill = ext === 'one' ? lit(1) : ext === 'input' ? read(1) : math.slice(x, from-1, 1)
        return wrap(calc('|', x, calc('*', fill, lit(mask(w)-mask(from)))))
      }
      case 'NOT': return inv(read(0))
      case 'AND': case 'NAND': case 'OR': case 'NOR': case 'XOR': case 'XNOR': {
        const op = n.kind.includes('AND') ? '&' : n.kind === 'XOR' || n.kind === 'XNOR' ? '^' : '|'
        let total = read(0)
        for (let i = 1; i < (n.inputCount ?? 2); i++) total = calc(op, total, read(i))
        const result = ['NOR','XNOR','NAND'].includes(n.kind) ? inv(total) : total
        return w === 32 ? wrap(result) : result
      }
      case 'Multiplexer': {
        const count = 2 ** (n.selectBits ?? 1), select = read(count)
        if (select.constant !== undefined) return read(select.constant)
        return calc('mux', select, ...Array.from({ length: count }, (_, i) => read(i)))
      }
      case 'Decoder': return calc('===', read(0), lit(pin))
      case 'Demultiplexer': return calc('choose', calc('===', read(1), lit(pin)), read(0), lit(0))
      case 'Bit Selector': return math.calc('group', [read(0), read(1)], n.outputBits ?? 1)
      case 'Adder': case 'Subtractor': {
        const op = n.kind === 'Adder' ? '+' : '-'
        const value = calc(op, calc(op, read(0), read(1)), read(2, 0))
        if (!pin) return wrap(value)
        return n.kind === 'Adder' ? calc('>', value, lit(mask(w))) : calc('<', value, lit(0))
      }
      case 'Multiplier': case 'Divider': {
        if (w > 26) throw Error('Compiled products and division support operands up to 26 bits.')
        if (n.kind === 'Multiplier') {
          const result = calc('+', calc('*', read(0), read(1)), read(2, 0))
          return pin ? calc('/', result, lit(2 ** w)) : wrap(result)
        }
        const dividend = calc('+', calc('*', read(2, 0), lit(2 ** w)), read(0))
        return wrap(calc(pin ? '%' : '/', dividend, read(1)))
      }
      case 'Comparator': {
        const operand = (i: number) => n.numericType === 'signed' ? signed(read(i)) : read(i)
        const a = operand(0), b = operand(1), drivers = inputs.get(n.id)!
        // Equal expressions on different drivers can arrive at different times and pulse a clear.
        if (pin === 1 && samePin(drivers[0], drivers[1])) return lit(1)
        return calc(['>', '===', '<'][pin], a, b)
      }
      case 'Negator': return wrap(calc('neg', read(0)))
      case 'Absolute': return wrap(calc('abs', signed(read(0))))
      case 'Shifter': {
        const data = read(0), distance = read(1)
        switch (n.shiftType ?? 'logical-left') {
          case 'logical-left': return wrap(calc('<<', data, distance))
          case 'logical-right': return calc('>>>', data, distance)
          case 'arithmetic-right': return wrap(calc('>>', signed(data), distance))
          default: {
            const left = n.shiftType === 'rotate-left', shift = calc('%', distance, lit(w))
            return wrap(calc('|', calc(left ? '<<' : '>>>', data, shift),
              calc(left ? '>>>' : '<<', data, calc('-', lit(w), shift))))
          }
        }
      }
      default: throw Error(n.kind + ' requires the four-state simulator. Use Run in the workbench.')
    }
  }

  const writes: Write[] = []
  for (const n of circuit.nodes) {
    if (n.kind !== 'RAM' && n.kind !== 'Register' && n.kind !== 'Flip-Flop') continue
    const ram = n.kind === 'RAM'
    // A buffer can simplify to the master clock but deliver its edge after other registers update.
    const driver = inputs.get(n.id)?.[ram ? 2 : 1]
    if (driver?.pin !== 0 || nodes.get(driver.node)?.kind !== 'Clock')
      throw Error('Storage must use the master clock directly at ' + n.id + '.')
    if (!ram && input(n, n.kind === 'Register' ? 3 : 2, 0).constant !== 0)
      throw Error('Asynchronous clears require the workbench Run mode.')
    if (ram) {
      writes.push({ memory: memIndex.get(n.id)!, addr: input(n, 0), data: input(n, 1), enable: input(n, 3) })
    } else {
      let data = input(n, 0)
      if (n.kind === 'Flip-Flop' && n.flipFlopType && n.flipFlopType !== 'd') {
        const q = resolve({ node: n.id, pin: 0 })
        if (n.flipFlopType === 't') data = math.slice(calc('^', q, data), 0, n.width)
        else throw Error('Compiled flip-flops support D and T modes.')
      }
      writes.push({ reg: regIndex.get(n.id)!, data, enable: n.kind === 'Register' ? input(n, 2, 1) : lit(1) })
    }
  }
  const clockDeps = new Map<Expr, boolean>()
  function clocked(data: Expr): boolean {
    if (!clockDeps.has(data)) clockDeps.set(data, data === clock || data.args.some(clocked))
    return clockDeps.get(data)!
  }
  for (const w of writes) {
    if (clocked(w.data) || clocked(w.enable) || ('addr' in w && clocked(w.addr)))
      throw Error('The compiled player requires data and enables that settle before the master clock edge.')
  }

  const values = liveInputs.map(id => {
    const n = nodes.get(id)
    if (n?.kind !== 'Input') throw Error('Live input missing from the circuit.')
    return binary(n.value)
  })
  const bindings = io.display && { frame: resolve(io.display.frame), strobe: resolve(io.display.strobe),
    pixel: resolve(io.display.pixel), width: width(io.display.pixel) }
  function width(e: Endpoint) {
    const n = nodes.get(e.node)!
    if (n.kind === 'Splitter' || n.kind === 'Decoder' || n.kind === 'Comparator') return 1
    if ((n.kind === 'Adder' || n.kind === 'Subtractor') && e.pin) return 1
    return n.kind === 'Bit Selector' ? n.outputBits ?? 1 : n.width
  }
  const audio = io.audio && { clock: resolve(io.audio.clock), sample: resolve(io.audio.sample), width: width(io.audio.sample), clockHz: io.clockHz }
  const bus = io.bus && { address: resolve(io.bus.address), addressWidth: width(io.bus.address),
    data: resolve(io.bus.data), dataWidth: width(io.bus.data), rw: resolve(io.bus.rw),
    strobe: io.bus.strobe && resolve(io.bus.strobe), falling: io.bus.edge === 'falling' }
  const registers = new Uint32Array(regIndex.size)
  const machine = emitMachine(memories, registers, values, writes, watched.map(resolve), bindings, audio, bus)
  const { clock: clockState, restoreClock, settle, ...execution } = machine
  const inputNodes = circuit.nodes.filter(n => n.kind === 'Input')
  const ram = circuit.nodes.filter(n => n.kind === 'RAM').map(n => ({
    id: n.id, width: n.width, words: memories[memIndex.get(n.id)!],
    initial: new Map(Object.entries(n.contents ?? {}).map(([key, word]) => [Number(key), binary(word)])),
  }))
  const inputValue = (n: Node) => live.has(n.id) ? values[live.get(n.id)!] : binary(n.value)
  function checkIds(record: object, ids: Iterable<string>, size: number) {
    if (!record || Object.keys(record).length !== size) throw Error('Binary state does not match the circuit.')
    for (const id of ids) if (!Object.hasOwn(record, id)) throw Error('Binary state is missing ' + id + '.')
  }
  function checkValue(value: number, width: number) {
    if (!Number.isInteger(value) || value < 0 || value > mask(width)) throw Error('Invalid binary state word.')
  }
  return {
    ...execution,
    binaryState(): BinaryState {
      const changes = ram.map(({ id, words, initial }) => {
        const changed: Record<string, number> = {}
        for (let addr = 0; addr < words.length; addr++) {
          if (words[addr] !== (initial.get(addr) ?? 0)) changed[addr] = words[addr]
        }
        return [id, changed] as const
      })
      return { ...clockState(), registers: Object.fromEntries(Array.from(regIndex, ([id, index]) => [id, registers[index]])),
        inputs: Object.fromEntries(inputNodes.map(n => [n.id, inputValue(n)])), ram: Object.fromEntries(changes) }
    },
    restoreBinaryState(state: BinaryState) {
      if (typeof state.high !== 'boolean' || !Number.isSafeInteger(state.edges) || state.edges < 0)
        throw Error('Invalid binary clock state.')
      checkIds(state.registers, regIndex.keys(), regIndex.size)
      checkIds(state.inputs, inputNodes.map(n => n.id), inputNodes.length)
      checkIds(state.ram, ram.map(n => n.id), ram.length)
      for (const id of regIndex.keys()) checkValue(state.registers[id], nodes.get(id)!.width)
      for (const n of inputNodes) {
        checkValue(state.inputs[n.id], n.width)
        if (!live.has(n.id) && state.inputs[n.id] !== inputValue(n))
          throw Error('A constant input changed. Recompile the circuit with its current inputs.')
      }
      for (const { id, width, words } of ram) {
        for (const [key, value] of Object.entries(state.ram[id])) {
          const addr = Number(key)
          if (!Number.isInteger(addr) || String(addr) !== key || addr < 0 || addr >= words.length)
            throw Error('Invalid binary RAM address.')
          checkValue(value, width)
        }
      }
      for (const [id, index] of regIndex) registers[index] = state.registers[id]
      for (const [id, index] of live) values[index] = state.inputs[id]
      for (const { id, initial, words } of ram) {
        words.fill(0)
        for (const [addr, value] of initial) words[addr] = value
        for (const [addr, value] of Object.entries(state.ram[id])) words[Number(addr)] = value
      }
      restoreClock(state.high, state.edges)
    },
    setInput(id: string, value: number) {
      const index = live.get(id), n = nodes.get(id)
      if (!n || index === undefined || !Number.isInteger(value) || value < 0 || value > mask(n.width))
        throw Error('Invalid compiled player input.')
      if (values[index] !== value) {
        values[index] = value
        settle()
      }
    },
    readMemory(id: string, address: number) {
      const index = memIndex.get(id)
      if (index === undefined || !Number.isInteger(address) || address < 0 || address >= memories[index].length)
        throw Error('Invalid compiled player memory address.')
      return memories[index][address]
    },
  }
}
