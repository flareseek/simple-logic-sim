import assert from 'node:assert/strict'
import test from 'node:test'
import { pinWidths, prepareDocument, terminalKey, topology, validateDocument } from '../web/model.ts'

const node = (id, kind, width = 1, props = {}) => ({
  id, kind, label: id, width, x: 0, y: 0, ...(kind === 'Input' && { value: '0'.repeat(width) }), ...props,
})
const instance = (id, partId) => node(id, 'Subcircuit', 1, { partId })
const wire = (from, to, output = 0, input = 0) => ({ from: { node: from, pin: output }, to: { node: to, pin: input }, points: [] })
const circuit = (name, nodes, wires = [], parts) => ({ version: 1, name, nodes, wires, ...(parts && { parts }) })
const cell = circuit('Bus register', [
  node('Data', 'Input', 8), node('Clock', 'Input'), node('Enable', 'Input'), node('Clear', 'Input'), node('Memory', 'Register', 8),
  node('send', 'Tunnel', 8, { label: 'bus' }), node('receive', 'Tunnel', 8, { label: 'bus' }), node('Q', 'Output', 8),
], [wire('Data', 'Memory'), wire('Clock', 'Memory', 0, 1), wire('Enable', 'Memory', 0, 2), wire('Clear', 'Memory', 0, 3),
  wire('Memory', 'send'), wire('receive', 'Q')])
const wrapped = circuit('Wrapped', [node('D', 'Input', 8), instance('inner', 'cell'), node('Y', 'Output', 8)],
  [wire('D', 'inner'), wire('inner', 'Y')], [{ id: 'cell', circuit: cell }])

test('nested parts retain bus widths, scoped memories, scoped tunnels and per-instance output mappings', () => {
  const raw = circuit('Board', [node('A', 'Input', 8), instance('first', 'wrap'), instance('second', 'wrap'), node('Q', 'Output', 8)],
    [wire('A', 'first'), wire('first', 'second'), wire('second', 'Q')], [{ id: 'wrap', circuit: wrapped }])
  const { document, circuit: flat, wireSources } = prepareDocument(raw)
  assert.deepEqual(JSON.parse(JSON.stringify(document)), raw)
  assert.deepEqual(pinWidths(document.nodes[1], 'to'), [8])
  assert.deepEqual(pinWidths(document.nodes[1], 'from'), [8])
  assert.deepEqual(pinWidths(document.parts[0].circuit.nodes[1], 'to'), [8, 1, 1, 1])
  assert.deepEqual(topology(validateDocument(JSON.parse(JSON.stringify(document)))), flat)
  assert.equal(new Set(flat.nodes.map(n => n.id)).size, flat.nodes.length)
  assert.equal(flat.nodes.filter(n => n.kind === 'Register').length, 2)
  assert.equal(flat.nodes.filter(n => n.kind === 'Resolved Net').length, 0)
  assert(!flat.nodes.some(n => n.kind === 'Subcircuit' || n.kind === 'Tunnel'))
  const key = (id, side) => terminalKey({ node: id, pin: 0 }, side)
  assert.notDeepEqual(wireSources.get(key('first', 'out')), wireSources.get(key('second', 'out')))
  assert.deepEqual(wireSources.get(key('first', 'in')), { node: 'A', pin: 0 })
  assert.deepEqual(wireSources.get(key('Q', 'in')), wireSources.get(key('second', 'out')))
})

test('invalid part references, ports, libraries and external widths fail before the board is installed', () => {
  const board = (part, width = 8) => circuit('board', [node('stimulus', 'Input', width), instance('g', 'g')], [wire('stimulus', 'g')], [{ id: 'g', circuit: part }])
  assert.throws(() => prepareDocument(board(wrapped, 1)), /width/i)
  assert.throws(() => validateDocument(circuit('missing', [instance('a', 'absent')])), /subcircuit|definition/i)
  assert.throws(() => validateDocument(board(circuit('unnamed', [node('a', 'Input', 8, { label: ' ' })]))), /name|label/i)
  assert.throws(() => validateDocument(board(circuit('duplicate', [node('a', 'Input', 8), node('b', 'Input', 8, { label: 'a' })]))), /name|label/i)
  assert.throws(() => validateDocument(board(circuit('empty', [node('n', 'NOT')]))), /port|input|output/i)
  const duplicate = board(wrapped)
  duplicate.parts.push(duplicate.parts[0])
  assert.throws(() => validateDocument(duplicate), /unique|duplicate/i)
})

