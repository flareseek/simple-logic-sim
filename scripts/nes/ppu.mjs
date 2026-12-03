import { PpuSheet } from './ppu-sheet.mjs'
import { backgroundCircuit } from './ppu-background.mjs'
import { spritesCircuit } from './ppu-sprites.mjs'

// Approximate the NTSC display with 64 RGB swatches. The PPU palette RAM
// itself holds six-bit color numbers; this ROM belongs at the final DAC.
const swatches = [
  0x626262, 0x001fb2, 0x2404c8, 0x5200b2, 0x730076, 0x800024, 0x730b00, 0x522800,
  0x244400, 0x005700, 0x005c00, 0x005324, 0x003c76, 0, 0, 0,
  0xababab, 0x0d57ff, 0x4b30ff, 0x8a13ff, 0xbc08d6, 0xd21269, 0xc72e00, 0x9d5400,
  0x607b00, 0x209800, 0x00a300, 0x009942, 0x007db4, 0, 0, 0,
  0xffffff, 0x53aeff, 0x9085ff, 0xd365ff, 0xff57ff, 0xff5dcf, 0xff7757, 0xfa9e00,
  0xbdc700, 0x7ae700, 0x43f611, 0x26ef7e, 0x2cd5f6, 0x4e4e4e, 0, 0,
  0xffffff, 0xb6deff, 0xceceff, 0xe9beff, 0xffb8ff, 0xffbbea, 0xffc7b9, 0xffd791,
  0xe9e681, 0xcef481, 0xb6fb91, 0xa9fab9, 0xa9f0ea, 0xb8b8b8, 0, 0,
]

function timingCircuit() {
  const b = new PpuSheet('NTSC raster counters')
  const { clk, rendering } = b.ports({ clk: 1, rendering: 1 })
  const dot = b.reg('horizontal-dot', 9, clk), line = b.reg('vertical-line', 9, clk)
  const odd = b.reg('odd-frame', 1, clk)
  const pre = b.is(line, 261)
  const skip = b.and(pre, rendering, odd, b.is(dot, 339))
  const endLine = b.or(skip, b.is(dot, 340))
  b.drive(dot, b.mux(endLine, b.inc(dot), b.constant(9, 0)))
  b.drive(line, b.mux(pre, b.inc(line), b.constant(9, 0)), endLine)
  b.drive(odd, b.not(odd), b.and(pre, endLine))
  const atStart = b.is(dot, 0)
  b.outputs({ dot, line, active: b.and(b.lt(dot, 256), b.lt(line, 240)),
    present: b.and(b.is(line, 240), atStart), setVblank: b.and(b.is(line, 241), atStart),
    clearFlags: b.and(pre, atStart) })
  return b.doc
}

// The output stage has its own sheet so both the video priority and CPU/DAC
// paths can be inspected without following the fetch sequencers.
function paletteCircuit() {
  const b = new PpuSheet('PPU pixel mixer and palette')
  const { clk, dot, mask, dataIn, dataWrite, backgroundColor, spriteSample, paletteAccess, cpuAddress } =
    b.ports({ clk: 1, dot: 9, mask: 8, dataIn: 8, dataWrite: 1, backgroundColor: 4, spriteSample: 6,
      paletteAccess: 1, cpuAddress: 5 })
  const bgEnabled = b.slice(mask, 3), spritesEnabled = b.slice(mask, 4)
  const left = b.lt(dot, 8)
  const show = (pixel, enable, leftBit) => b.and(enable, b.or(b.not(left), b.slice(mask, leftBit)),
    b.not(b.is(b.slice(pixel, 0, 2), 0)))
  const bgOpaque = show(backgroundColor, bgEnabled, 1)
  const spOpaque = show(spriteSample, spritesEnabled, 2)
  const zeroOverlap = b.and(bgOpaque, spOpaque, b.slice(spriteSample, 5))
  b.newRow()
  const spriteWins = b.and(spOpaque, b.or(b.not(bgOpaque), b.not(b.slice(spriteSample, 4))))
  const backgroundAddr = b.resize(b.mux(bgOpaque, b.constant(4, 0), backgroundColor), 5)
  const spriteAddr = b.concat(b.slice(spriteSample, 0, 4), b.constant(1, 1))
  const pal = b.mux(paletteAccess, b.mux(spriteWins, backgroundAddr, spriteAddr), cpuAddress)
  // $3F10/$14/$18/$1C alias the corresponding background entries.
  const palAddr = b.concat(b.slice(pal, 0, 4), b.and(b.slice(pal, 4), b.not(b.is(b.slice(pal, 0, 2), 0))))
  const color = b.ram('palette-RAM', 6, palAddr, b.slice(dataIn, 0, 6), clk, b.and(dataWrite, paletteAccess))
  const dac = b.node('NTSC-RGB', 'ROM', 24, { addressBits: 6, contents: Object.fromEntries(swatches
    .map((rgb, i) => [i, rgb.toString(2).padStart(24, '0')]).filter(([, word]) => word.includes('1'))) })
  const grayscale = b.mux(b.slice(mask, 0), color, b.and(color, b.constant(6, 0x30)))
  b.wire(grayscale, dac)
  b.outputs({ rgb: dac, cpuColor: grayscale, zeroOverlap })
  return b.doc
}

