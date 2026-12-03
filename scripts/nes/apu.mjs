// Register and timer circuits for the four synthesizer channels used by SMB.
import { Sheet } from './sheet.mjs'
import { instance } from './bus.mjs'

function table(b, name, address, width, values) {
  const contents = Object.fromEntries(values.map((v, i) => [i, v.toString(2).padStart(width, '0')]))
  const rom = b.node(name, 'ROM', width, { addressBits: address.width, contents })
  b.wire(address, rom)
  return rom
}
const one = (b, s) => b.add(s, b.constant(s.width, 1))
const dec = (b, s) => b.add(s, b.constant(s.width, -1))
const zero = (b, s) => b.eq(s, b.constant(s.width, 0))
const nz = (b, s) => b.gate('NOT', zero(b, s))

function storage(b, id, d, en, clk) {
  const q = b.reg(id, d.width, clk)
  b.drive(q, d, en)
  return q
}

function interval(b, name, period, tick, clk) {
  const count = b.reg(name, period.width, clk)
  const empty = zero(b, count)
  b.drive(count, b.mux(empty, dec(b, count), period), tick)
  return b.gate('AND', empty, tick)
}

const lengths = [10,254,20,2,40,4,80,6,160,8,60,10,14,12,26,14,
  12,16,24,18,48,20,96,22,192,24,72,26,16,28,32,30]

function lengthUnit(b, clk, half, on, halt, load, data) {
  const fromTable = table(b, 'length-table', b.slice(data, 3, 5), 8, lengths)
  const len = b.reg('length', 8, clk)
  const active = nz(b, len)
  const countdown = b.gate('AND', half, active, b.gate('NOT', halt))
  b.drive(len, b.mux(on, b.constant(8, 0), b.mux(load, dec(b, len), fromTable)),
    b.gate('OR', load, countdown, b.gate('NOT', on)))
  return active
}

function envelope(b, clk, quarter, restart, control) {
  const period = b.slice(control, 0, 4)
  const pending = b.reg('envelope-start', 1, clk)
  b.drive(pending, restart, b.gate('OR', quarter, restart))
  const divider = b.reg('envelope-divider', 4, clk)
  const divided = zero(b, divider)
  b.drive(divider, b.mux(b.gate('OR', divided, pending), dec(b, divider), period), quarter)
  const level = b.reg('envelope-level', 4, clk)
  const canDecay = b.gate('OR', nz(b, level), b.slice(control, 5))
  const advance = b.gate('AND', divided, canDecay)
  b.drive(level, b.mux(pending, dec(b, level), b.constant(4, 15)),
    b.gate('AND', quarter, b.gate('OR', pending, advance)))
  return b.mux(b.slice(control, 4), level, period)
}

function channelInputs(b) {
  const clk = b.input('clk', 1), tick = b.input('tick', 1)
  const quarter = b.input('quarter', 1), half = b.input('half', 1), on = b.input('on', 1)
  const wr = b.input('wr', 1), reg = b.input('reg', 2), data = b.input('data', 8)
  const writes = Array.from({length: 4}, (_, i) => b.gate('AND', wr, b.eq(reg, b.constant(2, i))))
  const control = storage(b, 'control', data, writes[0], clk)
  return { clk, tick, quarter, half, data, control, writes, on }
}

