import test from 'node:test'
import assert from 'node:assert/strict'
import {
  validateDocument, prepareDocument, prepareDocumentEdit, normalizeValue, connectPins, moveComponents, pinWidths, rebasePoint, resizeComponent, rotateComponents,
  topology, defaultComponentProperties, setTransistorType, setGateLocation, terminalKey,
  formatMemoryImage, parseMemoryImage, resizeMemory, setSelectBits, removeComponents,
} from '../web/model.ts'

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

test('Fast clock targets survive import, topology edits and file export while old files use Auto', () => {
  const auto = prepareDocument(circuit())
  assert.equal(Object.hasOwn(auto.document, 'clockHz'), false)
  for (const clockHz of [1, 1_789_773, 1_000_000_000]) {
    const loaded = prepareDocument({ ...circuit(), clockHz })
    assert.equal(loaded.document.clockHz, clockHz)
    assert.deepEqual(loaded.circuit, auto.circuit)
    const edit = prepareDocumentEdit({ ...loaded.document, nodes: [...loaded.document.nodes, component('p', 'Probe')] }, loaded.document)
    assert.equal(validateDocument(JSON.parse(JSON.stringify(edit.document))).clockHz, clockHz)
  }
  for (const clockHz of [0, -1, 1.5, 1_000_000_001, '200', null, NaN, Infinity])
    assert.throws(() => validateDocument({ ...circuit(), clockHz }), /clock/i)
})

test('annotations round-trip on their own sheets without changing the compiled circuit', () => {
  const plain = { ...circuit(), parts: [{ id: 'child', circuit: circuit() }] }
  const label = { id: 'title', kind: 'text', start: { x: -12.5, y: 3 }, text: 'ALU <A & B>\n출력' }
  const line = { id: 'edge', kind: 'line', start: { x: 24, y: 12 }, end: { x: -24, y: -12 } }
  const box = { ...line, kind: 'rectangle' }
  const data = { ...plain, annotations: [label, line], parts: [{ id: 'child', circuit: { ...circuit(), annotations: [box] } }] }
  const loaded = prepareDocument(data)
  assert.deepEqual(loaded.circuit, prepareDocument(plain).circuit)
  assert.deepEqual(loaded.document.annotations, [label, line])
  assert.deepEqual(loaded.document.parts[0].circuit.annotations, [box])
  assert.notEqual(loaded.document.annotations[0].start, label.start)
  assert.notEqual(loaded.document.parts[0].circuit.annotations[0].end, box.end)
  assert.deepEqual(validateDocument(JSON.parse(JSON.stringify(loaded.document))), data)
  assert.equal(Object.hasOwn(validateDocument(plain), 'annotations'), false)
})

test('prepared edits keep unchanged annotations and validate new node IDs against them', () => {
  const label = { id: 'note', kind: 'text', start: { x: 0, y: 0 }, text: 'top' }
  const data = { ...circuit(), annotations: [label], parts: [{ id: 'child', circuit: { ...circuit(), annotations: [label] } }] }
  const board = validateDocument(data)
  const child = board.parts[0].circuit
  const renamed = prepareDocumentEdit({ ...board, parts: [{ id: 'child', circuit: { ...child, name: 'Renamed' } }] }, board).document
  assert.deepEqual(renamed.annotations, [label])
  assert.equal(renamed.annotations, board.annotations)
  assert.equal(renamed.parts[0].circuit.annotations, child.annotations)
  assert.throws(() => prepareDocumentEdit({ ...board, nodes: [...board.nodes, component('note', 'LED')] }, board), /unique/i)
  const next = { ...child, annotations: [{ ...label, text: 'inside' }] }
  const changed = prepareDocumentEdit({ ...board, parts: [{ id: 'child', circuit: next }] }, board).document
  assert.equal(validateDocument(JSON.parse(JSON.stringify(changed))).parts[0].circuit.annotations[0].text, 'inside')
  assert.equal(child.annotations[0].text, 'top')
})

test('imports and nested edits reject malformed annotations and conflicting sheet IDs', () => {
  const box = { id: 'box', kind: 'rectangle', start: { x: 0, y: 0 }, end: { x: 2, y: 2 } }
  const board = validateDocument({ ...circuit(), parts: [{ id: 'child', circuit: circuit() }] })
  for (const annotations of [
    null, {}, [null], [{ ...box, id: ' ' }], [box, box], [{ ...box, id: 'i' }],
    [{ ...box, kind: 'circle' }], [{ ...box, kind: 'text', text: 1 }], [{ ...box, start: null }],
    [{ ...box, kind: 'line', end: { x: NaN, y: 0 } }], [{ ...box, end: { x: 0, y: Number.MAX_SAFE_INTEGER + 1 } }],
  ]) {
    assert.throws(() => validateDocument({ ...circuit(), annotations }), /annotation|coordinates|grid/i)
    const part = { id: 'child', circuit: { ...board.parts[0].circuit, annotations } }
    assert.throws(() => prepareDocumentEdit({ ...board, parts: [part] }, board), /annotation|coordinates|grid/i)
  }
})

test('selected annotations translate with their components and delete independently', () => {
  const note = { id: 'note', kind: 'text', start: { x: -5, y: 0 }, text: 'Feedback' }
  const frame = { id: 'frame', kind: 'rectangle', start: { x: 10, y: 2 }, end: { x: 0, y: 1 } }
  const board = { ...circuit(), annotations: [note, frame] }
  board.wires.push(connectPins(board, endpoint('i'), endpoint('s'), [{ x: 60, y: 36 }]))
  const moved = moveComponents(board, new Set(['i', 'note', 'frame']), 10, -1)
  assert.deepEqual(moved.annotations, [
    { ...note, start: { x: 5, y: -1 } },
    { ...frame, start: { x: 20, y: 1 }, end: { x: 10, y: 0 } },
  ])
  assert.equal(moved.nodes[0].x, 50)
  const drawing = moveComponents(board, new Set(['note']), 4, 3)
  assert.equal(drawing.nodes, board.nodes)
  assert.equal(drawing.wires, board.wires)
  assert.equal(drawing.annotations[1], frame)
  const trimmed = removeComponents(drawing, new Set(['frame']))
  assert.equal(trimmed.nodes, board.nodes)
  assert.equal(trimmed.wires, board.wires)
  assert.deepEqual(trimmed.annotations, [{ ...note, start: { x: -1, y: 3 } }])
  const removed = removeComponents(trimmed, new Set(['note', 'i']))
  assert.equal(Object.hasOwn(removed, 'annotations'), false)
  assert.deepEqual(removed.nodes, board.nodes.slice(1))
  assert.deepEqual(removed.wires, [])
  assert.equal(board.annotations[0], note)
  assert.equal(board.wires.length, 1)
})

