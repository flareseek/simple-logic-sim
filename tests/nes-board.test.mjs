// All ROM bytes used by these tests are assembled here; the local game is optional.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { apuCircuit } from '../scripts/nes/apu.mjs'
import { nesCircuit } from '../scripts/nes/board.mjs'
import { busCircuit, controllerCircuit, dmaCircuit, instance } from '../scripts/nes/bus.mjs'
import { cpuLabCircuit } from '../scripts/nes/cpu-lab.mjs'
import { Sheet } from '../scripts/nes/sheet.mjs'
import { compileNetlist } from '../web/compiled/netlist.ts'
import { readRomImage } from '../web/model/cartridge.ts'
import { checkWorkshopBoard, workshopRom } from '../scripts/nes/workshop.mjs'
import { prepareDocument } from '../web/model/document.ts'
import { replacePartDefinition } from '../web/model/subcircuits.ts'
import { partPorts } from '../web/model/components.ts'
import { terminalKey } from '../web/model/wiring.ts'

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

test('the printed main-board wiring table connects each input to the correct signal and width', () => {
  const guide = readFileSync(new URL('../docs/nes/README.md', import.meta.url), 'utf8')
  const table = guide.match(/^\| 출력 \| 연결할 입력 \|\n\|[- |]+\|\n((?:\|[^\n]+\|\n)+)/m)
  assert.ok(table, 'main-board wiring table')
  const { document, wireSources } = prepareDocument(nesCircuit())
  const inputs = new Map(), outputs = new Map()
  function port(name, node, pin, side, width) {
    const signal = wireSources.get(terminalKey({ node: node.id, pin }, side))
    assert.ok(signal, 'No electrical connection for ' + name)
    const map = side === 'in' ? inputs : outputs
    map.set(name, { signal, width })
  }
  for (const node of document.nodes) {
    if (node.kind === 'Subcircuit') {
      const name = node.id === 'divider' ? 'timing' : node.id
      for (const side of ['in', 'out']) {
        node[partPorts][side].forEach((p, i) => port(name + '.' + p.label, node, i, side, p.width))
      }
    } else if (node.kind === 'ROM') {
      port(node.label + ' 주소', node, 0, 'in', node.addressBits)
      port(node.label + ' 데이터', node, 0, 'out', node.width)
    } else if (node.kind === 'Clock' || node.kind === 'Input') {
      port(node.kind === 'Clock' ? 'Clock' : node.label, node, 0, 'out', node.width)
    }
  }
  for (const row of table[1].trim().split('\n')) {
    const [drivers, receivers] = row.slice(1, -1).split('|').map(cell => cell.trim().split(' / '))
    assert.equal(drivers.length, receivers.length, row)
    for (const [i, driver] of drivers.entries()) {
      const typed = driver.match(/^(.+) \((\d+)\)$/)
      assert.ok(typed, 'Missing width on ' + driver)
      const source = outputs.get(typed[1])
      assert.ok(source, 'Unknown output ' + typed[1])
      assert.equal(source.width, Number(typed[2]), driver)
      for (const name of receivers[i].split(/,\s*/)) {
        assert.deepEqual(inputs.get(name), source, driver + ' → ' + name)
        inputs.delete(name)
      }
    }
  }
  assert.deepEqual([...inputs.keys()], [], 'Every public input needs a row in the guide')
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
  const board = nesCircuit()
  board.name = 'My hand-wired console'
  for (const [i, node] of board.nodes.entries()) {
    const old = node.id
    node.id = 'custom-' + i
    for (const wire of board.wires) {
      if (wire.from.node === old) wire.from.node = node.id
      if (wire.to.node === old) wire.to.node = node.id
    }
    for (const group of [board.runtime.display, board.runtime.audio, board.runtime.bus])
      for (const pin of Object.values(group)) if (pin.node === old) pin.node = node.id
    if (board.runtime.controller === old) board.runtime.controller = node.id
  }
  const image = readRomImage('white-tone.nes', workshopRom())
  assert.equal(image.mirroring, 'vertical')
  assert.deepEqual([...image.prg.slice(0x7ffc, 0x7ffe)], [0, 0x80])
  assert.ok(image.chr.every(byte => byte === 0))
  const result = checkWorkshopBoard(board)
  assert.ok(result.frames >= 2)
  assert.ok(result.samples > 750)
  // Keep all other circuits intact, but disconnect writes to the student's work RAM.
  const bus = board.parts.find(part => part.id === 'bus').circuit
  const enable = bus.wires.find(w => w.to.node === 'work-ram' && w.to.pin === 3)
  enable.from = { node: bus.nodes.find(n => n.kind === 'Switch' && n.value === '0').id, pin: 0 }
  assert.throws(() => checkWorkshopBoard(board), /RAM/)
})

