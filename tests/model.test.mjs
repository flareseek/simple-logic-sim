import test from 'node:test'
import assert from 'node:assert/strict'
import { validateDocument, normalizeValue, connectPins, moveComponents, pinWidths, resizeComponent, rotateComponents, topology } from '../web/model.ts'

const component = (id, kind, width = 1) => ({
  id,
  kind,
  width,
  x: 40,
  y: 36,
  label: id,
  ...(kind === 'Input' && { value: '0'.repeat(width) }),
})
const endpoint = (node, pin = 0) => ({ node, pin })
const circuit = () => ({
  version: 1,
  name: 'Experiment',
  nodes: [component('i', 'Input', 4), component('s', 'Splitter', 4), component('q', 'Output')],
  wires: [],
})

test('bus input retains unknown bits and the unsigned 32nd bit', () => {
  assert.equal(normalizeValue('0x80000000', 32), '1'.padEnd(32, '0'))
  assert.equal(normalizeValue('0b1x0', 4), '01X0')
  assert.equal(normalizeValue('0X01', 4), '0X01')
  assert.equal(normalizeValue('0xX2', 8), 'XXXX0010')
  assert.throws(() => normalizeValue('0x10', 4))
  assert.throws(() => normalizeValue('102', 4))
})
test('uppercase hexadecimal input accepts unambiguous digits and preserves binary unknown bits', () => {
  assert.equal(normalizeValue('0XFF', 8), '11111111')
  assert.equal(normalizeValue('0X' + 'A'.repeat(31) + 'X', 128), '1010'.repeat(31) + 'XXXX')
  assert.equal(normalizeValue('0X01', 4), '0X01')
  assert.throws(() => normalizeValue('0X1FF', 8), /width/i)
})
test('wide buses preserve bit 127 and partial unknowns through file and pin validation', () => {
  const value = normalizeValue('0x8' + '0'.repeat(15) + 'X' + 'F'.repeat(15), 128)
  assert.equal(value, '1' + '0'.repeat(63) + 'XXXX' + '1'.repeat(60))
  const doc = { ...circuit(), nodes: [
    { ...component('i', 'Input', 128), value }, component('s', 'Splitter', 128), component('j', 'Joiner', 128),
  ], wires: [] }
  doc.wires.push(connectPins(doc, endpoint('i'), endpoint('s'), []))
  doc.wires.push(connectPins(doc, endpoint('s', 127), endpoint('j', 127), []))
  assert.deepEqual(validateDocument(JSON.parse(JSON.stringify(doc))), doc)
  assert.throws(() => connectPins(doc, endpoint('s', 128), endpoint('j', 0), []), /pin/i)
  for (const width of [1, 32, 33, 63, 64, 65, 127, 128]) {
    assert.equal(validateDocument({ ...circuit(), nodes: [component('n', 'NOT', width)] }).nodes[0].width, width)
  }
  for (const width of [0, 64.5, 129]) {
    assert.throws(() => validateDocument({ ...circuit(), nodes: [component('n', 'NOT', width)] }), /width/i)
  }
})
test('round trip keeps routes and removes layout from engine topology', () => {
  const doc = circuit()
  doc.wires.push(connectPins(doc, endpoint('i'), endpoint('s'), [{ x: 80, y: 40 }]))
  doc.wires.push(connectPins(doc, endpoint('s', 3), endpoint('q'), []))
  assert.deepEqual(validateDocument(JSON.parse(JSON.stringify(doc))), doc)
  assert.deepEqual(topology(doc).wires[0], { from: endpoint('i'), to: endpoint('s') })
  assert.equal('x' in topology(doc).nodes[0], false)
})
test('a probe follows its source pin width across connections, file imports and source edits', () => {
  const doc = circuit()
  const probe = component('p', 'Probe')
  doc.nodes.push(probe)
  const wire = connectPins(doc, endpoint('i'), endpoint('p'), [])
  doc.wires.push(wire)
  const imported = validateDocument(JSON.parse(JSON.stringify(doc)))
  assert.equal(probe.width, 1)
  assert.equal(imported.nodes.at(-1).width, 4)
  assert.deepEqual(topology(imported).nodes.at(-1), { id: 'p', kind: 'Probe', width: 4 })
  const edited = { ...imported, nodes: [component('i', 'Input', 32), ...imported.nodes.slice(1)] }
  assert.equal(validateDocument(edited).nodes.at(-1).width, 32)
  assert.equal(edited.nodes.at(-1).width, 4)
  const split = { ...imported, wires: [{ ...wire, from: endpoint('s', 3) }] }
  assert.equal(validateDocument(split).nodes.at(-1).width, 1)
})