test('moving annotations past the editable grid cancels the whole group move', () => {
  const line = { id: 'line', kind: 'line', start: { x: 0, y: 0 }, end: { x: Number.MAX_SAFE_INTEGER, y: 0 } }
  const board = { ...circuit(), annotations: [line] }
  const before = structuredClone(board)
  assert.throws(() => moveComponents(board, new Set(['i', 'line']), 12, 0), /grid/i)
  assert.deepEqual(board, before)
})

test('preparing an edit shares validated ROMs and libraries and rechecks changed inputs', () => {
  const rom = { ...component('prg', 'ROM', 8), addressBits: 3, contents: { 5: '10100001' } }
  const part = { id: 'memory', circuit: { ...circuit(), nodes: [rom, component('data', 'Output', 8)] } }
  const board = validateDocument({ ...circuit(), nodes: [rom, component('tap', 'Probe')], parts: [part] })
  const wire = { from: endpoint('prg'), to: endpoint('tap'), points: [] }
  const next = { ...board, wires: [wire] }
  const edit = prepareDocumentEdit(next, board)
  assert.deepEqual(edit, prepareDocument(next, true))
  assert.equal(edit.circuit.nodes[0].contents, board.nodes[0].contents)
  assert.equal(edit.document.parts, board.parts)
  assert.equal(edit.document.nodes[1].width, 8)
  assert.equal(board.nodes[1].width, 1)
  const changedRom = patch => ({ ...board, nodes: [{ ...board.nodes[0], ...patch }] })
  assert.throws(() => prepareDocumentEdit(changedRom({ addressBits: 2 }), board), /address/i)
  assert.throws(() => prepareDocumentEdit(changedRom({ width: 4 }), board), /word/i)
  assert.throws(() => prepareDocumentEdit(changedRom({ contents: { 3: 'invalid' } }), board), /word/i)
  const duplicate = { ...board.nodes[0], id: 'tap' }
  assert.throws(() => prepareDocumentEdit({ ...board, nodes: [duplicate, board.nodes[1]] }, board), /unique/i)
  const badPart = { ...part, circuit: { ...part.circuit, nodes: [rom, rom] } }
  assert.throws(() => prepareDocumentEdit({ ...board, parts: [badPart] }, board), /unique/i)
})

test('preparing a wire edit reuses validated routes and checks them against the new components', () => {
  const board = validateDocument({ ...circuit(), wires: [
    { from: endpoint('i'), to: endpoint('s'), points: [{ x: 80, y: 40 }] },
  ] })
  const appended = { from: endpoint('s', 2), to: endpoint('q'), points: [{ x: 100, y: 40 }] }
  const next = { ...board, wires: [...board.wires, appended] }
  const edit = prepareDocumentEdit(next, board)
  assert.deepEqual(edit, prepareDocument(next, true))
  assert.equal(edit.document.wires[0], board.wires[0])
  assert.notEqual(edit.document.wires[1].points[0], appended.points[0])

  const badRoute = { ...board.wires[0], points: [{ x: NaN, y: 40 }] }
  assert.throws(() => prepareDocumentEdit({ ...board, wires: [badRoute] }, board), /coordinates/i)
  assert.throws(() => prepareDocumentEdit({ ...board, nodes: board.nodes.slice(1) }, board), /missing component/i)
})

