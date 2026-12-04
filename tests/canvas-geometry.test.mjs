import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bendPath, bodyHeight, pinPath, pins, route, hitSegment, compileBranches, fitViewport,
  selectionBounds, symbolFootprint, translatedWirePoints,
} from '../web/canvas-geometry.ts'
import { autoRoute, crossesBody } from '../web/wire-routing.ts'
import { CanvasLayout } from '../web/canvas-layout.ts'
import { terminalKey } from '../web/model.ts'

const point = (x, y) => ({ x, y })
const source = point(60, 48)
const sink = point(180, 96)

test('the switch output stays outside its body and inside its selection after rotation and resizing', () => {
  for (const size of [0.5, 1, 3]) {
    for (const [rotation, dx, dy] of [[0, 45, 0], [90, 0, 45], [180, -45, 0], [270, 0, -45]]) {
      const node = { id: 'sw', kind: 'Switch', value: '0', width: 1, x: 120, y: 96, sizePercent: size * 100, rotation }
      const ends = pins(node)
      assert.deepEqual(ends.map(p => [p.side, p.pin, p.width, p.x, p.y, p.rotation ?? 0]),
        [['out', 0, 1, 120 + dx * size, 96 + dy * size, rotation]])
      const [p] = ends, body = symbolFootprint(node), selection = selectionBounds(node)
      assert(p.x < body.left || p.x > body.right || p.y < body.top || p.y > body.bottom)
      assert(selection.left < p.x && p.x < selection.right && selection.top < p.y && p.y < selection.bottom)
    }
  }
})

test('moving one fan-out retains other nets and matches a complete layout in paint order', () => {
  const nodes = [], wires = []
  for (const [net, count] of [2, 1, 2].entries()) {
    const y = net * 360, id = 'src' + net
    nodes.push({ id, kind: 'Input', label: id, x: 0, y, width: 1, value: '0' })
    for (let i = 0; i < count; i++) {
      const dest = { id: id + '-' + i, kind: 'Output', label: 'Out', x: 300, y: y + 96 * i, width: 1 }
      nodes.push(dest)
      wires.push({ from: { node: id, pin: 0 }, to: { node: dest.id, pin: 0 }, points: [point(144, y)] })
    }
  }
  const doc = { version: 1, name: 'Branched buses', nodes, wires }
  const layout = new CanvasLayout()
  layout.setDocument(doc, false)
  layout.rebuildLines()
  const unaffected = layout.traces.find(trace => trace.source.node === 'src2')
  const moved = { ...nodes[0], x: 48, y: 24 }
  layout.placeNode(moved)
  layout.rebuildLines(new Set([moved.id]))
  assert.equal(layout.traces.find(trace => trace.source.node === 'src2'), unaffected)
  const full = new CanvasLayout()
  full.setDocument({ ...doc, nodes: [moved, ...nodes.slice(1)] }, false)
  full.rebuildLines()
  assert.deepEqual(layout.traces, full.traces)
  assert.deepEqual(layout.junctions, full.junctions)
  assert.deepEqual(layout.sharedPaintOrder, full.sharedPaintOrder)
})

test('replacing a layout revision restores previewed pins, paint order and signal sources', () => {
  const a = { id: 'a', kind: 'NOT', label: 'A', width: 1, x: 0, y: 0 }
  const b = { ...a, id: 'b', x: 192 }
  const doc = { version: 1, name: '', nodes: [a, b], wires: [] }
  const layout = new CanvasLayout()
  layout.setDocument(doc, false)
  layout.placeNode({ ...b, y: 48 })
  const moved = { ...a, x: 24 }
  layout.setDocument({ ...doc, nodes: [moved, b] }, true)
  assert.deepEqual([...layout.items.values()].map(item => item.pins), [pins(moved), pins(b)])

  layout.setDocument({ ...doc, nodes: [b, moved] }, true)
  assert.deepEqual([...layout.items.keys()], ['b', 'a'])
  const source = { node: 'driver', pin: 1 }
  const sources = new Map([[terminalKey({ node: 'b', pin: 0 }, 'out'), source]])
  layout.setDocument({ ...doc, nodes: [b, moved] }, true, sources)
  assert.deepEqual(layout.items.get('b').outputSignals, [source])
})

