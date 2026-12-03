// Examine 64 OAM entries in order and keep the first 8 needed on the next line.
// Horizontal blanking gives those eight entries exclusive CHR fetch slots.
import { PpuSheet } from './ppu-sheet.mjs'

function spriteLane() {
  const b = new PpuSheet('One sprite output slot')
  const { clk, dot, fetchLow, fetchHigh, chr, x, attr, enabled, spriteZero } = b.ports({
    clk: 1, dot: 9, fetchLow: 1, fetchHigh: 1, chr: 8, x: 8, attr: 8, enabled: 1, spriteZero: 1,
  })
  const low = b.latch('low-plane', clk, chr, fetchLow)
  const high = b.latch('high-plane', clk, chr, fetchHigh)
  const origin = b.latch('left-X', clk, x, fetchHigh)
  const flags = b.latch('attributes', clk, attr, fetchHigh)
  const valid = b.latch('valid', clk, enabled, fetchHigh)
  const zero = b.latch('is-OAM-zero', clk, spriteZero, fetchHigh)
  // Nine bits distinguish x < origin from x in the final 8 screen columns.
  b.newRow()
  const distance = b.sub(dot, b.resize(origin, 9))
  const within = b.and(valid, b.lt(distance, 8))
  const column = b.slice(distance, 0, 3)
  const index = b.mux(b.slice(flags, 6), b.not(column), column)
  const pixel = b.concat(b.select(low, index), b.select(high, index))
  b.outputs({ opaque: b.and(within, b.not(b.is(pixel, 0))),
    sample: b.concat(pixel, b.slice(flags, 0, 2), b.slice(flags, 5), zero) })
  return b.doc
}

export function spritesCircuit() {
  const b = new PpuSheet('PPU OAM and sprite priority')
  const { clk, dot, line, ctrl, rendering, oamAddrWrite, oamWrite, oamRead, data, dmaWrite, dmaData, chrData } =
    b.ports({ clk: 1, dot: 9, line: 9, ctrl: 8, rendering: 1, oamAddrWrite: 1, oamWrite: 1,
      oamRead: 1, data: 8, dmaWrite: 1, dmaData: 8, chrData: 8 })
  const oamAddr = b.reg('OAMADDR', 8, clk)
  const write = b.or(oamWrite, dmaWrite)
  b.drive(oamAddr, b.mux(oamAddrWrite, b.inc(oamAddr), data), b.or(write, oamAddrWrite))
  const oamBus = b.mux(dmaWrite, data, dmaData)
  const byte = b.slice(oamAddr, 0, 2)
  const primaryIndex = b.mux(b.or(write, oamRead), b.slice(dot, 0, 6), b.slice(oamAddr, 2, 6))
  // Attribute bits 2–4 have no storage cells in primary OAM.
  const attributeBits = b.node('stored-attribute-bits', 'AND', 8)
  b.wire(oamBus, attributeBits)
  b.wire(b.constant(8, 0xe3), attributeBits, 1)
  const banks = ['Y', 'tile', 'attributes', 'X'].map((name, i) =>
    b.ram('primary-OAM-' + name, 8, primaryIndex, name === 'attributes' ? attributeBits : oamBus,
      clk, b.and(write, b.is(byte, i))))
  const [y, tile, attr, x] = banks
  const oamByte = b.choose(byte, banks)
  b.newRow()
  const scan = b.and(rendering, b.lt(line, 240), b.is(b.slice(dot, 6, 3), 1))
  const tall = b.slice(ctrl, 5)
  const dy = b.sub(line, b.resize(y, 9))
  const inRange = b.mux(tall, b.lt(dy, 8), b.lt(dy, 16))
  const candidate = b.and(scan, inRange)
  const count = b.reg('sprites-found', 4, clk)
  const full = b.is(count, 8), accept = b.and(candidate, b.not(full))
  const clear = b.is(dot, 0)
  b.drive(count, b.mux(clear, b.inc(count), b.constant(4, 0)), b.or(accept, clear))

  const overflow = b.reg('more-than-eight', 1, clk)
  const clearFlag = b.and(clear, b.is(line, 261))
  const overflowNow = b.and(candidate, full)
  b.drive(overflow, overflowNow, b.or(clearFlag, overflowNow))

  // Record layout, LSB first: row[4], tile[8], attributes[8], x[8], sprite zero.
  b.newRow()
  const flipMask = b.mux(tall, b.constant(4, 7), b.constant(4, 15))
  const row = b.xor(b.slice(dy, 0, 4), b.mux(b.slice(attr, 7), b.constant(4, 0), flipMask))
  const entry = b.concat(row, tile, attr, x, b.is(primaryIndex, 0))
  const fetch = b.is(b.slice(dot, 6, 3), 4) // dots 256..319, 8 dots per slot.
  const slot = b.slice(dot, 3, 3), phase = b.slice(dot, 0, 3)
  const record = b.ram('secondary-OAM', 29, b.mux(fetch, b.slice(count, 0, 3), slot), entry, clk, accept)
  const patternTile = b.slice(record, 4, 8)
  const tile16 = b.concat(b.slice(record, 3), b.slice(patternTile, 1, 7))
  const bank = b.mux(tall, b.slice(ctrl, 3), b.slice(patternTile, 0))
  const chrAddr = b.concat(b.slice(record, 0, 3), b.slice(phase, 0), b.mux(tall, patternTile, tile16), bank)
  b.newRow()
  const spriteDef = spriteLane()
  const shared = { clk, dot, chr: chrData, x: b.slice(record, 20, 8), attr: b.slice(record, 12, 8),
    spriteZero: b.slice(record, 28) }
  let result = b.constant(6, 0)
  // The lowest OAM index wins even when its background-priority bit is set.
  for (let i = 7; i >= 0; i--) {
    const useSlot = b.and(fetch, b.is(slot, i))
    const lane = b.part('slot-' + i, 'one-slot', spriteDef, { ...shared, enabled: b.not(b.lt(count, i + 1)),
      fetchLow: b.and(useSlot, b.is(phase, 0)), fetchHigh: b.and(useSlot, b.is(phase, 1)) })
    result = b.mux(lane.opaque, result, lane.sample)
  }
  b.outputs({ sample: result, chrAddr, oamByte, overflow })
  return b.doc
}
