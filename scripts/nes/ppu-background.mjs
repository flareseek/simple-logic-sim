// v and t share the 2C02 scrolling layout: yyy NN YYYYY XXXXX.
// Render dot 0 in this circuit is visible pixel 0 (PPU hardware dot 1).
import { PpuSheet } from './ppu-sheet.mjs'

function scrollingCircuit() {
  const b = new PpuSheet('PPU scroll and VRAM address')
  const { clk, data, ctlWrite, scrollWrite, addrWrite, statusRead, dataAccess, stride32,
    tileStep, lineStep, copyX, copyY } = b.ports({
    clk: 1, data: 8, ctlWrite: 1, scrollWrite: 1, addrWrite: 1, statusRead: 1, dataAccess: 1, stride32: 1,
    tileStep: 1, lineStep: 1, copyX: 1, copyY: 1,
  })
  const v = b.reg('current-v', 15, clk)
  const t = b.reg('temporary-t', 15, clk)
  const w = b.reg('second-write-w', 1, clk)
  const pair = b.or(scrollWrite, addrWrite)
  b.drive(w, b.and(pair, b.not(w)), b.or(statusRead, pair))
  const firstX = b.and(scrollWrite, b.not(w)), secondY = b.and(scrollWrite, w)
  const firstAddr = b.and(addrWrite, b.not(w)), secondAddr = b.and(addrWrite, w)
  const fineX = b.latch('fine-X', clk, b.slice(data, 0, 3), firstX)
  const fields = reg => ({ x: b.slice(reg, 0, 5), y: b.slice(reg, 5, 5),
    ntX: b.slice(reg, 10), ntY: b.slice(reg, 11), fine: b.slice(reg, 12, 3) })
  const f = fields(v), temp = fields(t)
  const fromScroll = b.concat(
    b.mux(firstX, temp.x, b.slice(data, 3, 5)),
    b.mux(secondY, temp.y, b.slice(data, 3, 5)),
    b.mux(ctlWrite, b.slice(t, 10, 2), b.slice(data, 0, 2)),
    b.mux(secondY, temp.fine, b.slice(data, 0, 3)))
  const newAddr = b.concat(data, b.slice(t, 8, 7))
  const addrHalf = b.mux(firstAddr, newAddr, b.concat(b.slice(t, 0, 8), b.slice(data, 0, 6), b.constant(1, 0)))
  b.drive(t, b.mux(addrWrite, fromScroll, addrHalf), b.or(ctlWrite, scrollWrite, addrWrite))

  b.newRow()
  const coarseYStep = b.and(lineStep, b.is(f.fine, 7)), lastRow = b.is(f.y, 29)
  const nextY = b.mux(lastRow, b.inc(f.y), b.constant(5, 0))
  const scrollV = b.concat(
    b.mux(copyX, b.mux(tileStep, f.x, b.inc(f.x)), temp.x),
    b.mux(copyY, b.mux(coarseYStep, f.y, nextY), temp.y),
    b.mux(copyX, b.xor(f.ntX, b.and(tileStep, b.is(f.x, 31))), temp.ntX),
    b.mux(copyY, b.xor(f.ntY, b.and(coarseYStep, lastRow)), temp.ntY),
    b.mux(copyY, b.mux(lineStep, f.fine, b.inc(f.fine)), temp.fine))
  const cpuV = b.add(v, b.mux(stride32, b.constant(15, 1), b.constant(15, 32)))
  b.drive(v, b.mux(secondAddr, b.mux(dataAccess, scrollV, cpuV), newAddr),
    b.or(tileStep, lineStep, copyX, copyY, dataAccess, secondAddr))
  b.outputs({ v, fineX })
  return b.doc
}