function pulse(channel) {
  const b = new Sheet('Pulse ' + channel)
  const { clk, tick, quarter, half, data, control, writes, on } = channelInputs(b)
  const length = lengthUnit(b, clk, half, on, b.slice(control, 5), writes[3], data)
  const volume = envelope(b, clk, quarter, writes[3], control)
  const sweep = storage(b, 'sweep-control', data, writes[1], clk)
  const period = b.reg('period', 11, clk)
  const count = b.reg('sweep-divider', 3, clk), empty = zero(b, count)
  const reload = b.reg('sweep-reload', 1, clk)
  b.drive(reload, writes[1], b.gate('OR', writes[1], half))
  b.drive(count, b.mux(b.gate('OR', empty, reload), dec(b, count), b.slice(sweep, 4, 3)), half)
  const shift = b.slice(sweep, 0, 3)
  const delta = b.node('period-delta', 'Shifter', 11, { shiftType: 'logical-right' })
  b.wire(period, delta)
  b.wire(b.resize(shift, 4), delta, 1)
  const negate = b.slice(sweep, 3)
  const down = b.node('falling-pitch-target', 'Subtractor', 11)
  b.wire(period, down)
  b.wire(delta, down, 1)
  b.wire(b.constant(1, channel === 1 ? 1 : 0), down, 2)
  const up = b.add(period, delta)
  const overflow = b.gate('AND', b.pin(up, 1, 1), b.gate('NOT', negate))
  const audible = b.gate('AND', length, nz(b, b.slice(period, 3, 8)), b.gate('NOT', overflow))
  const update = b.gate('AND', half, empty, b.slice(sweep, 7), nz(b, shift), audible)
  const timerLow = b.concat(data, b.slice(period, 8, 3))
  const timerHigh = b.concat(b.slice(period, 0, 8), b.slice(data, 0, 3))
  const target = b.mux(negate, up, down)
  b.drive(period, b.mux(writes[3], b.mux(writes[2], target, timerLow), timerHigh),
    b.gate('OR', writes[2], writes[3], update))
  const advance = interval(b, 'timer', period, tick, clk)
  const phase = b.reg('duty-step', 3, clk)
  b.drive(phase, b.mux(writes[3], one(b, phase), b.constant(3, 0)), b.gate('OR', advance, writes[3]))
  const sequence = [0x02, 0x06, 0x1e, 0xf9]
  const duty = table(b, 'duty-patterns', b.concat(phase, b.slice(control, 6, 2)), 1,
    Array.from({ length: 32 }, (_, i) => sequence[i >> 3] >> (i & 7) & 1))
  b.output('sample', b.mux(b.gate('AND', duty, audible), b.constant(4, 0), volume))
  b.output('active', length)
  return b.doc
}

function triangle() {
  const b = new Sheet('Triangle')
  const { clk, tick, quarter, half, data, control, writes, on } = channelInputs(b)
  const halt = b.slice(control, 7)
  const length = lengthUnit(b, clk, half, on, halt, writes[3], data)
  const linear = b.reg('linear-counter', 7, clk), reload = b.reg('linear-reload', 1, clk)
  b.drive(reload, writes[3], b.gate('OR', writes[3], b.gate('AND', quarter, b.gate('NOT', halt))))
  b.drive(linear, b.mux(reload, dec(b, linear), b.slice(control, 0, 7)),
    b.gate('AND', quarter, b.gate('OR', reload, nz(b, linear))))
  const lo = storage(b, 'period-low', data, writes[2], clk)
  const hi = storage(b, 'period-high', b.slice(data, 0, 3), writes[3], clk)
  const advance = interval(b, 'timer', b.concat(lo, hi), tick, clk)
  const phase = b.reg('wave-step', 5, clk)
  b.drive(phase, one(b, phase), b.gate('AND', advance, length, nz(b, linear)))
  const level = b.slice(phase, 0, 4)
  b.output('sample', b.mux(b.slice(phase, 4), b.gate('NOT', level), level))
  b.output('active', length)
  return b.doc
}

function noise() {
  const b = new Sheet('Noise')
  const { clk, tick, quarter, half, data, control, writes, on } = channelInputs(b)
  const length = lengthUnit(b, clk, half, on, b.slice(control, 5), writes[3], data)
  const volume = envelope(b, clk, quarter, writes[3], control)
  const config = storage(b, 'period-mode', data, writes[2], clk)
  const periods = [4,8,16,32,64,96,128,160,202,254,380,508,762,1016,2034,4068]
  const period = table(b, 'noise-periods', b.slice(config, 0, 4), 12, periods.map(x => x - 1))
  const advance = interval(b, 'timer', period, tick, clk)
  const lfsr = b.reg('noise-shift-register', 15, clk)
  const tap = b.mux(b.slice(config, 7), b.slice(lfsr, 1), b.slice(lfsr, 6))
  const feedback = b.gate('XOR', tap, b.slice(lfsr, 0))
  const next = b.concat(b.slice(lfsr, 1, 14), feedback)
  b.drive(lfsr, b.mux(zero(b, lfsr), next, b.constant(15, 1)), advance)
  b.output('sample', b.mux(b.gate('AND', length, b.gate('NOT', b.slice(lfsr, 0))), b.constant(4, 0), volume))
  b.output('active', length)
  return b.doc
}

