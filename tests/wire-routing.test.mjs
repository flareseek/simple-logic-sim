import assert from 'node:assert/strict'
import test from 'node:test'
import { autoBranch, autoRoute, crossesBody, WireBodyIndex } from '../web/wire-routing.ts'
import { pins, symbolFootprint } from '../web/canvas-geometry.ts'
import { routingBounds } from '../web/canvas-layout.ts'

const p = (x, y) => ({ x, y })

test('automatic wires find obstacles at the edges of rotated and scaled bodies across grid rows', () => {
  const nodes = Array.from({ length: 40 }, (_, i) => ({
    id: String(i), kind: i % 3 ? 'AND' : 'Splitter', label: '', width: 16, rotation: (i % 4) * 90,
    sizePercent: [50, 125, 300][i % 3], x: (i % 8) * 108 - 432.5, y: Math.floor(i / 8) * 108 - 216.25,
  }))
  const index = new WireBodyIndex(nodes)
  for (const node of nodes) {
    const { left, right, top, bottom } = symbolFootprint(node)
    const path = [p(left, bottom), p(right, bottom), p(right, top)]
    const other = nodes[(Number(node.id) + 1) % nodes.length]
    const expected = new Set(nodes.filter(n => n !== node && n !== other && crossesBody(path, symbolFootprint(n))))
    assert.deepEqual(index.blockers(path, node.id, other.id) ?? new Set(), expected)
  }
})

function checkPath(path, start, end, obstacles, departure = 'out') {
  assert.deepEqual(path[0], start)
  assert.deepEqual(path.at(-1), end)
  if (departure === 'out') assert(path[1].x > start.x && path[1].y === start.y, 'leave the output to the right')
  else if (departure === 'v') assert.equal(path[1].x, start.x, 'leave the tap vertically')
  else assert.equal(path[1].y, start.y, 'leave the tap horizontally')
  assert(path.at(-2).x < end.x && path.at(-2).y === end.y, 'approach the input from the left')
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i]
    assert(a.x === b.x || a.y === b.y, 'axis-aligned segment')
    if (i > 1) {
      const prev = path[i - 2]
      assert(!(prev.x === a.x && a.x === b.x) && !(prev.y === a.y && a.y === b.y),
        'remove unnecessary segments and immediate reversals')
    }
    for (const box of obstacles) {
      assert(Math.max(a.x, b.x) < box.left || Math.min(a.x, b.x) > box.right ||
        Math.max(a.y, b.y) < box.top || Math.min(a.y, b.y) > box.bottom,
        'wire crosses a component at ' + JSON.stringify(box))
    }
  }
}

test('short facing pins on the same row join in a single straight segment', () => {
  const a = p(60, 24), b = p(72, 24)
  assert.deepEqual(autoRoute(a, b, []), [a, b])
})

test('a gate on a straight run is bypassed with four corners', () => {
  const a = p(120, 120), b = p(480, 120)
  const obstacles = [{ left: 238, top: 79, right: 326, bottom: 145 }]
  const path = autoRoute(a, b, obstacles)
  checkPath(path, a, b, obstacles)
  assert.equal(path.length, 6)
})

test('a blocked center track can shift sideways without adding corners', () => {
  const a = p(120, 120), b = p(480, 264)
  const obstacles = [{ left: 250, top: 154, right: 350, bottom: 224 }]
  const path = autoRoute(a, b, obstacles)
  checkPath(path, a, b, obstacles)
  assert.equal(path.length, 4)
})

test('feedback clears its own tall component from either side', () => {
  const a = p(180, 104), b = p(60, 116)
  const obstacles = [{ left: 74, top: -72, right: 166, bottom: 290 }]
  checkPath(autoRoute(a, b, obstacles), a, b, obstacles)
})

test('a dense row can be bypassed on an exterior track', () => {
  const a = p(48, 144), b = p(588, 144)
  const obstacles = Array.from({ length: 40 }, (_, i) => ({
    left: 80 + i * 12, right: 86 + i * 12, top: 132, bottom: 156,
  }))
  checkPath(autoRoute(a, b, obstacles), a, b, obstacles)
})

test('an enclosed pin routes through the sub-grid opening between two components', () => {
  const boxes = [
    { left: 48, right: 54, top: 60, bottom: 144 },
    { left: 138, right: 144, top: 60, bottom: 144 },
    { left: 48, right: 144, top: 138, bottom: 144 },
    { left: 48, right: 98, top: 60, bottom: 66 },
    { left: 103, right: 144, top: 60, bottom: 66 },
  ]
  const start = p(72, 96), end = p(204, 96)
  checkPath(autoRoute(start, end, boxes), start, end, boxes)
  const transpose = ({ x, y }) => p(y, x)
  const turned = boxes.map(b => ({ left: b.top, right: b.bottom, top: b.left, bottom: b.right }))
  const path = autoRoute({ ...transpose(start), rotation: 90 }, { ...transpose(end), rotation: 90 }, turned)
  checkPath(path.map(transpose), start, end, boxes)
})

