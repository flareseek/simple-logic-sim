// Build the workshop's NROM, or run it against a saved Logicbench board.
import { readFile, writeFile } from 'node:fs/promises'
import { compileNetlist } from '../../web/compiled/netlist.ts'
import { importRomImage, readRomImage } from '../../web/model/cartridge.ts'
import { prepareDocument, validateDocument } from '../../web/model/document.ts'
import { observerBindings } from '../../web/model/runtime.ts'

export function workshopRom() {
  const code = []
  function store(address, value) {
    code.push(0xa9, value, 0x8d, address & 255, address >> 8) // LDA #value; STA absolute
  }
  function expectByte(address, value) {
    // LDA absolute; CMP immediate; BNE back to itself on failure.
    code.push(0xad, address & 255, address >> 8, 0xc9, value, 0xd0, 0xfe)
  }
  store(0x0a00, 0xa5)
  expectByte(0x0200, 0xa5)
  store(0x02ff, 0x5a)
  store(0x2003, 0)
  store(0x4014, 2)
  // OAMADDR wraps after 256 writes. Read the first and last transferred byte.
  expectByte(0x2004, 0xa5)
  store(0x2003, 0xff)
  expectByte(0x2004, 0x5a)
  store(0x2006, 0x3f)
  store(0x2006, 0)
  store(0x2007, 0x30)
  store(0x4015, 1)
  store(0x4000, 0xbf)
  store(0x4002, 0x40)
  store(0x4003, 8)
  const loop = 0x8000 + code.length
  code.push(0x4c, loop & 255, loop >> 8)
  const bytes = new Uint8Array(16 + 32768 + 8192)
  bytes.set([0x4e, 0x45, 0x53, 0x1a, 2, 1, 1]) // iNES 1.0, NROM, vertical mirroring
  bytes.set(code, 16)
  bytes.set([0, 0x80], 16 + 0x7ffc)
  return bytes
}

function namedNode(board, kind, label) {
  const matches = board.nodes.filter(node => node.kind === kind && node.label === label)
  if (matches.length !== 1) throw Error('Give exactly one top-level ' + kind + ' the label "' + label + '".')
  return matches[0]
}

export function workshopSocket(board, label) {
  return namedNode(board, 'ROM', label)
}

function checkFirstProgram(rawBoard) {
  const { document, circuit } = prepareDocument(rawBoard)
  const inspect = namedNode(document, 'Switch', 'Inspect RAM').id
  const data = namedNode(document, 'Probe', 'bus.cpuData')
  const cpuSignals = ['cpu.addr', 'cpu.write', 'cpu.dataOut']
  const probes = [data, ...document.nodes.filter(n => n.kind === 'Probe' && cpuSignals.includes(n.label))]
  const sim = compileNetlist(circuit, probes.map(p => ({ node: p.id, pin: 0 })), [inspect])
  sim.setInput(inspect, 1)
  if (sim.read(0) === 0x2a) throw Error('RAM $0010 already contains $2A at reset. Clear the initial value before testing the write.')
  sim.setInput(inspect, 0)
  const hex = (value, digits) => '$' + value.toString(16).toUpperCase().padStart(digits, '0')
  for (const [address, byte, write = 0] of [
    [0xfffc, 0], [0xfffd, 0x80], [0x8000, 0xa9], [0x8001, 0x2a], [0x8002, 0x85], [0x8003, 0x10],
    [0x0010, 0x2a, 1],
  ]) {
    const expected = { 'cpu.addr': address, 'cpu.write': write, [write ? 'cpu.dataOut' : 'bus.cpuData']: byte }
    const actual = sim.readAll()
    for (const [i, { label, width }] of probes.entries()) {
      const value = expected[label]
      if (value !== undefined && actual[i] !== value) {
        const digits = Math.ceil(width / 4)
        throw Error('At the ' + (write ? 'write' : 'read') + ' to ' + hex(address, 4) + ', expected ' +
          label + ' = ' + hex(value, digits) + ', got ' + hex(actual[i], digits) +
          '. Check the probe connection, saved PRG contents and CPU bus.')
      }
    }
    sim.step(1)
  }
  sim.setInput(inspect, 1)
  const ram = sim.read(0)
  if (ram !== 0x2a) throw Error('Expected RAM $0010 = $2A after the seventh rising edge. Check cpu.write, cpu.dataOut, RAM WE and the inspection MUX.')
  return { ram }
}

