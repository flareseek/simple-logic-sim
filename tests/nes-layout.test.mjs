import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasLayout } from '../web/canvas-layout.ts'
import { validateDocument } from '../web/model/document.ts'
import { nesCircuit } from '../scripts/nes/board.mjs'

test('the generated part sheets leave room for symbols, captions and pin readouts', () => {
  function checkSheet(doc) {
    const layout = new CanvasLayout()
    layout.setDocument(doc, false)
    const placed = [...layout.items.values()]
    for (const [i, { node, bounds: a }] of placed.entries()) {
      for (const { node: other, bounds: b } of placed.slice(i + 1)) {
        assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
          doc.name + ' has overlapping labels or pins on ' + node.label + ' and ' + other.label)
      }
    }
    for (const part of doc.parts ?? []) checkSheet(part.circuit)
  }
  for (const part of validateDocument(nesCircuit()).parts) checkSheet(part.circuit)
})