test('the video checkpoint runs the diagnostic before the APU exists', () => {
  const board = nesCircuit()
  const statusWire = board.wires.find(w => w.from.node === 'apu' && board.nodes.some(node =>
    node.id === w.to.node && node.kind === 'Tunnel' && node.label === 'APU STATUS'))
  board.nodes.push({ id: 'temporary-status', kind: 'Input', label: 'Zero byte', width: 8, value: '00000000', x: 0, y: 0 })
  statusWire.from = { node: 'temporary-status', pin: 0 }
  board.nodes = board.nodes.filter(n => n.id !== 'apu')
  board.parts = board.parts.filter(p => p.id !== 'apu')
  board.wires = board.wires.filter(w => w.to.node !== 'apu' && w.from.node !== 'apu')
  delete board.runtime.audio
  assert.ok(checkWorkshopBoard(board, 'video').frames >= 2)
  assert.throws(() => checkWorkshopBoard(board), /Speaker/)
})

// The memory bus at the end of the first lab has no controller, DMA or APU pins.
function firstMemoryBus() {
  const b = new Sheet('My memory bus')
  const clk = b.input('clk', 1), tick = b.input('cpuTick', 1)
  const address = b.input('cpuAddr', 16), data = b.input('dataIn', 8), write = b.input('write', 1)
  const ppu = b.input('ppuData', 8), prg = b.input('prgData', 8)
  const busy = b.constant(1, 0)
  const access = b.gate('AND', tick, b.gate('NOT', busy))
  const reading = b.gate('AND', access, b.gate('NOT', write)), writing = b.gate('AND', access, write)
  const region = b.slice(address, 13, 3)
  const ramSelect = b.eq(region, b.constant(3, 0)), ppuSelect = b.eq(region, b.constant(3, 1))
  const ram = b.node('work-ram', 'RAM', 8, { addressBits: 11 })
  b.wire(b.slice(address, 0, 11), ram)
  b.wire(data, ram, 1)
  b.wire(clk, ram, 2)
  b.wire(b.gate('AND', writing, ramSelect), ram, 3)
  const low = b.mux(ramSelect, b.mux(ppuSelect, b.constant(8, 0), ppu), ram)
  b.output('cpuData', b.mux(b.slice(address, 15), low, prg))
  b.output('stall', b.gate('NOT', access))
  b.output('ppuReg', b.slice(address, 0, 3))
  b.output('ppuRead', b.gate('AND', ppuSelect, reading))
  b.output('ppuWrite', b.gate('AND', ppuSelect, writing))
  b.output('prgAddr', b.slice(address, 0, 15))
  b.output('cpuAccess', access)
  return b.doc
}

