import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';
import { workbench } from './workbench.mjs';

await withBrowser(async (page, _version, origin) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await page.goto(origin);
  await page.locator('#engine-status').getByText('Engine ready', { exact: true }).waitFor();
  const { canvas, click, save, screenPoint, uploadCircuit } = workbench(page);
  const tool = name => page.locator('[data-tool="' + name + '"]').click();
  const dialog = page.locator('#annotation-text-dialog');
  const text = dialog.getByLabel('Text', { exact: true });
  const apply = () => dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  async function drag(x, y, endX, endY) {
    await page.mouse.move(...await screenPoint(x, y));
    await page.mouse.down();
    await page.mouse.move(...await screenPoint(endX, endY), { steps: 4 });
    await page.mouse.up();
  }

  // Advance the simulation once so a layout edit that restarts it is observable.
  await page.locator('#step').click();
  const edge = page.locator('#edge-count').getByText('Edge 1', { exact: true });
  await edge.waitFor();
  await tool('rectangle');
  await drag(120, 144, 336, 264);
  await tool('line');
  await drag(444, 192, 360, 288);
  await tool('text');
  await click(156, 192);
  await text.fill('레지스터 <A>\nCLK → Q');
  await apply();
  const drawing = await save();
  const [rect, line, note] = drawing.annotations;
  assert.deepEqual(rect, { id: rect.id, kind: 'rectangle', start: { x: 120, y: 144 }, end: { x: 336, y: 264 } });
  assert.deepEqual(line, { id: line.id, kind: 'line', start: { x: 444, y: 192 }, end: { x: 360, y: 288 } });
  assert.deepEqual(note, { id: note.id, kind: 'text', start: { x: 156, y: 192 }, text: '레지스터 <A>\nCLK → Q' });
  assert.deepEqual(drawing.nodes, []);
  assert.deepEqual(drawing.wires, []);
  assert(await page.locator('#empty').isHidden());

  await drag(216, 144, 240, 180);
  const moved = await save();
  assert.deepEqual(moved.annotations[0].start, { x: 144, y: 180 });
  assert.deepEqual(moved.annotations[0].end, { x: 360, y: 300 });
  await page.locator('#undo').click();
  assert.deepEqual(await save(), drawing);

  await page.mouse.dblclick(...await screenPoint(162, 198));
  assert.equal(await text.inputValue(), note.text);
  await text.fill('바뀐 설명');
  await apply();
  await page.locator('#undo').click();
  assert.deepEqual(await save(), drawing);
  await tool('text');
  await click(408, 336);
  await text.fill('Cancel this note');
  await page.keyboard.press('Escape');
  assert.deepEqual(await save(), drawing);

  await canvas.focus();
  await page.keyboard.press(mod + '+a');
  await page.keyboard.press(mod + '+c');
  await page.keyboard.press(mod + '+v');
  const copied = await save();
  assert.equal(copied.annotations.length, 6);
  assert.equal(new Set(copied.annotations.map(item => item.id)).size, 6);
  assert.deepEqual(copied.annotations.slice(3).map(item => item.kind), ['rectangle', 'line', 'text']);
  await canvas.focus();
  await page.keyboard.press('Delete');
  assert.deepEqual(await save(), drawing);
  await edge.waitFor();

  await page.locator('#autosave-status').getByText('Saved in this browser', { exact: true }).waitFor();
  await page.reload();
  assert.deepEqual(await save(), drawing);
  const nested = { version: 1, name: 'Board with drawing', nodes: [], wires: [], parts: [{ id: 'notes', circuit: { ...drawing, name: 'Notes' } }] };
  await uploadCircuit(nested, 'notes.logic.json');
  await page.getByRole('button', { name: 'Edit Notes', exact: true }).click();
  assert(await page.locator('#empty').isHidden());
  await canvas.focus();
  await page.keyboard.press(mod + '+a');
  await page.keyboard.press('Delete');
  assert.equal((await save()).parts[0].circuit.annotations, undefined);
  await page.locator('#undo').click();
  assert.deepEqual(await save(), nested);

  const mixed = { ...drawing, name: 'Annotated circuit', nodes: [
    { id: 'input', kind: 'Input', label: 'A', width: 1, value: '1', x: 96, y: 384 },
    { id: 'output', kind: 'Output', label: 'Q', width: 1, x: 336, y: 384 },
  ], wires: [{ from: { node: 'input', pin: 0 }, to: { node: 'output', pin: 0 }, points: [] }] };
  await uploadCircuit(mixed, 'annotated.logic.json');
  await page.getByRole('heading', { name: mixed.name, exact: true }).waitFor();
  await canvas.focus();
  await page.keyboard.press(mod + '+a');
  await page.locator('#properties').getByRole('heading', { name: '5 items selected' }).waitFor();
  await page.keyboard.press(mod + '+c');
  await page.keyboard.press(mod + '+v');
  const group = await save();
  assert.equal(group.nodes.length, 4);
  assert.equal(group.wires.length, 2);
  assert.equal(group.annotations.length, 6);
  assert.equal(group.wires[1].from.node, group.nodes[2].id);
  assert.equal(group.wires[1].to.node, group.nodes[3].id);
  const dx = group.nodes[2].x - mixed.nodes[0].x, dy = group.nodes[2].y - mixed.nodes[0].y;
  const translated = p => ({ x: p.x + dx, y: p.y + dy });
  for (const [i, original] of drawing.annotations.entries()) {
    const copy = group.annotations[i + 3];
    assert.deepEqual(copy.start, translated(original.start));
    if (original.end) assert.deepEqual(copy.end, translated(original.end));
  }
  await page.getByRole('button', { name: 'Remove selected items' }).click();
  assert.deepEqual(await save(), mixed);
});

console.log('Drawing tools passed placement, text editing, layout history, clipboard, autosave and nested file round trips.');
