import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Sheet } from '../scripts/nes/sheet.mjs'
import { prepareDocument, validateDocument } from '../web/model/document.ts'
import { interfacePorts } from '../web/model/subcircuits.ts'
import { initSync, Simulator } from '../web/pkg/logic_engine.js'

initSync({ module: readFileSync(new URL('../web/pkg/logic_engine_bg.wasm', import.meta.url)) })

// With a file, exercise only that drawing. With no arguments, run the complete
// suite, including the public interfaces of the reference's individual sheets.
export function runChipChecks(reference, whole, sheets) {
  const args = process.argv.slice(2)
  const stage = args[0]?.startsWith('--') ? args.shift().slice(2) : undefined
  if (args.length > 1 || (stage !== undefined && !Object.hasOwn(sheets, stage))) {
    throw Error('Choose a sheet (' + Object.keys(sheets).map(name => '--' + name).join(', ') +
      ') followed by an optional part file, or supply just the complete part file.')
  }
  const file = args[0]
  const source = file ? JSON.parse(readFileSync(file, 'utf8')) : reference()
  if (!stage) {
    whole(source)
    if (file) return
  }
  const names = stage ? [stage] : Object.keys(sheets)
  for (const name of names) {
    const [path, check] = sheets[name]
    // IDs in path are consulted only on the generated reference.
    const part = file ? source : path.reduce((doc, id) => doc.parts.find(p => p.id === id).circuit, source)
    check(part)
    console.log(name + ' passed · ' + (file ?? 'reference'))
  }
}

export function chipBench(source, inputs, outputs, connect = () => ({})) {
  const chip = validateDocument(source)
  const clocks = chip.nodes.filter(n => n.kind === 'Clock')
  const clock = clocks.find(n => n.label === 'clk') ?? (clocks.length === 1 ? clocks[0] : undefined)
  if (clock && !chip.nodes.some(n => n.kind === 'Input' && n.label === 'clk')) {
    // A standalone lab has its Clock where the reusable part exposes clk.
    clock.kind = 'Input'
    clock.label = 'clk'
    clock.value = '0'
  }
  const ports = interfacePorts(chip)
  const b = new Sheet('Test bench')
  b.doc.parts = [{ id: 'device', circuit: chip }]
  const device = b.node('device', 'Subcircuit', 1, { partId: 'device' })
  function pin(side, label, width) {
    const index = ports[side].findIndex(p => p.label === label)
    assert.ok(index >= 0, `Missing ${side === 'in' ? 'Input' : 'Output'} "${label}" on ${chip.name}`)
    assert.equal(ports[side][index].width, width, `Width of ${label} on ${chip.name}`)
    return index
  }
  const signals = {}
  for (const [label, width] of Object.entries(outputs)) {
    signals[label] = b.pin(device, pin('out', label, width), width)
    b.output(label, signals[label])
  }
  const peripherals = connect(b, signals)
  for (const [label, width] of Object.entries(inputs)) {
    const source = peripherals[label] ?? (label === 'clk' ? b.node('clk', 'Clock', 1) : b.input(label, width))
    b.wire(source, device, pin('in', label, width))
  }
  const sim = new Simulator(JSON.stringify(prepareDocument(b.doc).circuit))
  const values = {}
  let edges = 0
  function settle() {
    assert.equal(JSON.parse(sim.advance(10_000_000)).status, 'stable')
    Object.assign(values, JSON.parse(sim.take_changes()))
  }
  function advance(count) {
    for (let remaining = count; remaining > 0;) {
      const report = JSON.parse(sim.run_edges(remaining, 10_000_000))
      assert.ok(report.edgesAdvanced > 0, 'test bench clock advances')
      remaining -= report.edgesAdvanced
      edges += report.edgesAdvanced
    }
    settle()
  }
  settle()
  return {
    get cycles() { return edges / 2 },
    settle, advance,
    cycle(count = 1) { advance(2 * count) },
    input(label, number) { sim.set_input(label, number.toString(2).padStart(inputs[label], '0')) },
    value(label) {
      const word = values[label]?.[0]
      assert.match(word ?? '', /^[01]+$/, `${label} at edge ${edges} must have a binary value`)
      return parseInt(word, 2)
    },
    close() { sim.free() },
  }
}
