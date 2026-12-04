import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';
import { workbench } from './workbench.mjs';

await withBrowser(async (page, _version, origin) => {
  // The benchmark canvas has a 1024 × 640 CSS-pixel viewport.
  await page.evaluate(async () => {
    const { CircuitCanvas } = await import('/web/canvas.ts');
    const surface = document.querySelector('canvas');
    const ctx = surface.getContext('2d');
    const view = new CircuitCanvas(surface, {
      select() {}, move() {}, zoom() {},
      editText: (_point, id) => { window.editedAnnotation = id; },
    });
    const note = (id, x, y) => ({ id, kind: 'text', text: id, start: { x, y } });
    view.setCircuit({ version: 1, name: 'Viewport drawings', nodes: [], wires: [], annotations: [
      note('behind', -216, 120), note('enters', -216, 120), note('fixed', 312, 120),
      note('handle', 108, 300), note('leaves', 720, 300), note('partially visible', -36, 480),
    ] });
    view.setSelection(new Set(['handle', 'leaves', 'enters']));
    window.annotationView = view;
    window.annotationFrame = () => {
      const painted = [];
      const original = ctx.fillText;
      ctx.fillText = function (text, x, y, ...rest) {
        painted.push([text, this.getTransform().transformPoint({ x, y }).x]);
        original.call(this, text, x, y, ...rest);
      };
      try { view.render(); } finally { ctx.fillText = original; }
      return painted;
    };
  });
  const drawn = () => page.evaluate(() => window.annotationFrame());
  assert.deepEqual(await drawn(), [['fixed', 312], ['handle', 108], ['leaves', 720], ['partially visible', -36]],
    'a frame paints notes whose text intersects the viewport, even when their anchor is outside');
  await page.mouse.move(110, 305);
  await page.mouse.down();
  await page.mouse.move(638, 305);
  assert.deepEqual(await drawn(), [['enters', 312], ['fixed', 312], ['handle', 636], ['partially visible', -36]],
    'the group preview paints notes at translated positions in document order');
  await page.mouse.up();
  await page.evaluate(() => window.annotationView.restoreViewport({ scale: 2, origin: { x: 600, y: 0 } }));
  assert.deepEqual(await drawn(), [['behind', 168], ['enters', 168], ['handle', 816]],
    'changing the viewport reveals the culled notes');
  await page.mouse.dblclick(172, 245);
  assert.equal(await page.evaluate(() => window.editedAnnotation), 'enters',
    'the upper overlapping note receives the edit after panning and zooming');

  const { sparse, dense } = await page.evaluate(() => {
    const view = window.annotationView, ctx = document.querySelector('canvas').getContext('2d');
    const line = { id: 'stripe', kind: 'line', start: { x: 120, y: 120 }, end: { x: 300, y: 120 } };
    const led = { id: 'lamp', kind: 'LED', label: '', x: 240, y: 120, width: 1 };
    const rectangles = Array.from({ length: 1536 }, (_, i) => {
      const x = 12 + i % 64 * 12, y = 360 + Math.floor(i / 64) * 8;
      return { id: 'r' + i, kind: 'rectangle', start: { x, y }, end: { x: x + 8, y: y + 6 } };
    });
    function exercise(background) {
      const doc = { version: 1, name: 'Dense drawings', nodes: [led], wires: [], annotations: [...background, line] };
      const frames = [];
      // Sample the line and the LED drawn over it at their original and panned positions.
      const capture = () => frames.push([120, 144].flatMap(y =>
        [150, 240].map(x => [...ctx.getImageData(x, y, 1, 1).data].join(','))));
      view.restoreViewport({ scale: 1, origin: { x: 0, y: 0 } });
      view.setCircuit(doc);
      view.setValues({ lamp: ['0'] }, []);
      capture();
      let strokes = 0;
      const prototype = CanvasRenderingContext2D.prototype, original = prototype.strokeRect;
      prototype.strokeRect = function (...args) { strokes++; return original.apply(this, args); };
      try { view.setValues({ lamp: ['1'] }, []); } finally { prototype.strokeRect = original; }
      capture();
      view.setSelection(new Set(['stripe']));
      capture();
      view.restoreViewport({ scale: 1, origin: { x: 0, y: 24 } });
      capture();
      view.setCircuit({ ...doc, annotations: background }, true);
      capture();
      return { frames, strokes };
    }
    return { sparse: exercise([]), dense: exercise(rectangles) };
  });
  assert.equal(new Set(sparse.frames.map(frame => frame.join('|'))).size, 5,
    'the sampled pixels distinguish the LED, selection, pan and removal');
  assert.deepEqual(dense.frames, sparse.frames, 'dense drawings match the direct rendering through every edit');
  assert.equal(dense.strokes, sparse.strokes, 'updating an LED reuses the dense static drawings');

  // The dense fixture is still panned down by 24 pixels. Sample the first rectangle's top edge.
  const rectanglePixel = () => page.locator('canvas').evaluate(canvas =>
    [...canvas.getContext('2d').getImageData(16, 384, 1, 1).data]);
  const plain = await rectanglePixel();
  await page.evaluate(() => window.annotationView.setSelection(new Set(['r0'])));
  const highlighted = await rectanglePixel();
  assert.notDeepEqual(highlighted, plain);
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 240, y: 144 }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 288, y: 144 }] });
  assert.deepEqual(await rectanglePixel(), plain, 'dragging the LED by touch hides the previous rectangle highlight');
  await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  assert.deepEqual(await rectanglePixel(), highlighted, 'canceling the touch drag restores the rectangle highlight');
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await touch.detach();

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

console.log('Drawing tools passed viewport culling, drag previews, placement, text editing, layout history, clipboard, autosave and nested file round trips.');