test('layout edits reuse unaffected wires and refresh changed routes and pin counts', () => {
  const nodes = Array.from({ length: 4 }, (_, i) => ({
    id: String(i), kind: 'AND', label: 'Gate', width: 1, x: i % 2 * 300, y: Math.floor(i / 2) * 240,
  }))
  const wire = (i, pin) => ({ from: { node: String(i), pin: 0 }, to: { node: String(i + 1), pin }, points: [] })
  const wires = [wire(0, 0), wire(2, 0)]
  const doc = { version: 1, name: '', nodes, wires }
  const layout = new CanvasLayout()
  layout.setDocument(doc, false)
  layout.rebuildLines()
  const untouched = layout.lines[0].path
  const moved = { ...doc, nodes: [...nodes.slice(0, 3), { ...nodes[3], y: 276 }], wires: wires.slice() }
  const refresh = next => {
    layout.rebuildLines(layout.setDocument(next, true))
    const full = new CanvasLayout()
    full.setDocument(next, false)
    full.rebuildLines()
    assert.deepEqual(layout.traces, full.traces)
    assert.deepEqual(layout.junctions, full.junctions)
  }
  refresh(moved)
  assert.equal(layout.lines[0].path, untouched)
  const rerouted = { ...moved, nodes: moved.nodes.slice(), wires: [wires[0], { ...wires[1], points: [point(120, 180)] }] }
  refresh(rerouted)
  // The destination loses both input pins; its wire is skipped by a complete rebuild.
  refresh({ ...rerouted, nodes: [...moved.nodes.slice(0, 3), { ...moved.nodes[3], kind: 'Input', value: '0' }] })
  assert.equal(layout.lines.length, 1)
})

test('canvas endpoint lookup stays on the requested side when pin counts change', () => {
  const layout = new CanvasLayout()
  for (const kind of ['Multiplexer', 'Decoder', 'Input', 'Output', 'Tunnel']) {
    const node = { id: 'part', kind, label: kind, width: 1, selectBits: 7, rotation: 90, x: 0, y: 0 }
    layout.placeNode(node)
    const placed = layout.items.get(node.id).pins
    for (const side of ['in', 'out']) {
      const contacts = placed.filter(pin => pin.side === side)
      for (const contact of contacts) assert.equal(layout.getPin(contact, side), contact)
      for (const pin of [-1, contacts.length]) assert.equal(layout.getPin({ node: node.id, pin }, side), undefined)
    }
  }
})

test('arithmetic operands, auxiliary pins and comparison flags keep their routing directions when rotated', () => {
  const west = (y, width) => [-48, y, 0, width], east = (y, width) => [48, y, 0, width]
  const cases = [
    ...['Adder', 'Subtractor', 'Multiplier', 'Divider'].map(kind => {
      const aux = kind === 'Adder' || kind === 'Subtractor' ? 1 : 128
      return [kind, [west(-12, 128), west(12, 128), [0, -48, 90, aux]], [east(0, 128), [0, 48, 90, aux]]]
    }),
    ['Comparator', [west(-12, 128), west(12, 128)], [east(-24, 1), east(0, 1), east(24, 1)]],
    ['Shifter', [west(-12, 128), west(12, 7)], [east(0, 128)]],
    ...['Negator', 'Absolute'].map(kind => [kind, [west(0, 128)], [east(0, 128)]]),
  ]
  for (const [kind, inputs, outputs] of cases) {
    for (const rotation of [0, 90, 180, 270]) for (const sizePercent of [50, 100, 300]) {
      const node = { id: 'a', kind, label: kind, x: 240, y: 192, width: 128, sizePercent, rotation }
      const ends = pins(node), box = selectionBounds(node), body = symbolFootprint(node)
      const expected = [...inputs, ...outputs].map(([x, y, turn, width], i) => {
        if (rotation === 90) [x, y] = [-y, x]
        if (rotation === 180) [x, y] = [-x, -y]
        if (rotation === 270) [x, y] = [y, -x]
        const input = i < inputs.length
        return [input ? 'in' : 'out', input ? i : i - inputs.length, width,
          node.x + x * sizePercent / 100, node.y + y * sizePercent / 100, (rotation + turn) % 360]
      })
      assert.deepEqual(ends.map(p => [p.side, p.pin, p.width, p.x, p.y, p.rotation ?? 0]), expected, kind)
      for (const p of ends) {
        assert(box.left < p.x && p.x < box.right && box.top < p.y && p.y < box.bottom)
        assert(p.x < body.left || p.x > body.right || p.y < body.top || p.y > body.bottom)
      }
      if (inputs.length === 3) assert(!crossesBody(autoRoute(ends.at(-1), ends[2], [body]), body))
    }
  }
})

