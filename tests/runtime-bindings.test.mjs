import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareDocument, validateDocument } from '../web/model/document.ts';
import { observerBindings } from '../web/model/runtime.ts';

const pin = node => ({ node, pin: 0 });
const node = (id, kind, width, value) => ({ id, label: id, kind, width, value, x: 0, y: 0 });
const board = {
  name: 'Board connections', version: 1,
  nodes: [node('clock', 'Clock', 1), node('rgb', 'Input', 24, '0'.repeat(24)),
    node('pad', 'Input', 8, '0'.repeat(8)), node('address', 'Input', 16, '0'.repeat(16))],
  wires: [],
  runtime: {
    display: { pixel: pin('rgb'), strobe: pin('clock'), frame: pin('clock') },
    bus: { address: pin('address'), data: pin('pad'), rw: pin('clock') },
    controller: 'pad', breakpoint: { address: '1'.repeat(16), data: '0'.repeat(8), rw: 'read' },
  },
};

test('saved runtime endpoints and breakpoint words are checked before replacing the circuit', () => {
  assert.deepEqual(validateDocument(board).runtime, board.runtime);
  const invalid = [
    { display: { ...board.runtime.display, strobe: pin('pad') } },
    { display: { ...board.runtime.display, pixel: { node: 'rgb', pin: 1 } } },
    { controller: 'address' },
    { bus: board.runtime.bus, breakpoint: { address: '1' } },
    { bus: board.runtime.bus, breakpoint: { address: 'X'.repeat(16) } },
    { breakpoint: board.runtime.breakpoint },
  ];
  for (const runtime of invalid) assert.throws(() => prepareDocument({ ...board, runtime }));
});

test('editing a port removes affected bindings and retains unrelated board devices', () => {
  const nodes = board.nodes.filter(n => n.id !== 'address');
  assert.throws(() => prepareDocument({ ...board, nodes }));
  const { document } = prepareDocument({ ...board, nodes }, true);
  assert.deepEqual(document.runtime, { display: board.runtime.display, controller: 'pad' });
  // The old revision is still valid for Undo.
  assert.deepEqual(prepareDocument(board).document.runtime, board.runtime);
});

test('runtime selection of a tunnel observes the resolved physical bus', () => {
  const doc = { ...board,
    nodes: [...board.nodes, node('tap', 'Tunnel', 16), node('other', 'Input', 16, '1'.repeat(16))],
    wires: ['address', 'other'].map(driver => ({ from: pin(driver), to: pin('tap'), points: [] })),
    runtime: { bus: { address: pin('tap'), data: pin('pad'), rw: pin('clock') } },
  };
  const result = prepareDocument(doc);
  const observed = observerBindings(result.document.runtime, result.wireSources).bus.address;
  assert.equal(result.circuit.nodes.find(n => n.id === observed.node).kind, 'Resolved Net');
});
