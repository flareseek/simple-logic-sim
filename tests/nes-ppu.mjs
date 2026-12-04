// Run after npm run wasm. Uses the ordinary Rust gate simulator and synthetic tile data.
import assert from 'node:assert/strict'
import { ppuCircuit } from '../scripts/nes/ppu.mjs'
import { chipBench, runChipChecks } from './nes-chip-fixture.mjs'

function checkPPU(source) {
  const bench = chipBench(source,
    { clk: 1, cpuTick: 1, reg: 3, cpuRead: 1, cpuWrite: 1, dataIn: 8, chrData: 8, dmaWrite: 1, dmaData: 8 },
    { dataOut: 8, chrAddr: 13, rgb: 24, pixel: 1, frame: 1, nmi: 1 },
    (b, outputs) => {
      const contents = {}
      for (let row = 0; row < 8; row++) {
        contents[row] = '11111111'
        contents[16 + row] = '10000000'
      }
      const rom = b.node('test-chr', 'ROM', 8, { addressBits: 13, contents })
      b.wire(outputs.chrAddr, rom)
      return { chrData: rom }
    })
  const { input, value, settle, cycle } = bench
  input('cpuTick', 1)
  function write(reg, byte) {
    input('reg', reg); input('dataIn', byte); input('cpuWrite', 1); settle(); cycle()
    input('cpuWrite', 0); settle()
  }
  function read(reg) {
    input('reg', reg); input('cpuRead', 1); settle()
    const data = value('dataOut')
    cycle(); input('cpuRead', 0); settle()
    return data
  }
  function address(addr) { write(6, addr >> 8); write(6, addr & 255) }
  settle()
  assert.equal(value('pixel'), 1, 'initial low clock exposes the first visible coordinate')
  assert.equal(value('frame'), 0, 'the initial frame has not been presented')
  address(0x2000); write(7, 0x34)
  address(0x2800); read(7)
  assert.equal(read(7), 0x34, 'buffered nametable read through vertical mirror')
  assert.equal(read(0), 0x34, 'a write-only port echoes the last PPUDATA read')
  assert.equal(read(2) & 31, 0x14, 'PPUSTATUS retains the low five bits of the last read')
  address(0x3f10); write(7, 0x21)
  address(0x3f00); write(2, 0xc0)
  assert.equal(read(7), 0xe1, 'palette reads combine the immediate color with the high two bus bits')
  assert.equal(read(1), 0xe1, 'the combined palette byte remains on the I/O bus')
  write(3, 0xfc)
  for (const byte of [0, 0, 0x3c, 16]) {
    input('dmaWrite', 1); input('dmaData', byte); settle(); cycle()
  }
  input('dmaWrite', 0); settle()
  assert.equal(read(0), 16, 'the final DMA write to OAMDATA drives the PPU I/O bus')
  write(3, 0xfe); assert.equal(read(4), 0x20, 'unused OAM attribute bits read as zero after DMA')
  assert.equal(read(5), 0x20, 'the OAM byte remains on the I/O bus')
  // Each opaque tile spans eight pixels. Neighbors overlap by two pixels
  // and use different palettes so either missing slots or reversed priority show up.
  const spriteStarts = [16, 22, 28, 34, 40, 46, 52, 58]
  write(3, 0)
  for (const [slot, left] of spriteStarts.entries()) {
    for (const byte of [0, 0, slot % 2, left]) write(4, byte)
  }
  address(0x2000); write(7, 0)
  address(0x3f01); write(7, 0x30)
  address(0x3f11); write(7, 0x16)
  address(0x3f15); write(7, 0x21)
  write(0, 0); write(5, 0); write(5, 0)
  address(0x2000); write(1, 0x1e)
  let dots = 0
  while (((read(2) & 0x40) === 0) && dots < 1500) { cycle(15); dots += 16 }
  assert.ok(dots < 1500, 'sprite-zero and opaque background overlap sets PPUSTATUS bit 6')
  function seek(y, x) {
    const distance = y * 341 + x - bench.cycles
    assert.ok(distance >= 0, 'checkpoints advance in raster order')
    cycle(distance)
  }
  const spriteColors = [0xc72e00, 0x53aeff]
  seek(3, 15)
  for (let x = 15; x <= 66; x++) {
    const first = spriteStarts.findIndex(left => x >= left && x < left + 8)
    const expected = first < 0 ? 0xffffff : spriteColors[first % 2]
    const source = first < 0 ? 'background' : 'OAM slot ' + first
    assert.equal(value('rgb'), expected, source + ' should be visible on line 3 at x=' + x)
    cycle()
  }
  assert.equal(value('pixel'), 1, 'visible pixel strobe at low clock')
  bench.advance(1)
  assert.equal(value('pixel'), 0, 'visible pixel strobe at high clock')
  bench.advance(1)
  write(0, 0x80)
  seek(239, 255)
  assert.equal(value('pixel'), 1, 'last visible column')
  cycle()
  assert.equal(value('pixel'), 0, 'horizontal blanking')
  seek(240, 0)
  assert.equal(value('pixel'), 0, 'vertical blanking')
  assert.equal(value('frame'), 1, 'present at the start of line 240')
  cycle()
  assert.equal(value('frame'), 0, 'frame sync lasts one dot')
  seek(241, 1)
  assert.equal(value('nmi'), 1, 'vblank asserts a level on the enabled NMI pin')
  const status = read(2)
  assert.equal(status & 0xc0, 0xc0, 'status returns pre-clear vblank and sprite flags')
  assert.equal(value('nmi'), 0)
  assert.equal(read(0), status, 'the bus retains the status sampled before vblank cleared')
  assert.equal(read(2) & 0x80, 0)
  seek(261, 2)
  assert.equal(read(2) & 0xe0, 0, 'pre-render clears overlap and overflow flags')
  // Start the next frame one pixel before the horizontal nametable boundary.
  // Tile 1's leftmost bit is opaque. Its quadrant selects palette 1.
  write(1, 0)
  address(0x2400); write(7, 1)
  address(0x27c0); write(7, 1)
  address(0x3f05); write(7, 0x16)
  write(0, 0); write(5, 255); write(5, 0); write(1, 0x0a)
  seek(261, 340)
  assert.equal(value('pixel'), 0, 'first pre-render includes dot 340')
  cycle()
  assert.equal(value('pixel'), 1, 'visible raster resumes after the first 341-dot pre-render line')
  for (const [x, expected] of [0xffffff, 0xc72e00, 0x53aeff, 0x53aeff, 0x53aeff, 0x53aeff,
    0x53aeff, 0x53aeff, 0x53aeff, 0xc72e00].entries()) {
    assert.equal(value('rgb'), expected, 'fine scroll across nametables at x=' + x)
    cycle()
  }
  bench.close()
  console.log('PPU gate circuit verified mirrored and buffered VRAM, OAM DMA, all eight sprite slots and their overlap priority, sprite-zero hit, vblank NMI, and fine scrolling across nametables.')
}