test('plexer channel numbers run top-down and the separate select pin rotates with the symbol', () => {
  for (const kind of ['Multiplexer', 'Demultiplexer', 'Decoder', 'Bit Selector']) {
    for (const selectBits of [1, 3, 7]) {
      const lanes = 2 ** selectBits
      const channelRows = Array.from({ length: lanes }, (_, i) => (i - (lanes - 1) / 2) * 24)
      const dataWidth = kind === 'Decoder' ? 1 : 16
      const inputs = kind === 'Multiplexer' ? channelRows : kind === 'Decoder' ? [] : [0]
      const outputs = kind === 'Demultiplexer' || kind === 'Decoder' ? channelRows : [0]
      for (const rotation of [0, 90, 180, 270]) {
        for (const sizePercent of [50, 100, 300]) {
          const node = { id: 'p', label: kind, kind, width: dataWidth, outputBits: 4, selectBits,
            x: 240, y: 192, sizePercent, rotation }
          const ends = pins(node)
          const scale = sizePercent / 100
          const height = kind === 'Bit Selector' ? 48 : lanes * 24
          assert.equal(bodyHeight(node), height * scale)
          const points = [...inputs.map((y, i) => ['in', i, dataWidth, -42, y]),
            ['in', inputs.length, kind === 'Bit Selector' ? 2 : selectBits, 0, height / 2 + 12],
            ...outputs.map((y, i) => ['out', i, kind === 'Bit Selector' ? 4 : dataWidth, 42, y])]
          assert.deepEqual(ends.map(p => [p.side, p.pin, p.width, p.x, p.y]),
            points.map(([side, i, width, x, y]) => {
              if (rotation === 90) [x, y] = [-y, x]
              if (rotation === 180) [x, y] = [-x, -y]
              if (rotation === 270) [x, y] = [y, -x]
              return [side, i, width, node.x + x * scale, node.y + y * scale]
            }), kind + ' at ' + rotation)
          assert.equal(ends[inputs.length].rotation ?? 0, (rotation + 270) % 360)
          const box = selectionBounds(node), body = symbolFootprint(node)
          for (const pin of ends) {
            assert(box.left < pin.x && pin.x < box.right && box.top < pin.y && pin.y < box.bottom)
            assert(pin.x < body.left || pin.x > body.right || pin.y < body.top || pin.y > body.bottom)
          }
          assert(!crossesBody(autoRoute(ends.at(-1), ends[inputs.length], [body]), body))
        }
      }
    }
  }
})

test('each memory pin has a distinct selectable center outside its body at every orientation', () => {
  const cases = [
    ['Flip-Flop', 'd', [-24, 0, 24], [-12, 12]],
    ['Flip-Flop', 't', [-24, 0, 24], [-12, 12]],
    ['Flip-Flop', 'jk', [-36, 12, 36, -12], [-12, 12]],
    ['Flip-Flop', 'sr', [-36, 12, 36, -12], [-12, 12]],
    ['Register', undefined, [-36, -12, 12, 36], [0]],
    ['RAM', undefined, [-36, -12, 12, 36], [0]],
    ['ROM', undefined, [0], [0]],
  ]
  for (const [kind, flipFlopType, inputs, outputs] of cases) {
    for (const rotation of [0, 90, 180, 270]) {
      for (const sizePercent of [50, 100, 300]) {
        const node = { id: 'm', kind, label: kind, x: 240, y: 192, rotation, sizePercent,
          width: kind === 'Flip-Flop' ? 1 : 128, addressBits: 8, flipFlopType }
        const ends = pins(node)
        const offsets = [...inputs.map(y => [-60, y]), ...outputs.map(y => [60, y])]
        const positions = offsets.map(([x, y]) => {
          if (rotation === 90) [x, y] = [-y, x]
          if (rotation === 180) [x, y] = [-x, -y]
          if (rotation === 270) [x, y] = [y, -x]
          return [240 + x * sizePercent / 100, 192 + y * sizePercent / 100]
        })
        assert.deepEqual(ends.map(p => [p.x, p.y]), positions, `${kind} ${flipFlopType ?? ''} at ${rotation}°`)
        const box = selectionBounds(node), body = symbolFootprint(node)
        for (const pin of ends) {
          assert(box.left < pin.x && pin.x < box.right && box.top < pin.y && pin.y < box.bottom)
          assert(pin.x < body.left || pin.x > body.right || pin.y < body.top || pin.y > body.bottom)
        }
        const out = ends.at(-1), input = ends[0]
        const feedback = autoRoute(out, input, [body])
        assert(feedback.slice(1).every((p, i) => p.x === feedback[i].x || p.y === feedback[i].y))
        assert(!crossesBody(feedback, body), 'the feedback route clears the resized and rotated body')
      }
    }
  }
})