test('an unavoidable overlap at the output still leaves other component bodies clear', () => {
  const a = p(120, 120), b = p(480, 120)
  const obstacles = [{ left: 238, top: 79, right: 326, bottom: 145 }]
  checkPath(autoRoute(a, b, obstacles, [[p(100, 120), p(180, 120)]]), a, b, obstacles)
})

test('a pin inside an overlapping body escapes beside it and clears the next gate', () => {
  const start = p(120, 120), end = p(480, 120)
  const overlap = { left: 108, top: 72, right: 168, bottom: 160 }
  const gate = { left: 238, top: 79, right: 326, bottom: 145 }
  const path = autoRoute(start, end, [overlap, gate])
  checkPath(path, start, end, [{ ...overlap, left: 132 }, gate])
})

test('crossed nets use distinct tracks and leave perpendicular crossings intact', () => {
  const other = autoRoute(p(180, 132), p(372, 360), [])
  const a = p(180, 360), b = p(372, 132)
  const path = autoRoute(a, b, [], [other])
  checkPath(path, a, b, [])
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i]
    for (let j = 1; j < other.length; j++) {
      const c = other[j - 1], d = other[j]
      const overlap = (u, v, x, y) => Math.min(Math.max(u, v), Math.max(x, y)) > Math.max(Math.min(u, v), Math.min(x, y))
      assert(!(a.y === b.y && b.y === c.y && c.y === d.y && overlap(a.x, b.x, c.x, d.x)))
      assert(!(a.x === b.x && b.x === c.x && c.x === d.x && overlap(a.y, b.y, c.y, d.y)))
    }
  }
  assert.deepEqual(autoRoute(p(0, 24), p(120, 24), [], [[p(60, 0), p(60, 48)]]), [p(0, 24), p(120, 24)])
})

test('a branch leaves a horizontal trunk with one perpendicular turn towards the input', () => {
  const tap = p(156, 132), end = p(432, 288)
  assert.deepEqual(autoBranch(tap, 'v', end, []), [tap, p(tap.x, end.y), end])
})

test('a branch can leave a vertical trunk to its left for an input on the opposite side', () => {
  const tap = p(384, 96), end = p(180, 288)
  const path = autoBranch(tap, 'h', end, [])
  checkPath(path, tap, end, [], 'h')
  assert(path[1].x < tap.x)
  assert.equal(path.length, 4)
})

test('a branch skirts an obstruction in the vertical leg without leaving the trunk along it', () => {
  const tap = p(192, 96), end = p(432, 288)
  const boxes = [{ left: 144, right: 216, top: 144, bottom: 216 }]
  checkPath(autoBranch(tap, 'v', end, boxes), tap, end, boxes, 'v')
})

test('a same-row destination branches at the tapped point', () => {
  const tap = p(192, 96)
  for (const end of [p(432, 96), p(204, 96)])
    checkPath(autoBranch(tap, 'v', end, []), tap, end, [], 'v')
})

const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]]
function checkDirection(from, to, [dx, dy]) {
  assert.equal(Math.sign(to.x - from.x), dx)
  assert.equal(Math.sign(to.y - from.y), dy)
}

test('a wire can enter a narrow pin gap deep inside a large pixel array from any orientation', () => {
  const boxes = Array.from({ length: 40 * 40 }, (_, i) => {
    const x = i % 40 * 12, y = Math.floor(i / 40) * 12
    return { left: x - 4.5, right: x + 4.5, top: y - 4.5, bottom: y + 4.5 }
  })
  const start = p(-100, 240)
  for (const [i, [dx, dy]] of directions.entries()) {
    const end = { ...p(420 - dx * 5, 240 - dy * 5), rotation: i * 90 }
    const path = autoRoute(start, end, boxes)
    checkDirection(path[0], path[1], directions[0])
    checkDirection(path.at(-2), path.at(-1), directions[i])
    assert(path.slice(1).every((b, j) => {
      const a = path[j]
      return (a.x === b.x || a.y === b.y) && boxes.every(box =>
        Math.max(a.x, b.x) < box.left || Math.min(a.x, b.x) > box.right ||
        Math.max(a.y, b.y) < box.top || Math.min(a.y, b.y) > box.bottom)
    }), 'the wire clears the array at ' + end.rotation + ' degrees')
  }
})

