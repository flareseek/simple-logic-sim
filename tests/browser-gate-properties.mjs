import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';

// Version 1 files written before configurable gates omit inputCount.
const gate = { id: 'gate', kind: 'AND', label: 'AND', width: 1, x: 384, y: 240 };
const probe = { id: 'q', kind: 'Output', label: 'Q', width: 4, x: 636, y: 240 };
const sources = ['1101', '1011', 'X111', '0111'].map((value, i) => ({
  id: 'in' + i, kind: 'Input', label: 'Input ' + (i + 1),
  width: 4, value, x: 120, y: 96 + 96 * i,
}));
const legacy = { version: 1, name: 'Gate properties', nodes: [...sources, gate, probe], wires: [] };

await withBrowser(async (page, _version, origin) => {
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 1600, height: 960 });
  await page.goto(origin);
  const bits = page.getByLabel('Data Bits', { exact: true });
  const inputs = page.getByLabel('Number of Inputs', { exact: true });
  const canvas = page.locator('#schematic');
  const output = value => page.locator('[data-signal="q"]').getByText(value, { exact: true }).waitFor();
  const tool = name => page.locator('[data-tool="' + name + '"]').click();

  // Open the saved demonstrations through the editor and observe their initial outputs.
  for (const [id, readings] of [
    ['buffer-bus-receiver', { raw: '10100101', received: '10100101', msb: '1', lsb: '1' }],
    ['buffer-clock-pipeline', { q1: '0000', q2: '0000' }],
  ]) {
    await page.locator('#examples').click();
    await page.locator('[data-example="' + id + '"]').click();
    for (const [node, expected] of Object.entries(readings))
      await page.locator('[data-signal="' + node + '"]').getByText(expected, { exact: true }).waitFor();
  }

  async function open(doc) {
    await page.locator('#file').setInputFiles({
      name: 'gate.logic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.locator('#project-title').getByText(doc.name, { exact: true }).waitFor();
    await page.locator('#counts').getByText(doc.nodes.length + ' components · ' + doc.wires.length + ' wires', { exact: true }).waitFor();
  }
  async function save() {
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks));
  }
  async function edit(field, value) {
    await field.fill(String(value));
    await field.press('Enter');
  }
  async function clickNode(node, side, pin) {
    const position = await canvas.evaluate(async (canvas, { node, side, pin }) => {
      const { pins } = await import('/web/canvas-geometry.ts');
      const point = side ? pins(node).find(p => p.side === side && p.pin === pin) : node;
      if (!point) throw Error(node.label + ' has no ' + side + ' pin ' + pin);
      const pixel = canvas.getContext('2d').getTransform().transformPoint(point);
      const bounds = canvas.getBoundingClientRect();
      return { x: pixel.x * bounds.width / canvas.width, y: pixel.y * bounds.height / canvas.height };
    }, { node, side, pin });
    await canvas.click({ position });
  }
  async function selectGate() {
    await tool('select');
    await clickNode(gate);
  }
  async function wire(from, to, pin, total, components = 6) {
    await tool('wire');
    await clickNode(from, 'out', 0);
    await clickNode(to, 'in', pin);
    await page.locator('#counts').getByText(components + ' components · ' + total + (total === 1 ? ' wire' : ' wires'),
      { exact: true }).waitFor();
  }

  const logicGates = page.locator('.palette-group').filter({ has: page.getByRole('heading', { name: 'Logic gates' }) });
  const bufferTool = logicGates.getByRole('button', { name: 'Buffer', exact: true });
  // Recreate the reported circuit: the upper Output is upstream of the Buffer,
  // while the lower Output already has a second Input wired to it.
  const a = { ...sources[0], id: 'a', label: 'Input', width: 1, value: '1' };
  const b = { ...a, id: 'b', label: 'Input 2', value: '0', x: 468, y: 348, rotation: 270 };
  const buf = { ...gate, kind: 'Buffer', label: 'Buffer' };
  const below = { ...probe, id: 'q', label: 'Output 2', width: 1 };
  const above = { ...below, id: 'upper', label: 'Output', y: 96 };
  const link = (from, to) => ({ from: { node: from.id, pin: 0 }, to: { node: to.id, pin: 0 }, points: [] });
  await open({ version: 1, name: 'Shared Output 2', nodes: [a, b, buf, above, below],
    wires: [link(a, above), link(a, buf), link(b, below)] });
  await wire(buf, below, 0, 4, 5);
  await output('X');
  const signal = (id, value) => page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor();
  const setInput = async (id, value) => {
    await page.locator('[data-signal="' + id + '"]').click();
    await edit(page.getByLabel('Input value', { exact: true }), value);
    await signal(id, value);
  };
  await signal('upper', '1');
  await signal('b', '0');
  await setInput('b', '1');
  await output('1');
  await setInput('a', '0');
  await output('X');
  await signal('upper', '0');
  await setInput('b', '0');
  await output('0');
  const physical = await save();
  await open({ ...physical, name: 'Reopened shared Output 2' });
  assert.deepEqual((await save()).wires, physical.wires);

  await page.locator('#examples').click();
  await page.locator('[data-example="controlled-buffer-bus"]').click();
  const bus = expected => signal('bus', expected);
  await bus('1010');
  await setInput('en-a', '0');
  await bus('ZZZZ');
  await setInput('en-b', '1');
  await bus('1100');
  await setInput('en-a', '1');
  await bus('1XX0');
  await setInput('b', '1010');
  await bus('1010');
  const controlledTool = logicGates.getByRole('button', { name: 'Controlled Buffer', exact: true });
  const shared = await save();
  const part = id => shared.nodes.find(node => node.id === id);
  // Replace a driver using the palette, including its one-bit enable on the four-bit bus.
  await tool('select');
  await clickNode(part('driver-a'));
  await page.locator('#delete-component').click();
  await page.locator('#counts').getByText('6 components · 3 wires', { exact: true }).waitFor();
  await controlledTool.click();
  await clickNode(part('driver-a'));
  await page.locator('#properties h3').getByText('Controlled Buffer', { exact: true }).waitFor();
  await edit(bits, 4);
  await wire(part('a'), part('driver-a'), 0, 4, 7);
  await wire(part('en-a'), part('driver-a'), 1, 5, 7);
  await wire(part('driver-a'), part('bus'), 0, 6, 7);
  await setInput('a', '0101');
  await bus('XXXX');
  await setInput('en-b', '0');
  await bus('0101');
  await save();

  for (const width of [1, 128]) {
    const source = { ...sources[0], width, value: width === 1 ? '0' : '1Z0X'.repeat(32) };
    const sink = { ...probe, width };
    await open({ ...legacy, name: width + '-bit buffer', nodes: [source, sink] });
    await bufferTool.click();
    await clickNode(gate);
    await page.locator('#properties h3').getByText('Buffer', { exact: true }).waitFor();
    assert.equal(await bits.inputValue(), '1');
    assert.equal(await inputs.count(), 0, 'the buffer has one fixed input');
    if (width > 1) await edit(bits, width);
    const buffer = { ...gate, kind: 'Buffer', width };
    await wire(buffer, sink, 0, 1, 3);
    await output('X'.repeat(width));
    await wire(source, buffer, 0, 2, 3);
    const buffered = width === 1 ? '0' : '1X0X'.repeat(32);
    await output(buffered);
    if (width === 1) {
      await page.getByTitle('Inspect ' + source.label, { exact: true }).click();
      await edit(page.locator('#component-value'), '1');
      await output('1');
    } else {
      await tool('select');
      await clickNode(buffer);
      await page.locator('#component-signal').getByText(buffered, { exact: true }).waitFor();
    }
    const file = await save();
    assert.equal(file.nodes.find(node => node.kind === 'Buffer')?.width, width);
    await open({ ...file, name: 'Reopened ' + file.name });
    await output(width === 1 ? '1' : buffered);
  }

  await open(legacy);
  await selectGate();
  assert.equal(await bits.count(), 1, 'a gate exposes its Data Bits setting');
  assert.equal(await inputs.count(), 1, 'a gate exposes its Number of Inputs setting');
  assert.equal(await bits.getAttribute('id'), 'component-width');
  assert.equal(await inputs.getAttribute('id'), 'component-input-count');
  assert.equal(await bits.inputValue(), '1');
  assert.equal(await inputs.inputValue(), '2', 'legacy gates default to two input pins');
  assert.equal(await bits.getAttribute('max'), '128');
  assert.equal(await inputs.getAttribute('max'), '32');
  for (const width of [65, 128]) {
    await edit(bits, width);
    await page.locator('#properties small').getByText(width + '-bit component', { exact: true }).waitFor();
    assert.equal(await inputs.inputValue(), '2');
  }
  await edit(bits, 129);
  await page.locator('#toast.error').getByText(/128/).waitFor();
  assert.equal(await bits.inputValue(), '128', 'rejecting 129 preserves the current data width');
  await edit(inputs, 33);
  await page.locator('#toast.error').getByText(/32/).waitFor();
  assert.equal(await inputs.inputValue(), '2', 'the input count still rejects 33 on a 128-bit gate');

  await edit(bits, 4);
  const binary = { ...gate, width: 4, inputCount: 2 };
  await wire(binary, probe, 0, 1);
  await wire(sources[0], binary, 0, 2);
  await wire(sources[1], binary, 1, 3);
  await output('1001');
  await selectGate();
  assert.equal(await inputs.inputValue(), '2', 'changing Data Bits preserves the number of inputs');

  await edit(inputs, 3);
  await output('X00X'); // Two known zero bits mask the undriven third input.
  assert.equal(await bits.inputValue(), '4', 'adding an input preserves Data Bits');
  const ternary = { ...binary, inputCount: 3 };
  await wire(sources[2], ternary, 2, 4);
  await output('X001');
  await selectGate();
  await edit(inputs, 4);
  await output('X00X');
  await edit(inputs, 3); // Removing an unwired pin is allowed.
  await output('X001');
  await edit(inputs, 4);
  await output('X00X');
  await wire(sources[3], { ...binary, inputCount: 4 }, 3, 5);
  await output('0001');
  const saved = await save();
  const savedGate = saved.nodes.find(n => n.id === gate.id);
  assert.equal(savedGate.inputCount, 4);
  assert.equal(savedGate.width, 4);
  assert.deepEqual(saved.wires.filter(w => w.to.node === gate.id).map(w => [w.from.node, w.to.pin]),
    [['in0', 0], ['in1', 1], ['in2', 2], ['in3', 3]]);

  await selectGate();
  await edit(inputs, 3);
  await page.locator('#toast.error').waitFor();
  assert.equal(await inputs.inputValue(), '4', 'the inspector restores the last valid count');
  assert.deepEqual(await save(), saved, 'shrinking across a wired pin preserves every component and wire');
  await output('0001');

  await open(legacy);
  await output('XXXX');
  await open(saved);
  await output('0001');
  await selectGate();
  assert.equal(await bits.inputValue(), '4');
  assert.equal(await inputs.inputValue(), '4');
  await page.getByTitle('Inspect Input 4', { exact: true }).click();
  await edit(page.locator('#component-value'), '1110');
  await output('X000'); // The reopened fourth pin still drives all four bits.

  const endpoint = node => ({ node, pin: 0 });
  const line = (from, to) => ({ from: endpoint(from), to: endpoint(to), points: [] });
  const wide = { version: 1, name: '128-bit bus', nodes: [
    { ...sources[0], id: 'a', label: 'Wide input', width: 128, value: '0'.repeat(128) },
    { ...gate, id: 'inv', kind: 'NOT', label: 'Invert', width: 128 },
    { ...gate, id: 'tx', kind: 'Tunnel', label: 'DATA', width: 128, x: 552 },
    { ...gate, id: 'rx', kind: 'Tunnel', label: 'DATA', width: 128, x: 120, y: 420 },
    { ...probe, width: 128, y: 420 },
    { ...probe, id: 'p', kind: 'Probe', label: 'Monitor', width: 1, y: 540 },
  ], wires: [line('a', 'inv'), line('inv', 'tx'), line('rx', 'q'), line('rx', 'p')] };
  page.once('dialog', dialog => dialog.accept());
  await open(wide);
  await output('1'.repeat(128));
  await page.getByTitle('Inspect Wide input', { exact: true }).click();
  const hex = '8' + '0'.repeat(14) + 'X' + '0'.repeat(15) + '1';
  await edit(page.locator('#component-value'), '0x' + hex);
  const expected = '0111' + '1'.repeat(56) + 'XXXX' + '1'.repeat(60) + '1110';
  await output(expected);
  await page.locator('[data-signal="p"]').getByText(expected, { exact: true }).waitFor();
  await clickNode(wide.nodes.find(n => n.id === 'inv'));
  await page.locator('#component-signal').getByText(expected, { exact: true }).waitFor();
  const wideSaved = await save();
  assert.equal(wideSaved.nodes.find(n => n.id === 'a').value, '1000' + '0'.repeat(56) + 'XXXX' + '0'.repeat(60) + '0001');
  assert.equal(wideSaved.nodes.find(n => n.id === 'p').width, 128);
  await open(legacy);
  await output('XXXX');
  await open(wideSaved);
  await output(expected);
  assert.deepEqual(await save(), wideSaved);
  const obscuredCaptions = await page.evaluate(async () => {
    const { drawNode } = await import('/web/canvas-symbols.ts');
    const { pins } = await import('/web/canvas-geometry.ts');
    const obscured = [];
    for (const rotation of [0, 90, 180, 270]) {
      const node = { id: 'g', kind: 'AND', width: 32, label: 'Accumulator carry enable', x: 0, y: 0, rotation };
      const ctx = new OffscreenCanvas(300, 300).getContext('2d');
      let caption;
      const rows = [];
      ctx.fillText = (text, x, y, maxWidth) => {
        if (text !== node.label) return;
        const ink = ctx.measureText(text), scale = Math.min(1, maxWidth / ink.width);
        caption = { left: x - ink.actualBoundingBoxLeft * scale, right: x + ink.actualBoundingBoxRight * scale,
          top: y - ink.actualBoundingBoxAscent, bottom: y + ink.actualBoundingBoxDescent };
      };
      ctx.fillRect = (x, y, width, height) => {
        if (ctx.fillStyle === '#fafbf6') rows.push({ x, y, width, height });
      };
      drawNode(ctx, node, pins(node), ['10'.repeat(16)], false, false, null);
      if (!caption || rows.length !== 4 || rows.some(({ x, y, width, height }) =>
        x < caption.right && x + width > caption.left && y < caption.bottom && y + height > caption.top))
        obscured.push(rotation);
    }
    return obscured;
  });
  assert.deepEqual(obscuredCaptions, [], 'a multiline output value leaves the gate caption visible at every rotation');

  const pinWidths = { ...legacy, name: 'Pin widths', nodes: [
    { ...sources[0], label: 'Switch', width: 1, value: '1' },
    { ...probe, label: 'Byte output', width: 8, rotation: 90 },
    { ...sources[1], label: 'Wide input', width: 128, value: '0'.repeat(128), rotation: 270 },
    { ...gate, width: 8, inputCount: 3, rotation: 90 },
    { ...gate, id: 'ram', kind: 'RAM', label: 'Memory', width: 128, addressBits: 3, x: 624, y: 432 },
    { ...gate, id: 'clk', kind: 'Clock', label: 'Clock', x: 120, y: 432 },
    { ...gate, id: 'extend', kind: 'Bit Extender', label: 'Extend', width: 16, inputWidth: 5,
      extensionType: 'input', x: 384, y: 432, rotation: 180 },
    { ...gate, id: 'tunnel', kind: 'Tunnel', label: 'Bus', width: 4, x: 624, y: 96 },
  ] };
  const fixedWidths = [
    '1b', '128b',                       // The two input terminals
    '8b', '8b', '8b', '8b',            // AND: three inputs and one output
    '3b', '128b', '1b', '1b', '128b',  // RAM: address, data, clock, WE, read port
    '1b', '5b', '1b', '16b', '4b',     // Clock, extender (with fill pin), one tunnel contact
  ];
  async function observeCanvasText() {
    await canvas.evaluate(c => {
      const ctx = c.getContext('2d');
      const fillRect = ctx.fillRect.bind(ctx), fillText = ctx.fillText.bind(ctx);
      window.canvasText = [];
      ctx.fillRect = (x, y, w, h) => {
        if (x === 0 && y === 0 && w === c.clientWidth && h === c.clientHeight) window.canvasText = [];
        fillRect(x, y, w, h);
      };
      ctx.fillText = (text, ...args) => {
        const t = ctx.getTransform();
        window.canvasText.push({ text, size: parseFloat(ctx.font.match(/[\d.]+px/)[0]),
          upright: t.a > 0 && t.d > 0 && Math.abs(t.b) < 0.001 && Math.abs(t.c) < 0.001 });
        fillText(text, ...args);
      };
    });
  }
  async function checkWidths(expected) {
    const frame = await page.evaluate(() => window.canvasText);
    const labels = frame.filter(({text}) => /^\d+b$/.test(text));
    assert.deepEqual(labels.map(({text}) => text).sort(), [...expected].sort(), 'width labels on the board');
    const caption = frame.find(row => row.text === 'Switch');
    assert(caption, 'the terminal name stays visible');
    assert(labels.every(label => label.upright && label.size < caption.size), 'bit widths use small, upright text');
  }
  const showWidths = page.getByRole('checkbox', { name: 'Show pin bit widths' });
  await observeCanvasText();
  await open(pinWidths);
  await checkWidths([...fixedWidths, '8b']);
  assert(await showWidths.isChecked());
  await page.locator('#step').click();
  await page.locator('#edge-count').getByText('Edge 1', {exact: true}).waitFor();
  await showWidths.uncheck();
  await checkWidths([]);
  assert(await page.locator('#undo').isDisabled(), 'hiding widths does not change circuit history');
  assert.equal(await page.locator('#edge-count').textContent(), 'Edge 1');
  await page.reload();
  await observeCanvasText();
  await open(pinWidths);
  assert.equal(await showWidths.isChecked(), false);
  await checkWidths([]);
  await showWidths.check();
  await checkWidths([...fixedWidths, '8b']);
  await page.getByTitle('Inspect Byte output', {exact: true}).click();
  await edit(bits, 16);
  await output('X'.repeat(16));
  await checkWidths([...fixedWidths, '16b']);
  console.log('Gate inspector, shared Output 2, controlled buffer handoff, 1–128-bit wiring, and global per-pin width labels passed.');
});
