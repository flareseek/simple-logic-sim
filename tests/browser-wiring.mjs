import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';

await withBrowser(async (page, _version, origin) => {
  const returnWires = await page.evaluate(async () => {
    const { CircuitCanvas } = await import('/web/canvas.ts');
    const view = new CircuitCanvas(document.querySelector('canvas'), {});
    const joiner = { id: 'join', kind: 'Joiner', label: 'Bus', width: 16, x: 360, y: 300 };
    const output = { id: 'out', kind: 'Output', label: 'Out', width: 16, x: 120, y: 300 };
    const wire = { from: { node: 'join', pin: 0 }, to: { node: 'out', pin: 0 }, points: [] };
    const doc = { version: 1, name: 'Return wire', nodes: [joiner, output], wires: [wire] };
    view.setCircuit({ ...doc, nodes: [joiner, { ...output, x: 600 }] });
    view.setCircuit(doc, true); // Move the receiving component behind its source.
    const moved = view.lines[0].path;
    const manual = { ...wire, points: [{ x: 480, y: 300 }, { x: 480, y: 432 },
      { x: 48, y: 432 }, { x: 48, y: 300 }] };
    view.setCircuit({ ...doc, nodes: [{ ...joiner, sizePercent: 50 }, output], wires: [manual] });
    view.setCircuit({ ...doc, wires: [manual] }, true); // Grow the joiner into the saved return leg.
    return [moved, view.lines[0].path];
  });
  for (const path of returnWires) {
    assert.deepEqual(path[0], { x: 402, y: 300 });
    assert.deepEqual(path.at(-1), { x: 69, y: 300 });
    const crossings = path.slice(1).filter((b, i) => b.y === path[i].y &&
      Math.min(path[i].x, b.x) <= 360 && Math.max(path[i].x, b.x) >= 360);
    assert(crossings.length && crossings.every(p => p.y < 108 || p.y > 492),
      'the return wire must pass outside its 16-bit joiner after a move or resize');
  }
  assert(returnWires[1].some(p => p.x === 480 && p.y === 300),
    'the hand-routed wire keeps its first free bend');
  for (const [neighborX, neighborY] of [[180, 156], [204, 120]]) {
    const crowdedPath = await page.evaluate(async ([neighborX, neighborY]) => {
      const { CircuitCanvas } = await import('/web/canvas.ts');
      const nodes = [
        { id: 'source', kind: 'Input', x: 120, y: 120, value: '0' },
        { id: 'neighbor', kind: 'AND', x: neighborX, y: neighborY },
        { id: 'blocker', kind: 'AND', x: 276, y: 120 },
        { id: 'sink', kind: 'Output', x: 420, y: 120 },
      ].map(node => ({ ...node, width: 1, label: 'I' }));
      const doc = { version: 1, name: 'Crowded pins', nodes, wires: [] };
      const view = new CircuitCanvas(document.querySelector('canvas'), {
        connect(from, to, points) { view.setCircuit({ ...doc, wires: [{ from, to, points }] }); },
      });
      view.setCircuit(doc);
      const start = view.items.get('source').pins[0], end = view.items.get('sink').pins[0];
      const draft = { start, path: [start], axis: 'h' };
      view.finishWire(end, draft);
      return view.lines[0].path;
    }, [neighborX, neighborY]);
    for (const [i, b] of crowdedPath.slice(1).entries()) {
      const a = crowdedPath[i];
      for (const [x, y] of [[neighborX, neighborY], [276, 120]])
        assert(Math.max(a.x, b.x) < x - 24 || Math.min(a.x, b.x) > x + 24 ||
          Math.max(a.y, b.y) < y - 24 || Math.min(a.y, b.y) > y + 24,
        'a source pin in neighboring label clearance must still route around both gates');
    }
  }
  const design = await page.evaluate(async () => (await import('/web/examples.ts')).adder());
  const unwired = { ...design, wires: [] };
  await page.setViewportSize({ width: 2350, height: 1280 });
  await page.goto(origin);
  page.setDefaultTimeout(5000);
  const wireCount = count => page.waitForFunction(n => {
    return new RegExp('\\b' + n + ' wires?\\b', 'i').test(document.querySelector('#counts').textContent);
  }, count, { timeout: 5000 });
  async function open(doc) {
    await page.locator('#file').setInputFiles({
      name: 'adder.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)),
    });
    await wireCount(doc.wires.length);
  }
  async function save() {
    const download = page.waitForEvent('download');
    await page.locator('#save').click();
    const stream = await (await download).createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString());
  }
  // Both trunks are already in use. The lower horizontal segment starts at a passive
  // input, and the upper segment carries the output of a different source.
  const part = (id, kind, x, y, value) =>
    ({ id, kind, label: id, x, y, width: 1, ...(value === undefined ? {} : { value }) });
  const pin = (node, side) => ({ node, pin: 0, ...(side && { side }) });
  const wire = (from, to, points = []) => ({ from, to, points });
  const shared = { version: 1, name: 'Join occupied signal trunks', nodes: [
    part('high', 'Input', 96, 120, '1'), part('A', 'Output', 696, 120),
    part('A2', 'Output', 696, 48), part('low', 'Input', 96, 456, '0'),
    part('B', 'Output', 696, 456), part('B2', 'Output', 432, 576),
  ], wires: [
    wire(pin('high'), pin('A')),
    wire(pin('high'), pin('A2'), [{ x: 516, y: 120 }, { x: 516, y: 48 }]),
    wire(pin('low'), pin('B2')),
    wire(pin('B', 'in'), pin('B2'), [{ x: 336, y: 456 }, { x: 336, y: 576 }]),
  ] };
  await open(shared);
  const schematic = page.locator('#schematic');
  const onCanvas = (x, y) => schematic.evaluate((canvas, point) => {
    const p = canvas.getContext('2d').getTransform().transformPoint(point);
    const b = canvas.getBoundingClientRect();
    return [b.left + p.x * b.width / canvas.width, b.top + p.y * b.height / canvas.height];
  }, { x, y });
  const monitorValue = (id, value) =>
    page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor();
  await monitorValue('A2', '1');
  await monitorValue('B', '0');
  await page.locator('[data-tool="wire"]').click();
  await page.mouse.click(...await onCanvas(300, 120));
  await page.mouse.click(...await onCanvas(456, 456));
  await wireCount(5);
  for (const id of ['A', 'A2', 'B', 'B2']) await monitorValue(id, 'X');
  const joinedTrunks = await save();
  await page.locator('#undo').click();
  await wireCount(4);
  for (const id of ['A', 'A2']) await monitorValue(id, '1');
  for (const id of ['B', 'B2']) await monitorValue(id, '0');
  await save();
  await open(joinedTrunks);
  for (const id of ['A', 'A2', 'B', 'B2']) await monitorValue(id, 'X');
  await page.locator('[data-tool="select"]').click();
  await page.mouse.click(...await onCanvas(96, 456));
  for (const id of ['A', 'A2', 'B', 'B2', 'high', 'low']) await monitorValue(id, '1');
  await save();
  await open(unwired);
  await page.waitForFunction(name => document.querySelector('#project-title').textContent === name, design.name);
  await page.locator('[data-tool="wire"]').click();
  const targets = await page.evaluate(async doc => {
    const { pins } = await import('/web/canvas-geometry.ts');
    const byId = new Map(doc.nodes.map(n => [n.id, n]));
    const canvas = document.querySelector('#schematic');
    const bounds = canvas.getBoundingClientRect();
    const transform = canvas.getContext('2d').getTransform();
    function screen(p) {
      const px = transform.transformPoint(new DOMPoint(p.x, p.y));
      return { x: bounds.left + px.x * bounds.width / canvas.width, y: bounds.top + px.y * bounds.height / canvas.height };
    }
    function end(e, side) {
      return screen(pins(byId.get(e.node)).find(p => p.side === side && p.pin === e.pin));
    }
    return doc.wires.map((wire, i) => ({
      from: end(wire.from, 'out'), to: end(wire.to, 'in'),
      // Route the first bus by hand to verify explicit vertices survive the file round trip.
      via: i === 0 ? screen({ x: 168, y: 72 }) : null,
    }));
  }, design);
  for (const [i, { from, to, via }] of targets.entries()) {
    await page.mouse.click(from.x, from.y);
    if (via) await page.mouse.click(via.x, via.y);
    await page.mouse.click(to.x, to.y);
    await wireCount(i + 1);
  }
  const saved = await save();
  const connections = doc => doc.wires.map(({ from, to }) => [from.node, from.pin, to.node, to.pin]);
  assert.deepEqual(connections(saved), connections(design));
  assert.ok(saved.wires[0].points.length, 'the manually routed wire has stored vertices');
  await open(unwired);
  await open(saved);
  const reopened = await save();
  assert.deepEqual(reopened, saved);

  await page.evaluate(async doc => {
    const { openSimulator } = await import('/bench/worker-client.js');
    const { checkAdder } = await import('/tests/browser-adder.mjs');
    const { topology } = await import('/web/model.ts');
    const values = Object.create(null), sim = openSimulator();
    async function send(command) {
      const result = await sim.request(command);
      if (result.status !== 'stable') throw new Error(result.error || result.status);
      Object.assign(values, result.changes);
    }
    try {
      await send({ op: 'load', circuit: topology(doc) });
      await checkAdder((node, value) => send({ op: 'input', node, value }), (id, expected) => {
        if (values[id]?.[0] !== expected) throw new Error(id + ' expected ' + expected + ', got ' + values[id]?.[0]);
      });
    } finally { sim.close(); }
  }, reopened);
  console.log('Wired ' + saved.wires.length + ' connections on the editor canvas, reopened the file, and verified all 512 adder results.');
});
