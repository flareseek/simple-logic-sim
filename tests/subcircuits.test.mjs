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

test('an internal Switch drives each placed instance without adding an input port', () => {
  const part = circuit('Switched output', [node('sw', 'Switch', 1, { value: '1' }), node('Y', 'Output')], [wire('sw', 'Y')])
  const host = circuit('Board', [instance('a', 'part'), instance('b', 'part'), node('qa', 'Output'), node('qb', 'Output')],
    [wire('a', 'qa'), wire('b', 'qb')], [{ id: 'part', circuit: part }])
  const { document, circuit: flat } = prepareDocument(host)
  assert.deepEqual(pinWidths(document.nodes[0], 'to'), [])
  assert.deepEqual(pinWidths(document.nodes[0], 'from'), [1])
  const drivers = ['qa', 'qb'].map(sink => flat.wires.find(w => w.to.node === sink).from.node)
  assert.notEqual(drivers[0], drivers[1])
  for (const id of drivers) {
    assert.deepEqual(flat.nodes.find(n => n.id === id), { id, kind: 'Input', width: 1, value: '1' })
  }
  assert.deepEqual(JSON.parse(JSON.stringify(document)), host)
})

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

test('renaming or appending a port shares the parent wiring across edit history', async () => {
  const { partPorts, replacePartDefinition } = await import('../web/model.ts')
  const source = circuit('Cell', [node('A', 'Input'), node('Q', 'Output')], [wire('A', 'Q')])
  const host = validateDocument({ ...circuit('Board', [node('in', 'Input'), instance('unit', 'cell')],
    [wire('in', 'unit')], [{ id: 'cell', circuit: source }]),
    runtime: { trigger: { signal: { node: 'unit', pin: 0 }, edge: 'rising' } } })
  const renamed = [{ ...source.nodes[0], label: 'Data' }, source.nodes[1]]
  for (const nodes of [renamed, [...renamed, node('E', 'Input')]]) {
    const updated = replacePartDefinition(host, 'cell', { ...source, nodes })
    assert.deepEqual(updated.nodes[1][partPorts].in.map(p => p.label), nodes.filter(n => n.kind === 'Input').map(n => n.label))
    assert.equal(updated.wires, host.wires)
    assert.equal(updated.runtime, host.runtime)
  }
})

test('removing a definition deletes its local instances, wires and dependent runtime bindings', async () => {
  const { removePartDefinition } = await import('../web/model.ts')
  const raw = circuit('Board', [node('cell', 'Input', 8), instance('a', 'cell'), instance('b', 'cell'),
    instance('keep', 'wrap'), node('sink', 'Output', 8), node('clock', 'Clock')], [
    wire('cell', 'a'), wire('a', 'b'), wire('b', 'sink'), wire('cell', 'keep'),
  ], [{ id: 'cell', circuit: cell }, { id: 'wrap', circuit: wrapped }])
  const address = { node: 'a', pin: 0 }, data = { node: 'cell', pin: 0 }, clock = { node: 'clock', pin: 0 }
  const trigger = { signal: { node: 'keep', pin: 0 }, edge: 'change' }
  raw.runtime = { bus: { address, data, rw: clock }, breakpoint: { address: '00000000' }, controller: 'cell', trigger }
  const before = validateDocument(raw)
  const after = removePartDefinition(before, 'cell')
  assert.deepEqual(after.nodes.map(n => n.id), ['cell', 'keep', 'sink', 'clock'])
  assert.deepEqual(after.wires, [wire('cell', 'keep')])
  assert.deepEqual(after.parts.map(p => p.id), ['wrap'])
  assert.equal(after.parts[0], before.parts[1], 'an unrelated nested library can still use the same definition ID')
  assert.deepEqual(after.runtime, { controller: 'cell', trigger })
  assert.deepEqual(JSON.parse(JSON.stringify(before)), raw)
  assert.doesNotThrow(() => prepareDocument(JSON.parse(JSON.stringify(after))))
  assert.deepEqual(removePartDefinition(raw, 'cell').runtime, after.runtime,
    'retained output bindings depend on component IDs even before a file is prepared')
  const display = { pixel: address, strobe: clock, frame: clock }
  assert.equal(removePartDefinition({ ...before, runtime: { display, trigger: { signal: address, edge: 'change' } } }, 'cell').runtime, undefined)
})

