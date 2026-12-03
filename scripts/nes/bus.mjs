import { Sheet } from './sheet.mjs'

export function timingCircuit() {
  const b = new Sheet('Dot clock ÷ 3')
  const clk = b.input('clk', 1)
  const phase = b.reg('phase', 2, clk)
  const last = b.eq(phase, b.constant(2, 2))
  b.drive(phase, b.mux(last, b.add(phase, b.constant(2, 1)), b.constant(2, 0)))
  b.output('cpuTick', last)
  return b.doc
}

export function controllerCircuit() {
  const b = new Sheet('Controller shift register')
  const clk = b.input('clk', 1), buttons = b.input('buttons', 8)
  const rd = b.input('read', 1), wr = b.input('write', 1), d0 = b.input('d0', 1)
  const strobe = b.reg('strobe', 1, clk), shift = b.reg('latched-buttons', 8, clk)
  b.drive(strobe, d0, wr)
  // While strobe is high, A is live and the parallel latch follows the pad.
  // At the falling write, capture the current buttons one last time.
  const load = b.gate('OR', strobe, b.gate('AND', wr, d0))
  const shifted = b.concat(b.slice(shift, 1, 7), b.constant(1, 1))
  b.drive(shift, b.mux(load, shifted, buttons), b.gate('OR', load, rd))
  b.output('serial', b.mux(strobe, b.slice(shift, 0), b.slice(buttons, 0)))
  return b.doc
}

// Pin lookup by public port ID keeps the wiring stable when a sheet gains a pin.
export function instance(b, id, circuit, props = {}) {
  b.doc.parts ??= []
  if (!b.doc.parts.some(part => part.id === circuit.name)) b.doc.parts.push({ id: circuit.name, circuit })
  const part = b.node(id, 'Subcircuit', 1, { partId: circuit.name, label: circuit.name, ...props })
  const ports = kind => circuit.nodes.filter(n => n.kind === kind)
  const inputs = ports('Input'), outputs = ports('Output')
  function find(list, name) {
    const index = list.findIndex(n => n.id === name)
    if (index < 0) throw Error('Missing ' + name + ' on ' + id)
    return index
  }
  return {
    input(name, src) {
      const pin = find(inputs, name)
      if (inputs[pin].width !== src.width) throw Error('Width mismatch on ' + id + '.' + name)
      b.wire(src, part, pin)
    },
    output(name) {
      const pin = find(outputs, name)
      return b.pin(part, pin, outputs[pin].width)
    },
  }
}

export function dmaCircuit() {
  const b = new Sheet('OAM DMA')
  const clk = b.input('clk', 1), tick = b.input('cpuTick', 1), start = b.input('start', 1)
  const pageIn = b.input('pageIn', 8), busData = b.input('busData', 8)
  const active = b.reg('active', 1, clk), page = b.reg('source-page', 8, clk)
  const index = b.reg('byte-index', 8, clk), data = b.reg('read-latch', 8, clk)
  const parity = b.reg('cpu-parity', 1, clk)
  b.drive(parity, b.gate('NOT', parity), tick)
  const delay = b.reg('alignment', 2, clk), put = b.reg('put-phase', 1, clk)
  const ready = b.eq(delay, b.constant(2, 0))
  const transfer = b.gate('AND', active, tick, ready)
  const get = b.gate('AND', transfer, b.gate('NOT', put)), write = b.gate('AND', transfer, put)
  const end = b.gate('AND', write, b.eq(index, b.constant(8, 255)))
  b.drive(active, start, b.gate('OR', start, end))
  b.drive(page, pageIn, start)
  const align = b.mux(parity, b.constant(2, 1), b.constant(2, 2))
  b.drive(delay, b.mux(start, b.add(delay, b.constant(2, 3)), align),
    b.gate('OR', start, b.gate('AND', tick, b.gate('NOT', ready))))
  b.drive(put, b.gate('NOT', put), transfer)
  b.drive(index, b.add(index, b.constant(8, 1)), write)
  b.drive(data, busData, get)
  b.output('busy', active)
  b.output('address', b.concat(index, page))
  b.output('put', write)
  b.output('byte', data)
  return b.doc
}

export function busCircuit() {
  const b = new Sheet('CPU memory map')
  const clk = b.input('clk', 1), tick = b.input('cpuTick', 1)
  const addr = b.input('cpuAddr', 16), data = b.input('dataIn', 8), write = b.input('write', 1)
  const buttons = b.input('buttons', 8), ppu = b.input('ppuData', 8)
  const prg = b.input('prgData', 8), apu = b.input('apuStatus', 8)
  const dma = instance(b, 'dma', dmaCircuit())
  dma.input('clk', clk)
  dma.input('cpuTick', tick)
  dma.input('pageIn', data)
  const busy = dma.output('busy'), address = b.mux(busy, addr, dma.output('address'), 'CPU / DMA address')
  const access = b.gate('AND', tick, b.gate('NOT', busy))
  const reading = b.gate('AND', access, b.gate('NOT', write)), writing = b.gate('AND', access, write)
  dma.input('start', b.gate('AND', writing, b.eq(address, b.constant(16, 0x4014))))
  const region = b.slice(address, 13, 3)
  const ramSelect = b.eq(region, b.constant(3, 0))
  const ppuSelect = b.eq(region, b.constant(3, 1))
  const ioSelect = b.eq(b.slice(address, 5, 11), b.constant(11, 0x4000 >> 5))
  const padSelect = b.eq(address, b.constant(16, 0x4016))
  const statusSelect = b.eq(address, b.constant(16, 0x4015))
  const ram = b.node('work-ram', 'RAM', 8, { addressBits: 11, label: 'CPU RAM · 2 KiB' })
  b.wire(b.slice(address, 0, 11), ram)
  b.wire(data, ram, 1)
  b.wire(clk, ram, 2)
  b.wire(b.gate('AND', ramSelect, writing), ram, 3)
  const pad = instance(b, 'pad', controllerCircuit())
  pad.input('clk', clk)
  pad.input('buttons', buttons)
  pad.input('read', b.gate('AND', reading, padSelect))
  pad.input('write', b.gate('AND', writing, padSelect))
  pad.input('d0', b.slice(data, 0))
  // Controller reads conventionally retain the high address bit on the bus.
  const joy = b.gate('OR', b.constant(8, 0x40), b.resize(pad.output('serial'), 8))
  const io = b.mux(statusSelect, b.mux(padSelect, b.constant(8, 0x40), joy), apu)
  const unmapped = b.mux(ioSelect, b.constant(8, 0), io)
  const low = b.mux(ramSelect, b.mux(ppuSelect, unmapped, ppu), ram)
  const result = b.mux(b.slice(address, 15), low, prg, 'CPU read bus')
  dma.input('busData', result)
  b.output('cpuData', result)
  b.output('stall', b.gate('NOT', access))
  b.output('ppuReg', b.slice(address, 0, 3))
  b.output('ppuRead', b.gate('AND', ppuSelect, reading))
  b.output('ppuWrite', b.gate('AND', ppuSelect, writing))
  b.output('dmaWrite', dma.output('put'))
  b.output('dmaData', dma.output('byte'))
  b.output('prgAddr', b.slice(address, 0, 15))
  b.output('apuReg', b.slice(address, 0, 5))
  b.output('apuWrite', b.gate('AND', writing, ioSelect))
  b.output('traceData', b.mux(write, result, data))
  b.output('readCycle', b.gate('NOT', write))
  b.output('cpuAccess', access)
  return b.doc
}