test('an LED fits a 24-unit cell and rotates its single input around the pixel center', () => {
  const pixel = { id: 'p', kind: 'LED', label: 'Pixel', x: 120, y: 96, width: 1 }
  for (const size of [0.5, 1, 2]) {
    for (const [rotation, dx, dy] of [[0, -10, 0], [90, 0, -10], [180, 10, 0], [270, 0, 10]]) {
      const node = { ...pixel, sizePercent: 100 * size, rotation }
      assert.equal(bodyHeight(node), 18 * size)
      assert.deepEqual(selectionBounds(node), { left: 120 - 12 * size, right: 120 + 12 * size,
        top: 96 - 12 * size, bottom: 96 + 12 * size })
      assert.deepEqual(pins(node).map(p => [p.side, p.pin, p.width, p.x, p.y]),
        [['in', 0, 1, 120 + dx * size, 96 + dy * size]])
    }
  }
})

test('gate bounds enclose distinct input rows and the output stays centered as inputs are added', () => {
  const gate = { id: 'g', kind: 'NOR', width: 8, x: 120, y: 96 }
  for (const inputCount of [2, 3, 32]) {
    const node = { ...gate, inputCount }
    const points = pins(node)
    const inputs = points.filter(p => p.side === 'in')
    assert.equal(inputs.length, inputCount)
    assert.deepEqual(points.filter(p => p.side === 'out'), [
      { node: 'g', side: 'out', pin: 0, width: 8, x: 171, y: 96 },
    ])
    for (const [index, input] of inputs.entries()) {
      assert.equal(input.pin, index)
      assert.equal(input.width, 8)
      assert.equal(input.x, 78)
      assert(Math.abs(input.y - node.y) < bodyHeight(node) / 2, 'pin must be inside the body height')
      if (index) assert.equal(input.y - inputs[index - 1].y, 24)
    }
  }
  assert.equal(bodyHeight(gate), 48)
  assert.deepEqual(pins(gate).map(p => p.y), [84, 108, 96])
})

test('compact pins clear the body, including wide terminals, XOR curves and inverted outputs', () => {
  const offsets = (kind, side) => pins({ id: 'n', kind, width: 1, x: 0, y: 0 })
    .filter(p => p.side === side).map(p => p.x)
  for (const kind of ['AND', 'OR', 'NAND', 'NOR']) assert.deepEqual(offsets(kind, 'in'), [-42, -42])
  assert.deepEqual(offsets('NOT', 'in'), [-42])
  for (const kind of ['XOR', 'XNOR']) assert.deepEqual(offsets(kind, 'in'), [-48, -48])
  for (const kind of ['Output', 'Probe']) assert.deepEqual(offsets(kind, 'in'), [-51])
  for (const kind of ['Input', 'NAND', 'NOR', 'XNOR']) assert.deepEqual(offsets(kind, 'out'), [51])
  for (const kind of ['Clock', 'NOT']) assert.deepEqual(offsets(kind, 'out'), [45])
  for (const kind of ['AND', 'OR', 'XOR', 'Splitter', 'Joiner']) assert.deepEqual(offsets(kind, 'out'), [42])
})

