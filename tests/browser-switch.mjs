import assert from 'node:assert/strict';
import { pins } from '../web/canvas-geometry.ts';
import { pinPosition, withBrowser } from './browser-session.mjs';
import { workbench } from './workbench.mjs';

await withBrowser(async (page, _version, origin) => {
  const { click, screenPoint, save, uploadCircuit } = workbench(page);
  await page.setViewportSize({ width: 1600, height: 960 });
  page.setDefaultTimeout(5000);
  await page.goto(origin);
  const signal = (id, value) => page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor();
  const counts = text => page.locator('#counts').getByText(text, { exact: true }).waitFor();
  const tool = name => page.locator('[data-tool="' + name + '"]').click();
  const palette = kind => page.locator('[data-kind="' + kind + '"]');
  const tab = name => page.getByRole('tab', { name, exact: true });
  await counts('0 components · 0 wires');
  assert.equal(await palette('Switch').count(), 1, 'the palette offers a latching Switch');
  await palette('Switch').click();
  await click(120, 192);
  await counts('1 component · 0 wires');
  const value = page.locator('#component-value');
  assert.equal(await value.inputValue(), '0');
  await palette('Output').click();
  await click(360, 192);
  await counts('2 components · 0 wires');
  const [source, output] = (await save()).nodes;
  assert.equal(source.kind, 'Switch');
  assert.equal(source.width, 1);
  assert.deepEqual(pins(source).map(p => [p.side, p.pin, p.width]), [['out', 0, 1]]);
  await tool('wire');
  await click(...pinPosition(source, 'out'));
  await click(...pinPosition(output, 'in'));
  await counts('2 components · 1 wire');
  await signal(output.id, '0');
  await tool('select');
  await page.getByTitle('Inspect ' + source.label, { exact: true }).click();
  const [left, top] = await screenPoint(source.x - 20, source.y - 10);
  const [right, bottom] = await screenPoint(source.x + 20, source.y + 10);
  const switchFace = () => page.screenshot({ clip: { x: left, y: top, width: right - left, height: bottom - top } });
  const offFace = await switchFace();
  await click(source.x, source.y);
  await signal(output.id, '1');
  assert.notDeepEqual(await switchFace(), offFace, 'the Switch face visibly changes when latched on');
  await page.locator('#step').click();
  await page.locator('#edge-count').getByText('Edge 1', { exact: true }).waitFor();
  await signal(output.id, '1');
  await click(source.x, source.y);
  await signal(output.id, '0');
  assert.deepEqual(await switchFace(), offFace, 'the second click restores the off position');
  await page.locator('#undo').click();
  await signal(output.id, '1');
  await page.locator('#redo').click();
  await signal(output.id, '0');
  assert.equal(await page.locator('#edge-count').textContent(), 'Edge 1');

  await page.getByTitle('Inspect ' + source.label, { exact: true }).click();
  await value.pressSequentially('On');
  await signal(output.id, '1');
  const destination = { x: source.x + 48, y: source.y + 72 };
  await page.mouse.move(...await screenPoint(source.x, source.y));
  await page.mouse.down();
  await page.mouse.move(...await screenPoint(destination.x, destination.y), { steps: 6 });
  await page.mouse.up();
  const saved = await save();
  const moved = saved.nodes.find(n => n.id === source.id);
  assert.deepEqual([moved.x, moved.y, moved.value], [destination.x, destination.y, '1'],
    'dragging moves the Switch without flipping it');
  await signal(output.id, '1');
  await page.locator('#new').click();
  await counts('0 components · 0 wires');
  await uploadCircuit(saved, 'switch.logic.json');
  await signal(output.id, '1');
  assert.deepEqual(await save(), saved, 'the latched value and connected wire survive reopening');

  // Use the saved circuit as a shared part. Two outputs expose whether a
  // toggle in one instance also reached the other running instance.
  const instance = (id, y) => ({ id, kind: 'Subcircuit', label: id, partId: 'cell', width: 1, x: 144, y });
  const sink = (id, y) => ({ ...output, id, label: id, x: 408, y });
  const wire = (from, to) => ({ from: { node: from.id, pin: 0 }, to: { node: to.id, pin: 0 }, points: [] });
  const first = instance('First', 144), second = instance('Second', 312);
  const a = sink('A', 144), b = sink('B', 312);
  const aPin = { node: a.id, pin: 0 }, bPin = { node: b.id, pin: 0 };
  const trace = () => page.locator('#bus-trace tr').evaluateAll(rows =>
    rows.map(row => [...row.cells].map(cell => cell.textContent)));
  const triggered = page.locator('#runtime-stop-reason').getByText('Paused at signal trigger', { exact: true });
  const board = { version: 1, name: 'Two switches', nodes: [first, second, a, b],
    wires: [wire(first, a), wire(second, b)], parts: [{ id: 'cell', circuit: saved }],
    runtime: { bus: { address: aPin, data: bPin, rw: aPin }, trigger: { signal: aPin, edge: 'falling' } } };
  await uploadCircuit(board, 'shared-switch.logic.json');
  await signal(a.id, '1');
  await signal(b.id, '1');
  await page.locator('.trace-scroll').scrollIntoViewIfNeeded();
  await page.locator('#step').click();
  await page.locator('#bus-trace tr').first().waitFor();
  const highSample = ['1', '0x1', '0x1', 'R'];
  assert.deepEqual(await trace(), [highSample]);
  assert(await triggered.isHidden());
  await page.mouse.dblclick(...await screenPoint(first.x, first.y));
  await tab(first.label).waitFor();
  await click(moved.x, moved.y);
  await signal(output.id, '0');
  await triggered.waitFor();
  assert.equal(await page.locator('#edge-count').textContent(), 'Edge 1', 'the Switch triggers immediately at the current edge');
  assert.deepEqual(await trace(), [highSample], 'editing the shared Switch retains previous bus samples');
  await tab(board.name).click();
  await signal(a.id, '0');
  await signal(b.id, '0');
  await page.locator('.trace-scroll').scrollIntoViewIfNeeded();
  await page.locator('#step').click();
  await page.locator('#bus-trace tr').nth(1).waitFor();
  const twoSamples = [highSample, ['2', '0x0', '0x0', 'W']];
  assert.deepEqual(await trace(), twoSamples);
  assert(await triggered.isHidden());
  await tab(first.label).click();
  await click(moved.x, moved.y);
  await signal(output.id, '1');
  await tab(board.name).click();
  await signal(a.id, '1');
  await signal(b.id, '1');
  assert(await triggered.isHidden(), 'raising the Switch does not trip its falling-edge trigger');
  await page.locator('#undo').click();
  await signal(a.id, '0');
  await signal(b.id, '0');
  await triggered.waitFor();
  assert.equal(await page.locator('#edge-count').textContent(), 'Edge 2', 'Undo from the main sheet produces another live falling edge');
  assert.deepEqual(await trace(), twoSamples, 'Undo preserves bus history from both Switch positions');
  await page.locator('#redo').click();
  await signal(a.id, '1');
  await signal(b.id, '1');
  assert.deepEqual(await save(), board, 'Redo restores the shared definition and its runtime bindings');

  // The left output pin is five units clear of the neighboring switch's face.
  const leftSwitch = { ...source, id: 'left', x: 120, y: 192, value: '0' };
  const rightSwitch = { ...leftSwitch, id: 'right', x: 204 };
  const lamp = sink('Lamp', 192);
  await uploadCircuit({ version: 1, name: 'Adjacent switches', nodes: [leftSwitch, rightSwitch, lamp], wires: [] },
    'adjacent-switches.logic.json');
  await signal(rightSwitch.id, '0');
  await click(...pinPosition(leftSwitch, 'out'));
  await click(...pinPosition(lamp, 'in'));
  const adjacent = await save();
  assert.equal(adjacent.nodes[1].value, '0', 'clicking an exposed pin leaves the neighboring switch alone');
  assert.deepEqual(adjacent.wires.map(({ from, to }) => [from, to]), [[{ node: 'left', pin: 0 }, { node: 'Lamp', pin: 0 }]],
    'an exposed switch pin can start a wire beside another switch');
  console.log('Switch passed placement, wiring, latching, keyboard control, dragging, save/reopen, and shared instance history.');
});