test('a single-bit LED retains its kind and can connect to a splitter or named tunnel', () => {
  const led = component('pixel', 'LED')
  assert.deepEqual(pinWidths(led, 'to'), [1])
  assert.deepEqual(pinWidths(led, 'from'), [])
  const doc = { ...circuit(), nodes: [component('s', 'Splitter', 4), tunnel('tx', 'pixel bus'),
    tunnel('rx', 'pixel bus'), led], wires: [line('s', 'tx', 3), line('rx', 'pixel')] }
  const restored = validateDocument(JSON.parse(JSON.stringify(doc)))
  assert.deepEqual(restored, doc)
  const resolved = topology(restored)
  assert.deepEqual(resolved.nodes.at(-1), { id: 'pixel', kind: 'LED', width: 1 })
  assert(resolved.wires.some(w => w.from.node === 's' && w.from.pin === 3 && w.to.node === 'pixel'))

  const direct = { ...circuit(), nodes: [...circuit().nodes, led] }
  assert.throws(() => validateDocument({ ...direct, nodes: [component('pixel', 'LED', 2)] }), /bit|width/i)
  for (const [from, to, reason] of [
    [endpoint('i'), endpoint('pixel'), /width|bit/i],
    [endpoint('s', 0), endpoint('pixel', 1), /pin/i],
    [endpoint('pixel'), endpoint('q'), /pin/i],
  ]) {
    assert.throws(() => connectPins(direct, from, to, []), reason)
    assert.throws(() => validateDocument({ ...direct, wires: [{ from, to, points: [] }] }), reason)
  }
})

test('a probe has one input, rejects a second driver and cannot drive another component', () => {
  const doc = circuit()
  const probe = component('p', 'Probe', 4)
  doc.nodes.push(probe)
  assert.deepEqual(pinWidths(probe, 'to'), [4])
  assert.deepEqual(pinWidths(probe, 'from'), [])
  doc.wires.push(connectPins(doc, endpoint('i'), endpoint('p'), []))
  for (const [from, to, message] of [
    [endpoint('s', 1), endpoint('p'), /driver/i],
    [endpoint('s', 4), endpoint('p'), /pin/i],
    [endpoint('i'), endpoint('p', 1), /pin/i],
    [endpoint('p'), endpoint('s'), /pin/i],
  ]) {
    assert.throws(() => connectPins(doc, from, to, []), message)
    assert.throws(() => validateDocument({ ...doc, wires: [...doc.wires, { from, to, points: [] }] }), message)
  }
})
test('invalid files and wiring errors explain the cause', () => {
  const doc = circuit()
  assert.throws(() => connectPins(doc, endpoint('i'), endpoint('q'), []), /width|bit/i)
  assert.throws(() => connectPins(doc, endpoint('s', 4), endpoint('q'), []), /pin/i)
  doc.wires.push(connectPins(doc, endpoint('s'), endpoint('q'), []))
  assert.throws(() => connectPins(doc, endpoint('s', 1), endpoint('q'), []), /already|driver/i)
  for (const patch of [
    { version: 2 },
    { nodes: [...doc.nodes, doc.nodes[0]] },
    { nodes: [component('c', 'Clock', 4)] },
    { wires: [{ from: endpoint('i'), to: endpoint('missing'), points: [] }] },
    { nodes: [{ ...doc.nodes[0], x: Infinity }] },
    { nodes: [{ ...doc.nodes[0], y: 1e308 }] },
  ]) {
    assert.throws(() => validateDocument({ ...circuit(), ...patch }))
  }
})

test('logic gates retain their input count and accept a same-width bus on the final pin', () => {
  for (const kind of ['AND', 'OR', 'NAND', 'NOR', 'XOR', 'XNOR']) {
    for (const inputCount of [2, 3, 32]) {
      const gate = { ...component('g', kind, 4), inputCount }
      const input = component('i', 'Input', 4)
      const doc = { ...circuit(), nodes: [input, gate] }
      assert.deepEqual(pinWidths(gate, 'to'), Array(inputCount).fill(4))
      assert.deepEqual(pinWidths(gate, 'from'), [4])
      doc.wires.push(connectPins(doc, endpoint('i'), endpoint('g', inputCount - 1), []))
      assert.throws(() => connectPins(doc, endpoint('i'), endpoint('g', inputCount), []), /pin/i)
      assert.throws(() => connectPins(doc, endpoint('i'), endpoint('g', inputCount - 1), []), /driver/i)
      assert.deepEqual(validateDocument(JSON.parse(JSON.stringify(doc))), doc)
      assert.deepEqual(topology(doc).nodes[1], { id: 'g', kind, width: 4, inputCount })
    }
  }
})

