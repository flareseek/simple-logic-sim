import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';
import { readSavedCircuit, workbench } from './workbench.mjs';

await withBrowser(async (page, _version, origin) => {
  const initialPage = await page.context().browser().newPage({ javaScriptEnabled: false });
  await initialPage.goto(origin + '/?example=d-latch');
  assert(await initialPage.locator('#empty').isHidden(), 'Opening an example must not flash the empty board prompt');
  const traceFill = await initialPage.locator('.empty-diagram .trace').first()
    .evaluate(trace => getComputedStyle(trace).fill);
  assert.equal(traceFill, 'none', 'The empty circuit wires must render unfilled before the editor starts');
  await initialPage.close();

  const { uploadCircuit, save } = workbench(page);
  await page.goto(origin);
  await page.evaluate(() => document.fonts.ready);
  const el = selector => page.locator(selector);
  assert.equal(await page.getByRole('button', { name: 'Select tool', pressed: true }).count(), 1);
  for (const tool of ['Wire tool', 'Pan tool'])
    assert.equal(await page.getByRole('button', { name: tool, pressed: false }).count(), 1);
  const liveSignals = page.getByRole('checkbox', { name: 'Live signals', exact: true });
  await el('#speed').selectOption('fast');
  await liveSignals.waitFor({ timeout: 2000 });
  assert(!await liveSignals.isChecked(), 'live Fast display starts off in a fresh browser');
  await liveSignals.focus();
  await page.keyboard.press('Space');
  assert(await liveSignals.isChecked());
  await page.reload();
  await el('#speed').selectOption('fast');
  assert(await liveSignals.isChecked(), 'the live display preference survives a reload');
  await liveSignals.uncheck();
  await el('#speed').selectOption('2');
  assert(await liveSignals.isHidden());
  async function open(circuit) {
    await uploadCircuit(circuit, 'layout.logic.json');
    await el('#project-title').filter({ hasText: circuit.name }).waitFor();
  }
  async function inViewport(selector) {
    const rect = await el(selector).boundingBox();
    const { width, height } = page.viewportSize();
    assert(
      rect && rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width + 1 && rect.y + rect.height <= height + 1,
      `${selector} must fit in the ${width}×${height} viewport: ${JSON.stringify(rect)}`,
    );
  }

  await page.setViewportSize({ width: 568, height: 320 });
  for (const side of ['library', 'inspector']) {
    const trigger = el('#show-' + side);
    await trigger.focus();
    await page.keyboard.press('Enter');
    const drawer = el('.' + side);
    assert(await drawer.evaluate(panel => panel.contains(document.activeElement)),
      'Opening the ' + side + ' with a keyboard must move focus inside');
    if (side === 'library') {
      await el('#search').focus();
      await el('#search').fill('xor');
      assert(await el('[data-kind="XOR"]').isVisible());
    }
    await page.keyboard.press('Escape');
    assert(await drawer.isHidden(), 'Escape closes the ' + side + ' drawer');
    assert(await trigger.evaluate(button => button === document.activeElement),
      'Closing the drawer returns focus to its toolbar button');
  }
  await inViewport('#place-input');
  await el('#place-input').click();
  const hint = await el('#toast').boundingBox();
  await page.mouse.click(hint.x + hint.width / 2, hint.y + hint.height / 2);
  await el('#counts').filter({ hasText: '1 component · 0 wires' }).waitFor({ timeout: 2000 });

  await el('[data-tool="pan"]').click();
  await el('#examples').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert(await el('#example-menu').evaluate(menu => menu.contains(document.activeElement)));
  await page.keyboard.press('Delete');
  await page.keyboard.press('Escape');
  assert(await el('#example-menu').isHidden());
  assert(await el('#examples').evaluate(button => button === document.activeElement),
    'Dismissing Examples with Escape returns focus to its button');
  assert.equal(await el('[data-tool="pan"]').getAttribute('aria-pressed'), 'true',
    'Escape in Examples preserves the tool being used');
  const saved = page.waitForEvent('download');
  await el('#save').click();
  await saved;
  assert.equal(await el('#counts').textContent(), '1 component · 0 wires',
    'Delete in Examples must leave the selected component in the circuit');
  await el('#examples').click();
  await el('[data-example="d-flip-flop"]').focus();
  await page.keyboard.press('Tab');
  assert(await el('#example-menu').isHidden(), 'Tabbing out dismisses Examples');
  await el('#examples').click();
  await inViewport('#example-menu');
  await el('[data-example="d-flip-flop"]').click();
  await el('#project-title').filter({ hasText: 'D flip-flop' }).waitFor();
  await el('#schematic').focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await page.keyboard.press('Shift+F10');
  await el('#canvas-menu').getByRole('menuitem', { name: 'Rotate clockwise', exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 568 });
  await el('#canvas-menu').waitFor({ state: 'hidden' });
  assert(await el('#schematic').evaluate(canvas => document.activeElement === canvas),
    'rotating the screen while the canvas menu is open returns keyboard focus to the board');
  await page.keyboard.press('Shift+F10');
  await el('#canvas-menu').getByRole('menuitem', { name: 'Rotate clockwise', exact: true }).waitFor();
  await inViewport('#canvas-menu');
  await page.keyboard.press('Escape');

  const name = 'W'.repeat(120);
  const label = '계측👩‍🔬'.repeat(17);
  const value = '10'.repeat(16);
  const wideValue = value.repeat(4);
  await open({
    version: 1, name, wires: [],
    parts: [{ id: 'draft', circuit: { version: 1, name, nodes: [], wires: [] } }],
    nodes: [
      { id: 'bus', kind: 'Input', width: 32, label, value, x: 120, y: 120 },
      { id: 'wide', kind: 'Input', width: 128, label, value: wideValue, x: 120, y: 240 },
    ],
  });
  await el('#show-library').click();
  await el('#search').fill('');
  const removePart = page.getByRole('button', { name: 'Delete ' + name, exact: true });
  const remove = await removePart.boundingBox();
  const library = await el('#library').boundingBox();
  assert(remove && remove.x + remove.width <= library.x + library.width,
    'a long subcircuit name must leave its delete button inside the library drawer');
  await removePart.focus();
  page.once('dialog', dialog => dialog.accept());
  await page.keyboard.press('Enter');
  await removePart.waitFor({ state: 'detached' });
  assert(await el('#library').evaluate(panel => panel.contains(document.activeElement)),
    'deleting the last subcircuit keeps keyboard focus in the open library');
  await page.keyboard.press('Escape');
  assert(await el('#library').isHidden(), 'Escape dismisses the drawer after a keyboard deletion');
  await el('#undo').click();

  for (const [width, height, colorScheme] of [
    [1024, 640, 'light'], [768, 1024, 'dark'], [280, 653, 'light'], [320, 568, 'light'],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width,
      'The circuit title and toolbars must fit without horizontal page scrolling');
    for (const selector of ['#examples', '#rename', '#speed', '#step', '#run']) await inViewport(selector);
    await el('#speed').selectOption('fast');
    for (const selector of ['#fast-clock-hz', '#fast-live-signals', '#rename', '#step', '#run']) await inViewport(selector);
    await liveSignals.check();
    await liveSignals.uncheck();
    const clockIsReachable = await el('#fast-clock-hz').evaluate(field => {
      const box = field.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === field;
    });
    assert(clockIsReachable, 'the Fast clock field stays accessible on a narrow toolbar');
    await el('#speed').selectOption('4096');
    assert(await el('#fast-clock-hz').isHidden());
    assert(await el('#speed').evaluate(select => {
      const style = getComputedStyle(select), ctx = document.createElement('canvas').getContext('2d');
      ctx.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
      const available = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return ctx.measureText(select.selectedOptions[0].text).width <= available;
    }), `the maximum simulation speed is fully readable at ${width}px`);
    if (await el('#show-inspector').isVisible()) await el('#show-inspector').click();
    const output = el('[data-signal="bus"]');
    assert.equal(await output.textContent(), value);
    const lines = await output.evaluate(code => {
      const range = document.createRange();
      range.selectNodeContents(code);
      return range.getClientRects().length;
    });
    assert(lines <= 3, `Long signal label squeezed a 32-bit bus into ${lines} lines`);
    const wide = el('[data-signal="wide"]');
    assert.equal(await wide.textContent(), wideValue);
    assert(await wide.evaluate(code => {
      const range = document.createRange();
      range.selectNodeContents(code);
      const box = code.getBoundingClientRect();
      return [...range.getClientRects()].every(line => line.left >= box.left - 1 && line.right <= box.right + 1);
    }), 'all 128 digits wrap inside the signal monitor');
    await output.click();
    assert.equal(await el('#component-label').inputValue(), label);
    if (await el('.inspector [data-close]').isVisible()) await el('.inspector [data-close]').click();
  }

  await page.setViewportSize({ width: 1200, height: 850 });
  const reading = el('[data-signal="wide"]');
  await reading.click();
  await reading.dblclick();
  assert.equal(await page.evaluate(() => window.getSelection().toString()), wideValue,
    'double-clicking the wrapped monitor reading selects all 128 bits');
  await page.evaluate(() => document.addEventListener('copy', () => {
    window.copiedReading = window.getSelection().toString();
  }, { once: true }));
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+c' : 'Control+c');
  assert.equal(await page.evaluate(() => window.copiedReading), wideValue, 'Copy uses the selected signal text');
  await page.setViewportSize({ width: 320, height: 568 });

  await open({
    version: 1, name: 'Feedback',
    nodes: [
      { id: 'clk', kind: 'Clock', width: 1, label: 'Clock', x: 120, y: 120 },
      { id: 'gate', kind: 'NAND', width: 1, label: 'W'.repeat(500), x: 300, y: 120 },
    ],
    wires: [
      { from: { node: 'clk', pin: 0 }, to: { node: 'gate', pin: 0 }, points: [] },
      { from: { node: 'gate', pin: 0 }, to: { node: 'gate', pin: 1 }, points: [] },
    ],
  });
  await el('#step').click();
  await el('#toast').filter({ hasText: 'Oscillation detected' }).waitFor();
  await inViewport('#run');
  const readable = await el('#toast').evaluate(e =>
    e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().top >= e.parentElement.getBoundingClientRect().top);
  assert(readable, 'Long component labels must leave the whole diagnostic readable within the canvas');
  await page.setViewportSize({ width: 280, height: 653 });
  for (const selector of ['#step', '#run']) {
    assert(await el(selector).evaluate(button => {
      const range = document.createRange();
      range.selectNodeContents(button);
      const box = button.getBoundingClientRect();
      return [...range.getClientRects()].every(part => part.left >= box.left && part.right <= box.right);
    }), selector + ' content must stay inside its button when the status reads Oscillating');
  }
  await page.setViewportSize({ width: 320, height: 568 });

  const note = Array.from({ length: 30 }, (_, i) => 'Line ' + (i + 1)).join('\r\n');
  await open({ version: 1, name: 'Multiline note', nodes: [], wires: [], annotations: [
    { id: 'note', kind: 'text', start: { x: 48, y: 48 }, text: note },
  ] });
  await el('#schematic').focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await el('#show-inspector').click();
  const editNote = el('#edit-annotation-text');
  const noteField = el('#annotation-text');
  for (let opening = 0; opening < 2; opening++) {
    await editNote.focus();
    await page.keyboard.press('Enter');
    assert.deepEqual(await noteField.evaluate(e => [e === document.activeElement, e.selectionStart, e.scrollTop]),
      [true, 0, 0], 'Opening a multiline annotation shows its first line for keyboard editing');
    await noteField.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
    assert(await noteField.evaluate(e => e.scrollTop > 0));
    if (opening === 0) await page.keyboard.press('Escape');
    else await el('#annotation-text-dialog').getByRole('button', { name: 'Apply' }).click();
  }
  await el('.inspector [data-close]').click();
  assert.equal((await save()).annotations[0].text, note, 'Opening a note preserves its original line endings');

  await open({ version: 1, name: 'Named memory', wires: [], nodes: [
    { id: 'rom', kind: 'ROM', label: 'RegisterBank'.repeat(10), width: 8, x: 192, y: 144,
      contents: Object.fromEntries(Array.from({ length: 64 }, (_, address) => [address, '00000001'])) },
  ] });
  await el('#schematic').focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await el('#show-inspector').click();
  await el('#edit-memory').click();
  assert(await el('#memory-dialog[open]').evaluate(d => d.scrollWidth <= d.clientWidth),
    'the contents editor wraps a long component name within a mobile dialog');
  const words = el('#memory-words');
  for (let opening = 0; opening < 2; opening++) {
    assert.deepEqual(await words.evaluate(e => [e.selectionStart, e.scrollTop]), [0, 0],
      'opening a populated memory starts at the first address');
    await words.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
    assert(await words.evaluate(e => e.selectionStart === e.value.length && e.scrollTop > 0));
    await el('#memory-dialog').getByRole('button', { name: 'Cancel' }).click();
    if (opening === 0) await el('#edit-memory').click();
  }
  await el('#rename').click();
  assert.equal(await page.getByRole('dialog', { name: 'Rename circuit', exact: true }).count(), 1,
    'the rename dialog announces its title to assistive technology');

  await page.goto(origin);
  await el('#engine-status').filter({ hasText: 'Engine ready' }).waitFor();
  await el('#new').click();
  await el('#counts').filter({ hasText: '0 components · 0 wires' }).waitFor();
  const touch = await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const sendTouch = (type, points) => touch.send('Input.dispatchTouchEvent', {
    type, touchPoints: points.map(([id, x, y]) => ({ id, x, y })),
  });
  await el('#place-input').click();
  await sendTouch('touchStart', [[1, 120, 340]]);
  await sendTouch('touchStart', [[1, 120, 340], [2, 200, 340]]);
  await sendTouch('touchMove', [[1, 80, 340], [2, 240, 340]]);
  await sendTouch('touchEnd', []);
  assert.equal(await el('#counts').textContent(), '0 components · 0 wires',
    'A two-finger pinch with a placement tool must not add a component');
  assert.equal(await el('#zoom-label').textContent(), '200%', 'Doubling finger separation doubles canvas zoom');
  await sendTouch('touchStart', [[1, 160, 340]]);
  await sendTouch('touchEnd', []);
  await el('#counts').filter({ hasText: '1 component · 0 wires' }).waitFor();
  // Both fingers move the same distance. The component follows the viewport,
  // and a tap at its new screen position still toggles it.
  await sendTouch('touchStart', [[1, 160, 340], [2, 240, 340]]);
  await sendTouch('touchMove', [[1, 160, 436], [2, 240, 436]]);
  await sendTouch('touchEnd', []);
  assert.equal(await el('#zoom-label').textContent(), '200%');
  await sendTouch('touchStart', [[1, 160, 436]]);
  await sendTouch('touchEnd', []);
  await el('#show-inspector').click();
  await el('[data-signal]').filter({ hasText: /^1$/ }).waitFor();
  await el('.inspector [data-close]').click();
  await el('#undo').click(); // toggle
  await el('#undo').click(); // placement
  await el('#counts').filter({ hasText: '0 components · 0 wires' }).waitFor();

  const importedName = '  Logic\nBoard  ';
  const waitForName = name => page.waitForFunction(
    expected => document.querySelector('#project-title').textContent === expected, name);
  const warnsOnLeave = () => page.evaluate(() =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await uploadCircuit({ version: 1, name: importedName, nodes: [], wires: [] }, 'name.logic.json');
  await waitForName(importedName);
  await el('#rename').click();
  assert.equal(await warnsOnLeave(), false, 'Opening Rename on an imported title leaves the circuit clean');
  const nameField = el('#circuit-name');
  await nameField.press('Enter');
  await el('#rename-dialog').waitFor({ state: 'hidden' });
  assert.equal((await save()).name, importedName, 'Confirming an untouched title preserves its original text');
  assert(await el('#undo').isDisabled());

  await el('#rename').click();
  await nameField.fill('LogicBoard');
  assert(await warnsOnLeave(), 'An explicit edit to the displayed title must warn before leaving');
  await nameField.press('Enter');
  await waitForName('LogicBoard');
  await el('#undo').click();
  await waitForName(importedName);

  for (const [name, filename] of [
    ['A+B', 'A+B.logic.json'],
    ['A⊕B', 'A⊕B.logic.json'],
    ['A/B', 'AB.logic.json'],
    ['...', 'circuit.logic.json'],
  ]) {
    await uploadCircuit({ version: 1, name, nodes: [], wires: [] }, 'name.logic.json');
    await waitForName(name);
    const [download] = await Promise.all([page.waitForEvent('download'), el('#save').click()]);
    assert.equal(download.suggestedFilename(), filename);
    assert.equal((await readSavedCircuit(download)).name, name);
  }
});
console.log('Browser layout checks passed');