test('a buffer has two collinear bus pins just outside its triangle after resizing and rotation', () => {
  for (const sizePercent of [50, 100, 300]) {
    const scale = sizePercent / 100
    for (const [rotation, dx, dy] of [[0, 1, 0], [90, 0, 1], [180, -1, 0], [270, 0, -1]]) {
      const node = { id: 'b', kind: 'Buffer', width: 128, x: 120, y: 96, sizePercent, rotation }
      const ends = pins(node)
      assert.deepEqual(ends.map(p => [p.side, p.pin, p.width, p.x, p.y]), [
        ['in', 0, 128, node.x - 42 * scale * dx, node.y - 42 * scale * dy],
        ['out', 0, 128, node.x + 42 * scale * dx, node.y + 42 * scale * dy],
      ])
      const halfWidth = (dx ? 31 : 23) * scale, halfHeight = (dy ? 31 : 23) * scale
      assert.deepEqual(symbolFootprint(node), { left: node.x - halfWidth, right: node.x + halfWidth,
        top: node.y - halfHeight, bottom: node.y + halfHeight })
    }
  }
})

test('the low bit is the first numbered splitter and joiner pin', () => {
  for (const [kind, side] of [
    ['Splitter', 'out'],
    ['Joiner', 'in'],
  ]) {
    const result = pins({ id: 'bus', kind, width: 4, x: 120, y: 96 }).filter((p) => p.side === side)
    assert.deepEqual(
      result.map((p) => [p.pin, p.y, p.width]),
      [
        [0, 60, 1],
        [1, 84, 1],
        [2, 108, 1],
        [3, 132, 1],
      ],
    )
  }
})

test('the controlled buffer routes its one-bit enable perpendicular to the data path', () => {
  for (const sizePercent of [50, 100, 300]) {
    const scale = sizePercent / 100
    for (const [rotation, dx, dy] of [[0, 1, 0], [90, 0, 1], [180, -1, 0], [270, 0, -1]]) {
      const node = { id: 'b', kind: 'Controlled Buffer', width: 128, x: 120, y: 96, sizePercent, rotation }
      const ends = pins(node), box = selectionBounds(node), body = symbolFootprint(node)
      assert.deepEqual(ends.map(p => [p.side, p.pin, p.width, p.x, p.y, p.rotation ?? 0]), [
        ['in', 0, 128, node.x - 42 * scale * dx, node.y - 42 * scale * dy, rotation],
        ['in', 1, 1, node.x - 24 * scale * dy, node.y + 24 * scale * dx, (rotation + 270) % 360],
        ['out', 0, 128, node.x + 42 * scale * dx, node.y + 42 * scale * dy, rotation],
      ])
      for (const p of ends) {
        assert(box.left < p.x && p.x < box.right && box.top < p.y && p.y < box.bottom)
        assert(p.x < body.left || p.x > body.right || p.y < body.top || p.y > body.bottom)
      }
    }
  }
})

test('a bit extender keeps the data pins centered and rotates its optional fill pin and lead together', () => {
  const extender = { id: 'ext', label: 'Extend', kind: 'Bit Extender', inputWidth: 6, width: 13,
    x: 120, y: 120, sizePercent: 150 }
  for (const [rotation, west, north, east] of [
    [0, [57, 120], [120, 66], [183, 120]], [90, [120, 57], [174, 120], [120, 183]],
    [180, [183, 120], [120, 174], [57, 120]], [270, [120, 183], [66, 120], [120, 57]],
  ]) {
    for (const extensionType of ['zero', 'one', 'sign', 'input']) {
      const node = { ...extender, rotation, extensionType }
      const ends = pins(node), box = selectionBounds(node)
      const expected = [['in', 0, 6, ...west, rotation]]
      if (extensionType === 'input') expected.push(['in', 1, 1, ...north, (rotation + 90) % 360])
      expected.push(['out', 0, 13, ...east, rotation])
      assert.deepEqual(ends.map(p => [p.side, p.pin, p.width, p.x, p.y, p.rotation ?? 0]), expected)
      for (const p of ends) assert(box.left < p.x && p.x < box.right && box.top < p.y && p.y < box.bottom)
    }
  }
})