test('group deletion reuses surviving ROM images and bends across gaps', () => {
  const rom = { ...component('rom', 'ROM', 8), addressBits: 2, contents: { 1: '10100101' } }
  const outputs = ['a', 'b', 'c', 'd'].map(id => component(id, 'Output', 8))
  const board = validateDocument({ ...circuit(), nodes: [outputs[0], rom, ...outputs.slice(1)],
    wires: outputs.map(({ id }, i) => ({ from: endpoint('rom'), to: endpoint(id), points: [{ x: i, y: i }] })) })
  const removed = new Set(['a', 'c'])
  const next = { ...board, nodes: board.nodes.filter(n => !removed.has(n.id)),
    wires: board.wires.filter(w => !removed.has(w.to.node)) }
  const edit = prepareDocumentEdit(next, board)
  assert.deepEqual(edit, prepareDocument(next, true))
  assert.equal(edit.document.nodes[0].contents, board.nodes[1].contents)
  assert.equal(edit.document.wires[0], board.wires[1])
  assert.equal(edit.document.wires[1], board.wires[3])
  const replaced = { ...next.wires[0], points: [{ x: NaN, y: 0 }] }
  assert.throws(() => prepareDocumentEdit({ ...next, wires: [replaced] }, board), /coordinates/i)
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
test('uppercase hexadecimal inputs with 0 and 1 work when their binary spelling exceeds the bus', () => {
  assert.equal(normalizeValue('0X1', 1), '1')
  assert.equal(normalizeValue('0X01', 2), '01')
  assert.equal(normalizeValue('0X01', 3), 'X01')
  assert.equal(normalizeValue('0X0', 2), 'X0')
  assert.throws(() => normalizeValue('0X11', 2), /exceeds/)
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
test('a Switch starts off and preserves each binary state across a file round trip', () => {
  const toggle = { ...component('sw', 'Switch'), ...defaultComponentProperties('Switch') }
  assert.equal(toggle.value, '0')
  assert.deepEqual(pinWidths(toggle, 'to'), [])
  assert.deepEqual(pinWidths(toggle, 'from'), [1])
  for (const value of ['0', '1']) {
    const doc = { ...circuit(), nodes: [{ ...toggle, value }, component('q', 'Output')], wires: [line('sw', 'q')] }
    const restored = validateDocument(JSON.parse(JSON.stringify(doc)))
    assert.deepEqual(restored, doc)
    assert.deepEqual(topology(restored).nodes[0], { id: 'sw', kind: 'Input', width: 1, value })
  }
})

test('a Switch accepts only a one-bit binary state', () => {
  const toggle = component('sw', 'Switch')
  const read = props => validateDocument({ ...circuit(), nodes: [{ ...toggle, ...props }] }).nodes[0]
  assert.equal(read({}).value, '0')
  for (const value of ['X', 'Z', '01', 'off', '', null, 1]) {
    assert.throws(() => read({ value }), /switch.*0.*1/i)
  }
  assert.throws(() => read({ width: 2, value: '01' }), /width/i)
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

test('a probe has one sensing pin and rejects incompatible bus widths', () => {
  const doc = circuit()
  const probe = component('p', 'Probe', 4)
  doc.nodes.push(probe)
  assert.deepEqual(pinWidths(probe, 'to'), [4])
  assert.deepEqual(pinWidths(probe, 'from'), [])
  doc.wires.push(connectPins(doc, endpoint('i'), endpoint('p'), []))
  for (const [from, to, message] of [
    [endpoint('s', 1), endpoint('p'), /width/i],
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
  assert.throws(() => connectPins(doc, endpoint('s'), endpoint('q'), []), /already/i)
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
      assert.throws(() => connectPins(doc, endpoint('i'), endpoint('g', inputCount - 1), []), /already/i)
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

test('Buffer has a single bus input and output across a file round trip', () => {
  for (const width of [1, 128]) {
    const buffer = component('b', 'Buffer', width)
    const doc = { ...circuit(), nodes: [component('i', 'Input', width), buffer, component('q', 'Output', width)] }
    assert.deepEqual(pinWidths(buffer, 'to'), [width])
    assert.deepEqual(pinWidths(buffer, 'from'), [width])
    doc.wires.push(connectPins(doc, endpoint('i'), endpoint('b'), []))
    doc.wires.push(connectPins(doc, endpoint('b'), endpoint('q'), []))
    const restored = validateDocument(JSON.parse(JSON.stringify(doc)))
    assert.deepEqual(restored, doc)
    assert.deepEqual(topology(restored).nodes[1], { id: 'b', kind: 'Buffer', width })
  }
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
  for (const kind of ['Input', 'Output', 'Clock', 'Buffer', 'NOT', 'Joiner', 'Splitter']) {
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

test('pasting imported components with half-unit centers can land exactly on the grid limit', () => {
  const half = 2 ** 52
  const origin = { x: -half + 0.5, y: 0 }
  const right = { x: half - 12.5, y: 0 }
  const pasted = rebasePoint(right, origin, { x: 12, y: 0 })
  assert.equal(pasted.x, Number.MAX_SAFE_INTEGER)
  assert.doesNotThrow(() => validateDocument({ ...circuit(), nodes: [{ ...component('q', 'Output'), ...pasted }] }))
})

test('pasting an imported group preserves quarter-unit offsets when both candidate displacements round', () => {
  const right = { x: 2 ** 52, y: 0 }
  const origin = { x: 2 ** 51 - 0.25, y: 0 }
  const pasted = rebasePoint(right, origin, { x: -12, y: 0 })
  assert.equal(pasted.x, 2 ** 51 - 12 + 0.25)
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
  const drivenByGate = () => topology(validateDocument(doc)).wires
    .filter(w => w.from.node === 'g').map(w => w.to.node).sort()
  assert.deepEqual(drivenByGate(), ['a', 'b', 'empty', 'g'], 'feedback returns directly to the gate')
  doc.nodes[2].label = 'new'
  assert.deepEqual(drivenByGate(), ['a', 'empty'])
})

test('an undriven tunnel supplies high impedance to wired register controls and transistor sources', () => {
  const doc = { ...circuit(), nodes: [
    tunnel('en', 'ENABLE'), tunnel('clr', 'ENABLE'), component('r', 'Register'),
    tunnel('bus', 'DATA', 4), component('t', 'Transistor', 4), component('observe', 'Probe'),
  ], wires: [line('en', 'r', 0, 2), line('clr', 'r', 0, 3), line('bus', 't'), line('bus', 'observe')] }
  const compiled = topology(validateDocument(doc))
  function source(node, pin = 0) {
    const wire = compiled.wires.find(w => w.to.node === node && w.to.pin === pin)
    return compiled.nodes.find(n => n.id === wire?.from.node)
  }
  assert.equal(source('r', 2)?.value, 'Z')
  assert.equal(source('r', 3), source('r', 2))
  assert.equal(source('t')?.value, 'ZZZZ')
  assert.equal(source('observe'), source('t'))
  assert.equal(source('t', 1), undefined)
  assert.deepEqual(validateDocument(doc).wires, doc.wires)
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
  const another = line('s', 'c', 2)
  doc.wires.push(connectPins(doc, another.from, another.to, []))
  const shared = topology(validateDocument(doc))
  const resolver = shared.nodes.find(n => n.kind === 'Resolved Net')
  assert.deepEqual(shared.wires.filter(w => w.to.node === resolver.id).map(w => w.from), [endpoint('s', 2), endpoint('s', 3)])
})

test('wire branches share a source across tunnels and retain distinct splitter pins and floating nets', () => {
  const doc = { ...circuit(), nodes: [
    component('split', 'Splitter', 4), tunnel('tx', 'High'), tunnel('rx', 'High'), tunnel('low', 'Low'),
    tunnel('a', 'Float'), tunnel('b', 'Float'), tunnel('c', ''), tunnel('separate', ''),
    component('q', 'Probe'),
  ], wires: [line('split', 'tx', 3), line('split', 'low'), line('b', 'c'), line('separate', 'q')] }
  const sources = new Map()
  const compiled = topology(validateDocument(doc), sources)
  const signal = id => sources.get(terminalKey(endpoint(id), 'out'))
  assert.deepEqual(signal('tx'), endpoint('split', 3))
  assert.deepEqual(signal('rx'), endpoint('split', 3))
  assert.deepEqual(signal('low'), endpoint('split'))
  assert.equal(compiled.nodes.find(n => n.id === signal('a').node)?.value, 'Z')
  assert.deepEqual(signal('b'), signal('a'))
  assert.deepEqual(signal('c'), signal('a'))
  assert.notDeepEqual(signal('separate'), signal('a'))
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

test('transistors default to active-low with a top gate and keep gate placement out of simulation', () => {
  const defaults = defaultComponentProperties('Transistor')
  assert.deepEqual(defaults, { width: 1, transistorType: 'p', gateLocation: 'top' })
  const nodes = [component('p', 'Transistor', 128), component('data', 'Input', 128), component('enable', 'Clock')]
  const doc = validateDocument({ ...circuit(), nodes, wires: [line('data', 'p'), line('enable', 'p', 0, 1)] })
  assert.deepEqual(pinWidths(doc.nodes[0], 'to'), [128, 1])
  assert.deepEqual(pinWidths(doc.nodes[0], 'from'), [128])
  assert.deepEqual(topology(doc).nodes[0], { id: 'p', kind: 'Transistor', width: 128, transistorType: 'p' })
  assert.equal(setTransistorType(doc, 'p', 'p'), doc)
  const edited = setTransistorType(doc, 'p', 'n')
  const flipped = setGateLocation(edited, 'p', 'bottom')
  assert.equal(flipped.nodes[0].transistorType, 'n')
  assert.equal(flipped.nodes[0].gateLocation, 'bottom')
  assert.deepEqual(topology(flipped), topology(edited))
  assert.deepEqual(validateDocument(JSON.parse(JSON.stringify(flipped))), flipped)
  assert.equal(topology(flipped).nodes[0].transistorType, 'n')
  assert.throws(() => connectPins(doc, endpoint('data'), endpoint('p', 1), []), /width/i)
  for (const props of [{ transistorType: null }, { transistorType: 'x' }, { gateLocation: 'left' }, { gateLocation: null }]) {
    assert.throws(() => validateDocument({ ...doc, nodes: [{ ...nodes[0], ...props }], wires: [] }), /type|location/i)
  }
  for (const props of [{ transistorType: 'p' }, { gateLocation: 'top' }]) {
    assert.throws(() => validateDocument({ ...doc, nodes: [{ ...component('g', 'NOT'), ...props }], wires: [] }), /transistor/i)
  }
})

test('binary and hexadecimal high-impedance inputs round trip across the model boundary', () => {
  assert.equal(normalizeValue('0b1z0x', 4), '1Z0X')
  assert.equal(normalizeValue('0xZ1', 8), 'ZZZZ0001')
  assert.equal(normalizeValue('0X1Z', 4), '0X1Z')
  const node = { ...component('i', 'Input', 4), value: 'Z01X' }
  const saved = validateDocument({ ...circuit(), nodes: [node], wires: [] })
  assert.equal(topology(saved).nodes[0].value, 'Z01X')
})

test('joined transistor drains resolve once across shared inputs, tunnels, and existing branches', () => {
  const nodes = [
    ...['p', 'n', 'n2', 'next'].map(id => component(id, 'Transistor', 4)),
    tunnel('a', 'BUS', 4), tunnel('remote', 'BUS', 4), component('q', 'Output', 4),
    component('tap', 'Probe'), component('remote sink', 'Output', 4),
  ]
  const doc = { ...circuit(), nodes, wires: [] }
  for (const wire of [line('p', 'tap'), line('p', 'q'), line('n', 'q'),
    line('n', 'next'), line('p', 'a'), line('n2', 'remote'), line('remote', 'remote sink')]) {
    doc.wires.push(connectPins(doc, wire.from, wire.to, []))
  }
  const saved = validateDocument(JSON.parse(JSON.stringify(doc)))
  assert.deepEqual(saved.wires, doc.wires)
  assert.equal(saved.nodes.find(n => n.id === 'tap').width, 4)
  const wireSources = new Map()
  const compiled = topology(saved, wireSources)
  assert.deepEqual(prepareDocument(doc), { document: saved, circuit: compiled, wireSources })
  const [joined] = compiled.nodes.filter(n => n.kind === 'Resolved Net')
  assert(joined)
  assert.equal(joined.width, 4)
  assert.equal(joined.inputCount, 3)
  const drivers = compiled.wires.filter(w => w.to.node === joined.id)
  assert.deepEqual(drivers.map(w => w.from.node).sort(), ['n', 'n2', 'p'])
  assert.deepEqual(drivers.map(w => w.to.pin).sort(), [0, 1, 2])
  assert.deepEqual(compiled.wires.filter(w => w.from.node === joined.id).map(w => w.to.node).sort(),
    ['a', 'next', 'q', 'remote', 'remote sink', 'tap'])
  for (const id of ['p', 'n', 'n2', 'a', 'remote']) assert.deepEqual(wireSources.get(terminalKey(endpoint(id), 'out')), endpoint(joined.id))
  assert.equal(wireSources.has(terminalKey(endpoint('next'), 'out')), false)
  assert.deepEqual(wireSources.get(terminalKey(endpoint('next'), 'in')), endpoint(joined.id))
  const reversed = topology({ ...saved, wires: [...saved.wires].reverse() })
  assert.deepEqual(reversed.nodes.find(n => n.kind === 'Resolved Net'), joined)
  assert.deepEqual(reversed.wires.filter(w => w.to.node === joined.id), drivers)
  const collision = topology({ ...saved, nodes: [...saved.nodes, component(joined.id, 'Clock')] })
  assert.equal(new Set(collision.nodes.map(n => n.id)).size, collision.nodes.length)
})

test('a drain-to-drain wire preserves its side and remains distinct from a source connection', () => {
  const doc = { ...circuit(), nodes: [component('a', 'Transistor'), component('b', 'Transistor'),
    component('q', 'Output'), component('i', 'Input')], wires: [line('a', 'b'), line('b', 'q')] }
  const drain = node => ({ ...endpoint(node), side: 'out' })
  doc.wires.push(connectPins(doc, endpoint('a'), drain('b'), [{ x: 20, y: 30 }]))
  const checked = validateDocument(JSON.parse(JSON.stringify(doc)))
  assert.deepEqual(checked.wires, doc.wires)
  const compiled = topology(checked)
  const joined = compiled.nodes.find(n => n.kind === 'Resolved Net').id
  assert.deepEqual(compiled.wires.filter(w => w.from.node === joined).map(w => w.to.node).sort(), ['b', 'q'])
  assert.throws(() => connectPins(doc, endpoint('b'), drain('a'), []), /already|duplicate/i)
  assert.throws(() => connectPins(doc, endpoint('b'), drain('b'), []), /itself|same/i)
  doc.wires.push(connectPins(doc, endpoint('i'), drain('b'), []))
  assert.equal(topology(validateDocument(doc)).nodes.find(n => n.kind === 'Resolved Net').inputCount, 3)
})

test('a wire cannot silently reinterpret an explicitly selected input as its source', () => {
  const doc = { ...circuit(), nodes: [component('ff', 'Flip-Flop'), component('out', 'Output')] }
  const to = endpoint('out')
  const source = side => ({ ...endpoint('ff'), side })
  for (const side of ['east', null]) {
    assert.throws(() => validateDocument({ ...doc, wires: [{ from: source(side), to, points: [] }] }), /side|output/i)
    assert.throws(() => connectPins(doc, source(side), to, []), /side|output/i)
  }
  assert.deepEqual(connectPins(doc, source('in'), to, []), { from: source('in'), to, points: [] })
  const expected = line('ff', 'out')
  assert.deepEqual(connectPins(doc, source('out'), to, []), expected)
  assert.deepEqual(validateDocument({ ...doc, wires: [{ ...expected, from: source('out') }] }).wires, [expected])
})

test('transistor sharing checks every driver and bus width, including connections through probes', () => {
  const doc = { ...circuit(), nodes: [component('a', 'Transistor', 4), component('b', 'Transistor', 8),
    component('bus', 'Input', 4), tunnel('t', 'D', 4), tunnel('r', 'D', 4), component('p', 'Probe')],
    wires: [line('a', 't'), line('r', 'p')] }
  for (const [wire, reason] of [[line('b', 'p'), /width|bits/i],
    [line('a', 't'), /already|duplicate/i]]) {
    assert.throws(() => connectPins(doc, wire.from, wire.to, []), reason)
    assert.throws(() => validateDocument({ ...doc, wires: [...doc.wires, wire] }), reason)
  }
})

test('a tunnel-to-drain branch reads its transistor drivers and validates target pin orientation', () => {
  const nodes = [component('a', 'Transistor', 2), component('b', 'Transistor', 2),
    tunnel('tx', 'BUS', 2), tunnel('rx', 'BUS', 2), component('q', 'Probe')]
  const doc = { ...circuit(), nodes, wires: [line('a', 'tx'), line('b', 'q')] }
  const drain = { ...endpoint('b'), side: 'out' }
  doc.wires.push(connectPins(doc, endpoint('rx'), drain, []))
  const checked = validateDocument(doc)
  const compiled = topology(checked)
  const joined = compiled.nodes.find(n => n.kind === 'Resolved Net')
  assert.deepEqual(compiled.wires.filter(w => w.to.node === joined.id).map(w => w.from.node), ['a', 'b'])
  assert.deepEqual(compiled.wires.filter(w => w.from.node === joined.id).map(w => w.to.node).sort(), ['q', 'rx', 'tx'])
  assert.throws(() => connectPins(doc, endpoint('b'), endpoint('rx'), []), /already|duplicate/i)
  const wrong = { ...endpoint('b'), side: 'east' }
  assert.throws(() => connectPins(doc, endpoint('rx'), wrong, []), /side/i)
  assert.throws(() => validateDocument({ ...doc, wires: [{ from: endpoint('rx'), to: wrong, points: [] }] }), /side/i)
})

test('ordinary inputs join the nets of attached tunnels, including a floating bus', () => {
  for (const powered of [false, true]) {
    const nodes = [component('s', 'Input'), tunnel('a', 'A'), tunnel('b', 'B'),
      component('q', 'Output'), component('q2', 'Output')]
    const doc = { ...circuit(), nodes, wires: [line('a', 'q'), line('b', 'q2')] }
    if (powered) doc.wires.push(line('s', 'a'))
    doc.wires.push(connectPins(doc, endpoint('b'), endpoint('q'), []))
    const compiled = topology(validateDocument(doc))
    const driver = compiled.wires.find(w => w.to.node === 'q2').from
    assert.deepEqual(compiled.wires.find(w => w.to.node === 'q').from, driver)
    assert.equal(compiled.nodes.find(n => n.id === driver.node).value, powered ? '0' : 'Z')
  }
})

test('memory components expose their data and control pins and preserve their engine configuration', () => {
  const cases = [
    ['Flip-Flop', { width: 1, flipFlopType: 'd' }, [1, 1, 1], [1, 1]],
    ['Register', { width: 8 }, [8, 1, 1, 1], [8]],
    ['RAM', { width: 8, addressBits: 8 }, [8, 8, 1, 1], [8]],
    ['ROM', { width: 8, addressBits: 8 }, [8], [8]],
  ]
  for (const [kind, properties, inputs, outputs] of cases) {
    assert.deepEqual(defaultComponentProperties(kind), properties)
    const node = { ...component('m', kind), ...properties }
    const saved = validateDocument({ ...circuit(), nodes: [node] })
    assert.deepEqual(saved.nodes, [node])
    assert.deepEqual(pinWidths(saved.nodes[0], 'to'), inputs)
    assert.deepEqual(pinWidths(saved.nodes[0], 'from'), outputs)
    assert.deepEqual(topology(saved).nodes, [{ id: 'm', kind, ...properties }])
  }
  for (const kind of ['RAM', 'ROM']) {
    const node = { ...component('m', kind, 128), addressBits: 24, contents: { 16777215: 'X'.repeat(128) } }
    const doc = validateDocument({ ...circuit(), nodes: [node] })
    assert.deepEqual(validateDocument(JSON.parse(JSON.stringify(doc))), doc)
    assert.deepEqual(pinWidths(doc.nodes[0], 'to'), kind === 'RAM' ? [24, 128, 1, 1] : [24])
    assert.deepEqual(topology(doc).nodes, [{ id: 'm', kind, width: 128, addressBits: 24, contents: node.contents }])
  }
})

test('flip-flop mode preserves existing control pins and protects a connected second data input', () => {
  for (const flipFlopType of ['jk', 'sr']) {
    const node = { ...component('m', 'Flip-Flop'), flipFlopType }
    const doc = { ...circuit(), nodes: [node, component('i', 'Input'), component('qbar', 'Output')],
      wires: [line('i', 'm', 0, 3), line('m', 'qbar', 1)] }
    const saved = validateDocument(doc)
    assert.deepEqual(saved, doc)
    assert.deepEqual(pinWidths(node, 'to'), [1, 1, 1, 1])
    assert.deepEqual(topology(doc).wires[1].from, endpoint('m', 1))
    for (const flipFlopType of ['d', 't'])
      assert.throws(() => validateDocument({ ...doc, nodes: [{ ...node, flipFlopType }, ...doc.nodes.slice(1)] }), /pin/i)
  }
  const defaulted = validateDocument({ ...circuit(), nodes: [component('m', 'Flip-Flop'), component('r', 'RAM', 8)] })
  assert.equal(defaulted.nodes[0].flipFlopType, 'd')
  assert.equal(defaulted.nodes[1].addressBits, 8)
})

test('memory file properties reject malformed images and incompatible component kinds', () => {
  const check = (kind, width, props) => validateDocument({ ...circuit(), nodes: [{ ...component('m', kind, width), ...props }] })
  for (const props of [{ addressBits: 0 }, { addressBits: 25 }, { addressBits: null }, { addressBits: 2.2 }])
    assert.throws(() => check('RAM', 3, props), /address/i)
  for (const contents of [null, [], '100', { 0: 1 }, { 0: '01' }, { 0: '01Z' }, { 0: '0x1' },
    { '01': '001' }, { '-1': '001' }, { 'A': '001' }, { 4: '001' }])
    assert.throws(() => check('ROM', 3, { addressBits: 2, contents }), /contents|address|word/i)
  for (const kind of ['Register', 'Flip-Flop', 'AND']) {
    assert.throws(() => check(kind, 1, { contents: {} }), /contents/i)
    assert.throws(() => check(kind, 1, { addressBits: 4 }), /address/i)
  }
  assert.throws(() => check('Flip-Flop', 2, {}), /width|bit/i)
  assert.throws(() => check('Flip-Flop', 1, { flipFlopType: 'invalid' }), /flip-flop/i)
  assert.throws(() => check('Flip-Flop', 1, { flipFlopType: null }), /flip-flop/i)
  assert.throws(() => check('Register', 1, { flipFlopType: 'd' }), /flip-flop/i)
  assert.deepEqual(check('RAM', 3, { contents: { 0: '000', 1: '0X1' } }).nodes[0].contents, { 1: '0X1' })
})

test('sparse memory editor round trips hex words, partial unknown bits and wide addresses', () => {
  const words = { 2: '1010XXXX', 10: '010X0011', 15: '00101010', 16: '00001011', 17: '0000XXXX' }
  const text = '02: AX\n0A: 0b010X0011\n0F: 2A\n10: 0B\n11: 0X'
  assert.deepEqual(parseMemoryImage(text + '\n00: 00\n', 8, 8), words)
  assert.equal(formatMemoryImage(words, 8, 8), text)
  const wide = { 16777215: '1'.padEnd(127, '0') + 'X' }
  assert.deepEqual(parseMemoryImage(formatMemoryImage(wide, 128, 24), 128, 24), wide)
  const odd = { 0: 'X0001', 1: '01111' }
  assert.deepEqual(parseMemoryImage(formatMemoryImage(odd, 5, 3), 5, 3), odd)
  assert.equal(formatMemoryImage(undefined, 8, 8), '')
})

test('memory editor reports duplicate addresses, invalid rows, and oversized words without truncation', () => {
  for (const [text, reason] of [
    ['0: 0\n00: 1', /duplicate|twice/i], ['4: 01', /address/i], ['0: 04', /width|bits/i],
    ['0: 0bX00', /width|bits/i], ['0: Z', /word|hex|digits/i], ['bad row', /row|line/i],
    ['-1: 0', /row|line|address/i],
  ]) assert.throws(() => parseMemoryImage(text, 2, 2), reason)
  assert.deepEqual(parseMemoryImage('1: 03', 2, 2), { 1: '11' })
})

test('pasted memory rows accept mixed line endings and report the offending row', () => {
  const image = '0: 1\r\n1: 2\r2: 3\u20283: 4\u20294: 5\n5: 6'
  assert.deepEqual(parseMemoryImage(image, 4, 3), {
    0: '0001', 1: '0010', 2: '0011', 3: '0100', 4: '0101', 5: '0110',
  })
  assert.throws(() => parseMemoryImage(image + '\u20280: 7', 4, 3), /Line 7.*duplicate/)
})

test('lowercase hexadecimal RAM and ROM words beginning with 0b retain their full value', () => {
  const words = { 0: '0000101110101101', 1: '0000101111101110', 2: '00000000000010X1' }
  assert.deepEqual(parseMemoryImage('00: 0bad\n01: 0bEe\n02: 0b10x1', 16, 8), words)
  assert.deepEqual(parseMemoryImage(formatMemoryImage(words, 16, 8), 16, 8), words)
  assert.throws(() => parseMemoryImage('00: 0bad', 8, 8), /width|bits/i)
  assert.throws(() => parseMemoryImage('00: 0b1G', 16, 8), /invalid/i)
})

test('memory accepts unambiguous uppercase prefixes and preserves hex words containing B and X', () => {
  assert.deepEqual(parseMemoryImage('0: 0XFF\n1: 0B10101010', 8, 2), { 0: '11111111', 1: '10101010' })
  assert.deepEqual(parseMemoryImage('0: 0X7F\n1: 0B0111111', 7, 2), { 0: '1111111', 1: '0111111' })
  const words = { 0: '0000XXXX11111111', 1: '0000101100010000' }
  assert.deepEqual(parseMemoryImage('0: 0XFF\n1: 0B10', 16, 2), words)
  assert.deepEqual(parseMemoryImage(formatMemoryImage(words, 16, 2), 16, 2), words)
  assert.throws(() => parseMemoryImage('0: 0X100', 8, 2), /width/i)
  assert.throws(() => parseMemoryImage('0: 0B100000000', 8, 2), /width/i)
})

test('resizing a memory image preserves data and rejects loss of nonzero or unknown bits and addresses', () => {
  const node = { ...component('m', 'RAM', 5), addressBits: 8, contents: { 7: '00X11' } }
  assert.deepEqual(resizeMemory(node, 3, 3), { ...node, width: 3, addressBits: 3, contents: { 7: 'X11' } })
  assert.deepEqual(resizeMemory(node, 7, 10), { ...node, width: 7, addressBits: 10, contents: { 7: '0000X11' } })
  assert.throws(() => resizeMemory(node, 2, 3), /width|bits/i)
  assert.throws(() => resizeMemory(node, 5, 2), /address/i)
  assert.throws(() => resizeMemory(node, 0, 3), /width|bits/i)
  assert.throws(() => resizeMemory(node, 5, 25), /address/i)
  assert.deepEqual(node.contents, { 7: '00X11' })
})

test('Buffer and Input 2 can share Output 2 while the Buffer input stays upstream', () => {
  const nodes = [component('input', 'Input'), component('buffer', 'Buffer'), component('output', 'Output'),
    component('input2', 'Input'), component('output2', 'Output')]
  const doc = { ...circuit(), nodes, wires: [line('input', 'buffer'), line('input', 'output'), line('input2', 'output2')] }
  doc.wires.push(connectPins(doc, endpoint('buffer'), endpoint('output2'), []))
  const compiled = topology(validateDocument(doc))
  const resolver = compiled.nodes.find(n => n.kind === 'Resolved Net')
  assert.equal(resolver.inputCount, 2)
  assert.deepEqual(compiled.wires.filter(w => w.to.node === resolver.id).map(w => w.from), [endpoint('buffer'), endpoint('input2')])
  assert.deepEqual(compiled.wires.filter(w => w.from.node === resolver.id).map(w => w.to), [endpoint('output2')])
  assert.deepEqual(compiled.wires.filter(w => w.from.node === 'input').map(w => w.to), [endpoint('buffer'), endpoint('output')])
})

test('separate output pins of one component resolve different shared nets', () => {
  const nodes = [component('a', 'Splitter', 2), component('b', 'Splitter', 2), component('q0', 'Output'), component('q1', 'Output')]
  const wires = [0, 1].flatMap(bit => [line('a', 'q' + bit, bit), line('b', 'q' + bit, bit)])
  for (const order of [wires, [...wires].reverse()]) {
    const doc = validateDocument({ ...circuit(), nodes, wires: order })
    const compiled = topology(doc)
    const resolvers = compiled.nodes.filter(n => n.kind === 'Resolved Net')
    assert.equal(new Set(resolvers.map(n => n.id)).size, 2)
    for (const i of [0, 1]) {
      const resolver = compiled.wires.find(w => w.to.node === 'q' + i).from.node
      assert.deepEqual(compiled.wires.filter(w => w.to.node === resolver).map(w => w.from), [endpoint('a', i), endpoint('b', i)])
    }
  }
})

test('start a net at an input pin, chain probes, and infer its width from either end in any order', () => {
  const inputPin = node => ({ ...endpoint(node), side: 'in' })
  const nodes = [component('out', 'Output', 128), component('p1', 'Probe', 1), component('p2', 'Probe', 4), component('c', 'Controlled Buffer', 128)]
  const wires = [{ from: inputPin('p1'), to: endpoint('p2'), points: [] },
    { from: inputPin('out'), to: endpoint('p2'), points: [] }]
  for (const order of [wires, [...wires].reverse()]) {
    const saved = validateDocument({ ...circuit(), nodes, wires: order })
    assert.deepEqual(saved.nodes.map(n => n.width), [128, 128, 128, 128])
    assert.deepEqual(validateDocument(JSON.parse(JSON.stringify(saved))), saved)
    const floating = topology(saved)
    const sender = floating.nodes.find(n => n.kind === 'Input')
    assert.equal(sender.value, 'Z'.repeat(128))
    assert.deepEqual(floating.wires.filter(w => w.from.node === sender.id).map(w => w.to.node).sort(), ['out', 'p1', 'p2'])
    const drive = connectPins(saved, endpoint('c'), endpoint('p1'), [])
    const compiled = topology(validateDocument({ ...saved, wires: [...order, drive] }))
    assert.deepEqual(compiled.wires.filter(w => w.from.node === 'c').map(w => w.to.node).sort(), ['out', 'p1', 'p2'])
  }
  assert.deepEqual(pinWidths(nodes[3], 'to'), [128, 1])
})

test('plexers expose numbered channels, select widths and engine settings after a file round trip', () => {
  const cases = [
    ['Multiplexer', { width: 1, selectBits: 1 }, { width: 128, selectBits: 2 }, [128, 128, 128, 128, 2], [128]],
    ['Demultiplexer', { width: 1, selectBits: 1 }, { width: 8, selectBits: 3 }, [8, 3], Array(8).fill(8)],
    ['Decoder', { width: 1, selectBits: 1 }, { width: 1, selectBits: 7 }, [7], Array(128).fill(1)],
    ['Bit Selector', { width: 8, outputBits: 1 }, { width: 10, outputBits: 3 }, [10, 2], [3]],
  ]
  for (const [kind, defaults, properties, inputs, outputs] of cases) {
    assert.deepEqual(defaultComponentProperties(kind), defaults)
    const node = { ...component('p', kind), ...properties }
    const doc = { ...circuit(), nodes: [node] }
    const saved = validateDocument(JSON.parse(JSON.stringify(doc)))
    assert.deepEqual(saved, doc)
    assert.deepEqual(topology(saved).nodes, [{ id: 'p', kind, ...properties }])
    assert.deepEqual(pinWidths(node, 'to'), inputs)
    assert.deepEqual(pinWidths(node, 'from'), outputs)
    const bare = component('p', kind, defaults.width)
    const normalized = validateDocument({ ...doc, nodes: [bare] })
    assert.deepEqual(normalized.nodes[0], { ...bare, ...defaults })
    assert.deepEqual(topology(normalized).nodes, topology({ ...doc, nodes: [bare] }).nodes)
  }
  for (const [width, outputBits, select] of [[128, 1, 7], [8, 3, 2], [4, 2, 1], [8, 8, 1], [1, 128, 1]]) {
    const node = { ...component('b', 'Bit Selector', width), outputBits }
    assert.deepEqual(pinWidths(node, 'to'), [width, select])
    assert.deepEqual(pinWidths(node, 'from'), [outputBits])
  }
})

test('plexer imports validate pin settings and probe widths use each output channel', () => {
  const check = (kind, width, properties) => validateDocument({
    ...circuit(), nodes: [{ ...component('m', kind, width), ...properties }],
  })
  for (const value of [0, 8, 1.5, null, '2']) assert.throws(() => check('Multiplexer', 1, { selectBits: value }), /select bits/i)
  for (const value of [0, 129, 2.5, null, '2']) assert.throws(() => check('Bit Selector', 1, { outputBits: value }), /bits|width/i)
  for (const kind of ['Bit Selector', 'AND']) assert.throws(() => check(kind, 1, { selectBits: 2 }), /select bits/i)
  for (const kind of ['Multiplexer', 'Demultiplexer', 'Decoder', 'OR']) assert.throws(() => check(kind, 1, { outputBits: 3 }), /output bits/i)
  assert.throws(() => check('Decoder', 2, {}), /width|1 bit/i)
  const doc = { ...circuit(), nodes: [
    { ...component('d', 'Demultiplexer', 128), selectBits: 7 }, component('p', 'Probe'),
  ], wires: [line('d', 'p', 127)] }
  assert.equal(validateDocument(doc).nodes[1].width, 128)
  assert.throws(() => validateDocument({ ...doc, wires: [line('d', 'p', 128)] }), /pin/i)
})

test('changing plexer select width retains the moving mux select contact and rejects removing wired channels', () => {
  const mux = { ...component('m', 'Multiplexer', 4), selectBits: 1 }
  const wires = [line('a', 'm', 0, 1), line('m', 'q'),
    { from: { ...endpoint('m', 2), side: 'in' }, to: endpoint('p'), points: [{ x: 12, y: 12 }] }]
  const doc = { ...circuit(), nodes: [mux, component('a', 'Input', 4), component('q', 'Probe'), component('p', 'Probe')], wires }
  const grown = validateDocument(setSelectBits(doc, 'm', 2))
  assert.equal(doc.wires[2].from.pin, 2)
  assert.deepEqual(grown.wires[2], { ...wires[2], from: { ...wires[2].from, pin: 4 } })
  assert.equal(grown.nodes.find(n => n.id === 'p').width, 2)
  assert.deepEqual(grown.wires.slice(0, 2), wires.slice(0, 2))
  const compiled = topology(grown)
  const floating = compiled.nodes.find(n => n.value === 'ZZ')
  assert.deepEqual(compiled.wires.filter(w => w.from.node === floating.id).map(w => w.to), [endpoint('m', 4), endpoint('p')])
  assert.deepEqual(compiled.wires.find(w => w.from.node === 'a').to, endpoint('m', 1))
  assert.deepEqual(validateDocument(setSelectBits(grown, 'm', 1)), validateDocument(doc))
  const direct = { ...doc, nodes: [...doc.nodes, component('s', 'Input')], wires: [line('s', 'm', 0, 2)] }
  assert.equal(setSelectBits(direct, 'm', 2).wires[0].to.pin, 4)
  assert.throws(() => validateDocument(setSelectBits(direct, 'm', 2)), /width mismatch/i)
  const inUse = { ...grown, wires: [...grown.wires, line('a', 'm', 0, 2)] }
  assert.throws(() => setSelectBits(inUse, 'm', 1), /disconnect/i)
  for (const kind of ['Demultiplexer', 'Decoder']) {
    const connected = { ...circuit(), nodes: [{ ...component('m', kind), selectBits: 2 }, component('p', 'Probe')],
      wires: [{ from: { ...endpoint('p'), side: 'in' }, to: { ...endpoint('m', 2), side: 'out' }, points: [] }] }
    assert.throws(() => setSelectBits(connected, 'm', 1), /disconnect/i)
    assert.deepEqual(setSelectBits(connected, 'm', 3).wires, connected.wires)
  }
})

test('arithmetic parts expose the right data, control and flag widths in saved circuits', () => {
  for (const width of [1, 5, 8, 128]) {
    const shiftWidth = Math.max(1, Math.ceil(Math.log2(width)))
    for (const [kind, inputs, outputs] of [
      ['Adder', [width, width, 1], [width, 1]],
      ['Subtractor', [width, width, 1], [width, 1]],
      ['Multiplier', [width, width, width], [width, width]],
      ['Divider', [width, width, width], [width, width]],
      ['Negator', [width], [width]],
      ['Comparator', [width, width], [1, 1, 1]],
      ['Shifter', [width, shiftWidth], [width]],
      ['Absolute', [width], [width]],
    ]) {
      assert.equal(defaultComponentProperties(kind).width, 8, kind + ' defaults to 8 bits')
      const part = component('part', kind, width)
      const doc = validateDocument({ ...circuit(), nodes: [part, component('p', 'Probe')],
        wires: [line('part', 'p', outputs.length - 1)] })
      assert.deepEqual(pinWidths(doc.nodes[0], 'to'), inputs, kind)
      assert.deepEqual(pinWidths(doc.nodes[0], 'from'), outputs, kind)
      assert.equal(doc.nodes[1].width, outputs.at(-1))
      assert.deepEqual(topology(validateDocument(JSON.parse(JSON.stringify(doc)))), topology(doc))
    }
  }
})

test('arithmetic mode settings default consistently and are validated by component kind', () => {
  function doc(kind, properties = {}) {
    return validateDocument({ ...circuit(), nodes: [{ ...component('part', kind, 16), ...properties }] })
  }
  for (const [kind, prop, modes] of [
    ['Comparator', 'numericType', ['unsigned', 'signed']],
    ['Shifter', 'shiftType', ['logical-left', 'logical-right', 'arithmetic-right', 'rotate-left', 'rotate-right']],
  ]) {
    assert.equal(defaultComponentProperties(kind)[prop], modes[0])
    assert.equal(doc(kind).nodes[0][prop], modes[0])
    assert.equal(topology({ ...circuit(), nodes: [component('part', kind, 16)] }).nodes[0][prop], modes[0])
    for (const mode of modes) assert.equal(topology(doc(kind, { [prop]: mode })).nodes[0][prop], mode)
    for (const invalid of [null, '', 'bad', 0]) assert.throws(() => doc(kind, { [prop]: invalid }), /type/i)
    assert.throws(() => doc('Adder', { [prop]: modes[0] }), /type/i)
  }
})