test('updating a definition preserves wires by source port ID and rejects removal of a connected pin', async () => {
  const { replacePartDefinition } = await import('../web/model/subcircuits.ts')
  const original = circuit('Pass', [node('A', 'Input', 8), node('B', 'Input'), node('Y', 'Output', 8)], [wire('A', 'Y')])
  const host = validateDocument(circuit('Board', [node('N', 'Input', 8), instance('one', 'unit'), instance('two', 'unit')],
    [wire('N', 'one'), wire('N', 'two')], [{ id: 'unit', circuit: original }]))
  const reordered = { ...original, nodes: [original.nodes[1], { ...original.nodes[0], label: 'Address' }, original.nodes[2]] }
  const updated = prepareDocument(replacePartDefinition(host, 'unit', reordered)).document
  assert.deepEqual(updated.wires.map(w => w.to.pin), [1, 1])
  assert.deepEqual(pinWidths(updated.nodes[1], 'to'), [1, 8])
  assert.throws(() => replacePartDefinition(host, 'unit', circuit('Changed', [node('B', 'Input')])), /disconnect/i)
  assert.equal(host.wires[0].to.pin, 0)
})

test('part boundaries are transparent to clock waves, four-state bus values and combinational feedback', () => {
  const pass = circuit('Wire', [node('A', 'Input', 4), node('Y', 'Output', 4)], [wire('A', 'Y')])
  const host = circuit('Board', [node('word', 'Input', 4, { value: 'ZX01' }), instance('p', 'alias'), node('sink', 'Output', 4)],
    [wire('word', 'p'), wire('p', 'sink')], [{ id: 'alias', circuit: pass }])
  const flat = prepareDocument(host)
  assert.deepEqual(flat.circuit.nodes.map(n => n.id), ['word', 'sink'])
  assert.deepEqual(flat.circuit.wires, [{ from: { node: 'word', pin: 0 }, to: { node: 'sink', pin: 0 } }])
  assert.deepEqual(flat.wireSources.get(terminalKey({ node: 'p', pin: 0 }, 'out')), { node: 'word', pin: 0 })
  for (const wires of [[wire('p', 'sink')], [wire('p', 'p'), wire('p', 'sink')]]) {
    const floating = prepareDocument({ ...host, wires }).circuit
    const source = floating.wires.find(w => w.to.node === 'sink').from.node
    assert.equal(floating.nodes.find(n => n.id === source).value, 'XXXX')
  }
})

test('raw JSON compiles with a parent tunnel and IDs and labels that resemble scoped names', () => {
  const name = '@part:["box","raw"]'
  const part = circuit('Private', [node('i', 'Input', 4), node('raw', 'NOT', 4), node('t', 'Tunnel', 4, { label: 'bus' }),
    node('r', 'Tunnel', 4, { label: 'bus' }), node('o', 'Output', 4)], [wire('i', 'raw'), wire('raw', 't'), wire('r', 'o')])
  const raw = circuit('Board', [node(name, 'Input', 4), node('root tunnel', 'Tunnel', 4, { label: '@part:["box","bus"]' }),
    instance('box', 'part'), node('result', 'Output', 4)], [wire(name, 'box'), wire('box', 'result')], [{ id: 'part', circuit: part }])
  const flat = topology(raw)
  assert.equal(new Set(flat.nodes.map(n => n.id)).size, flat.nodes.length)
  const result = flat.wires.find(w => w.to.node === 'result').from
  const not = flat.nodes.find(n => n.kind === 'NOT')
  assert.equal(result.node, not.id)
  assert.notEqual(flat.wires.find(w => w.to.node === 'root tunnel').from.node, not.id)
})

test('expansion checks large repeated definitions before materializing their instances', () => {
  let nested = circuit('Seed', [node('y', 'Output')])
  for (let i = 0; i < 22; i++) {
    nested = circuit('Layer ' + i, [node('y', 'Output'), instance('left', 'part'), instance('right', 'part')], [],
      [{ id: 'part', circuit: nested }])
  }
  assert.throws(() => prepareDocument(nested), /expanded/i)
})