test('both tunnel wiring roles share a single physical tip through all four rotations', () => {
  const node = { id: 'net', label: 'DATA', kind: 'Tunnel', width: 8, x: 120, y: 120, sizePercent: 150 }
  for (const [rotation, x, y] of [[0, 48, 120], [90, 120, 78], [180, 192, 120], [270, 120, 162]]) {
    const [input, output, ...extra] = pins({ ...node, rotation })
    assert.deepEqual(extra, [])
    for (const pin of [input, output]) assert.deepEqual([pin.x, pin.y, pin.pin, pin.width], [x, y, 0, 8])
    assert.deepEqual([input.side, output.side], ['in', 'out'])
    assert.equal(input.rotation ?? 0, rotation)
    assert.equal(output.rotation ?? 0, (rotation + 180) % 360)
  }
})

test('the transistor keeps source and drain collinear and the gate on its own side after resizing and rotation', () => {
  const transistor = { id: 't', kind: 'Transistor', width: 8, x: 120, y: 120, sizePercent: 150 }
  for (const [rotation, source, top, drain, bottom] of [
    [0, [84, 120], [120, 84], [156, 120], [120, 156]],
    [90, [120, 84], [156, 120], [120, 156], [84, 120]],
    [180, [156, 120], [120, 156], [84, 120], [120, 84]],
    [270, [120, 156], [84, 120], [120, 84], [156, 120]],
  ]) {
    for (const gateLocation of [undefined, 'top', 'bottom']) {
      const node = { ...transistor, gateLocation, rotation }
      const gate = gateLocation === 'bottom' ? bottom : top
      const heading = (rotation + (gateLocation === 'bottom' ? 270 : 90)) % 360
      const ends = pins(node), box = selectionBounds(node)
      assert.deepEqual(ends.map(p => [p.side, p.pin, p.width, p.x, p.y, p.rotation ?? 0]),
        [['in', 0, 8, ...source, rotation], ['in', 1, 1, ...gate, heading], ['out', 0, 8, ...drain, rotation]])
      for (const p of ends) assert(box.left < p.x && p.x < box.right && box.top < p.y && p.y < box.bottom)
    }
  }
})

test('component size scales gate bodies, selection bounds, and pins about the same center', () => {
  const node = { id: 'g', kind: 'NOR', width: 8, inputCount: 3, x: 120, y: 96, sizePercent: 150 }
  assert.equal(bodyHeight(node), 108)
  assert.deepEqual(selectionBounds(node), { left: 42, right: 198, top: 34.5, bottom: 157.5 })
  assert.deepEqual(pins(node).map(p => [p.x, p.y]), [[57, 60], [57, 96], [57, 132], [196.5, 96]])
})

test('shrinking a splitter or joiner halves the row spacing and the selection box', () => {
  for (const [kind, side, x] of [['Splitter', 'out', 141], ['Joiner', 'in', 99]]) {
    const node = { id: 'b', kind, width: 4, x: 120, y: 96, sizePercent: 50 }
    const rows = pins(node).filter(p => p.side === side)
    assert.deepEqual(rows.map(p => [p.pin, p.x, p.y]), [[0, x, 78], [1, x, 90], [2, x, 102], [3, x, 114]])
    assert.equal(bodyHeight(node), 48)
    assert.deepEqual(selectionBounds(node), { left: 94, right: 146, top: 69.5, bottom: 122.5 })
  }
})

test('clockwise quarter turns transform scaled splitter pins and selection extents without reordering bits', () => {
  const bus = { id: 's', kind: 'Splitter', width: 4, x: 192, y: 156, sizePercent: 150 }
  const orientations = [
    [0,   [[129, 156], [255, 102], [255, 138], [255, 174], [255, 210]]],
    [90,  [[192, 93], [246, 219], [210, 219], [174, 219], [138, 219]]],
    [180, [[255, 156], [129, 210], [129, 174], [129, 138], [129, 102]]],
    [270, [[192, 219], [138, 93], [174, 93], [210, 93], [246, 93]]],
  ]
  for (const [rotation, expected] of orientations) {
    const node = { ...bus, rotation }
    const result = pins(node)
    assert.deepEqual(result.map(p => [p.x, p.y]), expected)
    assert.deepEqual(result.filter(p => p.side === 'out').map(p => p.pin), [0, 1, 2, 3])
    const halfWidth = rotation % 180 ? 79.5 : 78
    const halfHeight = rotation % 180 ? 78 : 79.5
    assert.deepEqual(selectionBounds(node), { left: 192 - halfWidth, right: 192 + halfWidth,
      top: 156 - halfHeight, bottom: 156 + halfHeight })
  }
})