test('the saved first program writes RAM before and after the pad and DMA are added', () => {
  const b = new Sheet('My first program')
  const memoryBus = firstMemoryBus()
  const bus = instance(b, 'my-bus', memoryBus)
  const cpuSource = cpuLabCircuit('minimal')
  b.doc.parts.push({ id: 'my-cpu-part', circuit: cpuSource })
  const cpu = b.node('my-cpu', 'Subcircuit', 1, { partId: 'my-cpu-part' })
  const clk = b.node('my-clock', 'Clock', 1)
  const inspect = b.node('my-inspect', 'Switch', 1, { label: 'Inspect RAM', value: '0' })
  const prg = b.node('my-program', 'ROM', 8, { label: 'PRG ROM', addressBits: 15, contents: {
    0: '10101001', 1: '00101010', 2: '10000101', 3: '00010000', 32765: '10000000',
  } })
  const read = bus.output('cpuData')
  b.wire(clk, cpu, 0)
  b.wire(read, cpu, 1)
  b.wire(b.constant(1, 0), cpu, 2)
  b.wire(bus.output('stall'), cpu, 3)
  bus.input('clk', clk)
  bus.input('cpuTick', b.constant(1, 1))
  bus.input('cpuAddr', b.mux(inspect, b.pin(cpu, 0, 16), b.constant(16, 0x10)))
  bus.input('dataIn', b.pin(cpu, 1, 8))
  bus.input('write', b.pin(cpu, 2, 1))
  const zero = b.constant(8, 0)
  bus.input('ppuData', zero)
  b.wire(bus.output('prgAddr'), prg)
  bus.input('prgData', prg)
  b.wire(read, b.node('my-probe', 'Probe', 8, { label: 'bus.cpuData' }))
  assert.equal(checkWorkshopBoard(b.doc, 'ram').ram, 0x2a)
  for (const [label, pin, width] of [['cpu.addr', 0, 16], ['cpu.write', 2, 1], ['cpu.dataOut', 1, 8]]) {
    const probe = b.node(b.fresh('test-probe'), 'Probe', width, { label })
    b.wire(b.constant(width, 0), probe)
    // Only the probe is mistapped. The CPU still executes and RAM still stores $2A.
    assert.throws(() => checkWorkshopBoard(b.doc, 'ram'), error => error.message.includes(label))
    const tap = b.doc.wires.find(w => w.to.node === probe.node)
    tap.from = { node: cpu.node, pin }
  }
  assert.equal(checkWorkshopBoard(b.doc, 'ram').ram, 0x2a)
  // Update all instances keeps existing wires when the full bus adds public pins.
  const fullBus = busCircuit()
  b.doc = replacePartDefinition(b.doc, memoryBus.name, fullBus)
  const inputs = fullBus.nodes.filter(n => n.kind === 'Input')
  for (const name of ['buttons', 'apuStatus'])
    b.wire(zero, { node: 'my-bus' }, inputs.findIndex(n => n.label === name))
  assert.equal(checkWorkshopBoard(b.doc, 'ram').ram, 0x2a)
  fullBus.wires.find(w => w.to.node === 'work-ram' && w.to.pin === 3).from = { node: 'constant-1-0', pin: 0 }
  assert.throws(() => checkWorkshopBoard(b.doc, 'ram'), /RAM.*\$0010/)
})

test('the workshop cartridge must receive the DMA writes before it paints a white frame', () => {
  const board = nesCircuit()
  delete board.runtime.bus // The program itself must check OAM on a board without a trace.
  const put = board.wires.find(w => board.nodes.some(n =>
    n.kind === 'Tunnel' && n.label === 'OAM PUT' && n.id === w.from.node) && w.to.node === 'ppu')
  board.nodes.push({ id: 'disconnected-dma', kind: 'Switch', value: '0', label: 'Off', width: 1, x: 0, y: 0 })
  put.from = { node: 'disconnected-dma', pin: 0 }
  assert.throws(() => checkWorkshopBoard(board, 'video'), /DMA/)
})

test('the workshop speaker uses the APU sample divider', () => {
  const board = nesCircuit()
  board.runtime.audio.clock = { node: 'dot', pin: 0 }
  assert.throws(() => checkWorkshopBoard(board), /sampleClock/)
})

test('a pulse at the right frequency must reach the speaker at both mixer levels', () => {
  const board = nesCircuit()
  const apu = board.parts.find(part => part.id === 'apu').circuit
  apu.nodes.find(node => node.id === 'pulse-mixer').contents[15] = '00000001'
  assert.throws(() => checkWorkshopBoard(board), /65.*103/)
})
