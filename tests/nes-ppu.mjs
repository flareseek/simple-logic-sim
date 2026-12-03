// Run after npm run wasm. Uses the ordinary Rust gate simulator and synthetic tile data.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { initSync, Simulator } from '../web/pkg/logic_engine.js'
import { prepareDocument } from '../web/model/document.ts'
import { ppuCircuit } from '../scripts/nes/ppu.mjs'

initSync({ module: readFileSync(new URL('../web/pkg/logic_engine_bg.wasm', import.meta.url)) })
const doc = ppuCircuit()
const node = id => doc.nodes.find(n => n.id === id)
node('clk').kind = 'Clock'
delete node('clk').value
node('cpuTick').value = '1'
// CHR tile zero has an opaque plane 0 and an empty plane 1.
const rom = { id: 'test-chr', kind: 'ROM', width: 8, addressBits: 13, x: 0, y: 0,
  label: 'Test patterns', contents: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i, '11111111'])) }
const chrWires = doc.wires.filter(w => w.from.node === 'chrData')
const addr = doc.wires.find(w => w.to.node === 'chrAddr').from
for (const w of chrWires) w.from = { node: rom.id, pin: 0 }
for (let i = 16; i < 24; i++) rom.contents[i] = '10000000'
doc.nodes.push(rom)
doc.wires.push({ from: addr, to: { node: rom.id, pin: 0 }, points: [] })
const sim = new Simulator(JSON.stringify(prepareDocument(doc).circuit))
const values = {}
function settle() {
  assert.equal(JSON.parse(sim.advance(10_000_000)).status, 'stable')
  Object.assign(values, JSON.parse(sim.take_changes()))
}
function cycle(count = 1) {
  let edges = count * 2
  while (edges > 0) {
    const report = JSON.parse(sim.run_edges(edges, 10_000_000))
    assert.ok(report.edgesAdvanced > 0)
    edges -= report.edgesAdvanced
  }
  settle()
}
const value = id => parseInt(values[id][0], 2)
function input(id, number) { sim.set_input(id, number.toString(2).padStart(node(id).width, '0')) }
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
// Sprite zero overlaps tile zero at (16, 1). Blue backdrop, white BG, red sprite.
write(3, 0)
for (const byte of [0, 0, 0, 16]) write(4, byte)
address(0x2000); write(7, 0)
address(0x3f01); write(7, 0x30)
address(0x3f11); write(7, 0x16)
write(0, 0); write(5, 0); write(5, 0)
address(0x2000); write(1, 0x1e)
let dots = 0
while (((read(2) & 0x40) === 0) && dots < 1500) { cycle(15); dots += 16 }
assert.ok(dots < 1500, 'sprite-zero and opaque background overlap sets PPUSTATUS bit 6')
const dot = '@part:["timing","horizontal-dot"]', line = '@part:["timing","vertical-line"]'
function seek(y, x) {
  const distance = (y - value(line)) * 341 + x - value(dot)
  assert.ok(distance >= 0, 'checkpoints advance in raster order')
  cycle(distance)
  assert.equal(value(line), y)
  assert.equal(value(dot), x)
}
seek(3, 15)
for (let x = 15; x <= 24; x++) {
  assert.equal(value('rgb'), x >= 16 && x < 24 ? 0xc72e00 : 0xffffff, 'sprite extent at column ' + x)
  cycle()
}
write(0, 0x80)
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
seek(261, 338); cycle(3)
assert.equal(value(dot), 0, 'first pre-render includes all 341 dots')
assert.equal(value(line), 0)
for (const [x, expected] of [0xffffff, 0xc72e00, 0x53aeff, 0x53aeff, 0x53aeff, 0x53aeff,
  0x53aeff, 0x53aeff, 0x53aeff, 0xc72e00].entries()) {
  assert.equal(value('rgb'), expected, 'fine scroll across nametables at x=' + x)
  cycle()
}
console.log('PPU gate circuit verified mirrored and buffered VRAM, OAM DMA, sprite pixels, sprite-zero hit, vblank NMI, and fine scrolling across nametables.')