test('a backward route leaves both gate bodies clear and stays orthogonal', () => {
  const start = point(180, 96)
  const end = point(60, 84)
  const path = route(start, end, [])
  assert(path[1].x > start.x)
  assert(path.at(-2).x < end.x)
  assert(path.slice(1).every((p, i) => p.x === path[i].x || p.y === path[i].y))
})

test('nearby forward pins use their gap without a return loop', () => {
  const end = point(72, 48)
  assert.deepEqual(route(source, end, []), [source, end])
  assert.deepEqual(route(source, source, []), [source])
  for (const p of route(source, point(72, 84), [])) {
    assert(p.x >= source.x && p.x <= 72 && p.y >= source.y && p.y <= 84)
  }
})

test('a free bend follows the chosen axis and aligns with imported pin coordinates', () => {
  const start = point(173, 131)
  const horizontal = bendPath([start], 'h', point(242, 133))
  assert.deepEqual(horizontal, [start, point(240, 131)])
  assert.deepEqual(bendPath(horizontal, 'v', point(263, 182)), [
    ...horizontal, point(240, 180), point(264, 180),
  ])
  assert.deepEqual(bendPath([start], 'v', point(171, 182)), [start, point(173, 180)])
})

test('a first waypoint behind the pin leaves outward and goes around its own gate', () => {
  for (const side of ['out', 'in']) {
    const direction = side === 'out' ? 1 : -1
    const p = (x, y) => point(direction * x, y)
    const start = p(240, 120)
    const bounds = {
      left: Math.min(direction * 132, direction * 228), right: Math.max(direction * 132, direction * 228),
      top: 72, bottom: 150,
    }
    for (const target of [p(84, 120), p(84, 204)]) {
      const path = bendPath([start], 'h', target, { side, bounds })
      assert.deepEqual(path.at(-1), target)
      assert.equal(path[1].y, start.y)
      assert((path[1].x - start.x) * direction > 0)
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i]
        assert(a.x === b.x || a.y === b.y)
        if (a.y === b.y && Math.max(a.x, b.x) > bounds.left && Math.min(a.x, b.x) < bounds.right)
          assert(a.y < bounds.top || a.y > bounds.bottom)
      }
    }
    const forward = p(300, 144)
    assert.deepEqual(bendPath([start], 'h', forward, { side, bounds }), [start, p(300, 120), forward])
  }
})

test('a near-pin manual bend finishes directly in either drawing direction', () => {
  for (const direction of [1, -1]) {
    const p = (x, y) => point(direction * x, y)
    const prefix = [p(60, 48), p(156, 48), p(156, 96)]
    const target = p(167, 96)
    assert.deepEqual(pinPath(prefix, 'h', target, direction), [...prefix, target])
  }
})

test('a waypoint on the starting pin column keeps the horizontal lead in either drawing direction', () => {
  for (const side of ['in', 'out']) {
    const start = point(63, 96), end = point(63, 180)
    const bounds = side === 'out' ? { left: 0, right: 57, top: 60, bottom: 120 }
      : { left: 69, right: 132, top: 60, bottom: 120 }
    const path = bendPath([start], 'h', end, { side, bounds })
    assert.equal(path[1].y, start.y)
    assert(side === 'out' ? path[1].x > start.x : path[1].x < start.x)
    assert.deepEqual(path.at(-1), end)
  }
})

test('a branch leaves its horizontal trunk at the chosen tap and enters the exact pin', () => {
  const tap = point(120, 48)
  assert.deepEqual(pinPath([source, tap], 'v', sink, 1), [source, tap, point(120, 96), sink])
})

test('a branch returning across a gate leaves a vertical trunk at the selected tap', () => {
  const tap = point(336, 96)
  const path = pinPath([point(336, 48), tap], 'h', point(180, 96), 1)
  assert.deepEqual(path[1], tap)
  assert.equal(path[2].y, tap.y)
})

test('a manual return to a pin on the same row runs outside its gate', () => {
  for (const direction of [1, -1]) {
    const p = (x, y) => point(direction * x, y)
    const last = p(336, 96)
    const target = p(180, 96)
    const path = pinPath([p(372, 96), last], 'v', target, direction)
    assert.deepEqual(path.at(-1), target)
    assert((target.x - path.at(-2).x) * direction > 0 && path.at(-2).y === target.y)
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i]
      assert(a.x === b.x || a.y === b.y)
      if (a.y === b.y && Math.min(direction * a.x, direction * b.x) < 264 &&
          Math.max(direction * a.x, direction * b.x) > 216)
        assert(Math.abs(a.y - target.y) >= 36)
    }
  }
})

