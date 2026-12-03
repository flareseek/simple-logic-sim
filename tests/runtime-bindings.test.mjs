import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareDocument, validateDocument } from '../web/model/document.ts';
import { disconnectRemovedNodes, observerBindings } from '../web/model/runtime.ts';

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

test('speaker connections preserve one to eight sample bits and a one-bit clock', () => {
  const audio = { sample: pin('pad'), clock: pin('clock') };
  for (let width = 1; width <= 8; width++) {
    const nodes = [node('pad', 'Output', width), node('clock', 'Clock', 1)];
    const saved = validateDocument({ ...board, nodes, runtime: { audio } });
    assert.deepEqual(validateDocument(JSON.parse(JSON.stringify(saved))).runtime, { audio });
    const { wireSources } = prepareDocument(saved);
    assert.deepEqual(observerBindings(saved.runtime, wireSources).audio, audio);
  }
  for (const invalid of [null, {}, { sample: pin('pad') }, { ...audio, clock: pin('pad') },
    { ...audio, sample: pin('address') }, { ...audio, clock: pin('deleted') }])
    assert.throws(() => validateDocument({ ...board, runtime: { audio: invalid } }));
  const runtime = { controller: 'pad', audio };
  assert.deepEqual(disconnectRemovedNodes(runtime, new Set(['clock'])), { controller: 'pad' });
  assert.deepEqual(disconnectRemovedNodes(runtime, new Set(['pad'])), undefined);
  const invalidWidth = { ...runtime, audio: { ...audio, sample: pin('address') } };
  assert.deepEqual(prepareDocument({ ...board, runtime: invalidWidth }, true).document.runtime, { controller: 'pad' });
});

const defaultKeys = [['KeyX'], ['KeyZ'], ['ShiftLeft', 'ShiftRight'], ['Enter'],
  ['ArrowUp'], ['ArrowDown'], ['ArrowLeft'], ['ArrowRight']];
const customKeys = [['KeyQ', 'Space'], [], ['Digit0'], ['NumpadEnter'], ['KeyW'], ['KeyS'], ['KeyA'], ['KeyD']];

test('controller key groups round trip by bit; legacy and explicit defaults save identically', () => {
  const save = controllerKeys => validateDocument({ ...board, runtime: { ...board.runtime, controllerKeys } });
  assert.deepEqual(save(undefined).runtime, board.runtime);
  const reversedAliases = defaultKeys.map(keys => [...keys].reverse());
  assert.deepEqual(save(reversedAliases).runtime, board.runtime);
  const saved = save(customKeys);
  assert.deepEqual(saved.runtime.controllerKeys, customKeys);
  assert.deepEqual(validateDocument(JSON.parse(JSON.stringify(saved))).runtime, saved.runtime);
  assert.deepEqual(observerBindings(saved.runtime, new Map()), observerBindings(board.runtime, new Map()));
  const unbound = Array.from({ length: 8 }, () => []);
  assert.deepEqual(save(unbound).runtime.controllerKeys, unbound);
});

test('controller key imports reject malformed groups, reserved codes and duplicate assignments', () => {
  const invalid = [null, {}, [], [...customKeys, []], customKeys.slice(1),
    ...['KeyQ', [null], [''], ['Unidentified'], ['Escape'], ['Tab'], ['Key A'], ['KeyQ', 'KeyQ'], ['KeyW']]
      .map(group => [group, ...customKeys.slice(1)])];
  for (const controllerKeys of invalid) {
    assert.throws(() => validateDocument({ ...board, runtime: { controller: 'pad', controllerKeys } }), /controller/i);
  }
  assert.throws(() => validateDocument({ ...board, runtime: { controllerKeys: customKeys } }), /controller/i);
});

test('removing or resizing the controller input also disconnects its key mapping', () => {
  const runtime = { controller: 'pad', controllerKeys: customKeys, display: board.runtime.display };
  assert.deepEqual(disconnectRemovedNodes(runtime, new Set(['pad'])), { display: runtime.display });
  assert.deepEqual(disconnectRemovedNodes(runtime, new Set(['other'])), runtime);
  const nodes = board.nodes.map(n => n.id === 'pad' ? node('pad', 'Input', 4, '0000') : n);
  assert.deepEqual(prepareDocument({ ...board, nodes, runtime }, true).document.runtime, { display: runtime.display });
});