function checkTiming(source) {
  const b = chipBench(source, { clk: 1, rendering: 1 },
    { dot: 9, line: 9, active: 1, present: 1, setVblank: 1, clearFlags: 1 })
  function at(cycle, expected) {
    b.cycle(cycle - b.cycles)
    for (const [pin, value] of Object.entries(expected)) assert.equal(b.value(pin), value, pin + ' at dot-clock ' + cycle)
  }
  b.input('rendering', 1)
  at(0, { dot: 0, line: 0, active: 1, present: 0 })
  at(255, { dot: 255, active: 1 })
  at(256, { dot: 256, active: 0 })
  at(341, { dot: 0, line: 1, active: 1 })
  at(240 * 341, { dot: 0, line: 240, present: 1, active: 0 })
  at(240 * 341 + 1, { present: 0, setVblank: 0 })
  at(241 * 341, { setVblank: 1 })
  at(261 * 341, { clearFlags: 1 })
  const frame = 262 * 341
  at(frame, { line: 0, dot: 0, clearFlags: 0 })
  at(2 * frame - 2, { line: 261, dot: 339 })
  at(2 * frame - 1, { line: 0, dot: 0 })
  b.close()
}

function checkScroll(source) {
  const b = chipBench(source,
    { clk: 1, data: 8, ctlWrite: 1, scrollWrite: 1, addrWrite: 1, statusRead: 1, dataAccess: 1,
      stride32: 1, tileStep: 1, lineStep: 1, copyX: 1, copyY: 1 }, { v: 15, fineX: 3 })
  function strobe(pin, data = 0) {
    b.input('data', data); b.input(pin, 1); b.cycle(); b.input(pin, 0)
  }
  strobe('addrWrite', 0x23)
  assert.equal(b.value('v'), 0, 'first address byte updates only t')
  strobe('addrWrite', 0xfe)
  assert.equal(b.value('v'), 0x23fe, 'second byte transfers the new address to v')
  strobe('dataAccess')
  assert.equal(b.value('v'), 0x23ff)
  b.input('stride32', 1); strobe('dataAccess')
  assert.equal(b.value('v'), 0x241f)
  strobe('addrWrite', 0x3f); strobe('statusRead') // discard an unmatched first write
  strobe('scrollWrite', 0xfd); strobe('scrollWrite', 0xef)
  assert.equal(b.value('fineX'), 5, 'first scroll byte sets fine X')
  strobe('ctlWrite', 2); strobe('copyX'); strobe('copyY')
  assert.equal(b.value('v'), 0x7bbf, '7 fine Y, nametable 2, coarse Y 29, coarse X 31')
  strobe('tileStep')
  assert.equal(b.value('v'), 0x7fa0, 'coarse X wraps and flips horizontal nametable')
  strobe('lineStep')
  assert.equal(b.value('v'), 0x0400, 'fine Y and coarse Y wrap and flip vertical nametable')
  b.close()
}