test('a manual return across a tall bus symbol uses the actual body bounds', () => {
  const target = point(180, 252)
  const bounds = { left: 192, right: 288, top: 60, bottom: 852 }
  const path = pinPath([point(372, 252), point(336, 252)], 'v', target, 1, bounds)
  const crossing = path.slice(1).find((p, i) =>
    p.y === path[i].y && p.x < bounds.left && path[i].x > bounds.right)
  assert(crossing && crossing.y < bounds.top, 'use the shorter lane above the tall gate')
  assert.deepEqual(path.at(-1), target)
})

test('waypoints remain orthogonal after a component moves', () => {
  const bends = [point(96, 48), point(96, 120), point(144, 120)]
  const path = route(point(24, 12), sink, bends)
  assert.deepEqual(path[0], point(24, 12))
  assert.deepEqual(path.at(-1), sink)
  assert(path.slice(1).every((p, i) => p.x === path[i].x || p.y === path[i].y))
  assert.deepEqual(hitSegment(path, point(97, 90), 3)?.at, point(96, 90))
})

test('internal wire bends follow a selection while boundary bends stay anchored', () => {
  const points = [point(36, 60), point(96, 84)]
  const wire = { from: { node: 'a', pin: 0 }, to: { node: 'b', pin: 0 }, points }
  const both = new Set(['a', 'b'])
  assert.deepEqual(translatedWirePoints(wire, both, 24, -12), [point(60, 48), point(120, 72)])
  assert.deepEqual(translatedWirePoints(wire, new Set(['a']), 24, -12), points)
  assert.deepEqual(translatedWirePoints(wire, new Set(['b']), 24, -12), points)
  assert.deepEqual(points, [point(36, 60), point(96, 84)], 'drag previews must leave saved bends intact')
})

test('only paths diverging from a shared source create junctions', () => {
  const trunk = [source, point(120, 48), point(120, 96), sink]
  const branch = [source, point(96, 48), point(96, 72), point(180, 72)]
  const crossing = [point(72, 12), point(72, 144)]
  const value = compileBranches(
    new Map([
      ['a', [trunk, branch]],
      ['b', [crossing]],
    ]),
  )
  assert.deepEqual(value.junctions, [{ ...point(96, 48), net: 'a' }])
})

test('a branch may begin on the vertical portion of a shared path', () => {
  const trunk = [source, point(120, 48), point(120, 96), sink]
  const b = [source, point(120, 48), point(120, 72), point(180, 72)]
  assert.deepEqual(compileBranches(new Map([['net', [trunk, b]]])).junctions, [
    { ...point(120, 72), net: 'net' },
  ])
})

test('shared wire segments are rendered once for a high fan-out source', () => {
  const paths = Array.from({ length: 1000 }, (_, i) => [
    point(0, 0),
    point(12, 0),
    point(12, 12 * (i + 1)),
    point(24, 12 * (i + 1)),
  ])
  const { shared } = compileBranches(new Map([['clock', paths]]))
  const traces = shared.get('clock')
  assert.equal(traces.length, 1002)
  assert(traces.some(([a, b]) => a.x === 12 && b.x === 12 && a.y === 0 && b.y === 12000))
})

test('fit contains both ends of a 100,000 gate chain', () => {
  const bounds = { left: -60, top: -24, right: 100000 * 180 + 60, bottom: 24 }
  const { scale, origin } = fitViewport(bounds, 1024, 640)
  assert(scale > 0)
  assert(origin.x + bounds.left * scale >= 0)
  assert(origin.x + bounds.right * scale <= 1024)
})

test('finite coordinates on opposite ends of the numeric range give a finite, positive fit', () => {
  const { scale, origin } = fitViewport({ left: -1e308, right: 1e308, top: -24, bottom: 24 }, 1024, 640)
  assert(Number.isFinite(scale) && scale > 0)
  assert(Number.isFinite(origin.x) && Number.isFinite(origin.y))
})