test('removing an unplaced nested draft changes only its owning library', async () => {
  const { removePartDefinition, replaceSheet, sheetAt } = await import('../web/model.ts')
  const draft = { id: 'draft', circuit: circuit('Draft', []) }
  const owner = { id: 'owner', circuit: circuit('Owner', [], [], [draft]) }
  const root = validateDocument(circuit('Root', [], [], [owner, draft]))
  const childPath = [{ part: 'owner' }], child = sheetAt(root, childPath)
  const next = removePartDefinition(child, 'draft')
  assert.equal(next.nodes, child.nodes)
  assert.equal(next.wires, child.wires)
  assert.equal(next.parts, undefined)
  assert.equal(removePartDefinition(next, 'draft'), next)
  const updated = replaceSheet(root, childPath, next)
  assert.equal(sheetAt(updated, [...childPath, { part: 'draft' }]), undefined)
  assert.equal(sheetAt(updated, [{ part: 'draft' }]), root.parts[1].circuit)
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
  const box = 'box"\n', gate = 'raw\\tail'
  const name = '@part:' + JSON.stringify([box, gate])
  const part = circuit('Private', [node('i', 'Input', 4), node(gate, 'NOT', 4), node('t', 'Tunnel', 4, { label: 'bus' }),
    node('r', 'Tunnel', 4, { label: 'bus' }), node('o', 'Output', 4)], [wire('i', gate), wire(gate, 't'), wire('r', 'o')])
  const raw = circuit('Board', [node(name, 'Input', 4), node('root tunnel', 'Tunnel', 4, { label: '@part:' + JSON.stringify([box, 'bus']) }),
    instance(box, 'part'), node('result', 'Output', 4)], [wire(name, box), wire(box, 'result')], [{ id: 'part', circuit: part }])
  const flat = topology(raw)
  assert.equal(new Set(flat.nodes.map(n => n.id)).size, flat.nodes.length)
  const result = flat.wires.find(w => w.to.node === 'result').from
  const not = flat.nodes.find(n => n.kind === 'NOT')
  assert.equal(not.id, '#' + name)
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
  const { observerBindings } = await import('../web/model/runtime.ts')
  const source = circuit('Video', [node('Color', 'Output', 8), node('Pixel', 'Output'), node('Frame', 'Output')])
  const port = pin => ({ node: 'ppu', pin })
  const runtime = { display: { pixel: port(0), strobe: port(1), frame: port(2) },
    audio: { sample: port(0), clock: port(2) },
    bus: { address: port(0), data: port(0), rw: port(2), strobe: port(1) },
    trigger: { signal: port(2), edge: 'rising' }, breakpoint: { address: '00000000' } }
  const host = validateDocument({ ...circuit('Board', [instance('ppu', 'ppu')], [], [{ id: 'ppu', circuit: source }]), runtime })
  const updated = replacePartDefinition(host, 'ppu', { ...source, nodes: [...source.nodes].reverse() })
  assert.deepEqual(updated.runtime, { display: { pixel: port(2), strobe: port(1), frame: port(0) },
    audio: { sample: port(2), clock: port(0) },
    bus: { address: port(2), data: port(2), rw: port(0), strobe: port(1) },
    trigger: { signal: port(0), edge: 'rising' }, breakpoint: runtime.breakpoint })
  const prepared = prepareDocument(updated)
  const audio = observerBindings(updated.runtime, prepared.wireSources).audio
  assert.deepEqual([audio.sample, audio.clock].map(endpoint =>
    prepared.circuit.nodes.find(node => node.id === endpoint.node).width), [8, 1])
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

test('editing a nested sheet replaces the shared definition and protects parent connections', async () => {
  const { sheetAt, replaceSheet } = await import('../web/model.ts')
  const { document: board } = prepareDocument(circuit('Board', [instance('left', 'wrap'), instance('right', 'wrap')],
    [], [{ id: 'wrap', circuit: wrapped }]))
  const path = ['left', 'inner']
  const original = sheetAt(board, path)
  assert.equal(original.name, cell.name)
  assert.equal(sheetAt(board, ['left', 'missing']), undefined)
  assert.equal(replaceSheet(board, path, original), board)
  const renamed = { ...original, nodes: original.nodes.map(n => n.id === 'Data' ? { ...n, label: 'Payload' } : n) }
  const changed = replaceSheet(board, path, renamed)
  assert.equal(sheetAt(changed, ['right', 'inner']), renamed)
  assert.equal(sheetAt(board, ['right', 'inner']), original)
  const moved = { ...original, nodes: original.nodes.map(n => n.id === 'Memory' ? { ...n, x: n.x + 24 } : n) }
  const layoutEdit = replaceSheet(board, path, moved)
  assert.equal(layoutEdit.nodes, board.nodes, 'layout edits do not recreate the parent instances')
  assert.equal(sheetAt(layoutEdit, ['left']).wires, sheetAt(board, ['left']).wires)
  assert.throws(() => replaceSheet(board, path, { ...original, nodes: original.nodes.filter(n => n.id !== 'Data') }), /disconnect/i)
  assert.throws(() => replaceSheet(board, ['left', 'missing'], original), /instance|sheet/i)
})

test('live sheet readings follow the selected instance through transparent ports and preserve independent signals', async () => {
  const { sheetSignals } = await import('../web/model.ts')
  const leaf = circuit('Tapped gate', [node('A', 'Input', 4), node('local', 'NOT', 4), node('out', 'Output', 4),
    node('open', 'Output', 4)], [wire('A', 'local'), wire('local', 'out')])
  const outer = circuit('Outer', [node('local', 'Input', 4), instance('child', 'leaf'), node('exit', 'Output', 4),
    node('tap', 'Probe', 4)], [wire('local', 'child'), wire('child', 'exit'), wire('child', 'tap')], [{ id: 'leaf', circuit: leaf }])
  const collision = '@part:' + JSON.stringify(['one', 'child', 'local'])
  const { document, circuit: flat, wireSources } = prepareDocument(circuit('Board', [node('local', 'Input', 4),
    node(collision, 'Input', 4), instance('one', 'outer'), instance('two', 'outer')],
  [wire('local', 'one'), wire(collision, 'two')], [{ id: 'outer', circuit: outer }]))
  const gates = flat.nodes.filter(n => n.kind === 'NOT')
  const values = Object.fromEntries(flat.nodes.map(n => [n.id, [n.value ?? 'XXXX']]))
  Object.assign(values, { local: ['Z101'], [collision]: ['0011'], [gates[0].id]: ['X010'], [gates[1].id]: ['1100'] })
  function read(path, node, pin, side) {
    const sheet = sheetSignals(document, path, wireSources)
    const source = sheet.wireSources.get(terminalKey({ node, pin }, side)) ?? { node, pin }
    return sheet.project(values, []).values[source.node]?.[source.pin]
  }
  const loops = [collision, gates[1].id, gates[0].id]
  const inner = sheetSignals(document, ['one', 'child'], wireSources).project(values, loops)
  assert.equal(inner.values.A[0], 'Z101')
  assert.equal(inner.values.local[0], 'X010')
  assert.equal(inner.values.out[0], 'X010')
  assert.equal(inner.values.open[0], 'XXXX')
  assert.deepEqual(inner.loopNodes, ['local'])
  const outerSheet = sheetSignals(document, ['one'], wireSources)
  const parent = outerSheet.project(values, loops)
  assert.deepEqual(Object.keys(outerSheet.changes({ [gates[1].id]: ['1011'] }, values)), [])
  const change = { [gates[0].id]: ['1001'] }
  const edited = outerSheet.changes(change, { ...values, ...change })
  assert.deepEqual(edited.child, ['1001', 'XXXX'])
  assert.deepEqual(edited.exit, ['1001'])
  assert.equal(edited.local, undefined, 'the untouched input is not repainted')
  assert.deepEqual(outerSheet.loopNodes(loops), ['child'])
  assert.equal(parent.values.local[0], 'Z101')
  assert.equal(parent.values.child[0], 'X010')
  assert.deepEqual(parent.loopNodes, ['child'])
  assert.equal(read(['two'], 'child', 0, 'in'), '0011')
  assert.equal(read(['two'], 'child', 0, 'out'), '1100')
  assert.equal(read(['two'], 'child', 1, 'out'), 'XXXX')
  assert.equal(read(['two', 'child'], 'local', 0, 'in'), '0011')
})

test('sheet wire readings distinguish a shared bus from individual drivers and a literal local ID', async () => {
  const { sheetSignals } = await import('../web/model.ts')
  const local = circuit('Shared', [node('A', 'Input'), node('B', 'Input'), node('drive', 'Buffer'),
    node('@signal:0', 'Probe'), node('__proto__', 'Output')], [wire('A', 'drive'),
    wire('drive', '__proto__'), wire('B', '__proto__'), wire('drive', '@signal:0')])
  const { document, circuit: flat, wireSources } = prepareDocument(circuit('Root', [node('a', 'Input'), node('b', 'Input'),
    instance('u', 'shared')], [wire('a', 'u'), wire('b', 'u', 0, 1)], [{ id: 'shared', circuit: local }]))
  const drive = flat.nodes.find(n => n.kind === 'Buffer').id
  const bus = flat.nodes.find(n => n.kind === 'Resolved Net').id
  const sheet = sheetSignals(document, ['u'], wireSources)
  const projected = sheet.project({ a: ['0'], b: ['1'], [drive]: ['0'], [bus]: ['X'] }, [drive, bus])
  assert.equal(projected.values.drive[0], '0')
  const wireSource = sheet.wireSources.get(terminalKey({ node: 'drive', pin: 0 }, 'out'))
  assert.notEqual(wireSource.node, '@signal:0')
  assert.equal(projected.values[wireSource.node][wireSource.pin], 'X')
  assert.equal(projected.values.__proto__[0], 'X')
  assert.ok(projected.loopNodes.includes('drive'))
})

test('a sheet edit cannot save a library that exceeds the file depth limit when reopened', async () => {
  const { replaceSheet, sheetAt } = await import('../web/model.ts')
  const seed = circuit('Leaf', [node('out', 'Output')])
  const embed = child => ({ ...seed, parts: [{ id: 'spare', circuit: child }] })
  let chain = seed
  for (let i = 0; i < 63; i++) chain = embed(chain)
  const atLimit = validateDocument(embed(chain))
  assert.throws(() => replaceSheet(seed, [], embed(atLimit)), /64 levels/)
  const board = validateDocument(circuit('Root', [instance('u', 'unit')], [], [{ id: 'unit', circuit: seed }]))
  assert.throws(() => replaceSheet(board, ['u'], embed(chain)), /64 levels/)
  assert.equal(sheetAt(board, ['u']).parts, undefined)
  const valid = replaceSheet(board, ['u'], chain)
  assert.deepEqual(JSON.parse(JSON.stringify(validateDocument(valid))), JSON.parse(JSON.stringify(valid)))
})

test('unplaced drafts are saved and edited with their owning sheet, including empty nested drafts', async () => {
  const { replaceSheet, sheetAt, sheetInstancePath, sheetNames, sameSheetPath, instantiatePart } = await import('../web/model.ts')
  const leaf = circuit('Unfinished', [])
  const owner = circuit('CPU', [], [], [{ id: 'leaf', circuit: leaf }])
  // Library and node IDs live in separate namespaces and can contain literal path-like syntax.
  const id = '{"part":"cpu"}'
  const part = { id, circuit: owner }
  const placed = { id: 'finished', circuit: circuit('Other', [node('Y', 'Output')]) }
  const initial = circuit('NES', [instance(id, 'finished')], [], [part, placed])
  const board = prepareDocument(initial).document
  const path = [{ part: id }, { part: 'leaf' }]
  assert.deepEqual(JSON.parse(JSON.stringify(board)), initial)
  assert.equal(sheetAt(board, [id]).name, 'Other')
  assert.equal(sheetAt(board, [{ part: id }]).name, 'CPU')
  assert.equal(sameSheetPath([id], [{ part: id }]), false)
  assert.equal(sameSheetPath(path, JSON.parse(JSON.stringify(path))), true)
  assert.deepEqual(sheetNames(board, path), ['NES', 'CPU', 'Unfinished'])
  assert.equal(sheetInstancePath(board, path), undefined)
  assert.deepEqual(sheetInstancePath(board, []), [])
  assert.throws(() => instantiatePart(part, 'u', { x: 0, y: 0 }), /port|Input or Output/i)

  const edited = circuit('Unfinished', [node('gate', 'NOT')])
  const saved = replaceSheet(board, path, edited)
  const reopened = prepareDocument(JSON.parse(JSON.stringify(saved))).document
  assert.deepEqual(sheetAt(reopened, path), edited)
  assert.equal(sheetAt(board, path).nodes.length, 0)
  assert.throws(() => replaceSheet(reopened, [{ part: 'missing' }], edited), /missing|sheet|definition/i)
  assert.equal(sheetNames(reopened, [{ part: 'missing' }]), undefined)
  assert.equal(sheetInstancePath(reopened, [{ part: 'missing' }]), undefined)
})

test('definition paths follow shared edits and bind to placed instances at each level', async () => {
  const { replaceSheet, sheetAt, sheetDefinitionPath, sheetInstancePath, sheetNames } = await import('../web/model.ts')
  const board = validateDocument(circuit('Board', [
    instance('first', 'wrap'), instance('second', 'wrap'), node('source', 'Input', 8),
  ], [wire('source', 'first')], [{ id: 'wrap', circuit: wrapped }]))
  const path = [{ part: 'wrap' }, { part: 'cell' }]
  assert.deepEqual(sheetDefinitionPath(board, ['first', 'inner']), path)
  assert.deepEqual(sheetDefinitionPath(board, ['second', { part: 'cell' }]), path)
  // Pasting a part into a different library can reuse its immutable circuit.
  // Its owner address must still distinguish subsequent independent edits.
  const withCopy = { ...board, parts: [...board.parts, board.parts[0].circuit.parts[0]] }
  const copiedPath = [{ part: 'cell' }]
  assert.equal(sheetAt(withCopy, copiedPath), sheetAt(withCopy, path))
  assert.notDeepEqual(sheetDefinitionPath(withCopy, copiedPath), sheetDefinitionPath(withCopy, path))
  assert.deepEqual(sheetInstancePath(board, path), ['first', 'inner'])
  assert.deepEqual(sheetInstancePath(board, ['second', { part: 'cell' }]), ['second', 'inner'])
  assert.deepEqual(sheetNames(board, ['second', { part: 'cell' }]), ['Board', 'second', 'Bus register'])
  assert.deepEqual(sheetNames(board, [{ part: 'wrap' }, 'inner']), ['Board', 'Wrapped', 'inner'])
  const original = sheetAt(board, path)
  const renamed = { ...original, name: 'Storage' }
  const updated = replaceSheet(board, path, renamed)
  assert.equal(sheetAt(updated, ['first', 'inner']), renamed)
  assert.equal(sheetAt(updated, ['second', { part: 'cell' }]), renamed)
  assert.throws(() => replaceSheet(board, path, circuit('Bad', [])), /port|Input or Output/i)
  assert.throws(() => replaceSheet(board, path, { ...original, nodes: original.nodes.filter(n => n.id !== 'Data') }), /disconnect/i)
})

test('sheet input IDs cover all placements of the edited definition and respect reserved root IDs', async () => {
  const { sheetInputIds } = await import('../web/model.ts')
  const toggle = circuit('Toggle', [node('sw', 'Switch', 1, { value: '1' }), node('Y', 'Output')], [wire('sw', 'Y')])
  const leaf = { id: 'cell', circuit: toggle }
  const pair = circuit('Pair', [instance('left', 'cell'), instance('right', 'cell'), node('Y', 'Output')],
    [wire('left', 'Y')], [leaf, { id: 'spare', circuit: toggle }])
  const collision = '@part:["a","left","sw"]'
  const board = circuit('Board', [
    node(collision, 'Input'), node('#' + collision, 'Input'), instance('a', 'pair'), instance('b', 'pair'), instance('unrelated', 'cell'),
  ], [], [{ id: 'pair', circuit: pair }, leaf, { id: 'unused', circuit: pair }])
  const expected = ['##' + collision, '@part:["a","right","sw"]', '@part:["b","left","sw"]', '@part:["b","right","sw"]']
  assert.deepEqual(sheetInputIds(board, ['b', 'left'], 'sw'), expected)
  assert.deepEqual(sheetInputIds(board, [{ part: 'pair' }, { part: 'cell' }], 'sw'), expected)
  assert.deepEqual(sheetInputIds(board, ['unrelated'], 'sw'), ['@part:["unrelated","sw"]'])
  assert.deepEqual(sheetInputIds(board, [], collision), [collision])
  assert.deepEqual(sheetInputIds(board, ['a', { part: 'spare' }], 'sw'), [])
  assert.deepEqual(sheetInputIds(board, [{ part: 'unused' }, 'left'], 'sw'), [])
})