function checkBackground(source) {
  const b = chipBench(source, { clk: 1, dot: 9, line: 9, data: 8, ctrl: 8, rendering: 1, writes: 8,
    statusRead: 1, dataRead: 1, chrData: 8 },
    { color: 4, chrAddr: 13, cpuChr: 1, readBuffer: 8, paletteAddr: 5, paletteAccess: 1 })
  function write(port, data) {
    b.input('writes', 1 << port); b.input('data', data); b.cycle(); b.input('writes', 0)
  }
  function address(addr) { write(6, addr >> 8); write(6, addr & 255) }
  address(0x1012); b.input('dataRead', 1); b.input('chrData', 0xac); b.settle()
  assert.equal(b.value('cpuChr'), 1, 'CPU CHR read owns the shared address')
  assert.equal(b.value('chrAddr'), 0x1012)
  b.cycle(); b.input('dataRead', 0)
  assert.equal(b.value('readBuffer'), 0xac, 'CHR read fills the delayed CPU buffer')
  address(0x3f15); b.input('dataRead', 1); b.settle()
  assert.equal(b.value('cpuChr'), 0)
  assert.equal(b.value('paletteAccess'), 1)
  assert.equal(b.value('paletteAddr'), 0x15)
  b.input('dataRead', 0); b.settle()
  assert.equal(b.value('paletteAccess'), 0, 'rendering can use palette RAM between CPU accesses')
  address(0x2000); write(7, 1)
  address(0x2800); b.input('dataRead', 1); b.cycle(); b.input('dataRead', 0)
  assert.equal(b.value('readBuffer'), 1, 'vertical mirror of nametable byte')
  address(0x23c0); write(7, 2)
  address(0); b.input('rendering', 1)
  for (let dot = 0; dot < 16; dot++) {
    b.input('dot', dot); b.settle()
    if (dot === 2 || dot === 3) assert.equal(b.value('chrAddr'), dot === 2 ? 0x10 : 0x18, 'tile 1 fetch')
    b.input('chrData', dot === 2 ? 0x80 : 0)
    b.cycle()
  }
  assert.equal(b.value('color'), 9, 'palette 2, left pixel 1 after two tile loads')
  b.input('dot', 16); b.cycle()
  assert.equal(b.value('color') & 3, 0, 'next pixel is transparent')
  b.close()
}

function checkSlot(source) {
  const b = chipBench(source, { clk: 1, dot: 9, fetchLow: 1, fetchHigh: 1, chr: 8,
    x: 8, attr: 8, enabled: 1, spriteZero: 1 }, { opaque: 1, sample: 6 })
  b.input('x', 16); b.input('enabled', 1); b.input('spriteZero', 1)
  b.input('fetchLow', 1); b.input('chr', 0x80); b.cycle(); b.input('fetchLow', 0)
  for (const flip of [0, 1]) {
    b.input('attr', 0x21 | (flip << 6))
    b.input('fetchHigh', 1); b.input('chr', 0x01); b.cycle(); b.input('fetchHigh', 0)
    for (const [x, pixel] of [[15, 0], [16, flip ? 2 : 1], [17, 0], [23, flip ? 1 : 2], [24, 0]]) {
      b.input('dot', x); b.settle()
      assert.equal(b.value('opaque'), Number(pixel !== 0), 'slot extent at x=' + x)
      if (pixel) assert.equal(b.value('sample'), 0x34 | pixel, 'sprite zero, behind background, palette 1')
    }
  }
  b.close()
}

runChipChecks(ppuCircuit, checkPPU, {
  timing: [['timing'], checkTiming],
  scroll: [['background', 'scroll'], checkScroll],
  background: [['background'], checkBackground],
  slot: [['sprites', 'one-slot'], checkSlot],
})
