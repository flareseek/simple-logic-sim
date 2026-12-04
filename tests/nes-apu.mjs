// Exercise each channel through the same CPU and speaker pins used on the main board.
import assert from 'node:assert/strict'
import { apuCircuit } from '../scripts/nes/apu.mjs'
import { chipBench, runChipChecks } from './nes-chip-fixture.mjs'

function checkAPU(source) {
  function experiment(run) {
    const bench = chipBench(source,
      { clk: 1, cpuTick: 1, reg: 5, write: 1, data: 8 }, { sample: 8, status: 8, sampleClock: 1 })
    bench.input('cpuTick', 1)
    bench.settle()
    assert.equal(bench.value('sample'), 65, 'power-on mixer output')
    function write(cpuAddress, data) {
      bench.input('reg', cpuAddress & 31)
      bench.input('data', data)
      bench.input('write', 1)
      bench.settle()
      bench.cycle()
      bench.input('write', 0)
      bench.settle()
    }
    try { run(bench, write) } finally { bench.close() }
  }

  for (const channel of [0, 1]) experiment((bench, write) => {
    write(0x4015, 1 << channel)
    const base = 0x4000 + channel * 4
    write(base, 0xbf)
    write(base + 2, 8)
    write(base + 3, 0)
    assert.equal(bench.value('status'), 1 << channel)
    for (const [cycle, sample, clock] of [[4,65,0], [21,65,0], [22,103,0], [93,103,0], [94,65,0], [111,65,1], [112,65,0]]) {
      bench.cycle(cycle - bench.cycles)
      assert.equal(bench.value('sample'), sample, `pulse ${channel + 1} at cycle ${cycle}`)
      assert.equal(bench.value('sampleClock'), clock, `sampleClock at cycle ${cycle}`)
    }
    write(0x4015, 0)
    bench.cycle()
    assert.equal(bench.value('status'), 0, 'disable clears the length counter')
  })

  experiment((bench, write) => {
    write(0x4015, 1)
    write(0x4000, 0xa0)
    write(0x4002, 8)
    write(0x4003, 0)
    bench.cycle(18)
    write(0x4017, 0x80)
    assert.equal(bench.value('sample'), 103, 'envelope starts at level 15')
    write(0x4017, 0x80)
    assert.equal(bench.value('sample'), 101, 'envelope drops to level 14')
  })

  for (const channel of [0, 1]) experiment((bench, write) => {
    const base = 0x4000 + 4 * channel
    write(0x4015, 1 << channel)
    write(base, 0xbf)
    write(base + 2, 16)
    write(base + 3, 0)
    write(base + 1, 0x89) // down, shift 1, update on next half clock
    bench.cycle(33)
    assert.equal(bench.value('sample'), 103, 'both channels start at period 16 with a high duty phase')
    write(0x4017, 0x80)
    assert.equal(bench.value('sample'), channel === 0 ? 65 : 103, 'sweep target 7 is muted, target 8 remains audible')
  })

  for (const mode of [0, 0x80]) experiment((bench, write) => {
    write(0x4017, mode)
    write(0x4015, 1)
    write(0x4000, 0x9f)
    write(0x4003, 0x18) // length table index 3, length 2
    const resetCycle = 1
    const lastHalf = mode ? 37281 : 29829
    bench.cycle(resetCycle + lastHalf - 1 - bench.cycles)
    assert.equal(bench.value('status'), 1, 'one length tick remains before the last half clock')
    bench.cycle()
    assert.equal(bench.value('status'), 0, 'last half clock exhausts length in mode ' + (mode ? 5 : 4))
  })

  experiment((bench, write) => {
    write(0x4015, 4)
    write(0x4008, 0x81)
    write(0x400a, 2)
    write(0x400b, 0)
    write(0x4017, 0x80)
    assert.equal(bench.value('status'), 4)
    bench.cycle(2)
    assert.equal(bench.value('sample'), 61, 'triangle step 1')
    bench.cycle(3)
    assert.equal(bench.value('sample'), 58, 'triangle step 2')
  })

  experiment((bench, write) => {
    write(0x4015, 8)
    write(0x400c, 0x3f)
    write(0x400e, 0)
    write(0x400f, 0)
    assert.equal(bench.value('status'), 8)
    assert.equal(bench.value('sample'), 65)
    bench.cycle()
    assert.equal(bench.value('sample'), 98, 'noise with first LFSR tap')
  })

  experiment((bench, write) => {
    write(0x4011, 0x7f)
    assert.equal(bench.value('status'), 0)
    assert.equal(bench.value('sample'), 173, 'direct DAC adds to the held triangle level')
  })
  console.log('APU gate circuit verified both pulses, sweep, frame modes, envelope, triangle, noise, direct DAC and sample clock.')
}

function channelBench(source) {
  const b = chipBench(source, { clk: 1, tick: 1, quarter: 1, half: 1, on: 1, wr: 1, reg: 2, data: 8 },
    { sample: 4, active: 1 })
  b.input('on', 1)
  function write(reg, data) {
    b.input('wr', 1); b.input('reg', reg); b.input('data', data); b.cycle(); b.input('wr', 0)
  }
  return { b, write }
}

function checkPulse(source) {
  const { b, write } = channelBench(source)
  write(0, 0x9a); write(2, 8); write(3, 0)
  assert.equal(b.value('active'), 1, 'reg 3 loads the length when on')
  assert.equal(b.value('sample'), 0, 'duty 2 starts low')
  b.input('tick', 1)
  for (const [ticks, sample] of [[1, 10], [8, 10], [27, 10], [1, 0], [35, 0], [1, 10]]) {
    b.cycle(ticks)
    assert.equal(b.value('sample'), sample, 'pulse level at channel tick ' + (b.cycles - 3))
  }
  b.input('tick', 0); b.input('half', 1); b.cycle(9)
  assert.equal(b.value('active'), 1, 'one length tick remains')
  b.cycle()
  assert.equal(b.value('active'), 0, 'length index zero expires after ten half ticks')
  assert.equal(b.value('sample'), 0, 'length mutes the high duty phase')
  b.close()
}

function checkTriangle(source) {
  const { b, write } = channelBench(source)
  write(0, 0x81); write(2, 2); write(3, 0)
  assert.equal(b.value('sample'), 15, 'initial DAC step')
  b.input('quarter', 1); b.cycle(); b.input('quarter', 0)
  b.input('tick', 1); b.cycle()
  assert.equal(b.value('sample'), 14, 'first timer tick with a loaded linear counter')
  b.cycle(2)
  assert.equal(b.value('sample'), 14, 'timer counts down from two')
  b.cycle()
  assert.equal(b.value('sample'), 13)
  b.input('on', 0); b.cycle(4)
  assert.equal(b.value('active'), 0)
  assert.equal(b.value('sample'), 13, 'disabled triangle holds its DAC step')
  b.close()
}

function checkNoise(source) {
  const { b, write } = channelBench(source)
  write(0, 0x3f); write(2, 0); write(3, 0)
  assert.equal(b.value('active'), 1)
  b.input('tick', 1); b.cycle()
  assert.equal(b.value('sample'), 0, 'first tick seeds the shift register with 1')
  b.cycle(3)
  assert.equal(b.value('sample'), 0)
  b.cycle()
  assert.equal(b.value('sample'), 15, 'four ticks later bit zero has shifted out')
  b.close()
}

runChipChecks(apuCircuit, checkAPU, {
  pulse: [['Pulse 1'], checkPulse],
  triangle: [['Triangle'], checkTriangle],
  noise: [['Noise'], checkNoise],
})
