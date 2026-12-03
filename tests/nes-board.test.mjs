// All ROM bytes used by these tests are assembled here; the local game is optional.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { apuCircuit } from '../scripts/nes/apu.mjs'
import { nesCircuit } from '../scripts/nes/board.mjs'
import { controllerCircuit, dmaCircuit } from '../scripts/nes/bus.mjs'
import { compileNetlist } from '../web/compiled/netlist.ts'
import { importRomImage, readRomImage } from '../web/model/cartridge.ts'
import { prepareDocument } from '../web/model/document.ts'
import { observerBindings } from '../web/model/runtime.ts'

function fixture(doc) {
  const inputs = doc.nodes.filter(n => n.kind === 'Input' && n.id !== 'clk').map(n => n.id)
  const clk = doc.nodes.find(n => n.id === 'clk')
  clk.kind = 'Clock'
  delete clk.value
  const outputs = doc.nodes.filter(n => n.kind === 'Output').map(n => n.id)
  const { circuit } = prepareDocument(doc)
  const sim = compileNetlist(circuit, outputs.map(node => ({node, pin: 0})), inputs)
  return { write: sim.setInput, step: sim.step, read: name => sim.read(outputs.indexOf(name)) }
}

test('the committed example is the editable board built by the tutorial', () => {
  const path = new URL('../examples/nes.logic.json', import.meta.url)
  assert.deepEqual(JSON.parse(readFileSync(path)), nesCircuit())
})

test('controller holds button order across a live input change and shifts in ones', () => {
  const pad = fixture(controllerCircuit())
  pad.write('buttons', 0x89)
  pad.write('write', 1)
  pad.write('d0', 1)
  pad.step(1)
  pad.write('d0', 0)
  pad.step(1)
  pad.write('write', 0)
  pad.write('buttons', 0x42)
  pad.write('read', 1)
  const bits = Array.from({length: 10}, () => { const bit = pad.read('serial'); pad.step(1); return bit })
  assert.deepEqual(bits, [1,0,0,1,0,0,0,1,1,1])
})

test('both DMA alignments copy every latched byte and release the CPU', () => {
  for (const parity of [0, 1]) {
    const dma = fixture(dmaCircuit())
    dma.write('cpuTick', 1)
    dma.step(parity)
    dma.write('pageIn', 2)
    dma.write('start', 1)
    dma.step(1)
    dma.write('start', 0)
    let written = 0, cycles = 0
    while (dma.read('busy') && cycles < 520) {
      const addr = dma.read('address')
      assert.equal(addr, 0x200 + written)
      if (dma.read('put')) {
        assert.equal(dma.read('byte'), written ^ 0xab)
        written++
        dma.write('busData', 0)
      } else dma.write('busData', (addr & 255) ^ 0xab)
      dma.step(1)
      cycles++
    }
    assert.equal(written, 256)
    assert.equal(cycles, 513 + parity)
  }
})

test('$4011 immediately changes the triangle/noise mixer bias even with the channels disabled', () => {
  const apu = fixture(apuCircuit())
  assert.equal(apu.read('sample'), 65)
  apu.write('reg', 0x11)
  apu.write('write', 1)
  apu.write('data', 0xff)
  apu.step(1)
  assert.equal(apu.read('sample'), 173)
  apu.write('write', 0)
  apu.write('data', 0)
  apu.step(1)
  assert.equal(apu.read('sample'), 173)
})

test('a new NROM program boots, paints through the PPU and programs the speaker', () => {
  const bytes = new Uint8Array(16 + 32768 + 8192)
  bytes.set([0x4e,0x45,0x53,0x1a,2,1,1])
  const code = []
  // Each pair emits LDA #value / STA absolute. All register writes go through the CPU.
  function store(address, value) { code.push(0xa9, value, 0x8d, address & 255, address >> 8) }
  store(0x0a00, 0xa5) // CPU RAM mirrors $0200
  store(0x4014, 2)
  store(0x2006, 0x3f)
  store(0x2006, 0)
  store(0x2007, 0x30) // white backdrop
  store(0x4015, 1)
  store(0x4000, 0xbf)
  store(0x4002, 0x40)
  store(0x4003, 8)
  const loop = 0x8000 + code.length
  code.push(0x4c, loop & 255, loop >> 8)
  bytes.set(code, 16)
  bytes.set([0,0x80], 16 + 0x7ffc)
  const doc = importRomImage(nesCircuit(), readRomImage('handmade.nes', bytes), 'prg', 'chr')
  const { document, circuit, wireSources } = prepareDocument(doc)
  const sim = compileNetlist(circuit, [], ['pad1'], observerBindings(document.runtime, wireSources))
  sim.step(2 * 341 * 262, false, true)
  assert.ok(sim.frames() >= 2)
  assert.equal(sim.readMemory('@part:["bus","work-ram"]', 0x200), 0xa5)
  assert.ok(sim.takeFrame().every(pixel => pixel === 0xffffff))
  const samples = sim.takeAudio()
  assert.ok(samples.length > 1500 && new Set(samples).size > 1)
})
