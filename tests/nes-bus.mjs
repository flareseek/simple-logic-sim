// Test the public pins of a saved workshop module, including drawings with editor-assigned IDs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stages } from '../scripts/nes/stages.mjs'
import { chipBench } from './nes-chip-fixture.mjs'

function timing(source) {
  const b = chipBench(source, { clk: 1 }, { cpuTick: 1 })
  for (const [edge, expected] of [0, 0, 0, 1, 1, 0, 0].entries()) {
    if (edge) b.advance(1)
    assert.equal(b.value('cpuTick'), expected, 'cpuTick at edge ' + edge)
  }
  b.close()
}

function pad(source) {
  const b = chipBench(source, { clk: 1, buttons: 8, read: 1, write: 1, d0: 1 }, { serial: 1 })
  b.input('buttons', 0x89); b.input('write', 1); b.input('d0', 1)
  b.cycle()
  b.input('d0', 0); b.cycle()
  b.input('write', 0); b.input('buttons', 0x42); b.input('read', 1); b.settle()
  for (const [i, bit] of [1, 0, 0, 1, 0, 0, 0, 1, 1, 1].entries()) {
    assert.equal(b.value('serial'), bit, 'button read ' + (i + 1))
    b.cycle()
  }
  b.close()
}

function dma(source) {
  for (const parity of [0, 1]) {
    const b = chipBench(source, { clk: 1, cpuTick: 1, start: 1, pageIn: 8, busData: 8 },
      { busy: 1, address: 16, put: 1, byte: 8 })
    b.input('cpuTick', 1)
    b.cycle(parity)
    b.input('pageIn', 2)
    b.input('start', 1)
    b.cycle()
    b.input('start', 0)
    for (let wait = 0; wait < 1 + parity; wait++) {
      assert.equal(b.value('busy'), 1, 'DMA holds the bus during alignment')
      assert.equal(b.value('address'), 0x200)
      assert.equal(b.value('put'), 0)
      b.cycle()
    }
    for (let index = 0; index < 256; index++) {
      const address = 0x200 + index
      const byte = (0xa5 - 0x69 * index) & 0xff // First two bytes in the lesson are $A5 and $3C.
      assert.equal(b.value('busy'), 1, 'DMA read at ' + address)
      assert.equal(b.value('address'), address)
      assert.equal(b.value('put'), 0)
      b.input('busData', byte)
      b.cycle()
      b.input('busData', byte ^ 0xff)
      b.settle()
      assert.equal(b.value('busy'), 1, 'DMA write at ' + address)
      assert.equal(b.value('address'), address)
      assert.equal(b.value('put'), 1)
      assert.equal(b.value('byte'), byte, 'DMA must hold the latched byte at ' + address)
      b.cycle()
    }
    assert.equal(b.value('busy'), 0, 'DMA releases the bus after the last byte')
    assert.equal(b.value('put'), 0)
    b.close()
  }
}

function bus(source) {
  const b = chipBench(source,
    { clk: 1, cpuTick: 1, cpuAddr: 16, dataIn: 8, write: 1, buttons: 8, ppuData: 8, prgData: 8, apuStatus: 8 },
    { cpuData: 8, stall: 1, ppuReg: 3, ppuRead: 1, ppuWrite: 1, dmaWrite: 1, dmaData: 8, prgAddr: 15,
      apuReg: 5, apuWrite: 1, traceData: 8, readCycle: 1, cpuAccess: 1 })
  function check(address, expected) {
    b.input('cpuAddr', address); b.settle()
    for (const [label, value] of Object.entries(expected)) {
      assert.equal(b.value(label), value, '$' + address.toString(16).toUpperCase() + ' ' + label)
    }
  }
  b.input('cpuTick', 1); b.input('write', 1); b.input('dataIn', 0xa5)
  check(0x200, { cpuAccess: 1, traceData: 0xa5, readCycle: 0 }); b.cycle()
  b.input('write', 0)
  for (const address of [0x200, 0xa00, 0x1200, 0x1a00]) check(address, { cpuData: 0xa5 })
  b.input('ppuData', 0x77)
  check(0x200e, { ppuReg: 6, ppuRead: 1, ppuWrite: 0, cpuData: 0x77 })
  b.input('prgData', 0x5a)
  check(0xfffc, { prgAddr: 0x7ffc, cpuData: 0x5a })
  b.input('write', 1); b.input('dataIn', 1)
  check(0x4011, { apuReg: 0x11, apuWrite: 1 })
  check(0x4015, { apuReg: 0x15, apuWrite: 1, traceData: 1, readCycle: 0 })
  check(0x2006, { apuWrite: 0, ppuWrite: 1 })
  b.input('write', 0); b.input('apuStatus', 8)
  check(0x4015, { apuWrite: 0, cpuData: 8, readCycle: 1 })
  b.input('cpuTick', 0)
  check(0x4015, { cpuAccess: 0, stall: 1 })
  b.input('cpuTick', 1)
  function writeByte(address, value) {
    b.input('dataIn', value); b.input('write', 1); check(address, {}); b.cycle()
    b.input('write', 0)
  }
  b.input('buttons', 0x89)
  writeByte(0x4016, 1); writeByte(0x4016, 0)
  b.input('buttons', 0)
  // An unrelated I/O read and a stopped CPU clock must leave the first bit pending.
  check(0x4017, { cpuData: 0x40 }); b.cycle()
  b.input('cpuTick', 0); check(0x4016, { cpuData: 0x41 }); b.cycle()
  b.input('cpuTick', 1)
  for (const bit of [1, 0, 0, 1, 0, 0, 0, 1, 1]) {
    check(0x4016, { cpuData: 0x40 | bit }); b.cycle()
  }

  writeByte(0x0201, 0x3c)
  writeByte(0x4014, 2)
  // Keep the CPU requesting a PPU write throughout DMA. Only the DMA
  // address should drive memory, and the PPU should receive only DMA PUTs.
  b.input('write', 1)
  check(0x2006, { stall: 1 })
  let puts = 0, ticks = 0
  while (b.value('stall') && ticks < 515) {
    assert.equal(b.value('cpuAccess'), 0, 'CPU waits for DMA')
    assert.equal(b.value('ppuWrite'), 0, 'Stalled CPU does not write PPU registers')
    if (b.value('dmaWrite')) {
      const byte = puts === 0 ? 0xa5 : puts === 1 ? 0x3c : 0
      assert.equal(b.value('dmaData'), byte, 'RAM to OAM byte ' + puts)
      puts++
    }
    b.cycle(); ticks++
  }
  assert.ok(ticks === 513 || ticks === 514, 'DMA holds the bus for 513 or 514 CPU ticks, got ' + ticks)
  assert.equal(puts, 256, 'PPU receives exactly 256 DMA writes')
  check(0x2006, { cpuAccess: 1, ppuWrite: 1, dmaWrite: 0 })
  b.close()
}

const checks = { timing, pad, dma, bus }
const [stage, path] = process.argv.slice(2)
if (process.argv.length > 4 || (stage && !Object.hasOwn(checks, stage))) {
  throw Error('Usage: node tests/nes-bus.mjs [timing|pad|dma|bus [file.logic.json]]')
}
for (const name of stage ? [stage] : Object.keys(checks)) {
  checks[name](path ? JSON.parse(readFileSync(path, 'utf8')) : stages[name]())
  console.log(name + ' passed · ' + (path ?? 'reference'))
}
