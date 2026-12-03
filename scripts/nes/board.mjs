import { Sheet } from './sheet.mjs'
import { apuCircuit } from './apu.mjs'
import { busCircuit, timingCircuit } from './bus.mjs'
import { cpuCircuit } from './cpu.mjs'
import { ppuCircuit } from './ppu.mjs'

// Each socket has short physical traces to named tunnels. Matching tunnel
// labels connect the chips across the main board without crossing ribbon buses.
export function nesCircuit() {
  const b = new Sheet('NES · NROM')
  b.doc.clockHz = 5369318
  b.doc.parts = []
  const drivers = new Map(), sinks = new Map()
  function connect(side, node, pin, width, label, x, y) {
    const tunnel = b.node(b.fresh('net'), 'Tunnel', width, {
      x: x + (side === 'in' ? -276 : 276), y, label, ...(side === 'in' && { rotation: 180 }),
    })
    const port = b.pin(node, pin, width)
    if (side === 'in') {
      b.wire(tunnel, node, pin)
      if (sinks.has(label) && sinks.get(label) !== width) throw Error('Mismatched sinks on ' + label)
      sinks.set(label, width)
    } else {
      b.wire(port, tunnel)
      if (drivers.has(label)) throw Error('Multiple drivers for ' + label)
      drivers.set(label, port)
    }
  }
  function chip(id, doc, x, y, inputNets, outputNets) {
    b.doc.parts.push({ id, circuit: doc })
    const part = b.node(id, 'Subcircuit', 1, { partId: id, label: doc.name, sizePercent: 200, x, y })
    for (const [side, kind, nets] of [['in', 'Input', inputNets], ['out', 'Output', outputNets]]) {
      const ports = doc.nodes.filter(n => n.kind === kind)
      ports.forEach((port, pin) => {
        const label = nets[port.label]
        if (!label) throw Error('Missing connection for ' + id + '.' + port.label)
        connect(side, part, pin, port.width, label, x, y + (pin - (ports.length - 1) / 2) * 48)
      })
    }
  }
  function source(id, kind, width, label, bus, x, y) {
    const part = b.node(id, kind, width, { x, y, label, ...(kind === 'Input' && { value: '0'.repeat(width) }) })
    connect('out', part, 0, width, bus, x, y)
  }
  function socket(id, label, bits, addr, data, x, y) {
    const rom = b.node(id, 'ROM', 8, { x, y, label, addressBits: bits })
    connect('in', rom, 0, bits, addr, x, y)
    connect('out', rom, 0, 8, data, x, y)
  }
  source('dot', 'Clock', 1, 'Master clock', 'DOT', 312, 60)
  source('pad1', 'Input', 8, 'Controller 1', 'BUTTONS', 1056, 60)
  chip('divider', timingCircuit(), 312, 216, { clk: 'DOT' }, { cpuTick: 'CPU TICK' })
  chip('cpu', cpuCircuit(), 312, 516,
    { clk: 'DOT', stall: 'STALL', nmi: 'NMI', dataIn: 'CPU IN' },
    { addr: 'CPU ADDR', dataOut: 'CPU OUT', write: 'WRITE', sync: 'SYNC' })
  chip('bus', busCircuit(), 1056, 516,
    { clk: 'DOT', cpuTick: 'CPU TICK', cpuAddr: 'CPU ADDR', dataIn: 'CPU OUT', write: 'WRITE',
      buttons: 'BUTTONS', ppuData: 'PPU DATA', prgData: 'PRG DATA', apuStatus: 'APU STATUS' },
    { cpuData: 'CPU IN', stall: 'STALL', ppuReg: 'PPU REG', ppuRead: 'PPU RD', ppuWrite: 'PPU WR',
      dmaWrite: 'OAM PUT', dmaData: 'OAM DATA', prgAddr: 'PRG ADDR', apuReg: 'APU REG', apuWrite: 'APU WR',
      traceData: 'BUS DATA', readCycle: 'READ', cpuAccess: 'CPU ACCESS' })
  chip('ppu', ppuCircuit(), 312, 1080,
    { clk: 'DOT', cpuTick: 'CPU TICK', reg: 'PPU REG', cpuRead: 'PPU RD', cpuWrite: 'PPU WR',
      dataIn: 'CPU OUT', chrData: 'CHR DATA', dmaWrite: 'OAM PUT', dmaData: 'OAM DATA' },
    { dataOut: 'PPU DATA', chrAddr: 'CHR ADDR', rgb: 'RGB', pixel: 'PIXEL', frame: 'FRAME', nmi: 'NMI' })
  chip('apu', apuCircuit(), 1056, 1080,
    { clk: 'DOT', cpuTick: 'CPU TICK', reg: 'APU REG', write: 'APU WR', data: 'CPU OUT' },
    { sample: 'PCM', status: 'APU STATUS', sampleClock: 'SAMPLE' })
  socket('prg', 'PRG ROM', 15, 'PRG ADDR', 'PRG DATA', 312, 1404)
  socket('chr', 'CHR ROM', 13, 'CHR ADDR', 'CHR DATA', 1056, 1404)
  for (const [name, width] of sinks) {
    if (drivers.get(name)?.width !== width) throw Error('Missing or incompatible source for ' + name)
  }
  function endpoint(name) {
    const { node, pin } = drivers.get(name)
    return { node, pin }
  }
  b.doc.runtime = {
    controller: 'pad1',
    display: { pixel: endpoint('RGB'), strobe: endpoint('PIXEL'), frame: endpoint('FRAME') },
    audio: { sample: endpoint('PCM'), clock: endpoint('SAMPLE') },
    bus: { address: endpoint('CPU ADDR'), data: endpoint('BUS DATA'), rw: endpoint('READ'), strobe: endpoint('CPU ACCESS') },
  }
  return b.doc
}
