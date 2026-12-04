import assert from 'node:assert/strict';
import { pinPosition, withBrowser } from './browser-session.mjs';
import { workbench } from './workbench.mjs';
import latch from '../examples/d-latch.logic.json' with { type: 'json' };

await withBrowser(async (page, _version, origin) => {
  const { canvas, click, save, uploadCircuit, switchProject } = workbench(page);
  await page.setViewportSize({ width: 1600, height: 960 });
  page.setDefaultTimeout(5000);
  await page.goto(origin);
  const menu = page.getByRole('menu', { name: 'Canvas actions' });
  const undo = page.locator('#undo'), redo = page.locator('#redo');
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const item = name => menu.getByRole('menuitem', { name, exact: true });
  const signal = (id, value) => page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor();
  const counts = text => page.locator('#counts').getByText(text, { exact: true }).waitFor();
  async function open(doc) {
    await uploadCircuit(doc, 'edit.logic.json');
    await page.getByRole('heading', { name: doc.name, exact: true }).waitFor();
  }
  const doc = { version: 1, name: 'Edit tools', nodes: [
    { id: 'a', kind: 'Input', width: 1, label: 'A', x: 120, y: 144, value: '1' },
    { id: 'b', kind: 'Output', width: 1, label: 'B', x: 552, y: 144 },
  ], wires: [{ from: { node: 'a', pin: 0 }, to: { node: 'b', pin: 0 }, points: [] }] };
  // Copies within one library keep their link to the edited definition and use
  // the original port IDs to reconnect any wires copied with the instance.
  const source = { ...doc, name: 'Adapter', nodes: [doc.nodes[0], { ...doc.nodes[0], id: 'other', label: 'Other', y: 240 }], wires: [] };
  const unit = { ...doc.nodes[1], kind: 'Subcircuit', partId: 'adapter' };
  const owner = { ...doc, name: 'Adapter board', nodes: [doc.nodes[0], unit], parts: [{ id: 'adapter', circuit: source }] };
  await open(owner);
  await canvas.focus();
  await page.keyboard.press(mod + '+a');
  await page.keyboard.press(mod + '+c');
  await click(unit.x, unit.y);
  async function updateAdapter(nodes) {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Update all instances', exact: true }).click();
    await (await chooser).setFiles({ name: 'adapter.logic.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...source, nodes })) });
    await page.locator('#toast').getByText('Subcircuit definition updated.').waitFor();
  }
  await updateAdapter([...source.nodes].reverse());
  // Visiting another project with the same part ID must preserve the source library link.
  const otherSource = { ...source, annotations: [{ id: 'note', kind: 'text', start: { x: 48, y: 72 }, text: 'Other board' }] };
  await open({ ...owner, name: 'Receiver', parts: [{ id: 'adapter', circuit: otherSource }] });
  await canvas.focus();
  await page.keyboard.press(mod + '+v');
  await counts('4 components · 2 wires');
  const foreign = await save();
  assert.notEqual(foreign.nodes.at(-1).partId, unit.partId);
  assert.deepEqual(foreign.parts.find(p => p.id === foreign.nodes.at(-1).partId).circuit, source);
  await switchProject(owner.name);
  await canvas.focus();
  await page.keyboard.press(mod + '+v');
  await counts('4 components · 2 wires');
  const updated = await save();
  assert.equal(updated.parts.length, 1, 'pasting into the source library keeps sharing its updated definition');
  assert.equal(updated.nodes.at(-1).partId, unit.partId);
  assert.deepEqual(updated.wires.map(w => w.to.pin), [1, 1], 'both instances remain connected to the original named input');
  // A copy also survives removing the original wired port from the library.
  await canvas.focus();
  await page.keyboard.press(mod + '+a');
  await page.keyboard.press('Delete');
  await counts('0 components · 0 wires');
  await page.locator('[data-part-id="adapter"]').click();
  await click(unit.x, unit.y);
  await updateAdapter([source.nodes[1]]);
  await canvas.focus();
  await page.keyboard.press(mod + '+v');
  await counts('3 components · 1 wire');
  const incompatible = await save();
  const restoredPart = incompatible.parts.find(p => p.id === incompatible.nodes.at(-1).partId);
  assert.notEqual(restoredPart.id, unit.partId);
  assert.deepEqual(restoredPart.circuit, source, 'a removed port stays available in the clipboard snapshot');
  assert.equal(incompatible.wires[0].to.pin, 0);
  const remote = { ...doc, name: 'Distant source',
    nodes: doc.nodes.map(n => ({ ...n, x: n.x + 12000, y: n.y - 6000 })) };
  await click(144, 192, 'right');
  await menu.waitFor();
  const transform = await canvas.evaluate(c => c.getContext('2d').getTransform().toString());
  await canvas.hover({ position: { x: 52, y: 256 } });
  await page.mouse.wheel(120, 80);
  await page.waitForFunction(previous => document.querySelector('#schematic').getContext('2d')
    .getTransform().toString() !== previous, transform);
  assert(await menu.isHidden(), 'panning the grid dismisses actions anchored to the old viewport');
  await open(remote);
  await canvas.focus();
  await page.keyboard.press(mod + '+a');
  await page.keyboard.press(mod + '+c');
  await open({ ...doc, name: 'Empty destination', nodes: [], wires: [] });
  await canvas.focus();
  await page.keyboard.press(mod + '+v');
  await counts('2 components · 1 wire');
  const pasted = await save();
  assert(await canvas.evaluate((c, nodes) => nodes.every(n => {
    const p = c.getContext('2d').getTransform().transformPoint(n);
    return p.x >= 0 && p.x < c.width && p.y >= 0 && p.y < c.height;
  }), pasted.nodes), 'keyboard paste places the copied circuit inside the destination viewport');
  assert.equal(pasted.nodes[1].x - pasted.nodes[0].x, 432);
  await signal(pasted.nodes[1].id, '1');
  await canvas.focus();
  await page.keyboard.press(mod + '+v');
  await counts('4 components · 2 wires');
  const repeated = (await save()).nodes.slice(2);
  assert.deepEqual(repeated.map(({ x, y }) => [x, y]), pasted.nodes.map(n => [n.x + 48, n.y + 72]),
    'subsequent on-screen pastes continue from the previous group');
  const limit = Number.MAX_SAFE_INTEGER;
  // At this fractional anchor a nominal 48-unit step rounds up to 48.5 and pushes the bend outside.
  const edgeCircuit = { ...doc, name: 'Upper grid limit',
    nodes: doc.nodes.map((n, i) => ({ ...n, x: (2 ** 52 - 0.5) + i * 432, y: limit })),
    wires: [{ ...doc.wires[0], points: [{ x: limit - 48, y: limit - 144 }] }] };
  await open(edgeCircuit);
  await canvas.focus();
  await page.keyboard.press(mod + '+a');
  await page.keyboard.press(mod + '+c');
  await page.keyboard.press(mod + '+v');
  const edgePaste = await save();
  assert.equal(edgePaste.nodes.length, 4, 'keyboard paste keeps components and saved bends within the editable grid');
  const offsetX = edgePaste.nodes[2].x - edgeCircuit.nodes[0].x;
  const offsetY = edgePaste.nodes[2].y - edgeCircuit.nodes[0].y;
  assert(offsetX < 0 || offsetY < 0, 'the copy is offset even at the upper grid corner');
  assert.deepEqual(edgePaste.wires[1].points, [{ x: limit - 48 + offsetX, y: limit - 144 + offsetY }]);
  const leftEdge = -Number.MAX_SAFE_INTEGER;
  await open({ ...doc, name: 'Grid limit', nodes: doc.nodes.map((n, i) => ({ ...n, x: leftEdge + i * 432 })),
    wires: [{ ...doc.wires[0], points: [{ x: leftEdge + 120, y: 192 }] }] });
  await canvas.focus();
  await page.keyboard.press(mod + '+a');
  await page.keyboard.press(mod + '+c');
  await open({ ...doc, name: 'New grid', nodes: [], wires: [] });
  await click(120, 120, 'right');
  await item('Paste').click();
  const rebased = await save();
  assert.deepEqual(rebased.nodes.map(({ x, y }) => [x, y]), [[120, 120], [552, 120]],
    'pasting from the grid limit places the group exactly at the clicked grid point');
  assert.deepEqual(rebased.wires[0].points, [{ x: 240, y: 168 }]);
  await click(240, 300, 'right');
  await page.keyboard.press(mod + '+v');
  const fromMenuShortcut = await save();
  assert.deepEqual(fromMenuShortcut.nodes.slice(2).map(({ x, y }) => [x, y]), [[240, 300], [672, 300]],
    'the Paste shortcut in the open grid menu uses the clicked grid point');
  await open(doc);
  assert.equal(await undo.count(), 1, 'undo is accessible in the canvas toolbar');
  assert(await undo.isDisabled());
  assert(await redo.isDisabled());
  await page.keyboard.down('Control');
  try { await click(120, 144); } finally { await page.keyboard.up('Control'); }
  assert.equal(await item('Copy').count(), 1, 'the component menu offers Copy');
  await item('Copy').click();
  assert(await undo.isDisabled(), 'copying a component leaves edit history untouched');
  await signal('a', '1');
  const released = await canvas.evaluate((field, modifier) => field.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'd', bubbles: true, cancelable: true, [modifier]: true,
  })), mod === 'Meta' ? 'metaKey' : 'ctrlKey');
  assert(released, 'the previous editor shortcut is released');
  await canvas.focus();
  await page.keyboard.press(mod + '+v');
  await counts('3 components · 1 wire'); // The output at the far end of A's wire was not selected.
  await undo.click();
  await counts('2 components · 1 wire');
  const label = page.getByLabel('Label', { exact: true });
  await label.focus();
  const nativeKeys = await label.evaluate((field, modifier) => ['c', 'v'].map(key => {
    const event = new KeyboardEvent('keydown', {
      key, bubbles: true, cancelable: true, [modifier]: true,
    });
    return field.dispatchEvent(event);
  }), mod === 'Meta' ? 'metaKey' : 'ctrlKey');
  assert.deepEqual(nativeKeys, [true, true], 'text fields retain native copy and paste');
  await label.press('End');
  await label.pressSequentially('bc');
  await label.press(mod + '+z');
  assert.equal(await label.inputValue(), 'A', 'text fields retain their native undo');
  assert(await undo.isDisabled());
  await click(120, 144, 'right');
  await item('Rotate clockwise').click();
  await signal('a', '1'); // Context click must never toggle an input.
  let snapshot = await save();
  assert.equal(snapshot.nodes[0].rotation, 90);
  assert.deepEqual(snapshot.wires, doc.wires);
  await canvas.focus();
  await page.keyboard.press(mod + '+z');
  assert.deepEqual(await save(), doc);
  await redo.click();
  assert.equal((await save()).nodes[0].rotation, 90);
  await open({ ...snapshot, name: 'Rotated file' });
  assert(await undo.isDisabled());
  assert.equal((await save()).nodes[0].rotation, 90);
  await click(120, 144, 'right');
  await item('Rotate counterclockwise').click();
  await signal('b', '1');
  await click(348, 144, 'right');
  await item('Delete wire').click();
  await signal('b', 'X');
  await undo.click();
  await signal('b', '1');
  await click(348, 144, 'right');
  await item('Add probe').click();
  await page.getByTitle('Inspect Probe', { exact: true }).getByText('1', { exact: true }).waitFor();
  assert(await redo.isDisabled(), 'a new edit clears redo');
  await undo.click();
  assert.deepEqual((await save()).wires, doc.wires);

  await canvas.focus();
  await page.keyboard.press(mod + '+a');
  await page.keyboard.press(mod + '+c');
  await counts('2 components · 1 wire');
  assert(await redo.isEnabled(), 'copying keeps redo available');
  await page.keyboard.press(mod + '+v');
  await counts('4 components · 2 wires');
  await undo.click();
  await counts('2 components · 1 wire');
  await canvas.focus();
  await page.keyboard.press(mod + '+a');
  await click(552, 144, 'right');
  await item('Copy').click();
  await click(279, 287, 'right');
  await item('Paste').click();
  snapshot = await save();
  assert.equal(snapshot.nodes.length, 4);
  assert.equal(snapshot.wires.length, 2);
  assert.deepEqual(snapshot.nodes.slice(2).map(({ x, y }) => [x, y]), [[276, 288], [708, 288]],
    'context paste anchors the copied group to the clicked grid point');
  const internal = snapshot.wires[1];
  assert(snapshot.nodes.slice(2).some(n => n.id === internal.from.node));
  assert(snapshot.nodes.slice(2).some(n => n.id === internal.to.node));
  await undo.click();
  await counts('2 components · 1 wire');
  await canvas.focus();
  await page.keyboard.press(mod + '+Shift+z');
  await counts('4 components · 2 wires');
  await canvas.focus();
  await page.keyboard.press('Shift+F10');
  await menu.waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.deepEqual((await save()).nodes.slice(2).map(n => n.rotation), [270, 270],
    'keyboard activation rotates every pasted component');
  await canvas.focus();
  await page.keyboard.press('Shift+F10');
  await page.keyboard.press('Escape');
  assert(await menu.isHidden());
  await click(384, 240, 'right');
  await item('Place input').click();
  await counts('5 components · 2 wires');
  page.once('dialog', dialog => dialog.accept());
  await open(latch);
  await page.locator('#step').click();
  await signal('q', '1');
  await page.locator('#step').click();
  await signal('clk', '0');
  await click(96, 132); // D becomes zero with the clock closed.
  await signal('d', '0');
  await signal('q', '1');
  await click(732, 156, 'right');
  await item('Rotate clockwise').click();
  await undo.click();
  await redo.click();
  await signal('q', '1');
  assert.equal(await page.locator('#edge-count').innerText(), 'Edge 2');
  assert.equal((await save()).nodes.find(n => n.x === 732 && n.y === 156).rotation, 90);
  const [sourceX] = pinPosition(doc.nodes[0], 'out');
  await open({ ...doc, name: 'Short wire exit', wires: [{ ...doc.wires[0],
    points: [{ x: sourceX + 2, y: 216 }, { x: 432, y: 216 }, { x: 432, y: 144 }],
  }] });
  await click(348, 216);
  await page.keyboard.press('Shift+F10');
  assert.equal(await item('Delete wire').count(), 1, 'the keyboard menu targets the selected wire even near a pin');
  await page.keyboard.press('Escape');

  const tunnels = { version: 1, name: 'Tunnel editing', nodes: [
    { id: 'high', kind: 'Input', width: 2, label: 'High', x: 120, y: 120, value: '01' },
    { id: 'low', kind: 'Input', width: 1, label: 'Low', x: 120, y: 288, value: '0' },
    { id: 'ta', kind: 'Tunnel', width: 2, label: 'A', x: 360, y: 120 },
    { id: 'tb', kind: 'Tunnel', width: 1, label: 'B', x: 360, y: 288 },
  ], wires: [
    { from: { node: 'high', pin: 0 }, to: { node: 'ta', pin: 0 }, points: [] },
    { from: { node: 'low', pin: 0 }, to: { node: 'tb', pin: 0 }, points: [] },
  ] };
  await open(tunnels);
  await click(360, 288);
  await label.fill('A');
  await label.press('Enter');
  await page.locator('#toast.error').waitFor();
  assert.equal(await label.inputValue(), 'B', 'a rejected tunnel rename restores the original net name');
  assert.deepEqual(await save(), tunnels, 'a rejected rename preserves the circuit and its wires');
  assert(await undo.isDisabled());
  await canvas.focus();
  await page.keyboard.press(mod + '+c');
  await page.keyboard.press(mod + '+v');
  await counts('5 components · 2 wires');
  assert.equal(await label.inputValue(), 'B', 'a pasted tunnel stays on the original named net');
  await undo.click();
  await counts('4 components · 2 wires');
  assert(await undo.isDisabled(), 'undoing the paste returns to the unedited tunnel circuit');

  await canvas.focus();
  await page.keyboard.press(mod + '+a');
  await page.keyboard.press(mod + '+c');
  await page.keyboard.press(mod + '+v');
  await counts('8 components · 4 wires');
  assert.equal(await page.locator('#properties h3').innerText(), '4 components selected',
    'the copies can drive their respective named nets together');
  await undo.click();
  await counts('4 components · 2 wires');
  assert.deepEqual(await save(), tunnels);

  await click(360, 288);
  const boardHasOutline = () => canvas.evaluate(c => {
    if (document.activeElement !== c) throw Error('The canvas must retain focus');
    const style = getComputedStyle(c);
    return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
  });
  const rotatedPin = pinPosition({ ...tunnels.nodes.at(-1), rotation: 90 }, 'in');
  const rotatedPinColor = () => canvas.evaluate((c, [x, y]) => {
    const ctx = c.getContext('2d'), pixel = ctx.getTransform().transformPoint({ x, y });
    return [...ctx.getImageData(pixel.x, pixel.y, 1, 1).data];
  }, rotatedPin);
  const background = await rotatedPinColor();
  await page.keyboard.press('r');
  assert.equal(await boardHasOutline(), false, 'rotating a pointer-selected part must not outline the board');
  assert.notDeepEqual(await rotatedPinColor(), background, 'R moves the tunnel pin to its 90° position');
  await page.keyboard.press('Shift+r');
  assert.equal(await boardHasOutline(), false, 'counterclockwise rotation also leaves the board outline hidden');
  assert.deepEqual(await rotatedPinColor(), background, 'Shift+R returns the tunnel pin to its original position');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert(await boardHasOutline(), 'tabbing back to the board shows its keyboard focus');
  await click(360, 288, 'right');
  await item('Rotate clockwise').click();
  await page.keyboard.press('r');
  assert.equal(await boardHasOutline(), false, 'a mouse menu action restores pointer focus for the next shortcut');

  // Korean two-set keyboards can report a Hangul jamo for the same shortcut.
  const keyboard = await page.context().newCDPSession(page);
  async function layoutKey(key, code, modifiers = 0) {
    await keyboard.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, modifiers });
    await keyboard.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers });
  }
  const shortcutModifier = mod === 'Meta' ? 4 : 2;
  page.once('dialog', dialog => dialog.accept());
  await open({ ...doc, name: 'Keyboard layouts' });
  await page.getByTitle('Inspect B', { exact: true }).click();
  await canvas.focus();
  await layoutKey('ㄱ', 'KeyR');
  assert.equal((await save()).nodes[1].rotation, 90, 'R rotates with the Korean layout active');
  await canvas.focus();
  await layoutKey('ㅊ', 'KeyC', shortcutModifier);
  await layoutKey('ㅍ', 'KeyV', shortcutModifier);
  const layoutPaste = await save();
  assert.equal(layoutPaste.nodes.length, 3);
  assert.equal(layoutPaste.nodes[2].kind, 'Output');
  assert.equal(layoutPaste.nodes[2].rotation, 90);
  await canvas.focus();
  await layoutKey('z', 'KeyY', shortcutModifier);
  await counts('2 components · 1 wire');
  await layoutKey('ㅋ', 'KeyZ', shortcutModifier);
  assert.equal((await save()).nodes[1].rotation ?? 0, 0, 'Undo works across layouts');

  await page.locator('#project-title').click({ clickCount: 3 });
  assert.match(await page.evaluate(() => window.getSelection().toString()), /Keyboard layouts/);
  await click(120, 144); // Select A after highlighting text outside the canvas.
  await page.keyboard.press(mod + '+c');
  await page.keyboard.press(mod + '+v');
  const afterTextSelection = await save();
  assert.equal(afterTextSelection.nodes.at(-1).kind, 'Input',
    'copying a canvas selection replaces the previously copied output after selecting page text');
  assert.equal(afterTextSelection.nodes.length, 3);

  await page.locator('[data-signal="a"]').dblclick();
  assert.equal(await page.evaluate(() => window.getSelection().toString()), '0');
  await page.keyboard.press(mod + '+a');
  await page.keyboard.press(mod + '+c');
  await page.keyboard.press(mod + '+v');
  const pastedAll = await save();
  assert.equal(pastedAll.nodes.length, afterTextSelection.nodes.length * 2,
    'Select All switches Copy from highlighted signal text to the complete circuit');
  assert.equal(pastedAll.wires.length, afterTextSelection.wires.length * 2);

  const gateName = 'Arithmetic gate';
  const gates = Array.from({ length: 240 }, (_, i) => ({
    id: 'g' + i, kind: 'AND', width: 1, label: i === 0 ? gateName + ' 3' : gateName,
    x: 120 * (i % 20), y: 96 * Math.floor(i / 20),
  }));
  await open({ version: 1, name: 'Repeated gate labels', nodes: gates, wires: [] });
  await canvas.focus();
  await page.keyboard.press(mod + '+a');
  await page.keyboard.press(mod + '+c');
  // Count label probes so the performance regression is independent of test-machine speed.
  await page.evaluate(prefix => {
    const has = Set.prototype.has;
    let probes = 0;
    Set.prototype.has = function (value) {
      if (typeof value === 'string' && value.startsWith(prefix)) probes++;
      return has.call(this, value);
    };
    window.finishLabelCount = () => { Set.prototype.has = has; return probes; };
  }, gateName);
  await page.keyboard.press(mod + '+v');
  await counts('480 components · 0 wires');
  const probes = await page.evaluate(() => window.finishLabelCount());
  assert(probes < gates.length * 4, 'Bulk paste repeated ' + probes + ' label checks for 240 gates');
  const copyLabels = (await save()).nodes.slice(gates.length).map(n => n.label);
  assert.deepEqual(copyLabels.slice(0, 3), [gateName + ' 3 2', gateName + ' 2', gateName + ' 4']);
  assert.equal(new Set(copyLabels).size, gates.length);

  console.log('Editor tools passed context actions, keyboard copy/paste, pasted wiring, history, rotation round trip, and latch retention.');
});