test('legacy gates keep their two pins and saved document shape', () => {
  const gate = component('g', 'XOR', 32)
  const doc = { ...circuit(), nodes: [gate] }
  assert.deepEqual(validateDocument(doc), doc)
  assert.deepEqual(pinWidths(gate, 'to'), [32, 32])
  assert.deepEqual(topology(doc).nodes[0], { id: 'g', kind: 'XOR', width: 32 })
})

test('Bit Extender preserves independent pin widths and extension mode in files and engine netlists', () => {
  const base = component('e', 'Bit Extender', 128)
  const defaulted = validateDocument({ ...circuit(), nodes: [base] }).nodes[0]
  assert.deepEqual(pinWidths(defaulted, 'to'), [8])
  assert.deepEqual(pinWidths(defaulted, 'from'), [128])
  for (const extensionType of ['zero', 'one', 'sign', 'input']) {
    const extender = { ...base, inputWidth: 4, extensionType }
    const nodes = [component('data', 'Input', 4), component('fill', 'Input'), extender, component('q', 'Probe')]
    const doc = { ...circuit(), nodes, wires: [line('data', 'e'), line('e', 'q')] }
    assert.deepEqual(pinWidths(extender, 'to'), extensionType === 'input' ? [4, 1] : [4])
    if (extensionType === 'input') doc.wires.push(connectPins(doc, endpoint('fill'), endpoint('e', 1), []))
    else assert.throws(() => connectPins(doc, endpoint('fill'), endpoint('e', 1), []), /pin/i)
    const restored = validateDocument(JSON.parse(JSON.stringify(doc)))
    assert.deepEqual(restored.nodes[2], extender)
    assert.equal(restored.nodes[3].width, 128)
    assert.deepEqual(topology(restored).nodes[2], { id: 'e', kind: 'Bit Extender', width: 128, inputWidth: 4, extensionType })
  }
})

test('Bit Extender rejects invalid properties and wrong-width data and fill connections', () => {
  const extender = { ...component('e', 'Bit Extender', 1), inputWidth: 128, extensionType: 'input' }
  for (const inputWidth of [0, 129, 2.5, null, '4']) {
    assert.throws(() => validateDocument({ ...circuit(), nodes: [{ ...extender, inputWidth }] }), /input.*(width|bits)/i)
  }
  for (const extensionType of [null, 'bogus', 1]) {
    assert.throws(() => validateDocument({ ...circuit(), nodes: [{ ...extender, extensionType }] }), /extension/i)
  }
  const doc = { ...circuit(), nodes: [component('bit', 'Input'), component('bus', 'Input', 128), extender] }
  assert.throws(() => connectPins(doc, endpoint('bit'), endpoint('e'), []), /width/i)
  assert.throws(() => connectPins(doc, endpoint('bus'), endpoint('e', 1), []), /width/i)
  assert.throws(() => validateDocument({ ...doc, nodes: [{ ...extender, kind: 'AND' }] }), /extender/i)
})

test('quarter turns persist in the file, rotate each selected part in place and keep the original topology', () => {
  const original = circuit()
  original.nodes[1].x = 276
  original.nodes[1].sizePercent = 150
  original.wires.push(connectPins(original, endpoint('i'), endpoint('s'), [{ x: 180, y: 144 }]))
  const selection = new Set(['i', 's'])
  let current = original
  for (const rotation of [90, 180, 270, 0]) {
    current = rotateComponents(current, selection, 90)
    assert.deepEqual(current.nodes.slice(0, 2), original.nodes.slice(0, 2).map(n =>
      rotation ? { ...n, rotation } : n))
    assert.equal(current.nodes[2], original.nodes[2])
    assert.equal(current.wires, original.wires)
    assert.deepEqual(validateDocument(JSON.parse(JSON.stringify(current))), current)
    assert.deepEqual(topology(current), topology(original))
  }
  assert.deepEqual(rotateComponents(rotateComponents(original, selection, -90), selection, 90), original)
  assert.equal(rotateComponents(original, new Set(['missing']), 90), original)
})

test('validation accepts only quarter-turn orientations and normalizes a zero-degree layout', () => {
  for (const rotation of [45, -90, 360, 1.5, '90', null]) {
    const doc = circuit()
    doc.nodes[0].rotation = rotation
    assert.throws(() => validateDocument(doc), /rotation/i)
  }
  const doc = circuit()
  doc.nodes[0].rotation = 0
  assert.deepEqual(validateDocument(doc), circuit())
})