test('all quarter turns route away from the source and into the receiving pin', () => {
  for (const [i, from] of directions.entries()) {
    for (const [j, to] of directions.entries()) {
      const a = { ...p(120, 120), rotation: 90 * i }
      const b = { ...p(360, 264), rotation: 90 * j }
      const path = autoRoute(a, b, [])
      checkDirection(path[0], path[1], from)
      checkDirection(path.at(-2), path.at(-1), to)
      const branch = autoBranch(a, 'v', b, [])
      assert.equal(branch[1].x, a.x)
      checkDirection(branch.at(-2), branch.at(-1), to)
    }
  }
})

test('a rotated input and output both clear a gate blocking their direct path', () => {
  const a = { ...p(120, 120), rotation: 90 }, b = { ...p(120, 360), rotation: 90 }
  const box = { left: 80, right: 180, top: 170, bottom: 230 }
  const path = autoRoute(a, b, [box])
  checkDirection(path[0], path[1], directions[1])
  checkDirection(path.at(-2), path.at(-1), directions[1])
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i]
    assert(a.x === b.x || a.y === b.y)
    assert(Math.max(a.x, b.x) < box.left || Math.min(a.x, b.x) > box.right ||
      Math.max(a.y, b.y) < box.top || Math.min(a.y, b.y) > box.bottom)
  }
})

test('a wire threads between nearby symbols when their caption margins enclose its source', () => {
  const nodes = [
    ['Input', 120, 192, 0], ['Output', 240, 180, 270],
    ['OR', 180, 132, 90], ['Buffer', 168, 252, 0],
  ].map(([kind, x, y, rotation]) => ({ id: kind, kind, label: kind, width: 1, x, y, rotation }))
  const path = autoRoute(pins(nodes[0])[0], pins(nodes[1])[0], nodes.map(routingBounds))
  checkDirection(path[0], path[1], [1, 0])
  checkDirection(path.at(-2), path.at(-1), [0, -1])
  for (const node of nodes)
    assert(!crossesBody(path, symbolFootprint(node)), 'wire crosses the ' + node.kind)
})

test('a left-facing register output can turn in the narrow gap before a neighboring register', () => {
  const source = { ...p(108, 312), rotation: 180 }, sink = { ...p(336, 552), rotation: 180 }
  const boxes = [
    { left: 119, right: 217, top: 239, bottom: 367 }, // Source register
    { left: -1, right: 97, top: 287, bottom: 415 }, // Register just beyond Q
    { left: 294, right: 330, top: 512, bottom: 574 }, // Transistor source input
    { left: 84, right: 156, top: 144, bottom: 222 },
    { left: 60, right: 132, top: 408, bottom: 486 },
  ]
  const path = autoRoute(source, sink, boxes)
  checkDirection(path[0], path[1], directions[2])
  checkDirection(path.at(-2), path.at(-1), directions[2])
  assert(path.slice(1).every((b, i) => b.x === path[i].x || b.y === path[i].y))
  assert(boxes.every(box => !crossesBody(path, box)), 'the wire must clear all five bodies')
})

test('a rotated connection keeps its clear route across a staggered group of components', () => {
  const source = { ...p(21, 576), rotation: 180 }, sink = { ...p(576, 216), rotation: 180 }
  const boxes = [
    [240, 264, 312, 342], [48, 288, 120, 366], [27, 528, 120, 606], [348, 192, 420, 270],
    [563, 47, 661, 175], [84, 360, 156, 438], [612, 168, 684, 246], [543, 360, 636, 438],
    [534, 176, 570, 238], [72, 168, 144, 246],
  ].map(([left, top, right, bottom]) => ({ left, top, right, bottom }))
  const path = autoRoute(source, sink, boxes)
  checkDirection(path[0], path[1], directions[2])
  checkDirection(path.at(-2), path.at(-1), directions[2])
  assert(boxes.every(box => !crossesBody(path, box)), 'the wire must clear every component')
})

test('a long column of gates can be bypassed by a vertically facing wire', () => {
  const boxes = Array.from({ length: 40 }, (_, i) => ({
    left: 84, right: 156, top: 144 + 12 * i, bottom: 150 + 12 * i,
  }))
  const path = autoRoute({ ...p(120, 120), rotation: 90 }, { ...p(120, 648), rotation: 90 }, boxes)
  for (const [i, b] of path.entries()) {
    if (!i) continue
    const a = path[i - 1]
    assert(boxes.every(box => Math.max(a.x, b.x) < box.left || Math.min(a.x, b.x) > box.right ||
      Math.max(a.y, b.y) < box.top || Math.min(a.y, b.y) > box.bottom))
  }
})