export function checkWorkshopBoard(rawBoard, stage = 'full') {
  if (stage === 'ram') return checkFirstProgram(rawBoard)
  if (stage !== 'full' && stage !== 'video') throw Error('Choose the ram, video or full workshop checkpoint.')
  const sound = stage === 'full'
  const image = readRomImage('white-tone.nes', workshopRom())
  const board = validateDocument(rawBoard)
  const prg = workshopSocket(board, 'PRG ROM'), chr = workshopSocket(board, 'CHR ROM')
  const loaded = importRomImage(board, image, prg.id, chr.id)
  const { document, circuit, wireSources } = prepareDocument(loaded)
  if (!document.runtime?.display) throw Error('Configure Pixel display on the main board, click Apply, and Save again.')
  if (sound && !document.runtime.audio) throw Error('Configure Speaker on the main board, click Apply, and Save again.')
  const { display, audio, bus } = document.runtime
  const io = observerBindings({ display, audio: sound ? audio : undefined, bus }, wireSources)
  const sim = compileNetlist(circuit, [], [], io)
  // Capture the reset and RAM access before the 256-entry trace buffer wraps.
  sim.step(96)
  if (io.bus) {
    const trace = sim.takeTrace()
    const transaction = (address, rw, data) => trace.some(row =>
      parseInt(row.address, 2) === address && row.rw === rw && parseInt(row.data, 2) === data)
    if (!transaction(0x0a00, '0', 0xa5) || !transaction(0x0200, '1', 0xa5))
      throw Error('RAM check failed. Trace should show W $0A00 = $A5 then R $0200 = $A5. Inspect reset, CPU, RAM mirroring and Bus trace pins.')
  }
  const frameCycles = 341 * 262
  sim.step(frameCycles)
  sim.step(frameCycles, false, sound)
  const frame = sim.takeFrame()
  if (sim.frames() < 2 || !frame || !frame.every(pixel => pixel === 0xffffff))
    throw Error('Expected a white frame. Check the RAM mirror, DMA stall and OAM reads ($2004 = $A5 then $5A), then palette writes and display pins.')
  if (!sound) return { frames: sim.frames() }
  const samples = sim.takeAudio()
  // One sample per 112 dots. Pulse 1 toggles every 4 sequencer steps,
  // each taking (timer + 1) * 2 CPU ticks, or 4 * 65 * 2 * 3 dots per toggle.
  const transitions = samples.reduce((count, value, i) => count + Number(i > 0 && value !== samples[i - 1]), 0)
  if (samples.length < Math.floor(frameCycles / 112) || samples.length > Math.ceil(frameCycles / 112) ||
      transitions < 57 || transitions > 58)
    throw Error('Expected a repeating pulse at about 1.72 kHz. Check APU writes, sample and sampleClock (one sample per 112 dots).')
  if (!samples.every(value => value === 65 || value === 103))
    throw Error('Expected mixer levels 65 and 103. Check the pulse mixer table and the Speaker audio sample connection.')
  return { frames: sim.frames(), samples: samples.length }
}

if (import.meta.main) {
  const [command, path, ...extra] = process.argv.slice(2)
  try {
    if (!path || extra.length || !['rom', 'check-ram', 'check-video', 'check'].includes(command))
      throw Error('Use: node scripts/nes/workshop.mjs rom OUTPUT.nes | check-ram SAVED-BOARD.logic.json | check-video SAVED-BOARD.logic.json | check SAVED-BOARD.logic.json')
    if (command === 'rom') {
      await writeFile(path, workshopRom())
      console.log('Wrote white-screen and pulse-tone NROM to ' + path)
    } else {
      const board = JSON.parse(await readFile(path, 'utf8'))
      const stage = { 'check-ram': 'ram', 'check-video': 'video', check: 'full' }[command]
      const result = checkWorkshopBoard(board, stage)
      const prefix = path + ' (' + board.name + ') passed: '
      if (stage === 'ram') console.log(prefix + 'saved PRG executed, RAM $0010 = $2A after the seventh rising edge.')
      else console.log(prefix + 'RAM mirror $0A00/$0200, DMA to OAM, white frame (' + result.frames + ' frames)' +
        (result.samples ? ', pulse tone (' + result.samples + ' PCM samples in the last frame interval).' : '.'))
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