export function ppuCircuit() {
  const b = new PpuSheet('2C02 picture processing unit')
  const { clk, cpuTick, reg, cpuRead, cpuWrite, dataIn, chrData, dmaWrite, dmaData } =
    b.ports({ clk: 1, cpuTick: 1, reg: 3, cpuRead: 1, cpuWrite: 1, dataIn: 8, chrData: 8,
      dmaWrite: 1, dmaData: 8 })
  const write = b.and(cpuWrite, cpuTick), read = b.and(cpuRead, cpuTick)
  const wr = Array.from({ length: 8 }, (_, i) => b.and(write, b.is(reg, i)))
  const io = b.reg('CPU-I-O-latch', 8, clk)
  const ctrl = b.latch('PPUCTRL', clk, dataIn, wr[0])
  const mask = b.latch('PPUMASK', clk, dataIn, wr[1])
  const statusRead = b.and(read, b.is(reg, 2)), dataRead = b.and(read, b.is(reg, 7))
  const bgEnabled = b.slice(mask, 3), spritesEnabled = b.slice(mask, 4)
  const rendering = b.or(bgEnabled, spritesEnabled)
  b.newRow()
  const timing = b.part('timing', 'timing', timingCircuit(), { clk, rendering })
  const { dot, line } = timing
  const shared = { clk, dot, line, rendering, ctrl, data: dataIn, chrData }
  const bg = b.part('background', 'background', backgroundCircuit(), { ...shared, statusRead, dataRead, writes: b.concat(...wr) })
  const sprites = b.part('sprites', 'sprites', spritesCircuit(), { ...shared, oamAddrWrite: wr[3],
    oamWrite: wr[4], oamRead: b.and(read, b.is(reg, 4)), dmaWrite, dmaData })
  const spriteFetch = b.and(b.is(b.slice(dot, 6, 3), 4), b.not(bg.cpuChr))
  const chrAddr = b.mux(spriteFetch, bg.chrAddr, sprites.chrAddr)

  b.newRow()
  const palette = b.part('palette', 'palette', paletteCircuit(), { clk, dot, mask, dataIn, dataWrite: wr[7],
    backgroundColor: bg.color, spriteSample: sprites.sample, paletteAccess: bg.paletteAccess, cpuAddress: bg.paletteAddr })
  const hit = b.reg('sprite-zero-hit', 1, clk)
  const overlap = b.and(timing.active, b.not(b.is(dot, 255)), palette.zeroOverlap)
  b.drive(hit, overlap, b.or(overlap, timing.clearFlags))
  const vblank = b.reg('vblank-flag', 1, clk)
  b.drive(vblank, b.and(timing.setVblank, b.not(statusRead)), b.or(timing.setVblank, timing.clearFlags, statusRead))
  const status = b.concat(b.slice(io, 0, 5), sprites.overflow, hit, vblank)

  const paletteRead = b.concat(palette.cpuColor, b.slice(io, 6, 2))
  const dataOut = b.choose(reg, [io, io, status, io, sprites.oamByte, io, io,
    b.mux(bg.paletteAccess, bg.readBuffer, paletteRead)])
  b.outputs({ dataOut, chrAddr, rgb: palette.rgb, pixel: b.and(b.not(clk), timing.active), frame: timing.present,
    nmi: b.and(vblank, b.slice(ctrl, 7)) })
  // Sample what the CPU read before that edge clears flags or refills PPUDATA.
  // Write-only ports already select the held byte on a read.
  b.newRow()
  b.drive(io, b.mux(dmaWrite, b.mux(write, dataOut, dataIn), dmaData), b.or(read, write, dmaWrite))
  return b.doc
}