test('nested feedback highlights its outer instance and distinguishes a real top-level ID', async () => {
  const { visibleLoopNodes } = await import('../web/model/subcircuits.ts')
  const part = circuit('Feedback', [node('n', 'NOR'), node('output', 'Output')], [wire('n', 'n'), wire('n', 'output')])
  const reserved = '@part:["unit","n"]'
  const doc = circuit('Root', [node(reserved, 'Input'), instance('unit', 'f')], [], [{ id: 'f', circuit: part }])
  const flat = prepareDocument(doc).circuit
  const nestedGate = flat.nodes.find(n => n.kind === 'NOR').id
  assert.deepEqual(visibleLoopNodes(doc, [nestedGate, reserved, nestedGate]), ['unit', reserved])
  const unusual = '@part:quoted "word"'
  doc.nodes.push(node(unusual, 'Input'))
  const resolver = '@resolved:' + terminalKey({ node: unusual, pin: 0 }, 'out')
  assert.deepEqual(visibleLoopNodes(doc, [resolver]), [unusual])
})

test('runtime connections follow named subcircuit outputs when a definition is updated', async () => {
  const { replacePartDefinition } = await import('../web/model/subcircuits.ts')
  const source = circuit('Video', [node('Color', 'Output', 8), node('Pixel', 'Output'), node('Frame', 'Output')])
  const port = pin => ({ node: 'ppu', pin })
  const runtime = { display: { pixel: port(0), strobe: port(1), frame: port(2) },
    bus: { address: port(0), data: port(0), rw: port(2), strobe: port(1) },
    trigger: { signal: port(2), edge: 'rising' }, breakpoint: { address: '00000000' } }
  const host = validateDocument({ ...circuit('Board', [instance('ppu', 'ppu')], [], [{ id: 'ppu', circuit: source }]), runtime })
  const updated = replacePartDefinition(host, 'ppu', { ...source, nodes: [...source.nodes].reverse() })
  assert.deepEqual(updated.runtime, { display: { pixel: port(2), strobe: port(1), frame: port(0) },
    bus: { address: port(2), data: port(2), rw: port(0), strobe: port(1) },
    trigger: { signal: port(0), edge: 'rising' }, breakpoint: runtime.breakpoint })
  assert.throws(() => replacePartDefinition(host, 'ppu', { ...source, nodes: source.nodes.slice(1) }), /disconnect/i)
})

test('change triggers preserve four-state patterns and validate the selected pin width', async () => {
  const { observerBindings } = await import('../web/model/runtime.ts')
  const raw = circuit('Board', [node('Data', 'Input', 4), node('Tap', 'Probe')],
    [wire('Data', 'Tap')])
  const signal = { node: 'Tap', pin: 0 }
  const runtime = { trigger: { signal, edge: 'change', value: 'ZX10' } }
  const prepared = prepareDocument({ ...raw, runtime })
  assert.deepEqual(prepared.document.runtime, runtime)
  assert.deepEqual(observerBindings(runtime, prepared.wireSources).trigger, runtime.trigger)
  for (const patch of [{ edge: 'rising' }, { edge: 'either' }, { value: '10' }, { value: 'ABCD' }]) {
    assert.throws(() => validateDocument({ ...raw, runtime: { trigger: { ...runtime.trigger, ...patch } } }))
  }
  assert.equal(prepareDocument({ ...raw, runtime, wires: [] }, true).document.runtime, undefined)
})

test('shared buses keep their engine IDs separate from visible instance IDs', async () => {
  const { visibleLoopNodes } = await import('../web/model/subcircuits.ts')
  const occupied = '@resolved:' + terminalKey({ node: 'gate', pin: 0 }, 'out')
  const unused = circuit('Unused part', [node('out', 'Output')])
  const doc = circuit('Feedback bus', [node('gate', 'NAND'), node('z', 'Input', 1, { value: 'Z' }),
    node('enable', 'Input'), node('output', 'Output'), instance(occupied, 'unused'), instance('#' + occupied, 'unused')],
    [wire('gate', 'gate'), wire('z', 'gate'), wire('enable', 'gate', 0, 1), wire('gate', 'output')],
    [{ id: 'unused', circuit: unused }])
  const { circuit: compiled, wireSources } = prepareDocument(doc)
  const resolver = compiled.nodes.find(n => n.kind === 'Resolved Net')
  assert.deepEqual(visibleLoopNodes(doc, ['gate', resolver.id]), ['gate'])
  assert.deepEqual(wireSources.get(terminalKey({ node: 'output', pin: 0 }, 'in')), { node: resolver.id, pin: 0 })
})