test('component sizes survive file round trips while legacy files and engine topology keep their shape', () => {
  const doc = circuit()
  for (const sizePercent of [50, 137, 300]) {
    const scaled = { ...doc, nodes: [{ ...doc.nodes[0], sizePercent }, ...doc.nodes.slice(1)] }
    const imported = validateDocument(JSON.parse(JSON.stringify(scaled)))
    assert.deepEqual(imported, scaled)
    assert.deepEqual(topology(imported), topology(doc))
  }
  assert.deepEqual(validateDocument(doc), doc)
})

test('import rejects non-integer and out-of-range component sizes', () => {
  for (const sizePercent of [49, 301, 120.5, '100', null]) {
    const doc = circuit()
    doc.nodes[0].sizePercent = sizePercent
    assert.throws(() => validateDocument(doc), /size/i)
  }
})

test('resize changes only the selected component layout and can restore its default size', () => {
  const doc = circuit()
  doc.wires.push(connectPins(doc, endpoint('i'), endpoint('s'), [{ x: 120, y: 72 }]))
  const before = structuredClone(doc)
  const scaled = resizeComponent(doc, 'i', 180, { x: 56, y: 48 })
  assert.deepEqual(scaled.nodes[0], { ...doc.nodes[0], x: 56, y: 48, sizePercent: 180 })
  assert.equal(scaled.nodes[1], doc.nodes[1])
  assert.equal(scaled.wires, doc.wires)
  assert.deepEqual(topology(scaled), topology(doc))
  assert.deepEqual(doc, before)
  assert.equal(resizeComponent(scaled, 'i', 180), scaled)
  assert.equal(resizeComponent(scaled, 'missing', 250), scaled)
  const centered = resizeComponent(scaled, 'i', 180, { x: 40, y: 36 })
  assert.deepEqual(resizeComponent(centered, 'i', 100), doc)
})

test('resize validates the size and proposed center before changing the component', () => {
  const doc = circuit()
  for (const size of [NaN, 49, 301, 50.5]) {
    assert.throws(() => resizeComponent(doc, 'i', size), /size/i)
  }
  for (const center of [{ x: 5, y: Infinity }, { x: Number.MAX_SAFE_INTEGER + 1, y: 2 }]) {
    assert.throws(() => resizeComponent(doc, 'i', 100, center), /coordinates|grid/i)
  }
})

test('input count must be an integer from 2 to 32 on configurable logic gates', () => {
  for (const inputCount of [null, '3', 1, 3.5, 33]) {
    const gate = { ...component('g', 'AND'), inputCount }
    assert.throws(() => validateDocument({ ...circuit(), nodes: [gate] }), /input count/i)
  }
  for (const kind of ['Input', 'Output', 'Clock', 'NOT', 'Joiner', 'Splitter']) {
    const gate = { ...component('g', kind), inputCount: 2 }
    assert.throws(() => validateDocument({ ...circuit(), nodes: [gate] }), /input count/i)
  }
})

test('an out-of-range component or internal wire bend cancels the entire move', () => {
  for (const atLimit of ['component', 'bend']) {
    const doc = circuit()
    const bend = { x: 36, y: 72 }
    doc.wires.push(connectPins(doc, endpoint('i'), endpoint('s'), [bend]))
    if (atLimit === 'component') doc.nodes[1].x = Number.MAX_SAFE_INTEGER
    else doc.wires[0].points[0].y = -Number.MAX_SAFE_INTEGER
    const before = structuredClone(doc)
    assert.throws(() => moveComponents(doc, new Set(['i', 's']), 12, -12), /coordinates|grid/i)
    assert.deepEqual(doc, before)
  }
})

test('moving a group preserves an editable file and leaves boundary bends anchored', () => {
  const doc = circuit()
  doc.wires.push(connectPins(doc, endpoint('i'), endpoint('s'), [{ x: 84, y: 72 }]))
  doc.wires.push(connectPins(doc, endpoint('s'), endpoint('q'), [{ x: 60, y: 96 }]))
  const moved = moveComponents(doc, new Set(['i', 's']), 24, -12)
  assert.deepEqual(moved.nodes.map(({ x, y }) => [x, y]), [[64, 24], [64, 24], [40, 36]])
  assert.deepEqual(moved.wires.map(w => w.points), [[{ x: 108, y: 60 }], [{ x: 60, y: 96 }]])
  assert.deepEqual(validateDocument(JSON.parse(JSON.stringify(moved))), moved)
})

const tunnel = (id, label, width = 1) => ({ ...component(id, 'Tunnel', width), label })
const line = (source, sink, fromPin = 0, toPin = 0) => ({
  from: endpoint(source, fromPin), to: endpoint(sink, toPin), points: [],
})

