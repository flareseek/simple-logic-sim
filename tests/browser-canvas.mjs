import assert from 'node:assert/strict'
import { pins, symbolFootprint } from '../web/canvas-geometry.ts'
import { crossesBody } from '../web/wire-routing.ts'
import { withBrowser } from './browser-session.mjs'

await withBrowser(async (page, _version, origin) => {
  const wideReadouts = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts')
    const { pins } = await import('/web/canvas-geometry.ts')
    const word = '1000' + '0000'.repeat(29) + 'XXXX1111'
    const partialTopNibble = 'X' + '0'.repeat(32)
    const cases = [[word, '0x8' + '0'.repeat(29) + 'XF'], ['1' + '0'.repeat(32), '0x100000000'],
      [word.replace('XXXX', '1X00'), '1000…1111'], [partialTopNibble, partialTopNibble],
      [word.replace('XXXX', 'ZZZZ'), '0x8' + '0'.repeat(29) + 'ZF'],
      ['Z10Z' + '0'.repeat(32), 'Z10Z' + '0'.repeat(32)]]
    const errors = []
    for (const kind of ['Input', 'Output', 'Probe', 'NOT', 'Joiner']) {
      for (const rotation of [0, 90, 180, 270]) {
        for (const [bits, expected] of cases) {
          const node = { id: 'bus', kind, rotation, label: 'Bus', x: 0, y: 0, width: bits.length }
          const ends = pins(node), pin = ends.find(p => p.side === 'out')
          const ctx = new OffscreenCanvas(160, 160).getContext('2d')
          const text = []
          const terminal = ['Input', 'Output', 'Probe'].includes(kind)
          ctx.fillText = (line, x, y) => {
            if (!ctx.font.startsWith('600 ') || !ctx.font.includes('IBM Plex Mono')) return
            text.push(line)
            const metrics = ctx.measureText(line)
            const box = { left: x - metrics.actualBoundingBoxLeft, right: x + metrics.actualBoundingBoxRight,
              top: y - metrics.actualBoundingBoxAscent, bottom: y + metrics.actualBoundingBoxDescent }
            const w = rotation % 180 ? 20 : 38, h = rotation % 180 ? 38 : 20
            const fits = terminal ? box.left >= -w && box.right <= w && box.top >= -h && box.bottom <= h
              : box.left >= pin.x - 65 && box.right <= pin.x + 65 &&
                (rotation === 90 ? box.top > pin.y && box.bottom <= pin.y + 52 : box.bottom < pin.y && box.top >= pin.y - 52)
            if (!fits) errors.push({ kind, rotation, line, box })
          }
          drawNode(ctx, node, ends, [bits], false, false, null)
          if (text.join('') !== expected) errors.push({ kind, rotation, expected, text })
        }
      }
    }
    return errors
  })
  assert.deepEqual(wideReadouts.slice(0, 1), [], 'wide bus readouts fit the component or its output pin')

  const overlappingWidths = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts')
    const { pins, rotateOffset } = await import('/web/canvas-geometry.ts')
    const overlaps = []
    for (const source of ['Input', 'Buffer']) {
      for (const [rotation, distance] of [[0, 120], [0, 144], [90, 120], [90, 144],
        [180, 120], [180, 144], [270, 120], [270, 144]]) {
        const ctx = new OffscreenCanvas(320, 320).getContext('2d')
        function textBounds(kind, pos) {
          const boxes = []
          ctx.fillText = (text, x, y, maxWidth = Infinity) => {
            const ink = ctx.measureText(text), scale = Math.min(1, maxWidth / ink.width)
            const anchor = ctx.getTransform().transformPoint({ x, y })
            boxes.push({ text,
              left: anchor.x - ink.actualBoundingBoxLeft * scale, right: anchor.x + ink.actualBoundingBoxRight * scale,
              top: anchor.y - ink.actualBoundingBoxAscent, bottom: anchor.y + ink.actualBoundingBoxDescent,
            })
          }
          const node = { ...pos, id: kind, kind, rotation, label: kind, width: 128 }
          drawNode(ctx, node, pins(node), ['1'.repeat(128)], false, false, null)
          return boxes
        }
        const start = textBounds(source, { x: 0, y: 0 })
        const end = textBounds('Output', rotateOffset({ x: distance, y: 0 }, rotation))
        if (start.some(a => end.some(b => (a.text === '128b' || b.text === '128b') &&
            a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)))
          overlaps.push({ source, rotation, distance })
      }
    }
    return overlaps
  })
  assert.deepEqual(overlappingWidths, [], 'bit widths and live values remain readable on short straight wires')

  const pinFaces = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts')
    const { pins } = await import('/web/canvas-geometry.ts')
    const node = { id: 'g', kind: 'AND', width: 128, inputCount: 4, rotation: 90, label: 'Gate', x: 108, y: 108 }
    const contacts = pins(node), ctx = new OffscreenCanvas(216, 216).getContext('2d')
    return [false, true].map(visible => {
      ctx.clearRect(0, 0, 216, 216)
      drawNode(ctx, node, contacts, ['0'.repeat(128)], false, false, null, undefined, visible)
      return contacts.flatMap(p => [...ctx.getImageData(p.x - 3, p.y - 3, 6, 6).data])
    })
  })
  assert.deepEqual(pinFaces[1], pinFaces[0], 'bit widths leave each contact face visible in a rotated row of bus pins')

  const componentPaint = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts')
    const { pins } = await import('/web/canvas-geometry.ts')
    const { icon } = await import('/web/icons.ts')
    const cases = [
      ['Flip-Flop', 'd', ['D', 'CLK', 'CLR', 'Q', '/Q']],
      ['Flip-Flop', 't', ['T', 'CLK', 'CLR', 'Q', '/Q']],
      ['Flip-Flop', 'jk', ['J', 'CLK', 'CLR', 'K', 'Q', '/Q']],
      ['Flip-Flop', 'sr', ['S', 'CLK', 'CLR', 'R', 'Q', '/Q']],
      ['Register', undefined, ['D', 'CLK', 'EN', 'CLR', 'Q']],
      ['RAM', undefined, ['A', 'D', 'CLK', 'WE', 'Q']],
      ['ROM', undefined, ['A', 'D']],
      ['Multiplexer', undefined, ['0', '1', 'S']],
      ['Demultiplexer', undefined, [null, 'S', '0', '1']],
      ['Decoder', undefined, ['S', '0', '1']],
      ['Bit Selector', undefined, [null, 'S']],
      ['Adder', undefined, ['A', 'B', 'Cin', 'Sum', 'Cout']],
      ['Subtractor', undefined, ['A', 'B', 'Bin', 'Diff', 'Bout']],
      ['Multiplier', undefined, ['A', 'B', 'Cin', 'Lo', 'Hi']],
      ['Divider', undefined, ['A', 'B', 'Upper', 'Q', 'Rem']],
      ['Comparator', undefined, ['A', 'B', '>', '=', '<']],
      ['Shifter', undefined, ['D', 'Dist']],
      ['Negator', undefined, []],
      ['Absolute', undefined, []],
    ]
    const icons = [...new Set(cases.map(([kind]) => kind))].map(kind => icon(kind))
    if (icons.includes(icon('missing')) || new Set(icons).size !== icons.length) return 'Missing palette symbol'
    for (const [kind, flipFlopType, labels] of cases) {
      for (const rotation of [0, 90, 180, 270]) {
        const node = { id: 'm', label: 'Component with a long caption', x: 180, y: 180, kind, flipFlopType,
          width: kind === 'Flip-Flop' || kind === 'Decoder' ? 1 : 128, outputBits: 64, addressBits: 12, rotation }
        const ends = pins(node), ctx = new OffscreenCanvas(360, 360).getContext('2d')
        const boxes = []
        ctx.fillText = (text, x, y, maxWidth = Infinity) => {
          const t = ctx.getTransform(), ink = ctx.measureText(text), scale = Math.min(1, maxWidth / ink.width)
          const center = t.transformPoint({ x, y })
          boxes.push({ text, upright: Math.abs(t.b) < 0.001 && t.a > 0,
            left: center.x - ink.actualBoundingBoxLeft * scale, right: center.x + ink.actualBoundingBoxRight * scale,
            top: center.y - ink.actualBoundingBoxAscent, bottom: center.y + ink.actualBoundingBoxDescent })
        }
        const values = ends.filter(p => p.side === 'out').map(p => '1'.repeat(p.width))
        drawNode(ctx, node, ends, values, true, false, null)
        for (const [i, label] of labels.entries()) {
          if (!label) continue
          const box = boxes.find(b => b.text === label), pin = ends[i]
          if (!box?.upright || Math.hypot((box.left + box.right) / 2 - pin.x, (box.top + box.bottom) / 2 - pin.y) > 42)
            return { kind, rotation, label, box, pin }
        }
        for (const [i, a] of boxes.entries()) {
          const collision = boxes.slice(i + 1).find(b =>
            a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)
          if (collision) return { kind, rotation, a, collision }
        }
      }
    }
    return null
  })
  assert.equal(componentPaint, null, 'pin labels stay upright and clear of captions and bus readouts')

  const arithmeticModes = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts')
    const { pins } = await import('/web/canvas-geometry.ts')
    for (const [kind, option, setting, expected] of [
      ['Comparator', 'numericType', 'unsigned', 'unsigned'], ['Comparator', 'numericType', 'signed', 'signed'],
      ...Object.entries({ 'logical-left': 'LSL', 'logical-right': 'LSR', 'arithmetic-right': 'ASR',
        'rotate-left': 'ROL', 'rotate-right': 'ROR' }).map(([mode, glyph]) => ['Shifter', 'shiftType', mode, glyph]),
    ]) {
      const node = { id: 'a', kind, label: kind, width: 8, x: 100, y: 100, [option]: setting, rotation: 90 }
      const ctx = new OffscreenCanvas(200, 200).getContext('2d'), labels = []
      ctx.fillText = text => labels.push(text)
      drawNode(ctx, node, pins(node), undefined, false, false, null)
      if (!labels.includes(expected)) return { kind, setting, labels }
    }
    return null
  })
  assert.equal(arithmeticModes, null, 'arithmetic symbols identify their configured operation')

  const signalColors = await page.evaluate(async () => {
    const { signalColor, ledColor } = await import('/web/canvas-symbols.ts')
    return { wires: ['0', '1', 'X', 'Z'].map(signalColor), mixed: signalColor('Z10'),
      leds: ['0', '1', 'X', 'Z'].map(ledColor) }
  })
  assert.equal(new Set(signalColors.wires).size, 4, 'a floating wire is distinct from a driven or unknown wire')
  assert.equal(signalColors.mixed, signalColors.wires[3], 'a partly floating bus retains its high-impedance indication')
  assert.equal(new Set(signalColors.leds).size, 4, 'a floating LED is distinct from a lit, unlit or unknown LED')
  const floatingLeds = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts')
    const { pins } = await import('/web/canvas-geometry.ts')
    return [0, 90, 180, 270].map(rotation => {
      const node = { id: 'led', kind: 'LED', x: 16, y: 16, width: 1, rotation }
      const ctx = new OffscreenCanvas(32, 32).getContext('2d')
      drawNode(ctx, node, pins(node), ['Z'], false, false, null)
      return Array.from(ctx.getImageData(12, 12, 8, 8).data)
    })
  })
  for (const face of floatingLeds) assert.deepEqual(face, floatingLeds[0], 'the Z marker stays upright as the LED rotates')

  const leadError = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts')
    const { pins, rotateOffset } = await import('/web/canvas-geometry.ts')
    const ctx = new OffscreenCanvas(850, 850).getContext('2d')
    for (const kind of ['AND', 'OR', 'NAND', 'NOR', 'XOR', 'XNOR']) {
      for (const rotation of [0, 90, 180, 270]) {
        ctx.clearRect(0, 0, 850, 850)
        const node = { id: 'g', kind, x: 425, y: 425, width: 1, inputCount: 32, rotation, label: 'Gate' }
        const ends = pins(node)
        drawNode(ctx, node, ends, ['0'], false, false, null)
        // Scan a complete lead, from just inside the square pin to the gate body.
        for (const pin of ends.filter(p => p.side === 'in')) {
          const row = pin.pin, y = (row - 15.5) * 24
          const a = { x: pin.x - node.x, y: pin.y - node.y }, b = rotateOffset({ x: -17, y }, rotation)
          const { data } = ctx.getImageData(node.x + Math.min(a.x, b.x), node.y + Math.min(a.y, b.y),
            Math.abs(a.x - b.x) + 1, Math.abs(a.y - b.y) + 1)
          if (data.some((value, i) => i % 4 === 3 && value === 0)) return { kind, rotation, row, gap: true }
          const outside = rotateOffset({ x: -55, y }, rotation)
          if (ctx.getImageData(node.x + outside.x, node.y + outside.y, 1, 1).data[3])
            return { kind, rotation, row, overhang: true }
        }
      }
    }
    return null
  })
  assert.equal(leadError, null, 'compact leads join their pins to the gate body without an overhang')

  const compactLeads = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts')
    const { pins, rotateOffset } = await import('/web/canvas-geometry.ts')
    const ctx = new OffscreenCanvas(640, 640).getContext('2d', { willReadFrequently: true })
    ctx.scale(4, 4)
    // Distance to the output tip, inversion bubble, or terminal inlet at the pin's row.
    const outlines = { AND: 26.5, OR: 30, XOR: 30, NAND: 39.5, NOR: 39.5, XNOR: 39.5, NOT: 33.5,
      Input: 43, Clock: 34, Output: 43, Probe: 42, Splitter: 31, Joiner: 31 }
    const leads = []
    for (const [kind, outline] of Object.entries(outlines)) {
      for (const rotation of [0, 90]) {
        const node = { id: 'g', kind, label: 'Test', x: 80, y: 80, width: 2, rotation }
        const ends = pins(node)
        ctx.clearRect(0, 0, 160, 160)
        drawNode(ctx, node, ends, ['1'], false, false, null)
        const side = kind === 'Output' || kind === 'Probe' ? 'in' : 'out'
        const axis = rotateOffset({ x: side === 'in' ? -1 : 1, y: 0 }, rotation)
        for (const pin of ends.filter(pin => pin.side === side)) {
          const reach = (pin.x - node.x) * axis.x + (pin.y - node.y) * axis.y
          const alpha = offset => ctx.getImageData((pin.x + axis.x * offset) * 4,
            (pin.y + axis.y * offset) * 4, 1, 1).data[3]
          // Count the exposed line between the outline stroke and the near edge of the 7px pin.
          const length = reach - outline - 0.85 - 3.5
          let joined = true
          for (let offset = outline - reach; offset <= 0; offset += 0.5)
            if (!alpha(offset)) joined = false
          leads.push({ kind, rotation, pin: pin.pin, length, joined, overhang: alpha(5) })
        }
      }
    }
    return leads
  })
  for (const { kind, rotation, pin, length, joined, overhang } of compactLeads) {
    const description = `${kind} at ${rotation}°, pin ${pin}`
    assert(length >= 3 && length <= 12, `${description} has ${length}px of exposed lead`)
    assert(joined, `${description} should join the outline without a gap`)
    assert.equal(overhang, 0, `${description} should end at the pin`)
  }

  const labelGaps = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts')
    const { pins } = await import('/web/canvas-geometry.ts')
    const gaps = []
    // Distance from center to the drawn outline, before its 1.7px stroke.
    const outlines = { NAND: 21, Input: 21, Output: 21, Clock: 21, Probe: 23, Splitter: 48, Joiner: 48 }
    for (const [kind, outline] of Object.entries(outlines)) {
      for (const [rotation, sizePercent] of [[0, 100], [90, 150]]) {
        const width = kind === 'Splitter' || kind === 'Joiner' ? 4 : 1
        const node = { id: 'g', kind, label: 'Ready', width, x: 100, y: 100, rotation, sizePercent }
        const ctx = new OffscreenCanvas(200, 200).getContext('2d')
        let gap
        ctx.fillText = (text, x, y) => {
          if (text !== node.label) return
          const ink = ctx.measureText(text)
          const edge = ctx.getTransform().transformPoint({
            x: x + ink.actualBoundingBoxRight, y: y + ink.actualBoundingBoxDescent,
          })
          gap = (100 - (rotation ? edge.x : edge.y)) / (sizePercent / 100) - outline - 0.85
        }
        drawNode(ctx, node, pins(node), ['1'], false, false, null)
        gaps.push({ kind, rotation, gap })
      }
    }
    return gaps
  })
  for (const { kind, rotation, gap } of labelGaps)
    assert(gap >= 1 && gap <= 5, `${kind} at ${rotation}° has a ${gap}px label gap`)

  const tunnelPaint = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts')
    const { pins } = await import('/web/canvas-geometry.ts')
    const result = []
    for (const rotation of [0, 90, 180, 270]) {
      const label = rotation ? '데이터_BUS_31_0' : ''
      const tag = { id: 'tag', kind: 'Tunnel', label, x: 160, y: 160, width: 12, rotation, sizePercent: 150 }
      const ctx = new OffscreenCanvas(320, 320).getContext('2d')
      const text = [], markers = [], ends = pins(tag)
      ctx.fillText = (value, x, y, width = Infinity) => {
        const m = ctx.getTransform(), p = m.transformPoint({ x, y })
        text.push({ value, upright: m.a > 0 && Math.abs(m.b) < 0.001 && Math.abs(m.c) < 0.001,
          centered: Math.hypot(p.x - tag.x, p.y - tag.y) < 9, fits: ctx.measureText(value).width <= width,
          nearPin: Math.hypot(p.x - ends[0].x, p.y - ends[0].y) < 36 })
      }
      ctx.fillRect = (_x, _y, w, h) => { if (w === 7 && h === 7) markers.push(w) }
      drawNode(ctx, tag, ends, ['1'], true, false, null)
      result.push({ label, text, markers })
    }
    return result
  })
  for (const { label, text, markers } of tunnelPaint) {
    assert.equal(text.length, 2, 'a shared tunnel contact paints one width and one name')
    const name = text.find(entry => entry.value === (label || 'Unnamed'))
    assert(name?.upright && name.centered && name.fits, 'the tunnel name fits upright in the symbol')
    const width = text.find(entry => entry.value === '12b')
    assert(width?.upright && width.nearPin, 'the tunnel shows its width at its shared terminal')
    assert.equal(markers.length, 1, 'both wiring roles paint one shared pin')
  }

  const markers = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts')
    const { pins, rotateOffset } = await import('/web/canvas-geometry.ts')
    const ctx = new OffscreenCanvas(640, 640).getContext('2d', { willReadFrequently: true })
    ctx.scale(4, 4)
    const pixel = (x, y) => [...ctx.getImageData(x * 4, y * 4, 1, 1).data]
    return ['NOT', 'NAND', 'NOR', 'XNOR'].map(kind => {
      ctx.clearRect(0, 0, 160, 160)
      const node = { id: 'g', kind, x: 80, y: 80, width: 1, rotation: kind === 'NOT' ? 90 : 0, label: '' }
      const ends = pins(node)
      drawNode(ctx, node, ends, ['1'], false, false, ends[0])
      const bubble = rotateOffset({ x: kind === 'NOT' ? 29 : 35, y: 0 }, node.rotation)
      const x = node.x + bubble.x, y = node.y + bubble.y
      return {
        kind,
        pins: ends.map(p => ({ center: pixel(p.x, p.y), corner: pixel(p.x + 3.25, p.y + 3.25) })),
        halo: pixel(ends[0].x + 6, ends[0].y + 6),
        center: pixel(x, y), rim: pixel(x, y + 4.25), corner: pixel(x + 4.5, y + 4.5),
      }
    })
  })
  for (const marker of markers) {
    for (const pin of marker.pins) {
      assert(pin.center[0] < 200 && pin.center[3] === 255, marker.kind + ' has solid connection pins')
      assert.deepEqual(pin.corner, pin.center, marker.kind + ' connection pins have square corners')
    }
    assert.equal(marker.halo[3], 255, 'the hovered pin has a square highlight')
    assert(marker.center[0] > 230 && marker.rim[0] < 150 && marker.corner[3] === 0,
      marker.kind + ' has a hollow, circular inversion bubble')
  }

  await page.evaluate(async () => {
    const { CircuitCanvas } = await import('/web/canvas.ts')
    const { resizeComponent } = await import('/web/model.ts')
    const node = (id, kind, x, y) => ({ id, kind, x, y, width: 1, label: id })
    const nodes = [
      node('a', 'Input', 120, 132),
      node('b', 'Input', 120, 360),
      node('u', 'Output', 432, 132),
      node('v', 'Output', 432, 360),
    ]
    const wire = (source, target) => ({
      from: { node: source, pin: 0 },
      to: { node: target, pin: 0 },
      points: [],
    })
    window.doc = { version: 1, name: 'Gestures', nodes, wires: [wire('a', 'u')] }
    window.events = []
    window.view = new CircuitCanvas(document.querySelector('canvas'), {
      openPart: id => events.push({ action: 'open part', id }),
      drawShape: (kind, start, end) => events.push({ action: 'draw shape', kind, start, end }),
      editText: (start, id) => events.push({ action: 'edit text', start, id }),
      select: (ids) => {
        view.setSelection(ids)
        events.push({ action: 'select', ids: [...ids] })
      },
      place: (x, y, kind, tap) => events.push({ action: 'place', x, y, kind, tap }),
      toggle: (id) => events.push({ action: 'toggle', id }),
      zoom: () => {},
      connect: (from, to, points) => events.push({ action: 'connect', from, to, points }),
      move: (ids, dx, dy) => events.push({ action: 'move', ids: [...ids], dx, dy }),
      resize: (id, sizePercent, center) => {
        events.push({ action: 'resize', id, sizePercent, center })
        window.doc = resizeComponent(doc, id, sizePercent, center)
        view.setCircuit(doc, true)
      },
      message: (message) => events.push({ action: 'message', message }),
      deleteWire: (index) => events.push({ action: 'delete', index }),
      contextMenu: (_point, target) => events.push({ action: 'menu', target: target.kind }),
    })
    view.setCircuit(doc)
    window.refresh = () => view.setCircuit(structuredClone(doc), true)
  })
  const a = { id: 'a', label: 'Source', kind: 'Input', x: 120, y: 132, width: 1, value: '1' }
  const u = { id: 'u', label: 'Probe', kind: 'Output', x: 432, y: 132, width: 1 }
  const v = { ...u, id: 'v', y: 360 }
  const sourceX = pins(a)[0].x, sinkX = pins(u)[0].x
  const pointOf = pin => [pin.x, pin.y]
  const click = (x, y) => page.mouse.click(x, y)
  const latest = (type) => page.evaluate((type) => events.filter((e) => e.action === type).at(-1), type)

  const noteEdits = await page.evaluate(() => {
    const notes = Array.from({ length: 60 }, (_, i) => ({
      id: 'note-' + i, kind: 'text', start: { x: 96 + i * 120, y: 72 }, text: 'Note ' + i + '\nOriginal',
    }))
    const sheet = { ...doc, nodes: [], wires: [], annotations: notes }
    view.setCircuit(sheet)
    const ctx = view.ctx, measureText = ctx.measureText, fillText = ctx.fillText
    const measured = [], painted = []
    ctx.measureText = function (text) {
      measured.push(text)
      return measureText.call(this, text)
    }
    ctx.fillText = function (text, x, y) {
      if (x === 36) painted.push([text, y])
      return fillText.call(this, text, x, y)
    }
    try {
      const edited = [...notes]
      edited[0] = { ...notes[0], text: 'Revised\r\nHeading\rFooter' }
      view.setCircuit({ ...sheet, annotations: edited }, true)
      const editMeasurements = measured.splice(0)
      const moved = [...edited]
      moved[0] = { ...edited[0], start: { x: 36, y: 120 } }
      view.setCircuit({ ...sheet, annotations: moved }, true)
      return { editMeasurements, moveMeasurements: measured, painted }
    } finally {
      ctx.measureText = measureText
      ctx.fillText = fillText
      view.setCircuit(doc)
    }
  })
  assert.deepEqual(noteEdits.editMeasurements, ['Revised', 'Heading', 'Footer'],
    'editing one note measures only its new lines')
  assert.deepEqual(noteEdits.moveMeasurements, [], 'moving a note reuses its measured text')
  assert.deepEqual(noteEdits.painted, [['Revised', 120], ['Heading', 141], ['Footer', 162]],
    'a moved multiline note paints its updated lines at the new position')

  await page.evaluate(() => {
    window.markup = [
      { id: 'frame', kind: 'rectangle', start: { x: 96, y: 72 }, end: { x: 552, y: 216 } },
      { id: 'diagonal', kind: 'line', start: { x: 360, y: 360 }, end: { x: 480, y: 240 } },
      { id: 'note', kind: 'text', start: { x: 540, y: 300 }, text: 'Status\nlines' },
    ]
    view.setCircuit({ ...doc, annotations: markup })
  })
  await click(300, 72)
  assert.deepEqual((await latest('select')).ids, ['frame'], 'clicking a rectangle border selects it')
  await click(300, 84)
  assert.deepEqual((await latest('select')).ids, [], 'the interior of a rectangle remains available for marquee selection')
  await click(420, 300)
  assert.deepEqual((await latest('select')).ids, ['diagonal'])
  await page.keyboard.press('Shift+F10')
  assert.equal((await latest('menu')).target, 'components', 'keyboard actions apply to the selected drawing')
  await click(418, 270)
  assert.deepEqual((await latest('select')).ids, [], 'a diagonal only hits near its stroke')
  await page.mouse.dblclick(548, 323)
  assert.deepEqual(await latest('edit text'), { action: 'edit text', start: { x: 540, y: 300 }, id: 'note' })
  await page.keyboard.down('Shift')
  await click(432, 132)
  await page.keyboard.up('Shift')
  await page.mouse.move(548, 323)
  await page.mouse.down()
  await page.mouse.move(573, 348)
  await page.mouse.up()
  assert.deepEqual(await latest('move'), { action: 'move', ids: ['note', 'u'], dx: 24, dy: 24 })
  await page.mouse.move(348, 228)
  await page.mouse.down()
  await page.mouse.move(624, 372)
  await page.mouse.up()
  assert.deepEqual((await latest('select')).ids, ['v', 'diagonal', 'note'], 'a marquee also selects enclosed drawings')
  await page.evaluate(() => view.setTool('line'))
  await page.mouse.move(120, 132)
  await page.mouse.down()
  await page.mouse.move(204, 181)
  await page.mouse.up()
  assert.deepEqual(await latest('draw shape'),
    { action: 'draw shape', kind: 'line', start: { x: 120, y: 132 }, end: { x: 204, y: 180 } })
  await page.evaluate(() => view.setTool('rectangle'))
  await click(120, 132)
  await page.mouse.move(120, 132)
  await page.mouse.down()
  await page.mouse.move(240, 216)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await page.evaluate(() => events.filter(e => e.action === 'draw shape').length), 1,
    'a click or cancelled drag creates no shape')
  await page.evaluate(() => {
    view.setTool('select')
    view.setCircuit({ ...doc, nodes: [], wires: [], annotations: markup })
    view.fit()
  })
  const annotationFit = await page.evaluate(() => view.getViewport())
  assert(annotationFit.scale > 1 && annotationFit.origin.x !== 0, 'Fit centers an annotation-only sheet')
  await page.evaluate(() => {
    const line = { id: 'guide', kind: 'line', start: { x: 120, y: 120 }, end: { x: 552, y: 120 } }
    const frame = { id: 'box', kind: 'rectangle', start: { x: 120, y: 132 }, end: { x: 552, y: 240 } }
    view.setCircuit({ ...doc, nodes: [], wires: [], annotations: [line, frame] })
    view.restoreViewport({ scale: 0.25, origin: { x: 0, y: 0 } })
  })
  await click(60, 30)
  assert.deepEqual((await latest('select')).ids, ['guide'], 'clicking a visible line picks it beside a nearby rectangle')
  await click(60, 33)
  assert.deepEqual((await latest('select')).ids, ['box'], 'the adjacent rectangle border still selects the rectangle')
  const lastLetter = await page.evaluate(async () => {
    // Give the delayed font distinct metrics on every platform.
    const font = new FontFace('Geist', 'url(/node_modules/@fontsource/geist/files/geist-latin-400-normal.woff2)',
      { sizeAdjust: '150%' })
    document.fonts.add(font)
    const note = { id: 'late-font', kind: 'text', start: { x: 48, y: 72 }, text: 'w'.repeat(36) }
    view.restoreViewport({ scale: 1, origin: { x: 0, y: 0 } })
    view.setCircuit({ ...doc, nodes: [], wires: [], annotations: [note] })
    await font.load()
    await document.fonts.ready
    view.ctx.save()
    view.ctx.font = '16px Geist'
    const x = note.start.x + view.ctx.measureText(note.text).width - 5
    view.ctx.restore()
    return x
  })
  await page.mouse.dblclick(lastLetter, 84)
  assert.equal((await latest('edit text')).id, 'late-font', 'the last letters of a note remain editable after its font loads')
  const edgeAccent = await page.evaluate(() => {
    const sheet = { ...doc, nodes: [], wires: [] }
    view.setCircuit(sheet)
    view.restoreViewport({ scale: 4, origin: { x: 0, y: 0 } })
    const edge = () => view.ctx.getImageData(96, 628, 80, 12).data.toString()
    const blank = edge()
    // In the enlarged test font the ring extends above the top-aligned text box.
    const note = { id: 'accent', kind: 'text', start: { x: 24, y: 163 }, text: 'Å' }
    view.setCircuit({ ...sheet, annotations: [note] }, true)
    return edge() !== blank
  })
  assert(edgeAccent, 'the visible accent still paints when its text box starts below the viewport')
  await page.evaluate(() => {
    document.fonts.clear()
    view.restoreViewport({ scale: 1, origin: { x: 0, y: 0 } })
    view.setCircuit(doc)
    events.length = 0
  })

  const partPin = await page.evaluate(async () => {
    const { instantiatePart } = await import('/web/model/subcircuits.ts')
    const part = instantiatePart({ id: 'cell', circuit: doc }, 'instance', { x: 240, y: 240 })
    view.setCircuit({ ...doc, nodes: [part], wires: [] })
    return view.layout.items.get(part.id).pins[0]
  })
  await page.keyboard.down('Shift')
  await page.mouse.dblclick(240, 240)
  await page.keyboard.up('Shift')
  await page.mouse.dblclick(partPin.x, partPin.y)
  await page.keyboard.press('Escape')
  await page.evaluate(() => view.setTool('pan'))
  await page.mouse.dblclick(240, 240)
  assert.equal(await latest('open part'), undefined, 'modified clicks, pin wiring and pan keep the current schematic')
  await page.evaluate(() => view.setTool('select'))
  await page.mouse.dblclick(240, 240)
  assert.deepEqual(await latest('open part'), { action: 'open part', id: 'instance' })
  await page.evaluate(() => view.setCircuit(doc))

  const hoverPaint = await page.evaluate(pinX => {
    const canvas = view.canvas, ctx = canvas.getContext('2d')
    const move = (x, y) => canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y }))
    const halo = () => [...ctx.getImageData(pinX + 5, 137, 1, 1).data]
    const initial = halo()
    let labels = 0
    const fillText = ctx.fillText.bind(ctx)
    ctx.fillText = (...args) => { labels++; fillText(...args) }
    try {
      move(60, 80)
      move(120, 132)
      const body = { cursor: canvas.style.cursor, labels }
      move(pinX, 132)
      const highlighted = halo()
      labels = 0
      move(pinX + 1, 132)
      const samePin = labels
      move(60, 80)
      return { body, samePin, highlighted: String(highlighted) !== String(initial), restored: String(halo()) === String(initial) }
    } finally {
      delete ctx.fillText
    }
  }, sourceX)
  assert.deepEqual(hoverPaint, { body: { cursor: 'pointer', labels: 0 }, samePin: 0, highlighted: true, restored: true },
    'pointer motion updates the cursor and pin halo, and skips repainting unchanged symbols')

  // A worker-backed edit may finish between the two pin clicks of another wire.
  await click(sourceX, 360)
  await page.evaluate(() => refresh())
  await click(sinkX, 360)
  assert.equal((await latest('connect'))?.from.node, 'b', 'an in-progress wire survives unrelated edits')

  // A phone or mouse may finish on a driven segment using a click or a drag.
  await click(sourceX, 360)
  await click(288, 132)
  assert.deepEqual((await latest('connect')).to, { node: 'b', pin: 0, side: 'out' })
  await page.keyboard.press('Escape')
  await page.evaluate(() => view.setTool('wire'))
  await page.mouse.move(sourceX, 360)
  await page.mouse.down()
  await page.mouse.move(288, 132, { steps: 4 })
  await page.mouse.up()
  assert.deepEqual((await latest('connect')).to, { node: 'b', pin: 0, side: 'out' })
  await page.keyboard.press('Escape')
  await page.evaluate(() => view.setTool('select'))

  await page.mouse.move(120, 360)
  await page.mouse.down()
  await page.mouse.move(144, 384, { steps: 3 })
  await page.evaluate(() => refresh())
  await page.mouse.move(156, 396, { steps: 2 })
  await page.mouse.up()
  assert.deepEqual(await latest('move'), { action: 'move', ids: ['b'], dx: 36, dy: 36 })

  // A true document replacement cancels even a pointer captured on the old file.
  await page.mouse.move(120, 360)
  await page.mouse.down()
  await page.mouse.move(168, 372, { steps: 2 })
  await page.evaluate(() => view.setCircuit(structuredClone(doc)))
  await page.mouse.up()
  assert.equal(await page.evaluate(() => events.filter((e) => e.action === 'move').length), 1)

  // Selection follows the wire's pins if a different edit changes its array index.
  await click(288, 132)
  await page.evaluate(() => {
    doc.wires.unshift({ from: { node: 'b', pin: 0 }, to: { node: 'v', pin: 0 }, points: [] })
    refresh()
  })
  for (const chord of ['Control+Backspace', 'Meta+Delete', 'Alt+Delete', 'Shift+Delete']) {
    await page.keyboard.press(chord)
    assert.equal(await latest('delete'), undefined, chord + ' must keep the selected wire intact')
  }
  await page.keyboard.press('Delete')
  assert.equal((await latest('delete'))?.index, 1)

  await page.keyboard.down('Shift')
  await click(120, 132)
  await click(120, 360)
  await page.keyboard.up('Shift')
  assert.deepEqual((await latest('select')).ids, ['a', 'b'])
  await page.mouse.move(120, 132)
  await page.mouse.down()
  await page.mouse.move(168, 156, { steps: 3 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await page.evaluate(() => events.filter(e => e.action === 'move').length), 1,
    'Escape discards the pending group move')
  await click(120, 360)
  assert.deepEqual((await latest('select')).ids, ['b'], 'clicking a group member selects it for inspection')
  assert.equal(await latest('toggle'), undefined, 'selecting an input from a group keeps its value')

  // Record the dashed polyline actually painted by the canvas. This lets us
  // compare a hover or a bend click with the path reconstructed from the save.
  await page.evaluate(() => {
    const ctx = document.querySelector('canvas').getContext('2d')
    const { moveTo, lineTo, fillText } = ctx
    ctx.moveTo = function (x, y) {
      if (this.getLineDash().length) {
        window.preview = [[x, y]]
        window.previewStroke = [this.strokeStyle, Number(this.lineWidth.toFixed(2))]
      }
      return moveTo.call(this, x, y)
    }
    ctx.lineTo = function (x, y) {
      if (this.getLineDash().length) window.preview.push([x, y])
      return lineTo.call(this, x, y)
    }
    ctx.fillText = function (text, x, y, ...args) {
      if (this.globalAlpha < 1 && x === 0 && y === 0) {
        const { e, f } = this.getTransform()
        window.previewReading = { value: text, x: e, y: f }
      }
      return fillText.call(this, text, x, y, ...args)
    }
  })
  const resetWires = (nodes, wires = []) => page.evaluate(({ nodes, wires }) => {
    window.doc = { version: 1, name: 'Wire paths', nodes, wires }
    events.length = 0
    view.setCircuit(doc)
    view.setTool('wire')
  }, { nodes, wires })
  const trunk = { from: { node: 'a', pin: 0 }, to: { node: 'u', pin: 0 }, points: [] }
  await resetWires([{ ...u, x: 240, y: 144 }, { ...v, kind: 'Buffer', x: 324, y: 180 }])
  const [selectedCenter, neighborCenter] = await page.evaluate(() => {
    view.setTool('select')
    view.zoomBy(0.25)
    return doc.nodes.map(node => view.viewportPoint(node))
  })
  await click(selectedCenter.x, selectedCenter.y)
  await page.mouse.move(neighborCenter.x, neighborCenter.y)
  await page.mouse.down()
  await page.mouse.move(neighborCenter.x + 24, neighborCenter.y + 12)
  await page.mouse.up()
  assert.deepEqual(await latest('move'), { action: 'move', ids: ['v'], dx: 96, dy: 48 },
    'dragging a neighboring gate outside the painted resize handle moves that gate at 25% zoom')
  assert.equal(await latest('resize'), undefined)
  await click(selectedCenter.x, selectedCenter.y)
  await page.mouse.move(selectedCenter.x + 15, selectedCenter.y + 7)
  await page.mouse.down()
  await page.mouse.move(selectedCenter.x + 27, selectedCenter.y + 13)
  await page.mouse.up()
  assert.equal((await latest('resize'))?.id, 'u', 'the visible grip still resizes over the neighboring gate')
  await page.evaluate(() => view.zoomBy(4))
  const upper = { ...a, kind: 'Transistor' }, lower = { ...upper, id: 'b', y: 300, transistorType: 'n' }
  const upperDrain = [144, 132], lowerDrain = [144, 300]
  await resetWires([{ ...upper, sizePercent: 50 }])
  const smallHit = await page.evaluate(() => {
    const zoom = view.scale
    view.scale = 0.5
    const { node, pins } = view.layout.items.get('a')
    const center = view.pinAt(node)
    const contacts = pins.map(pin => view.pinAt(pin)?.side)
    view.scale = zoom
    return { center, contacts }
  })
  assert.deepEqual(smallHit, { center: null, contacts: ['in', 'in', 'out'] },
    'a half-size transistor remains selectable between its three pins when zoomed out')
  const smallBuffer = { ...a, kind: 'Controlled Buffer', x: 312, y: 264, sizePercent: 50 }
  for (const rotation of [0, 90, 180, 270]) {
    await resetWires([{ ...a, id: 'enable' }, { ...smallBuffer, rotation }],
      [{ from: { node: 'enable', pin: 0 }, to: { node: 'a', pin: 1 }, points: [] }])
    const [cx, cy] = await page.evaluate(() => {
      view.setTool('select')
      view.zoomBy(0.5)
      const { x, y } = view.viewportPoint(doc.nodes[1])
      return [x, y]
    })
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    await page.mouse.move(cx + 24, cy + 12)
    await page.mouse.up()
    assert.deepEqual(await latest('move'), { action: 'move', ids: ['a'], dx: 48, dy: 24 },
      'dragging the center of a half-size controlled buffer at 50% zoom moves the gate')
    await page.evaluate(() => view.zoomBy(2))
  }
  await resetWires([upper, lower, u])
  await click(...upperDrain)
  await click(...lowerDrain)
  const joined = await latest('connect')
  assert.deepEqual(joined?.to, { node: 'b', pin: 0, side: 'out' }, 'two transistor drains can be joined directly')
  await resetWires([upper, lower, u], [joined])
  const drainPath = await page.evaluate(() => view.layout.lines[0].path.map(p => [p.x, p.y]))
  assert.deepEqual(drainPath.at(-1), lowerDrain)
  assert(drainPath[1][0] > upperDrain[0] && drainPath.at(-2)[0] > lowerDrain[0],
    'a drain-to-drain wire leaves and enters from the outside of both symbols')
  await resetWires([upper, lower, u], [trunk])
  await click(...lowerDrain)
  await click(sinkX, u.y)
  assert.deepEqual((await latest('connect'))?.to, trunk.to, 'a second transistor can drive the same sink')
  await resetWires([upper, lower, u], [trunk])
  await click(...lowerDrain)
  await click(288, 132)
  const tapped = await latest('connect')
  assert.deepEqual(tapped?.to, { node: 'b', pin: 0, side: 'out' }, 'a drain can finish on an existing drain wire')
  await resetWires([upper, lower, u], [trunk, tapped])
  const tapDots = await page.evaluate(() => view.layout.junctions.map(p => [p.x, p.y]))
  assert(tapDots.some(([x, y]) => x === 288 && y === 132), 'the joined drain branches at the chosen tap')
  // A driver joining an occupied terminal may share the final straight run.
  await resetWires([a, u, v], [trunk, { ...trunk, to: { node: 'v', pin: 0 },
    points: [{ x: 288, y: 132 }, { x: 288, y: 360 }] }])
  await click(332, 132)
  await click(332, 360)
  assert.equal(await latest('connect'), undefined, 'joining branches of the same driver never connects a pin to itself')
  assert.match((await latest('message')).message, /different (pin|wire)/i)
  await page.keyboard.press('Escape')
  const closeBuffer = { ...a, kind: 'Buffer', x: 240 }, closeOutput = { ...u, x: 336 }
  await resetWires([closeBuffer, closeOutput])
  const bufTip = pins(closeBuffer).find(p => p.side === 'out'), closeInput = pins(closeOutput)[0]
  assert.equal(closeInput.x - bufTip.x, 3)
  await page.mouse.move(bufTip.x, bufTip.y)
  await page.mouse.down()
  await page.mouse.move(closeInput.x, closeInput.y)
  await page.mouse.up()
  assert.deepEqual((await latest('connect'))?.to, trunk.to, 'dragging between distinct pins also works across a three-pixel gap')
  const largeBuffer = { ...closeBuffer, sizePercent: 300 }
  await resetWires([largeBuffer, v])
  const largeTip = pins(largeBuffer).find(pin => pin.side === 'out')
  // At 300% the solid square extends 10.5 units from its center in each direction.
  await click(largeTip.x + 10, largeTip.y + 10)
  await click(sinkX, v.y)
  assert.equal((await latest('connect'))?.from.node, largeBuffer.id,
    'clicking the painted corner of a resized buffer pin starts a wire')
  const touching = { ...a, id: 'b', x: 222, rotation: 180 }
  await resetWires([a, touching])
  await click(sourceX, 132)
  await click(sourceX, 132)
  const touchingWire = await latest('connect')
  assert.deepEqual(new Set([touchingWire?.from.node, touchingWire?.to.node]), new Set(['a', 'b']),
    'clicking two coincident output pins can join the exposed contacts')
  const negator = { ...a, id: 'neg', kind: 'Negator', x: 312, width: 4 }
  const absolute = { ...a, id: 'abs', kind: 'Absolute', x: 408 }
  const sharedTip = pointOf(pins(negator).find(pin => pin.side === 'out'))
  assert.deepEqual(sharedTip, pointOf(pins(absolute)[0]))
  await resetWires([{ ...a, width: 4 }, negator, absolute])
  await click(sourceX, a.y)
  await click(...sharedTip)
  assert.deepEqual((await latest('connect'))?.to, { node: negator.id, pin: 0, side: 'out' },
    'a bus can reach the matching output at a contact shared with a narrow input')
  const directJoin = await page.evaluate(async () => {
    const { topology } = await import('/web/model.ts')
    const node = (id, kind, x, y) => ({ id, kind, label: id, x, y, width: 1 })
    const buffer = node('buf', 'Buffer', 120, 132),
      below = { ...node('data', 'Input', 288, 336), value: '0', rotation: 270 },
      output = node('q', 'Output', 480, 132)
    const doc = { version: 1, name: '', nodes: [buffer, below, output],
      wires: [{ from: { node: 'data', pin: 0 }, to: { node: 'q', pin: 0 }, points: [{ x: 288, y: 132 }] }] }
    const aliases = new Map()
    topology(doc, aliases)
    view.setCircuit(doc, false, aliases)
    const start = view.layout.getPin({ node: 'buf', pin: 0 }, 'out'), end = view.layout.getPin({ node: 'q', pin: 0 }, 'in')
    return view.pathToPin({ start, path: [start], axis: 'h' }, end).map(p => [p.x, p.y])
  })
  assert.deepEqual(directJoin, [[162, 132], [429, 132]],
    'an ordinary buffer merges into the occupied output lead at its existing bend')
  const captionGate = { ...u, id: 'caption', kind: 'AND', x: 300, y: 162, label: 'WWWWWWWWWWWWWWWWWWWW' }
  await resetWires([a, u, captionGate], [trunk])
  await page.evaluate(() => view.setTool('select'))
  await click(365, 132)
  assert.deepEqual((await latest('select')).ids, ['caption'], 'the end of a long gate label selects the gate over a wire')
  await resetWires([{ ...a, x: 365 - (sourceX - a.x) }, captionGate])
  await page.evaluate(() => view.setTool('select'))
  await click(365, 132)
  assert.deepEqual((await latest('select'))?.ids, ['caption'], 'a pin under the gate label cannot start a wire')
  // Keep a manual run beside the short caption while the gate covers its middle.
  await resetWires([a, u, { ...captionGate, label: 'A', rotation: 90, y: 132 }],
    [{ ...trunk, points: [{ x: 257, y: 132 }] }])
  await page.evaluate(() => view.setTool('select'))
  await click(257, 132)
  assert.equal(await page.evaluate(() => view.selectedWire), 0, 'the wire beside a short rotated label remains selectable')

  await resetWires([a, { ...u, x: 144 }])
  await page.evaluate(() => view.setTool('select'))
  await click(80, 132)
  assert.deepEqual((await latest('select')).ids, ['a'], 'the exposed part selects the back component')
  await page.keyboard.press('Shift+F10')
  assert.equal((await latest('menu')).target, 'components')
  assert.deepEqual((await latest('select')).ids, ['a'], 'keyboard menu actions keep the selected overlapping component')
  await click(sourceX, a.y)
  assert.deepEqual((await latest('select')).ids, ['u'], 'clicking the visible body selects it above a hidden pin')
  const probeNode = { ...v, kind: 'Probe' }
  const probeTool = () => page.evaluate(() => view.setTool('Probe'))
  const tunnelFork = await page.evaluate(async ({ source, sink }) => {
    const { topology } = await import('/web/model.ts')
    const tunnel = { ...sink, id: 't', kind: 'Tunnel', label: 'T', y: source.y }
    const doc = { version: 1, name: 'Tunnel fork', nodes: [source, tunnel, sink], wires: [
      { from: { node: source.id, pin: 0 }, to: { node: tunnel.id, pin: 0 }, points: [] },
      { from: { node: tunnel.id, pin: 0 }, to: { node: sink.id, pin: 0 },
        points: [{ x: 288, y: source.y }, { x: 288, y: sink.y }] },
    ] }
    const aliases = new Map()
    topology(doc, aliases)
    view.setCircuit(doc, false, aliases)
    return view.layout.junctions.map(({ x, y }) => [x, y])
  }, { source: a, sink: probeNode })
  assert.deepEqual(tunnelFork, [[288, a.y]], 'the common trunk feeding a tunnel and its wired probe shows a junction')
  const busSource = { ...a, width: 4, value: '10X1' }
  const busSink = { ...u, width: 4 }
  const draftStroke = () => page.evaluate(() => window.previewStroke)
  // A shared trunk is painted over single wires. Its junction dot covers
  // a few pixels on either side of the point where the branch starts.
  const across = x => [
    { ...a, id: 'across', x, y: 12, rotation: 90 },
    { ...u, id: 'end', x, y: 300, rotation: 90 },
  ]
  const crossWire = { from: { node: 'across', pin: 0 }, to: { node: 'end', pin: 0 }, points: [] }
  const fork = { ...trunk, to: { node: 'v', pin: 0 }, points: [{ x: 301, y: 132 }, { x: 301, y: 360 }] }
  for (const [kind, x, y] of [['Probe', 245, 132], ['Tunnel', 303, 134]]) {
    await resetWires([a, u, v, ...across(x)], [trunk, fork, crossWire])
    await page.evaluate(kind => view.setTool(kind), kind)
    await click(x, y)
    const tap = (await latest('place')).tap
    assert.deepEqual(tap?.from, trunk.from,
      kind + ' attaches to the visible trunk or its junction dot at a crossing')
    if (kind === 'Tunnel') assert.deepEqual(tap.points[0], { x: 301, y: 132 },
      'the new branch leaves at the existing off-grid junction')
  }

  // Highlighting the vertical wire brings it to the front at the unmarked crossing.
  for (const kind of ['Probe', 'Tunnel']) {
    await resetWires([a, u, v, ...across(245)], [trunk, fork, crossWire])
    await page.evaluate(kind => view.setTool(kind), kind)
    await page.mouse.move(245, 132)
    await page.evaluate(() => view.setTool('select'))
    await click(245, 96)
    await page.mouse.move(245, 132)
    await page.evaluate(kind => view.setTool(kind), kind)
    await click(245, 132)
    assert.deepEqual((await latest('place')).tap?.from, crossWire.from,
      kind + ' follows the newly highlighted wire when revisiting a crossing')
  }
  await resetWires([busSource, busSink, probeNode], [trunk])
  await click(sourceX, 132)
  await page.mouse.move(270, 240)
  for (const [value, color] of [['0000', '#73827c'], ['10X1', '#98612a'], ['1000', '#147663']]) {
    await page.evaluate(value => view.setValues({ a: [value] }, []), value)
    assert.deepEqual(await draftStroke(), [color, 2.8], 'a live wire preview shows the driving bus value and width')
  }
  await page.keyboard.press('Escape')
  await click(sinkX, 360)
  await page.mouse.move(270, 240)
  assert.deepEqual(await draftStroke(), ['#98612a', 1.8], 'a probe wire has an unknown signal before finding a source')
  for (const x of [sourceX, 288]) {
    await page.mouse.move(x, 132)
    assert.deepEqual(await draftStroke(), ['#147663', 2.8], 'drawing from a probe adopts the hovered output or wire')
  }
  for (const [first, second, lineWidth] of [
    [busSink, probeNode, 2.8], [probeNode, busSink, 2.8],
    [u, { ...probeNode, width: 4 }, 1.8], [{ ...busSink, kind: 'Probe' }, probeNode, 2.8],
  ]) {
    await resetWires([first, second])
    await click(...pointOf(pins(first)[0]))
    await page.mouse.move(...pointOf(pins(second)[0]))
    assert.equal((await draftStroke())[1], lineWidth,
      'a probe preview uses the fixed terminal width, or the wider probe on a probe-only net')
  }
  const tapNode = { ...busSink, id: 'tap', kind: 'Tunnel', label: 'DATA' }
  await resetWires([busSource, tapNode], [{ ...trunk, to: { node: 'tap', pin: 0 } }])
  await page.evaluate(() => view.setValues({ a: ['0000'], tap: ['0000'] }, []))
  await click(...pointOf(pins(tapNode)[0]))
  await page.mouse.move(270, 240)
  assert.deepEqual(await draftStroke(), ['#73827c', 2.8], 'a tunnel previews the signal on its shared physical pin')

  await resetWires([busSource, busSink], [trunk])
  await page.evaluate(() => view.setValues({ a: ['10X1'] }, []))
  await probeTool()
  await page.mouse.move(289, 135)
  const probePreview = await page.evaluate(() => window.preview)
  await click(289, 135)
  const added = await latest('place')
  assert.deepEqual(added.tap?.from, trunk.from, 'one click on a bus taps its driver')
  assert.deepEqual(added.tap.via, trunk.to)
  assert.deepEqual(await page.evaluate(() => window.previewReading), { value: '10X1', x: added.x, y: added.y },
    'the hover probe shows the entire observed signal at its planned position')
  assert.deepEqual(probePreview, [[sourceX, 132], ...added.tap.points.map(p => [p.x, p.y]), pointOf(pins({ ...probeNode, x: added.x, y: added.y })[0])],
    'the hover branch ends at the placed probe input with the same bends')
  assert(added.tap.points.some(p => p.x === 288 && p.y === 132), 'the branch leaves the bus at the snapped tap')

  const canvas = page.locator('canvas')
  const screenPoint = (x, y) => canvas.evaluate((el, p) => {
    const screen = el.getContext('2d').getTransform().transformPoint(p)
    return [screen.x, screen.y]
  }, { x, y })
  const touch = await page.context().newCDPSession(page)
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
  const contact = (type, x, y) => touch.send('Input.dispatchTouchEvent', {
    type, touchPoints: x === undefined ? [] : [{ x, y }],
  })
  await contact('touchStart', 300, 240)
  await contact('touchMove', 288, 132)
  const touchProbe = await page.evaluate(() => window.previewReading)
  assert.equal(touchProbe.value, '10X1', 'the probe preview follows the finger onto the bus')
  await contact('touchEnd')
  const dropped = await latest('place')
  assert.deepEqual(dropped.tap?.from, trunk.from, 'lifting on the bus attaches the previewed probe')
  assert.deepEqual([dropped.x, dropped.y], [touchProbe.x, touchProbe.y])

  const overlay = await page.evaluateHandle(() => {
    const button = document.createElement('button')
    button.style.cssText = 'position:fixed;left:360px;top:240px;width:60px;height:40px'
    document.body.append(button)
    return button
  })
  const places = () => page.evaluate(() => events.filter(e => e.action === 'place').length)
  const beforeCancel = await places()
  await contact('touchStart', 300, 240)
  await contact('touchMove', 390, 260)
  await contact('touchEnd')
  assert.equal(await places(), beforeCancel, 'lifting over a control discards the pending placement')
  await resetWires([a, u])
  await page.evaluate(() => view.setTool('select'))
  await click(u.x, u.y)
  await overlay.evaluate((button, { x, y }) => {
    button.style.left = x + 2 + 'px'
    button.style.top = y - 10 + 'px'
  }, a)
  await contact('touchStart', a.x, a.y)
  await contact('touchMove', a.x + 3, a.y)
  await contact('touchEnd')
  assert.equal(await latest('toggle'), undefined, 'lifting over a control leaves the input signal unchanged')
  assert.deepEqual((await latest('select')).ids, ['u'], 'the canceled tap keeps the previous selection')
  await overlay.evaluate(button => button.remove())
  await contact('touchStart', a.x, a.y)
  await contact('touchEnd')
  assert.equal((await latest('toggle')).id, 'a', 'lifting on the exposed input toggles it')

  await resetWires([a, v])
  await contact('touchStart', sourceX, 132)
  await contact('touchEnd')
  await contact('touchStart', 300, 240)
  await contact('touchMove', sinkX, 360)
  await contact('touchEnd')
  assert.deepEqual((await latest('connect'))?.to, { node: 'v', pin: 0 }, 'lifting on the target pin finishes the wire')

  await resetWires([a, u, v], [trunk])
  await page.evaluate(() => view.setTool('select'))
  await contact('touchStart', 300, 132)
  await page.evaluate(() => view.setTool('pan'))
  await contact('touchEnd')
  await page.keyboard.press('Delete')
  assert.equal(await latest('delete'), undefined, 'switching tools before lift cancels the pending wire selection')
  await page.evaluate(() => view.setTool('select'))
  await click(u.x, u.y)
  const cornerPixel = (x, y) => page.evaluate(({ x, y }) =>
    [...document.querySelector('canvas').getContext('2d').getImageData(x + 52, y + 29, 1, 1).data], { x, y })
  const grip = await cornerPixel(u.x, u.y)
  await contact('touchStart', v.x, v.y)
  await contact('touchMove', v.x + 24, v.y + 24)
  assert.deepEqual(await cornerPixel(v.x + 24, v.y + 24), grip, 'the moving component displays its selection grip')
  assert.notDeepEqual(await cornerPixel(u.x, u.y), grip, 'the previous selection drops its grip during a touch drag')
  await contact('touchEnd')
  assert.deepEqual(await latest('move'), { action: 'move', ids: ['v'], dx: 24, dy: 24 })
  await resetWires([a, u, v], [trunk])
  await page.evaluate(() => view.setTool('select'))
  await page.keyboard.down('Shift')
  await click(a.x, a.y)
  await click(u.x, u.y)
  await page.keyboard.up('Shift')
  const pinchAt = async (x, y) => {
    const pair = (type, distance) => touch.send('Input.dispatchTouchEvent', { type,
      touchPoints: [{ x, y, id: 0 }, { x: x + distance, y, id: 1 }],
    })
    await contact('touchStart', x, y)
    await pair('touchStart', 96)
    await pair('touchMove', 144)
    await contact('touchEnd')
  }
  await pinchAt(v.x, v.y)
  assert((await canvas.evaluate(el => el.getContext('2d').getTransform().a)) > 1, 'spreading the two contacts zooms the circuit')
  assert.deepEqual((await latest('select')).ids, ['a', 'u'], 'pinching over another component keeps the selected group')
  await contact('touchStart', ...await screenPoint(300, 132))
  await contact('touchEnd')
  await pinchAt(...await screenPoint(v.x, v.y))
  await page.keyboard.press('Delete')
  assert.equal((await latest('delete'))?.index, 0, 'pinching over a component keeps the wire selected for Delete')
  await contact('touchStart', ...await screenPoint(v.x, v.y))
  await contact('touchEnd')
  assert.deepEqual((await latest('select')).ids, ['v'], 'a single touch still selects the component')
  await page.evaluate(() => {
    view.setCircuit({ ...doc, annotations: markup })
    view.restoreViewport({ scale: 1, origin: { x: 0, y: 0 } })
  })
  await contact('touchStart', 420, 300)
  await contact('touchEnd')
  assert.deepEqual((await latest('select')).ids, ['diagonal'], 'touch follows the diagonal through its center')
  await page.evaluate(() => view.setTool('rectangle'))
  await contact('touchStart', 372, 240)
  await contact('touchMove', 240, 180)
  await contact('touchEnd')
  assert.deepEqual(await latest('draw shape'),
    { action: 'draw shape', kind: 'rectangle', start: { x: 372, y: 240 }, end: { x: 240, y: 180 } })
  await page.evaluate(() => { view.setCircuit({ version: 1, name: '', nodes: [], wires: [] }); view.fit() })
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await touch.detach()

  await resetWires([busSource, busSink, { ...v, id: 'blocker', x: added.x, y: added.y }], [trunk])
  await probeTool()
  await click(289, 135)
  const alternate = await latest('place')
  assert(Math.abs(added.x - alternate.x) >= 96 || Math.abs(added.y - alternate.y) >= 48,
    'a probe finds space when its preferred location is occupied')
  await click(sinkX, 132)
  const atInput = await latest('place')
  assert.deepEqual(atInput.tap.from, trunk.from, 'a connected input taps the incoming driver')
  assert.deepEqual(atInput.tap.via, trunk.to)
  await click(650, 350)
  assert.deepEqual(await latest('place'), { action: 'place', x: 648, y: 348, kind: 'Probe', tap: undefined },
    'empty grid places a standalone probe')

  await page.evaluate(() => view.setTool('Input'))
  await page.mouse.move(648, 348)
  assert.equal(await page.evaluate(() => window.previewReading.value), '0',
    'the input placement preview shows the value a new input will drive')

  await resetWires([busSource, busSink], [trunk])
  await page.evaluate(() => view.setTool('Tunnel'))
  await click(289, 135)
  assert.deepEqual((await latest('place')).tap?.from, trunk.from, 'a tunnel can tap a bus on placement')
  await click(sourceX, 132)
  const placedTunnel = await latest('place')
  assert.equal(placedTunnel.kind, 'Tunnel')
  assert.deepEqual(placedTunnel.tap?.from, trunk.from, 'placing a tunnel on an output attaches its single pin')

  const splitter = { ...a, kind: 'Splitter', width: 4 }
  await resetWires([splitter])
  await probeTool()
  await click(...pointOf(pins(splitter).find(pin => pin.side === 'out' && pin.pin === 2)))
  assert.deepEqual((await latest('place')).tap.from, { node: 'a', pin: 2 },
    'each splitter output can be probed separately without an existing wire')
  assert.equal(await page.evaluate(() => window.previewReading.value), 'X',
    'an unread splitter output previews just one unknown bit')
  await page.evaluate(() => view.setValues({}, []))
  for (const ends of [[[sourceX, 132], [sinkX, 360]], [[sinkX, 360], [sourceX, 132]], [[sinkX, 360], [288, 132]]]) {
    await resetWires([busSource, busSink, probeNode], [trunk])
    await click(...ends[0])
    await click(...ends[1])
    const connected = await latest('connect')
    assert.deepEqual(connected?.from, trunk.from, 'a manual probe connection accepts its source width')
    assert.deepEqual(connected.to, { node: 'v', pin: 0 })
  }
  const firstProbe = { ...busSink, kind: 'Probe' }, secondProbe = { ...probeNode, width: 4 }
  const probeLink = { from: { node: 'u', pin: 0, side: 'in' }, to: { node: 'v', pin: 0 }, points: [] }
  const narrowInput = { ...a, id: 'narrow', y: v.y }, wideInput = { ...busSource, id: 'wide', y: 480 }
  for (const startAtProbe of [true, false]) {
    await resetWires([busSource, firstProbe, secondProbe, narrowInput, wideInput], [trunk, probeLink])
    const start = startAtProbe ? [sinkX, v.y] : [sourceX, v.y]
    const badEnd = startAtProbe ? [sourceX, v.y] : [sinkX, v.y]
    await click(...start)
    await click(...badEnd)
    assert.equal(await latest('connect'), undefined, 'a probe chained to a fixed-width bus rejects a mismatched pin')
    assert.match((await latest('message')).message, /widths differ/i)
    if (startAtProbe) {
      await click(sourceX, wideInput.y)
      assert.deepEqual((await latest('connect'))?.from, { node: 'wide', pin: 0 }, 'the draft can finish on a matching bus')
    }
  }
  await resetWires([firstProbe, secondProbe, narrowInput], [probeLink])
  await click(sourceX, v.y)
  await click(sinkX, v.y)
  assert.deepEqual((await latest('connect'))?.to, probeLink.to, 'a probe-only chain still adapts to a new width')
  await resetWires([a, u, v], [trunk])
  await click(sinkX, 132)
  await click(sinkX, 360)
  const passive = await latest('connect')
  assert.deepEqual(passive.from, { node: 'u', pin: 0, side: 'in' })
  assert.deepEqual(passive.to, { node: 'v', pin: 0 }, 'occupied input pins can wire directly to other inputs')
  const passiveSignal = await page.evaluate(async passive => {
    const { topology } = await import('/web/model.ts')
    const circuit = { ...doc, wires: [...doc.wires, passive] }, signals = new Map()
    topology(circuit, signals)
    view.setCircuit(circuit, false, signals)
    return { path: view.layout.lines.at(-1).path.map(p => [p.x, p.y]), source: view.layout.lines.at(-1).source }
  }, passive)
  assert.deepEqual(passiveSignal.source, { node: 'a', pin: 0 })
  assert(passiveSignal.path[1][0] < sinkX && passiveSignal.path.at(-2)[0] < sinkX,
    'a wire between two west-facing inputs stays outside both symbols')

  const lowerSource = { ...a, id: 'b', y: v.y }
  const bottomTrunk = { ...trunk, from: { node: 'b', pin: 0 }, to: { node: 'v', pin: 0 } }
  await resetWires([a, u, lowerSource, v], [trunk, bottomTrunk])
  await click(240, 132)
  await click(336, 360)
  const bridge = await latest('connect')
  const shared = await page.evaluate(async bridge => {
    const { topology } = await import('/web/model.ts')
    const circuit = { ...doc, wires: [...doc.wires, bridge] }, signals = new Map()
    const resolver = topology(circuit, signals).nodes.find(n => n.kind === 'Resolved Net')
    view.setCircuit(circuit, false, signals)
    return { dots: view.layout.junctions.map(({x,y}) => [x,y]), source: view.layout.lines.map(l => l.source), resolver: resolver.id }
  }, bridge)
  assert.deepEqual(shared.dots.sort(), [[240, 132], [336, 360]], 'joining two wires places a junction on each selected segment')
  assert.deepEqual(shared.source, Array(3).fill({ node: shared.resolver, pin: 0 }),
    'every trace on a joined bus uses the resolved signal')

  // A captured pointer still sends its release to the canvas over a floating toolbar.
  await resetWires([a, u])
  await page.evaluate(({ x, y }) => {
    const tool = document.createElement('button')
    tool.id = 'cover-pin'
    tool.style.cssText = `position:absolute;left:${x - 12}px;top:${y - 12}px;width:24px;height:24px`
    document.body.append(tool)
  }, { x: sinkX, y: u.y })
  await page.mouse.move(sourceX, a.y)
  await page.mouse.down()
  await page.mouse.move(sinkX, u.y)
  await page.mouse.up()
  assert.equal(await latest('connect'), undefined, 'a release over a control cannot connect its hidden pin')
  await page.locator('#cover-pin').evaluate(button => button.remove())
  await click(sinkX, u.y)
  assert.deepEqual((await latest('connect'))?.to, trunk.to, 'the same draft can finish on the exposed pin')

  const preview = () => page.evaluate(() => window.preview)
  const savedPath = () => page.evaluate(async () => {
    const { pins, route } = await import('/web/canvas-geometry.ts')
    const wire = events.filter(e => e.action === 'connect').at(-1)
    const pin = (end, side) => pins(doc.nodes.find(n => n.id === end.node))
      .find(p => p.side === side && p.pin === end.pin)
    return route(pin(wire.from, 'out'), pin(wire.to, 'in'), wire.points).map(p => [p.x, p.y])
  })
  async function finishAt(x, y) {
    await page.mouse.move(x, y)
    const drawn = await preview()
    await click(x, y)
    return [drawn, await savedPath()]
  }
  // Compare the preview with the path the canvas rebuilds when the saved wire is reopened.
  const committedPath = () => page.evaluate(() => {
    const { from, to, points } = events.filter(e => e.action === 'connect').at(-1)
    window.doc = { ...doc, wires: [...doc.wires, { from, to, points }] }
    view.setCircuit(doc)
    return view.layout.lines.at(-1).path.map(p => [p.x, p.y])
  })
  const trunkSink = { ...u, x: 390, y: 180, rotation: 270 }
  const branchBuffer = { ...v, kind: 'Controlled Buffer', label: 'B', x: 260, y: 270 }
  await resetWires([{ ...a, y: 120 }, trunkSink, branchBuffer], [trunk])
  await click(288, 240)
  const bufferPin = pointOf(pins(branchBuffer)[0])
  await page.mouse.move(...bufferPin)
  const shownBranch = await preview()
  assert(shownBranch.some(([x, y]) => x === 288 && y === 240), 'the draft leaves the selected trunk at the clicked tap')
  await click(...bufferPin)
  assert.deepEqual(await committedPath(), shownBranch, 'a saved branch keeps its tap in the clearance beside a buffer')
  assert(await page.evaluate(() => view.layout.junctions.some(p => p.x === 288 && p.y === 240)),
    'the committed junction stays at the selected point')
  // The free passage is narrower than one grid cell beside the two terminals.
  const nearbyInput = { ...a, x: 120, y: 120 }, nearbyOutput = { ...u, x: 216, y: 168 }
  const nearbyGate = { ...captionGate, label: 'AND', x: 204, y: 108 }
  await resetWires([nearbyGate, nearbyInput, nearbyOutput])
  await click(...pointOf(pins(nearbyInput)[0]))
  await page.mouse.move(...pointOf(pins(nearbyOutput)[0]))
  const gapPreview = await preview()
  assert(!crossesBody(gapPreview.map(([x, y]) => ({ x, y })), symbolFootprint(nearbyGate)),
    'the preview passes outside the neighboring AND')
  await click(...pointOf(pins(nearbyOutput)[0]))
  assert.deepEqual(await committedPath(), gapPreview,
    'saving a wire through a narrow terminal gap preserves the preview that clears the neighboring gate')
  const tunnel = { ...v, kind: 'Tunnel', id: 'net', label: 'Arithmetic_result_bus_31_0', x: 336, y: 264 }
  for (const rotation of [0, 90, 180, 270]) {
    const tag = { ...tunnel, rotation }
    const tip = pointOf(pins(tag)[0])
    await resetWires([tag, u])
    const picked = await page.evaluate(({ x, y }) => ({
      tag: view.nodeAt({ x: 410, y: 264 })?.id, bodyAtTip: view.nodeAt({ x, y })?.id,
      pin: view.pinAt({ x, y })?.node,
    }), { x: tip[0], y: tip[1] })
    assert.deepEqual(picked, { tag: 'net', bodyAtTip: undefined, pin: 'net' }, 'the long label and its pin are independently selectable')
    await click(...tip)
    await click(492, 372)
    await page.mouse.move(sinkX, 132)
    const drawn = await preview()
    await click(sinkX, 132)
    const path = await committedPath()
    assert.deepEqual(path, drawn, 'a wire drawn out of a tunnel follows its preview through rotation')
    const [x, y] = path[1]
    const outward = [[-1, 0], [0, -1], [1, 0], [0, 1]][rotation / 90]
    assert((x - tip[0]) * outward[0] + (y - tip[1]) * outward[1] > 0, 'the outgoing lead clears the tag')
  }
  await resetWires([tunnel])
  const tip = pointOf(pins(tunnel)[0])
  await click(...tip)
  await click(...tip)
  assert.equal(await latest('connect'), undefined)
  await page.keyboard.press('Escape')
  await probeTool()
  await click(...tip)
  assert.deepEqual((await latest('place')).tap?.from, { node: 'net', pin: 0 }, 'a probe placed at a remote tunnel reads the net')
  const rotatedSource = { ...a, rotation: 90 }, rotatedSink = { ...v, rotation: 270 }
  const start = pointOf(pins(rotatedSource)[0]), end = pointOf(pins(rotatedSink)[0])
  for (const reverse of [false, true]) {
    await resetWires([rotatedSource, rotatedSink])
    await click(...(reverse ? end : start))
    await click(288, 276)
    const last = reverse ? start : end
    await page.mouse.move(...last)
    const drawn = await preview()
    await click(...last)
    const stored = await committedPath()
    assert.deepEqual(stored, reverse ? drawn.toReversed() : drawn, 'rotated manual preview matches the reopened path')
    assert.deepEqual(stored[0], start)
    assert.deepEqual(stored.at(-1), end)
    assert(stored[1][0] === start[0] && stored[1][1] > start[1], 'bottom-facing pin leaves the body downward')
    assert(stored.at(-2)[0] === end[0] && stored.at(-2)[1] > end[1], 'bottom-facing input is approached from below')
  }
  // An originally vertical lead may point straight back through its source after a turn to 0°.
  const imported = { ...trunk, points: [{ x: 120, y: 240 }, { x: 336, y: 240 }, { x: 336, y: 132 }] }
  await resetWires([rotatedSource, u], [imported])
  const afterMove = await page.evaluate(() => {
    window.doc = { ...doc, nodes: [{ ...doc.nodes[0], x: 132 }, doc.nodes[1]] }
    refresh()
    return view.layout.lines[0].path.map(({x, y}) => [x, y])
  })
  assert.equal(afterMove[1][0], 132)
  assert(afterMove[1][1] > afterMove[0][1], 'a moved bottom-facing source still exits downwards')
  assert(afterMove.some(([x, y]) => x === 336 && y === 240), 'an intermediate bend remains anchored after a move')
  await resetWires([a, u], [imported])
  const afterTurn = await page.evaluate(() => view.layout.lines[0].path.map(({x, y}) => [x, y]))
  assert(afterTurn[1][0] > sourceX && afterTurn[1][1] === 132, 'a 0° output reattaches old bends from its right-hand pin')
  await resetWires([a, u, rotatedSink], [trunk])
  await click(288, 132)
  await page.mouse.move(...end)
  const tapPreview = await preview()
  await click(...end)
  assert.deepEqual(await committedPath(), tapPreview, 'branching into a rotated input retains the snapped tap')
  const parallelTrunk = { from: { node: 'b', pin: 0 }, to: { node: 'v', pin: 0 }, points: [] }
  const unrelatedWire = { from: { node: 'c', pin: 0 }, to: { node: 'w', pin: 0 }, points: [] }
  await resetWires([a, u, { ...a, id: 'b', y: v.y }, v, { ...a, id: 'c', y: 480 }, { ...u, id: 'w', y: 480 }],
    [unrelatedWire, trunk, parallelTrunk])
  await click(288, a.y)
  await page.evaluate(() => { doc.wires.shift(); refresh() })
  await click(288, v.y)
  const joinedAfterDeletion = await latest('connect')
  assert.deepEqual([joinedAfterDeletion?.from.node, joinedAfterDeletion?.to.node], ['b', 'a'],
    'a pending branch can join another wire after an unrelated deletion shifts both wire indices')
  for (const addBend of [false, true]) {
    await resetWires([a, u, v], [trunk])
    await click(288, 132)
    if (addBend) await click(288, 240)
    await page.evaluate(() => { doc.wires = []; refresh() })
    await click(sinkX, 360)
    assert.equal(await latest('connect'), undefined, 'deleting the tapped wire cancels its pending branch')
    await click(sourceX, 132)
    assert.deepEqual((await latest('connect'))?.to, { node: 'v', pin: 0 })
  }
  // A queued layout edit can move the tapped wire while a manual branch is in progress.
  await resetWires([a, u, v], [trunk])
  await click(336, 132)
  await click(336, 240)
  await page.evaluate(() => {
    doc.nodes = doc.nodes.map(n => n.id === 'u' ? { ...n, y: 252 } : n)
    refresh()
  })
  await click(sinkX, 360)
  assert.equal(await latest('connect'), undefined, 'a manual branch cannot commit from a vanished tap')
  await click(sourceX, 132)
  assert.deepEqual((await latest('connect'))?.to, { node: 'v', pin: 0 })
  await resetWires([a, v])
  await click(sourceX, 132)
  await page.mouse.move(288, 228)
  const beforeBend = await preview()
  await click(288, 228)
  const afterBend = await preview()
  await page.keyboard.press('Escape')
  await click(sourceX, 132)
  await click(sinkX - 12, 360)
  const [nearPin, manualPath] = await finishAt(sinkX + 2, 362)

  await resetWires([a, u, v], [trunk])
  await click(sinkX, 360) // Draw backwards and snap the cursor to the existing trunk.
  const [branchPreview, reverseBranch] = await finishAt(289, 135)
  await click(289, 135) // Create the same branch, starting at the trunk this time.
  await click(sinkX, 360)
  const forwardBranch = await savedPath()
  await click(sinkX, 360)
  await click(360, 240)
  const [manualBranchPreview, manualBranch] = await finishAt(289, 135)
  const bus = { ...a, id: 'bus', width: 2, value: '01', y: 480 }
  await resetWires([a, u, { ...v, width: 2 }, bus], [trunk])
  await click(sinkX, 360)
  await click(252, 240)
  await click(289, 135)
  const widthError = await latest('message')
  await click(sourceX, 480) // Try the matching bus without restarting the draft.
  const correctedBus = await latest('connect')

  const obstacle = { ...u, id: 'obstacle', kind: 'AND' }
  const onWire = { ...obstacle, x: 300, y: 132 }
  const defaultPath = () => page.evaluate(() => view.layout.lines[0].path)
  await resetWires([a, u, onWire], [trunk])
  const detour = await defaultPath()
  assert(!crossesBody(detour, symbolFootprint(onWire)), 'a reopened automatic wire clears the intervening gate')
  const outerLane = detour.find((p, i) => i && p.y !== onWire.y && p.y === detour[i - 1].y)
  const pixelOnDetour = { ...onWire, kind: 'LED', id: 'pixel', y: outerLane.y }
  assert(crossesBody(detour, symbolFootprint(pixelOnDetour)))
  await resetWires([a, u, onWire, pixelOnDetour], [trunk])
  const secondDetour = await defaultPath()
  for (const blocker of [onWire, pixelOnDetour])
    assert(!crossesBody(secondDetour, symbolFootprint(blocker)), 'a detour clears bodies outside the initial wire')
  await resetWires([a, u, { ...onWire, y: 252 }], [trunk])
  assert.equal((await defaultPath()).length, 2)
  await page.evaluate(() => view.setTool('select'))
  await page.mouse.move(onWire.x, 252)
  await page.mouse.down()
  await page.mouse.move(onWire.x, onWire.y)
  assert.deepEqual(await defaultPath(), detour, 'dragging an unrelated gate onto the wire previews the same detour')
  await page.mouse.move(onWire.x, 252)
  assert.equal((await defaultPath()).length, 2, 'moving the obstruction back clears the automatic detour')
  await page.mouse.up()
  await resetWires([a, u, v, ...across(245), { ...onWire, y: 252 }], [trunk, fork, crossWire])
  await page.evaluate(() => {
    view.setTool('select')
    const wirePath = view.layout.wirePath
    window.rerouted = []
    view.layout.wirePath = function (from, to, points) {
      rerouted.push([from.node, to.node])
      return wirePath.call(this, from, to, points)
    }
  })
  await page.mouse.move(onWire.x, 252)
  await page.mouse.down()
  await page.mouse.move(onWire.x, onWire.y)
  assert.deepEqual(await page.evaluate(() => rerouted), [['a', 'u']],
    'a moving obstacle reroutes the blocked automatic wire and skips unaffected and manually fixed wires')
  const fullLayoutMatches = () => page.evaluate(() => {
    const geometry = () => JSON.stringify({
      lines: view.layout.lines.map(line => [line.index, line.source, line.path, line.bounds]),
      traces: view.layout.traces.map(trace => [trace.source, trace.path]), junctions: view.layout.junctions,
      hits: [[245, 132], [301, 132], [301, 240]].map(([x, y]) => view.wireAt({ x, y })?.line.index),
    })
    const preview = geometry()
    view.rebuildLines()
    view.render()
    return preview === geometry()
  })
  assert(await fullLayoutMatches(), 'moving an obstacle preserves shared strokes, junctions and wire hit order')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert(await fullLayoutMatches(), 'cancelling restores the original shared wire geometry and hit order')
  await page.evaluate(() => { delete view.layout.wirePath })
  const fixed = { ...trunk, points: [{ x: 216, y: 132 }, { x: 216, y: 252 }, { x: 348, y: 252 }, { x: 348, y: 132 }] }
  await resetWires([a, u, { ...onWire, y: 252 }], [fixed])
  assert.deepEqual((await defaultPath()).slice(1, -1), fixed.points, 'a saved wire keeps its explicit waypoints')
  const manualSink = { ...v, x: 792 }
  const blockers = [[312, 132], [480, 252], [636, 360]].map(([x, y], i) =>
    ({ ...obstacle, id: 'blocker' + i, x, y }))
  await resetWires([a, manualSink, ...blockers])
  await click(sourceX, 132)
  const waypoints = [[480, 132], [480, 360]]
  for (const [x, y] of waypoints) await click(x, y)
  const [manualPreview] = await finishAt(...pointOf(pins(manualSink)[0]))
  const manualSaved = await committedPath()
  assert.deepEqual(manualSaved, manualPreview)
  const segments = manualSaved.map(([x, y]) => ({ x, y }))
  for (const blocker of blockers)
    assert(!crossesBody(segments, symbolFootprint(blocker)), 'manual wire passes through ' + blocker.id)
  for (const [x, y] of waypoints)
    assert(crossesBody(segments, { left: x, right: x, top: y, bottom: y }), 'the routed wire keeps its waypoint')
  const branchObstacle = { ...obstacle, x: 288, y: 252 }
  const branchTap = [288, 132], branchEnd = pointOf(pins(manualSink)[0])
  for (const [startAt, finish] of [[branchTap, branchEnd], [branchEnd, branchTap]]) {
    await resetWires([a, u, manualSink, branchObstacle], [trunk])
    await click(...startAt)
    await click(288, 360)
    await page.mouse.move(...finish)
    const drawn = await preview()
    await click(...finish)
    const stored = await committedPath()
    assert.deepEqual(stored, drawn)
    assert(stored.some(([x, y]) => x === branchTap[0] && y === branchTap[1]), 'a detour keeps the chosen tap')
    assert(!crossesBody(stored.map(([x, y]) => ({ x, y })), symbolFootprint(branchObstacle)),
      'a manually drawn branch clears the intervening gate in both drawing directions')
  }
  // Both the narrow gate input and the wider terminal pin must remain routable
  // past an obstruction, even when the receiving component is off grid.
  for (const sink of [{ ...u, x: 733 }, { ...v, kind: 'AND', x: 733, y: 144 }]) {
    const input = pins(sink)[0]
    await resetWires([a, obstacle, sink])
    await click(sourceX, 132)
    const [drawn, aroundGate] = await finishAt(input.x + 3, input.y + 3)
    assert.deepEqual(drawn, aroundGate, 'detour preview matches the saved wire')
    assert.deepEqual(aroundGate.at(-1), pointOf(input))
    assert(aroundGate.slice(1).every(([x, y], i) => {
      const [px, py] = aroundGate[i]
      if (py === y) return y < 112 || y > 152 || Math.max(px, x) < 405 || Math.min(px, x) > 462
      return px === x && (x < 405 || x > 462 || Math.max(py, y) < 112 || Math.min(py, y) > 152)
    }), 'automatic wire remains orthogonal and bypasses the intervening AND body')
  }

  // The gap beside a half-size LED's pin is narrower than one routing grid step.
  const pixels = Array.from({ length: 9 }, (_, i) => ({ id: 'p' + i, kind: 'LED', label: '', width: 1,
    x: 312 + i % 3 * 12, y: 120 + Math.floor(i / 3) * 12, sizePercent: 50 }))
  await resetWires([a, ...pixels])
  await click(sourceX, 132)
  const [ledPreview, ledWire] = await finishAt(...pointOf(pins(pixels[4])[0]))
  assert.deepEqual(ledWire, ledPreview, 'the saved wire follows the preview into the center LED')
  for (const [i, [x, y]] of ledWire.slice(1).entries()) {
    const [px, py] = ledWire[i]
    assert(pixels.every(pixel => Math.max(x, px) < pixel.x - 4.5 || Math.min(x, px) > pixel.x + 4.5 ||
      Math.max(y, py) < pixel.y - 4.5 || Math.min(y, py) > pixel.y + 4.5),
    'a connection to a half-size LED passes between the surrounding pixels')
  }

  await resetWires([a, { ...u, x: sourceX + 12 + (u.x - sinkX) }])
  await click(sourceX, 132)
  await click(sourceX + 12, 132)
  const adjoiningPins = await savedPath()

  const crossingNodes = [a, { ...a, id: 'b', y: 360 }, u, v]
  await resetWires(crossingNodes)
  await click(sourceX, 132)
  await click(sinkX, 360)
  const firstPath = await savedPath()
  const { from, to, points } = await latest('connect')
  await resetWires(crossingNodes, [{ from, to, points }])
  await click(sourceX, 360)
  await click(sinkX, 132)
  const secondPath = await savedPath()

  await resetWires([a, { ...obstacle, y: 252 }])
  const zoomClicks = await page.evaluate(points => {
    view.zoomBy(0.5)
    const transform = document.querySelector('canvas').getContext('2d').getTransform()
    return points.map(([x, y]) => {
      const p = transform.transformPoint({ x, y })
      return [p.x, p.y]
    })
  }, [[sourceX, 132], [pins(obstacle)[0].x, 254]])
  await click(...zoomClicks[0])
  await click(...zoomClicks[1])
  const zoomedTarget = (await latest('connect'))?.to
  await page.evaluate(() => view.zoomBy(2))

  assert.deepEqual(afterBend, beforeBend, 'clicking a free grid waypoint keeps the visible route')
  assert.deepEqual(nearPin, manualPath, 'preview and stored waypoints agree at a nearby pin')
  for (const path of [manualPath, manualBranch]) {
    for (let i = 2; i < path.length; i++) {
      const [a, b, c] = path.slice(i - 2, i + 1)
      assert((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) >= 0,
        'a bend within one grid cell of the input should not double back')
    }
  }
  assert.deepEqual(reverseBranch, forwardBranch, 'branch direction does not change the tap or its route')
  const isTap = ([x, y]) => x === 288 && y === 132
  for (const [drawn, stored] of [[branchPreview, reverseBranch], [manualBranchPreview, manualBranch]]) {
    const tap = stored.findIndex(isTap)
    assert(tap > 0, 'branch leaves its horizontal trunk at the snapped tap')
    // The renderer may draw the whole connection or only the new branch leg.
    const towardInput = drawn[0][1] === 360 ? drawn.toReversed() : drawn
    assert.deepEqual(towardInput.slice(towardInput.findIndex(isTap)), stored.slice(tap),
      'the snap preview and finished branch have the same junction and bends')
  }
  assert.match(widthError.message, /bits|width/i)
  assert.deepEqual(correctedBus?.from, { node: 'bus', pin: 0 }, 'a rejected branch keeps the original input draft')
  assert.deepEqual(correctedBus?.to, { node: 'v', pin: 0 })
  assert(correctedBus.points.some(p => p.x === 252 && p.y === 240), 'retry keeps the manual waypoint')
  // At this corner the trunk turns down. Following it again would put the
  // junction below the click instead of connecting at the selected bend.
  const corner = [276, 132]
  const branchSink = { ...v, x: 660, y: 252 }
  const cornerSink = pointOf(pins(branchSink)[0])
  await resetWires([a, { ...u, y: 360 }, branchSink], [trunk])
  for (const [first, last, waypoint] of [
    [corner, cornerSink], [cornerSink, corner],
    [corner, cornerSink, [456, 240]], [cornerSink, corner, [456, 240]],
    [corner, cornerSink, [204, 240]], [cornerSink, corner, [204, 240]],
  ]) {
    await click(...first)
    if (waypoint) await click(...waypoint)
    const [drawn, stored] = await finishAt(...last)
    assert.deepEqual(drawn, stored)
    if (waypoint) assert(stored.slice(1).some(([x2, y2], i) => {
      const [x1, y1] = stored[i], [x, y] = waypoint
      return x >= Math.min(x1, x2) && x <= Math.max(x1, x2) &&
        y >= Math.min(y1, y2) && y <= Math.max(y1, y2)
    }), 'the saved branch passes through its manual waypoint')
    const dots = await page.evaluate(async coords => {
      const { compileBranches } = await import('/web/canvas-geometry.ts')
      const paths = [view.layout.lines[0].path, coords.map(([x, y]) => ({ x, y }))]
      return compileBranches(new Map([['source', paths]])).junctions.map(({ x, y }) => [x, y])
    }, stored)
    assert.deepEqual(dots, [corner], 'the junction stays on the tapped corner in both drawing directions')
  }
  assert.deepEqual(adjoiningPins, [[sourceX, 132], [sourceX + 12, 132]], 'a one-cell wire stays straight after saving')
  for (const [i, b] of firstPath.slice(1).entries()) {
    const a = firstPath[i], axis = a[1] === b[1] ? 0 : 1, fixed = 1 - axis
    for (const [j, d] of secondPath.slice(1).entries()) {
      const c = secondPath[j]
      if (a[fixed] !== c[fixed] || c[fixed] !== d[fixed]) continue
      const lo = Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis]))
      const hi = Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis]))
      assert(hi <= lo, 'the crossed connections have room for distinct wire segments')
    }
  }
  assert.deepEqual(zoomedTarget, { node: 'obstacle', pin: 1 },
    'at half zoom the closer of two pins in the click tolerance wins')

  await resetWires([a, v])
  await page.mouse.move(sourceX, 132)
  await page.mouse.down()
  await page.mouse.move(240, 192)
  await canvas.dispatchEvent('pointercancel', { pointerId: 1, pointerType: 'mouse' })
  await page.mouse.up()
  await click(sinkX, 360)
  assert.equal(await latest('connect'), undefined, 'a cancelled wire drag leaves the next tap free to start a wire')
  await click(sourceX, 132)
  assert.deepEqual((await latest('connect'))?.from, { node: 'a', pin: 0 })

  await click(sourceX, 132)
  await page.mouse.move(252, 216)
  const beforeDragPan = await preview()
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(300, 240)
  await page.mouse.up({ button: 'middle' })
  assert.deepEqual(await preview(), beforeDragPan, 'dragging the grid keeps the draft endpoint under the pointer')
  await page.keyboard.press('Escape')

  // Fit is also available as a keyboard shortcut while the canvas owns the mouse.
  await resetWires([a, v])
  await page.evaluate(() => view.setTool('select'))
  const navigation = [() => view.fit(), () => view.zoomBy(0.5)]
  for (const changeView of navigation) {
    await page.mouse.move(...await screenPoint(a.x, a.y))
    await page.mouse.down()
    await page.mouse.move(...await screenPoint(a.x + 24, a.y + 12))
    await page.evaluate(changeView)
    await page.mouse.up()
    assert.equal(await latest('move'), undefined, 'navigation while dragging must not move a component in the new view')
  }

  await page.evaluate(() => view.setTool('pan'))
  await page.mouse.move(500, 250)
  await page.mouse.down()
  await page.mouse.move(525, 275)
  const beforeSwitch = await screenPoint(a.x, a.y)
  await page.evaluate(() => view.setTool('select'))
  await page.mouse.move(550, 300)
  await page.mouse.up()
  assert.deepEqual(await screenPoint(a.x, a.y), beforeSwitch, 'switching tools ends a captured pan')

  await page.mouse.move(...await screenPoint(a.x, a.y))
  await page.mouse.down()
  await page.mouse.move(...await screenPoint(a.x + 48, a.y + 24))
  await canvas.evaluate(el => el.blur())
  await page.mouse.up()
  assert.equal(await latest('move'), undefined, 'leaving the canvas discards a pending component move')

  await page.mouse.move(...await screenPoint(sourceX, a.y))
  await page.mouse.down()
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await page.mouse.move(...await screenPoint(sinkX, v.y))
  await page.mouse.up()
  await click(...await screenPoint(sinkX, v.y))
  assert.equal(await latest('connect'), undefined, 'switching away during a wire drag discards its draft')
  await page.keyboard.press('Escape')

  const pixelAt = (x, y) => canvas.evaluate((el, [x, y]) => {
    return Array.from(el.getContext('2d').getImageData(Math.floor(x), Math.floor(y), 1, 1).data)
  }, [x, y])
  const startResize = async (sx, sy, factor = 2) => {
    await resetWires([{ ...a, x: 312, y: 270 }, { ...u, x: 720, y: 270 }], [trunk])
    await page.evaluate(() => {
      view.setTool('select')
      view.fit()
      view.zoomBy(0.75)
    })
    const [x, y] = await screenPoint(312 + sx * 52, 270 + sy * 29)
    const before = await pixelAt(x + sx * 2, y + sy * 2)
    await page.keyboard.down('Shift')
    await click(...await screenPoint(312, 270))
    await page.keyboard.up('Shift')
    assert.notDeepEqual(await pixelAt(x + sx * 2, y + sy * 2), before, 'a visible grip straddles the selected corner')
    await page.mouse.move(x, y)
    await page.mouse.down()
    const diagonal = 2 * factor - 1
    await page.mouse.move(...await screenPoint(312 + sx * 52 * diagonal, 270 + sy * 29 * diagonal), { steps: 3 })
  }
  // A horizontal segment at x=510 runs from the source pin toward the probe.
  const paintedWireAt = y => canvas.evaluate((el, y) => {
    const ctx = el.getContext('2d')
    const screen = ctx.getTransform().transformPoint({ x: 510, y })
    const pixels = ctx.getImageData(Math.round(screen.x) - 1, Math.round(screen.y) - 1, 3, 3).data
    return pixels.some((red, i) => i % 4 === 0 && red - pixels[i + 1] > 30 && pixels[i + 1] - pixels[i + 2] > 30)
  }, y)
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      await startResize(sx, sy)
      await page.evaluate(() => refresh())
      assert(await paintedWireAt(270 + sy * 29), 'the connected wire follows the pin during resize and refresh')
      assert.equal(await latest('resize'), undefined, 'resizing previews until pointer release')
      await page.mouse.up()
      assert.deepEqual(await latest('resize'), {
        action: 'resize', id: 'a', sizePercent: 200, center: { x: 312 + sx * 52, y: 270 + sy * 29 },
      }, 'each corner doubles the component around the opposite corner at nondefault zoom')
      assert.equal(await latest('toggle'), undefined, 'dragging a source handle preserves its signal')
    }
  }
  for (const [factor, sizePercent, center] of [
    [0, 50, { x: 286, y: 255.5 }],
    [4, 300, { x: 416, y: 328 }],
  ]) {
    await startResize(1, 1, factor)
    await page.mouse.up()
    assert.deepEqual(await latest('resize'), { action: 'resize', id: 'a', sizePercent, center },
      'dragging beyond the size limits keeps the opposite corner anchored')
  }
  for (const cancel of [
    () => page.keyboard.press('Escape'),
    () => page.evaluate(() => view.fit()),
    () => canvas.evaluate(el => el.blur()),
    () => canvas.dispatchEvent('pointercancel', { pointerId: 1, pointerType: 'mouse' }),
    () => page.evaluate(() => {
      doc.nodes[0].sizePercent = 150
      refresh()
    }),
  ]) {
    await startResize(1, 1)
    await cancel()
    await page.mouse.up()
    assert.equal(await latest('resize'), undefined, 'cancelling discards the preview without a commit')
    assert(await paintedWireAt(270), 'cancelling reconnects the wire to the saved pin')
  }
  await resetWires([a, v])
  await page.evaluate(() => view.setTool('wire'))
  await click(...await screenPoint(sourceX, 132))
  await page.mouse.move(480, 310)
  for (const changeView of navigation) {
    await page.evaluate(changeView)
    const afterNavigation = await preview()
    await page.mouse.move(480, 310)
    assert.deepEqual(afterNavigation, await preview(), 'a stationary pointer stays at the end of the draft after navigation')
  }
  await page.keyboard.press('Escape')

  // Leave a margin like the editor's sidebar and toolbar.
  await canvas.evaluate(el => { el.style.margin = '24px 0 0 32px' })
  const transform = () => canvas.evaluate(async el => {
    await new Promise(requestAnimationFrame)
    const { a, e, f } = el.getContext('2d').getTransform()
    return { scale: a, x: e, y: f }
  })
  const anchor = { x: 340, y: 210 }
  const bounds = await canvas.boundingBox()
  const client = { clientX: bounds.x + anchor.x, clientY: bounds.y + anchor.y }
  const wheel = init => canvas.dispatchEvent('wheel', {
    cancelable: true, ...client, ...init,
  })
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.001,
    'expected ' + expected + ', got ' + actual)
  function checkAnchor(before, after) {
    for (const axis of ['x', 'y']) {
      close((anchor[axis] - before[axis]) / before.scale, (anchor[axis] - after[axis]) / after.scale)
    }
  }
  const beforePan = await transform()
  const mouse = await page.context().newCDPSession(page)
  await mouse.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'middle', buttons: 4,
    x: 240, y: 180, clickCount: 1 })
  await mouse.send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'middle', buttons: 4, x: 250, y: 185 })
  await mouse.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'middle', x: 280, y: 210, clickCount: 1 })
  await mouse.detach()
  const afterPan = await transform()
  assert.deepEqual(afterPan, { scale: beforePan.scale, x: beforePan.x + 40, y: beforePan.y + 30 },
    'a pan reaches the release position even when the last move was coalesced')
  const initial = await transform()
  await wheel({ deltaX: 12.5, deltaY: -7.25 })
  const pan = await transform()
  assert.equal(pan.scale, initial.scale, 'two-finger scrolling preserves zoom')
  close(pan.x, initial.x - 12.5)
  close(pan.y, initial.y + 7.25)
  await wheel({ shiftKey: true, deltaY: 15 })
  await wheel({ shiftKey: true, deltaX: 4 })
  const shifted = await transform()
  close(shifted.x, pan.x - 19)
  close(shifted.y, pan.y)
  await wheel({ ctrlKey: true, deltaY: -25 })
  const zoomed = await transform()
  assert(zoomed.scale > shifted.scale, 'Ctrl-wheel enlarges the circuit')
  checkAnchor(shifted, zoomed)

  // WebKit's scale is relative to gesturestart. Exercise its event stream in
  // the Chromium harness, including a redundant wheel event during the pinch.
  const gesture = (type, scale) => canvas.evaluate((el, { type, scale, client }) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...client })
    Object.defineProperty(event, 'scale', { value: scale })
    return el.dispatchEvent(event)
  }, { type, scale, client })
  assert.equal(await gesture('gesturestart', 1.02), false, 'handle the pinch on the canvas')
  close((await transform()).scale, zoomed.scale * 1.02)
  await gesture('gesturechange', 1.25)
  close((await transform()).scale, zoomed.scale * 1.25)
  await wheel({ ctrlKey: true, deltaY: -25 })
  close((await transform()).scale, zoomed.scale * 1.25)
  await gesture('gesturechange', 1.5)
  close((await transform()).scale, zoomed.scale * 1.5)
  await gesture('gestureend', 1.55)
  const pinched = await transform()
  close(pinched.scale, zoomed.scale * 1.55)
  checkAnchor(zoomed, pinched)
  await wheel({ ctrlKey: true, deltaY: 25 })
  assert((await transform()).scale < pinched.scale, 'wheel zoom resumes after the native gesture')
  for (const changeView of navigation) {
    await gesture('gesturestart', 1.02)
    await page.evaluate(changeView)
    const afterNavigation = await transform()
    await gesture('gestureend', 1.2)
    assert.deepEqual(await transform(), afterNavigation, 'a previous pinch cannot override a later fit or zoom')
  }
  const pixelEditing = await page.evaluate(() => {
    const pixel = (id, x, sizePercent = 100) => ({ id, x, y: 144, kind: 'LED', label: id, width: 1, sizePercent })
    const source = { id: 'drive', x: 96, y: 144, kind: 'Input', label: '', width: 1 }
    const neighbor = pixel('neighbor', 312), target = pixel('target', 336)
    view.setTool('select')
    view.setCircuit({ version: 1, name: '', nodes: [source, neighbor, target], wires: [] })
    view.fit()
    const from = view.layout.getPin({ node: source.id, pin: 0 }, 'out'), to = view.layout.getPin({ node: target.id, pin: 0 }, 'in')
    const path = view.pathToPin({ start: from, path: [from], axis: 'h' }, to)
    const crossesNeighbor = path.slice(1).some((b, i) => {
      const a = path[i]
      return Math.max(a.x, b.x) >= neighbor.x - 9 && Math.min(a.x, b.x) <= neighbor.x + 9 &&
        Math.max(a.y, b.y) >= neighbor.y - 9 && Math.min(a.y, b.y) <= neighbor.y + 9
    })
    const left = pixel('left', 312, 50), right = pixel('right', 324, 50)
    view.setCircuit({ version: 1, name: '', nodes: [left, right], wires: [] })
    view.fit()
    view.zoomBy(0.5)
    view.setSelection(new Set([left.id]))
    return { crossesNeighbor, body: view.nodeAt(right)?.id, centerPin: view.pinAt(right)?.node ?? null,
      centerHandle: view.resizeHandleAt(right, null)?.node.id ?? null,
      rightPin: view.pinAt({ x: right.x - 5, y: right.y })?.node }
  })
  assert.deepEqual(pixelEditing, { crossesNeighbor: false, body: 'right', centerPin: null,
    centerHandle: null, rightPin: 'right' }, 'wires, selection and handles respect adjacent LED cells')

  const extenderChecks = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts')
    const { pins, rotateOffset } = await import('/web/canvas-geometry.ts')
    const { crossesBody } = await import('/web/wire-routing.ts')
    const preview = view.placement('Bit Extender', { x: 180, y: 132 }).node
    const ctx = new OffscreenCanvas(400, 400).getContext('2d', { willReadFrequently: true })
    const failures = []
    for (const rotation of [0, 90, 180, 270]) {
      const node = { ...preview, id: 'ext', label: 'E', inputWidth: 7, width: 31, extensionType: 'input', rotation }
      const source = { id: 'fill', label: '', kind: 'Input', width: 1, x: 24, y: 252 }
      const wire = { from: { node: source.id, pin: 0 }, to: { node: node.id, pin: 1 }, points: [] }
      view.setCircuit({ version: 1, name: '', nodes: [source, node], wires: [wire] })
      const ends = pins(node), fill = ends.find(p => p.side === 'in' && p.pin === 1)
      const outward = rotateOffset({ x: 0, y: -1 }, rotation)
      const output = pins(source)[0]
      const forward = view.pathToPin({ start: output, path: [output], axis: 'h' }, fill)
      const reverse = view.pathToPin({ start: fill, path: [fill], axis: 'h' }, output).reverse()
      for (const path of [view.layout.lines[0].path, forward, reverse]) {
        const before = path.at(-2), dx = before.x - fill.x, dy = before.y - fill.y
        if (dx * outward.x + dy * outward.y <= 0 || dx * outward.y !== dy * outward.x ||
            view.layout.obstacles.some(box => crossesBody(path, box))) failures.push({ rotation, path })
      }
      ctx.clearRect(0, 0, 400, 400)
      const words = []
      const fillText = ctx.fillText.bind(ctx)
      ctx.fillText = (text, ...args) => {
        if (Math.abs(ctx.getTransform().b) < 0.001 && ctx.getTransform().a > 0) words.push(text)
        fillText(text, ...args)
      }
      drawNode(ctx, node, ends, ['0'.repeat(31)], false, false, null)
      delete ctx.fillText
      const bounds = view.layout.items.get(node.id).bounds
      const clipped = ctx.getImageData(0, 0, 400, 400).data.some((channel, i) => {
        if (i % 4 !== 3 || !channel) return false
        const x = Math.floor(i / 4) % 400, y = Math.floor(i / 1600)
        return x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom
      })
      if (clipped) failures.push({ rotation, clipped })
      if (!words.some(word => word.includes('7') && word.includes('31'))) failures.push({ rotation, words })
      // Every pixel on the fill lead, from the top edge of the symbol to the pin, is painted.
      for (let d = 21; d <= 36; d++) {
        if (!ctx.getImageData(node.x + d * outward.x, node.y + d * outward.y, 1, 1).data[3])
          failures.push({ rotation, gap: d })
      }
    }
    return { preview: [preview.inputWidth, preview.width, preview.extensionType], failures }
  })
  assert.deepEqual(extenderChecks, { preview: [8, 16, 'sign'], failures: [] },
    'the bit extender previews its default widths, shows the conversion upright, and routes along its fill lead')

  const overviewColors = await page.evaluate(() => {
    const nodes = Array.from({ length: 1024 }, (_, i) => ({
      id: String(i), x: (i % 32) * 24, y: Math.floor(i / 32) * 24, kind: 'LED', label: '', width: 1,
    }))
    const pixel = { ...nodes[0], id: 'distant', x: 30000 }
    view.setCircuit({ version: 1, name: '', nodes: [...nodes, pixel], wires: [] })
    view.fit()
    const x = Math.floor(view.origin.x + view.scale * pixel.x), y = Math.floor(view.origin.y + view.scale * pixel.y)
    return ['1', '0', 'X'].map(value => {
      view.setValues({ distant: [value] }, [])
      return [...view.ctx.getImageData(x, y, 1, 1).data]
    })
  })
  assert.deepEqual(overviewColors, [[112, 229, 107, 255], [36, 53, 45, 255], [197, 139, 67, 255]],
    'a fitted large circuit displays live LED values down to a single screen pixel')

  const overviewAnnotation = await page.evaluate(() => {
    const doc = view.layout.doc
    const pixel = () => [...view.ctx.getImageData(400, 150, 1, 1).data]
    const before = pixel()
    const line = { id: 'guide', kind: 'line', start: view.world({ x: 350, y: 150.5 }), end: view.world({ x: 450, y: 150.5 }) }
    view.setCircuit({ ...doc, annotations: [line] }, true)
    const after = pixel()
    view.setCircuit(doc, true)
    return { before, after }
  })
  assert.notDeepEqual(overviewAnnotation.after, overviewAnnotation.before, 'annotations show over the grid in overview')

  const overviewPicks = await page.evaluate(() => {
    const original = view.layout.doc, viewport = view.getViewport()
    const back = original.nodes.at(-1), front = { ...back, id: 'front' }
    view.canvas.dispatchEvent(new PointerEvent('pointerleave'))
    view.setCircuit({ ...original, nodes: [...original.nodes, front] })
    const pick = scale => {
      view.restoreViewport({ origin: { x: 16, y: 100 }, scale })
      const at = dx => ({ x: back.x + dx / scale, y: back.y })
      view.pinAt(at(-33.75))
      // The nearest one-pixel symbol can lie just beyond the pointer search area.
      const nearest = view.nodeAt(at(-1.9))?.id
      const body = view.nodeAt(back)?.id
      const pin = view.layout.items.get(back.id).pins[0]
      const hoverAt = point => {
        const { left, top } = view.canvas.getBoundingClientRect()
        view.canvas.dispatchEvent(new PointerEvent('pointermove', {
          clientX: left + view.origin.x + point.x * view.scale,
          clientY: top + view.origin.y + point.y * view.scale, pointerId: 1,
        }))
        return view.hover?.node
      }
      return [nearest, body, hoverAt(pin)]
    }
    const first = pick(0.01), zoomed = pick(0.02)
    view.setCircuit(original, true)
    const replaced = [view.nodeAt(back)?.id, view.hover?.node]
    view.restoreViewport(viewport)
    return [first, zoomed, replaced]
  })
  assert.deepEqual(overviewPicks, [
    ['distant', 'front', 'front'], ['distant', 'front', 'front'], ['distant', 'distant'],
  ], 'overview picks preserve overlap order, the nearest tiny symbol, and hover through zoom and document edits')
  for (const overview of [true, false]) {
    const wirePixels = await page.evaluate(useOverview => {
      const nodes = view.layout.doc.nodes.filter(n => n.kind === 'LED' && (useOverview || n.id === '0' || n.id === 'distant'))
        .map(n => n.id === 'distant' ? { ...n, x: 50000 } : n)
      view.setCircuit({ ...view.layout.doc, nodes, wires: [] })
      view.fit()
      view.setTool('select')
      // Two nearby wires lie halfway between integer mouse coordinates on screen.
      const row = Math.round(view.origin.y + view.scale * 360) + 0.5
      const wires = []
      for (let i = 0; i < 2; i++) {
        const y = (row + 2 * i - view.origin.y) / view.scale
        const source = { id: 'source' + i, label: '', kind: 'Input', width: 1, x: 8000, y }
        const sink = { ...source, id: 'sink' + i, kind: 'Output', x: 44000 }
        nodes.push(source, sink)
        wires.push({ from: { node: source.id, pin: 0 }, to: { node: sink.id, pin: 0 }, points: [] })
      }
      view.setCircuit({ ...view.layout.doc, nodes, wires: [] })
      const x = Math.round(view.origin.x + 25000 * view.scale)
      window.wirePixel = () => [...view.ctx.getImageData(x, Math.floor(row), 1, 1).data]
      const empty = window.wirePixel()
      view.setCircuit({ ...view.layout.doc, wires })
      const box = view.canvas.getBoundingClientRect()
      return { x: box.left + x, y: box.top + Math.floor(row), empty, painted: window.wirePixel(), overview: !!view.overview }
    }, overview)
    assert.equal(wirePixels.overview, overview)
    assert.notDeepEqual(wirePixels.painted, wirePixels.empty, 'the fitted wire is visible on the board')
    await click(wirePixels.x, wirePixels.y)
    assert.equal(await page.evaluate(() => view.selectedWire), 0, 'a fitted wire is selectable at integer mouse coordinates')
    assert.notDeepEqual(await page.evaluate(() => window.wirePixel()), wirePixels.painted,
      'a selected wire is highlighted in the fitted circuit')
    await click(wirePixels.x, wirePixels.y + 2)
    assert.equal(await page.evaluate(() => view.selectedWire), 1, 'nearby parallel wires can be selected independently')
    if (overview) {
      const display = await page.context().newCDPSession(page)
      await display.send('Emulation.setDeviceMetricsOverride',
        { ...page.viewportSize(), deviceScaleFactor: 2, mobile: false })
      await page.evaluate(() => view.setTool('wire'))
      const { x, y } = wirePixels
      const pixels = (top, height) => canvas.evaluate((el, { x, top, height }) => {
        const box = el.getBoundingClientRect(), dpr = window.devicePixelRatio
        return el.getContext('2d').getImageData(Math.floor((x - box.left - 3) * dpr),
          Math.floor((top - box.top) * dpr), 7 * dpr, height * dpr).data.toString()
      }, { x, top, height })
      const branchPixels = () => pixels(y - 44, 32)
      const placementPixels = () => pixels(y - 51, 7)
      const emptyBranch = await branchPixels(), emptyPlacement = await placementPixels()
      await click(x, y)
      assert.match((await latest('message')).message, /Branch started/)
      await page.mouse.move(x, y - 48)
      const branchVisible = await branchPixels() !== emptyBranch
      await page.keyboard.press('Escape')
      assert.equal(await branchPixels(), emptyBranch, 'cancelling clears the overview wire preview')
      await page.evaluate(() => view.setTool('AND'))
      const gateVisible = await placementPixels() !== emptyPlacement
      assert.deepEqual({ branchVisible, gateVisible }, { branchVisible: true, gateVisible: true },
        'the fitted overview paints an active branch and a gate awaiting placement at the pointer')
      await display.send('Emulation.clearDeviceMetricsOverride')
      await display.detach()
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(origin)
  await page.getByTitle('Place AND', { exact: true }).click()
  const board = page.locator('#schematic'), boardBox = await board.boundingBox()
  const viewportOrigin = () => board.evaluate(el => {
    const { e, f } = el.getContext('2d').getTransform()
    return [e, f]
  })
  const [originX, originY] = await viewportOrigin()
  await page.mouse.move(boardBox.x + 240, boardBox.y + 200)
  await page.keyboard.down('Space')
  await page.mouse.down()
  await page.mouse.move(boardBox.x + 320, boardBox.y + 236, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.up('Space')
  assert.deepEqual(await viewportOrigin(), [originX + 80, originY + 36],
    'Space-drag pans while the component palette still has keyboard focus')
  assert.equal(await page.locator('#counts').textContent(), '0 components · 0 wires')
  const widths = page.getByRole('checkbox', { name: 'Show pin bit widths' })
  await widths.uncheck()
  await page.mouse.move(boardBox.x + 240, boardBox.y + 200)
  await page.keyboard.down('Space')
  await page.mouse.down()
  await page.mouse.move(boardBox.x + 264, boardBox.y + 212)
  await page.mouse.up()
  await page.keyboard.up('Space')
  assert.deepEqual(await viewportOrigin(), [originX + 104, originY + 48],
    'Space-drag after changing pin visibility pans without placing a component')
  assert.equal(await page.locator('#counts').textContent(), '0 components · 0 wires')
  assert.equal(await widths.isChecked(), false)
  await widths.press('Space')
  assert(await widths.isChecked(), 'Space alone still toggles the focused checkbox')
  await page.mouse.click(boardBox.x + 320, boardBox.y + 236)
  await page.locator('#counts').getByText('1 component · 0 wires', { exact: true }).waitFor()
  const wireTool = page.locator('[data-tool="wire"]')
  await wireTool.focus()
  await page.keyboard.press('Space')
  assert.equal(await wireTool.getAttribute('aria-pressed'), 'true', 'Space still activates a focused toolbar button')
  await page.goto(origin + '/bench/frame.html')
  await page.evaluate(async () => {
    const { SheetTabs } = await import('/web/editor/sheet-tabs.ts')
    document.body.innerHTML = '<div id="sheet-tabs" role="tablist"></div><section id="sheet-panel"><canvas id="schematic" tabindex="0"></canvas></section>'
    const instance = (id, label) => ({ id, label, partId: 'part', kind: 'Subcircuit' })
    const leaf = { name: 'Bit', nodes: [] }
    const pair = { name: 'Pair', nodes: [instance('bit', 'Bit')], parts: [{ id: 'part', circuit: leaf }] }
    const root = { name: 'Main', nodes: [instance('L', 'Pair'), instance('R', 'Pair')], parts: [{ id: 'part', circuit: pair }] }
    const tabs = new SheetTabs((path, close) => close ? tabs.close(path, root) : tabs.activate(path, root))
    for (const path of [['L'], ['L', 'bit'], ['R'], ['R', 'bit']]) tabs.activate(path, root)
    window.removeRightPair = () => tabs.reconcile({ ...root, nodes: [root.nodes[0]] })
    window.openDefinitionTabs = () => {
      const sameId = { ...root, nodes: [instance('part', 'Placed pair')] }
      tabs.reset(sameId)
      tabs.activate(['part'], sameId)
      tabs.activate([{ part: 'part' }], sameId)
      tabs.activate([{ part: 'part' }], sameId)
      tabs.activate([{ part: 'part' }, { part: 'part' }], sameId)
      tabs.close([{ part: 'part' }, { part: 'part' }], sameId)
    }
    window.boardDeletes = 0
    window.addEventListener('keydown', e => { if (['Delete', 'Backspace'].includes(e.key)) window.boardDeletes++ })
  })
  const tabs = page.getByRole('tab'), labels = await tabs.allTextContents()
  assert.equal(new Set(labels).size, 5, 'equally named parents and children get distinct tab names')
  await page.getByRole('button', { name: 'Close ' + labels[1], exact: true }).click()
  assert.equal(await tabs.count(), 4, 'closing a background parent leaves its child open')
  assert.equal(await page.getByRole('tab', { selected: true }).textContent(), labels[4])
  const focusedClose = page.getByRole('button', { name: 'Close ' + labels[4], exact: true })
  await focusedClose.press('Delete')
  await focusedClose.press('Backspace')
  assert.equal(await page.evaluate(() => window.boardDeletes), 0, 'tab buttons cannot delete a circuit component')
  await page.getByRole('tab', { selected: true }).press('Home')
  assert.equal(await page.getByRole('tab', { selected: true }).textContent(), 'Main')
  await page.keyboard.press('End')
  assert.equal(await page.getByRole('tab', { selected: true }).textContent(), labels[4])
  await page.evaluate(() => window.removeRightPair())
  assert.equal(await tabs.count(), 2, 'deleting an instance prunes all tabs reached through it')
  assert.equal(await page.getByRole('tab', { selected: true }).textContent(), 'Main')
  await page.evaluate(() => window.openDefinitionTabs())
  assert.deepEqual(await tabs.allTextContents(), ['Main', 'Placed pair', 'Pair'],
    'opening a library definition reuses its tab and stays distinct from a same-ID placed instance')
  assert.equal(await page.getByRole('tab', { selected: true }).textContent(), 'Pair',
    'closing a nested definition selects its open owning definition')
  console.log(
    'Canvas passed wire previews, pin and branch routing, editing gestures, and trackpad pan and zoom.',
  )
})