export function backgroundCircuit() {
  const b = new PpuSheet('PPU background fetch and shift')
  const { clk, dot, line, data, ctrl, rendering, writes, statusRead, dataRead, chrData } = b.ports({
    clk: 1, dot: 9, line: 9, data: 8, ctrl: 8, rendering: 1, writes: 8, statusRead: 1, dataRead: 1, chrData: 8,
  })
  const dataWrite = b.slice(writes, 7), dataAccess = b.or(dataRead, dataWrite)
  const preRender = b.is(line, 261)
  const drawLine = b.and(rendering, b.or(b.lt(line, 240), preRender))
  const phase = b.slice(dot, 0, 3)
  const prefetch = b.and(b.not(b.lt(dot, 320)), b.lt(dot, 336))
  const shifting = b.and(drawLine, b.or(b.lt(dot, 256), prefetch))
  const loadTile = b.and(shifting, b.is(phase, 7))
  const { v, fineX } = b.part('scroll', 'scroll', scrollingCircuit(), {
    clk, data, ctlWrite: b.slice(writes, 0), scrollWrite: b.slice(writes, 5),
    addrWrite: b.slice(writes, 6), statusRead, dataAccess, stride32: b.slice(ctrl, 2),
    tileStep: loadTile, lineStep: b.and(drawLine, b.is(dot, 255)), copyX: b.and(drawLine, b.is(dot, 256)),
    copyY: b.and(rendering, preRender, b.not(b.lt(dot, 279)), b.lt(dot, 304)),
  })
  b.newRow()
  const attrAddr = b.concat(b.slice(v, 2, 3), b.slice(v, 7, 3), b.constant(4, 15), b.slice(v, 10))
  const attrPhase = b.is(phase, 1)
  // Vertical nametable mirroring keeps horizontal NT select (v bit 10).
  const renderAddr = b.mux(attrPhase, b.slice(v, 0, 11), attrAddr)
  const nt = b.ram('CIRAM-2KiB', 8, b.mux(dataAccess, renderAddr, b.slice(v, 0, 11)), data, clk,
    b.and(dataWrite, b.slice(v, 13), b.not(b.is(b.slice(v, 8, 6), 63))))
  const tile = b.latch('nametable-tile', clk, nt, b.and(shifting, b.is(phase, 0)))
  const quadrant = b.concat(b.slice(v, 1), b.slice(v, 6))
  const attribute = b.latch('quadrant-palette', clk, b.select(nt, quadrant, 2), b.and(shifting, attrPhase))
  const patternAddr = b.concat(b.slice(v, 12, 3), b.slice(phase, 0), tile, b.slice(ctrl, 4))
  const cpuChr = b.and(dataRead, b.not(b.slice(v, 13)))
  const chrAddr = b.mux(cpuChr, patternAddr, b.slice(v, 0, 13))
  const readBuffer = b.latch('PPUDATA-read-buffer', clk, b.mux(b.slice(v, 13), chrData, nt), dataRead)
  const low = b.latch('pattern-low', clk, chrData, b.and(shifting, b.is(phase, 2)))
  const high = b.latch('pattern-high', clk, chrData, b.and(shifting, b.is(phase, 3)))
  b.newRow()
  const index = b.concat(b.not(fineX), b.constant(1, 1))
  function shifter(id, reload) {
    const r = b.reg(id, 16, clk)
    const shiftLow = b.concat(b.constant(1, 0), b.slice(r, 0, 7))
    b.drive(r, b.concat(b.mux(loadTile, shiftLow, reload), b.slice(r, 7, 8)), shifting)
    return b.select(r, index)
  }
  const plane0 = shifter('tile-plane-0', low), plane1 = shifter('tile-plane-1', high)
  const expand = bit => b.mux(bit, b.constant(8, 0), b.constant(8, 255))
  const attr0 = shifter('attribute-plane-0', expand(b.slice(attribute, 0)))
  const attr1 = shifter('attribute-plane-1', expand(b.slice(attribute, 1)))
  b.outputs({ color: b.concat(plane0, plane1, attr0, attr1), chrAddr, cpuChr, readBuffer,
    paletteAddr: b.slice(v, 0, 5), paletteAccess: b.and(dataAccess, b.is(b.slice(v, 8, 6), 63)) })
  return b.doc
}