export function apuCircuit() {
  const b = new Sheet('APU synthesizer')
  const clk = b.input('clk', 1), tick = b.input('cpuTick', 1)
  const reg = b.input('reg', 5), wr = b.input('write', 1), data = b.input('data', 8)
  const addressIs = n => b.eq(reg, b.constant(5, n))
  const control = b.gate('AND', wr, addressIs(0x17))
  const mode5 = storage(b, 'five-step-mode', b.slice(data, 7), control, clk)
  const frame = b.reg('frame-sequencer', 16, clk)
  const at = n => b.eq(frame, b.constant(16, n - 1))
  const end = b.mux(mode5, at(29830), at(37282))
  const finalClock = b.mux(mode5, at(29829), at(37281))
  const first = at(7457), second = at(14913), third = at(22371)
  const immediate = b.gate('AND', control, b.slice(data, 7))
  const half = b.gate('OR', immediate, b.gate('AND', tick, b.gate('OR', second, finalClock)))
  const quarter = b.gate('OR', half, b.gate('AND', tick, b.gate('OR', first, third)))
  b.drive(frame, b.mux(b.gate('OR', end, control), one(b, frame), b.constant(16, 0)), tick)
  const even = b.reg('even-cpu-cycle', 1, clk)
  b.drive(even, b.gate('NOT', even), tick)
  const apuTick = b.gate('AND', tick, even)
  const enable = storage(b, 'channel-enables', b.slice(data, 0, 4), b.gate('AND', wr, addressIs(0x15)), clk)
  const channels = [pulse(1), pulse(2), triangle(), noise()].map((doc, i) => {
    const ch = instance(b, 'ch' + i, doc)
    ch.input('clk', clk)
    ch.input('tick', i < 2 ? apuTick : tick)
    ch.input('quarter', quarter)
    ch.input('half', half)
    ch.input('on', b.slice(enable, i))
    ch.input('wr', b.gate('AND', wr, b.eq(b.slice(reg, 2, 3), b.constant(3, i))))
    ch.input('reg', b.slice(reg, 0, 2))
    ch.input('data', data)
    return ch
  })
  // SMB writes $4011 to vary the bias in the triangle/noise mixer.
  const direct = storage(b, 'DMC-direct-DAC', b.slice(data, 0, 7), b.gate('AND', wr, addressIs(0x11)), clk)
  const [p1, p2, tri, noiseLevel] = channels.map(c => c.output('sample'))
  const pulseIndex = b.add(b.resize(p1, 5), b.resize(p2, 5))
  const twice = s => b.resize(b.concat(b.constant(1, 0), s), 8)
  const tndIndex = b.add(b.add(twice(tri), b.resize(tri, 8)), b.add(twice(noiseLevel), b.resize(direct, 8)))
  // NESdev APU Mixer lookup approximation. The two DAC groups sum to 8-bit PCM.
  const curve = (entries, gain, resistance) => Array.from({ length: entries }, (_, i) =>
    i === 0 ? 0 : Math.round(255 * gain / (resistance / i + 100)))
  const pulseLevel = table(b, 'pulse-mixer', pulseIndex, 8, curve(31, 95.52, 8128))
  const tndLevel = table(b, 'triangle-noise-DAC-mixer', tndIndex, 8, curve(203, 163.67, 24329))
  b.output('sample', b.add(pulseLevel, tndLevel))
  b.output('status', b.resize(b.concat(...channels.map(c => c.output('active'))), 8))
  const divider = b.reg('sample-divider', 7, clk)
  const sample = b.eq(divider, b.constant(7, 111))
  b.drive(divider, b.mux(sample, one(b, divider), b.constant(7, 0)))
  b.output('sampleClock', sample)
  return b.doc
}