test('named bus tunnels become direct engine wires and preserve their physical document routes', () => {
  const doc = { ...circuit(), nodes: [
    component('src', 'Input', 4), tunnel('tx', 'Data', 4), tunnel('rx', 'Data', 4),
    tunnel('remote', 'Data', 4), component('q', 'Output', 4), component('p', 'Probe'),
  ], wires: [line('rx', 'q'), line('remote', 'p'), line('src', 'tx')] }
  doc.wires[2].points.push({ x: 128, y: 64 })
  const checked = validateDocument(JSON.parse(JSON.stringify(doc)))
  assert.deepEqual(checked.wires, doc.wires)
  assert.equal(checked.nodes.at(-1).width, 4)
  assert.deepEqual(pinWidths(doc.nodes[1], 'to'), [4])
  assert.deepEqual(pinWidths(doc.nodes[1], 'from'), [4])
  const compiled = topology(checked)
  assert.deepEqual(compiled.nodes.filter(n => ['rx', 'tx', 'remote'].includes(n.id)),
    ['tx', 'rx', 'remote'].map(id => ({ id, kind: 'Probe', width: 4 })))
  assert.deepEqual(compiled.wires.map(w => w.to.node).sort(), ['p', 'q', 'remote', 'rx', 'tx'])
  assert(compiled.wires.every(w => w.from.node === 'src' && w.from.pin === 0 && w.to.pin === 0))
})

test('tunnel labels are exact and unnamed terminals only connect through physical wires', () => {
  const doc = { ...circuit(), nodes: [
    component('g', 'NOT'), tunnel('a', 'Q'), tunnel('b', 'Q'),
    tunnel('lower', 'q'), tunnel('empty', ''), tunnel('alsoEmpty', ''), component('q', 'Output'),
  ], wires: [line('g', 'a'), line('b', 'g'), line('lower', 'q'), line('a', 'empty')] }
  let compiled = topology(validateDocument(doc))
  assert.deepEqual(compiled.wires.map(w => w.to.node).sort(), ['a', 'b', 'empty', 'g'])
  assert(compiled.wires.every(w => w.from.node === 'g'), 'feedback returns directly to the gate')
  doc.nodes[2].label = 'new'
  compiled = topology(validateDocument(doc))
  assert.deepEqual(compiled.wires.map(w => w.to.node).sort(), ['a', 'empty'])
})

test('physical tunnel links join named nets transitively regardless of wire direction and order', () => {
  const doc = { ...circuit(), nodes: [
    component('s', 'Splitter', 4), tunnel('tx', 'A'), tunnel('a', 'A'),
    tunnel('b', 'B'), tunnel('c', 'C'), tunnel('rx', 'C'), component('q', 'Output'),
  ], wires: [line('rx', 'q'), line('c', 'b'), line('a', 'b'), line('s', 'tx', 3), line('s', 'rx', 3)] }
  for (const wires of [doc.wires, [...doc.wires].reverse()]) {
    const compiled = topology(validateDocument({ ...doc, wires }))
    assert.deepEqual(compiled.wires.map(w => w.to.node).sort(), ['a', 'b', 'c', 'q', 'rx', 'tx'])
    assert(compiled.wires.every(w => w.from.node === 's' && w.from.pin === 3))
  }
  const conflict = line('s', 'c', 2)
  assert.throws(() => connectPins(doc, conflict.from, conflict.to, []), /driver/i)
  assert.throws(() => validateDocument({ ...doc, wires: [...doc.wires, conflict] }), /driver/i)
  assert.equal(doc.wires.length, 5)
})

test('tunnels diagnose width conflicts, invalid pins and duplicate physical wires', () => {
  const doc = { ...circuit(), nodes: [tunnel('a', 'DATA', 4), tunnel('b', 'DATA', 8)] }
  assert.throws(() => validateDocument(doc), /width|bits/i)
  doc.nodes[1].label = 'OTHER'
  assert.throws(() => connectPins(doc, endpoint('a'), endpoint('b'), []), /width|bits/i)
  doc.nodes[1].width = 4
  assert.throws(() => connectPins(doc, endpoint('a'), endpoint('b', 1), []), /pin/i)
  assert.throws(() => connectPins(doc, endpoint('a'), endpoint('a'), []), /itself|same pin/i)
  doc.wires.push(connectPins(doc, endpoint('a'), endpoint('b'), []))
  assert.throws(() => connectPins(doc, endpoint('b'), endpoint('a'), []), /already|duplicate/i)
})
