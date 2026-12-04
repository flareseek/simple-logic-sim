import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';
import { workbench } from './workbench.mjs';

await withBrowser(async (page, _version, origin) => {
  const { click, save: saved, uploadCircuit, openProjects, switchProject } = workbench(page);
  await page.setViewportSize({ width: 1600, height: 940 });
  await page.goto(origin + '/?example=d-latch');
  const el = selector => page.locator(selector);
  const textIs = (selector, text) => el(selector).getByText(text, { exact: true }).waitFor();
  const signal = (id, value) => textIs('[data-signal="' + id + '"]', value);
  const field = async (id, value) => {
    await el(id).fill(value);
    await el(id).press('Enter');
  };
  const undo = el('#undo'), redo = el('#redo');
  await signal('d', '1');
  assert.equal(await undo.count(), 1, 'the editor exposes its Undo command');
  assert(await undo.isDisabled() && await redo.isDisabled());
  await el('[data-signal="d"]').click();
  await el('#component-value').fill('0');
  assert(await undo.isEnabled(), 'the first inspector draft can be undone with one toolbar activation');
  await undo.click();
  // Redo is available as soon as Undo is queued. The input changes when the Worker replies.
  await page.waitForFunction(() => document.querySelector('#component-value').value === '1');
  assert(await undo.isDisabled() && await redo.isEnabled());
  await el('#component-value').fill('0b1');
  await el('#component-value').press('Enter');
  assert(await undo.isDisabled() && await redo.isEnabled(), 'a different spelling of the current value keeps history intact');
  await el('#component-value').fill('2');
  await el('#component-value').press('Enter');
  await el('#toast.error').waitFor();
  assert(await undo.isDisabled() && await redo.isEnabled(), 'a rejected draft leaves Undo disabled');
  await el('#component-value').fill('2');
  await el('#new').click();
  await saved(); // Wait for the file command and any engine reply.
  assert.equal(await el('#project-title').textContent(), 'D latch', 'New keeps the current circuit when its focused edit is rejected');
  await el('#component-value').fill('2');
  const chooseFile = page.waitForEvent('filechooser');
  await el('#open').click();
  await (await chooseFile).setFiles('examples/d-flip-flop.logic.json');
  await saved();
  assert.equal(await el('#project-title').textContent(), 'D latch', 'Open keeps the current circuit when the originating edit was rejected');
  await el('#component-value').fill('2');
  await el('#examples').click();
  await el('[data-example="d-flip-flop"]').click();
  await saved();
  assert.equal(await el('#project-title').textContent(), 'D latch', 'choosing an example keeps the current circuit after a rejected edit');
  await el('#step').click();
  await signal('q', '1');
  await el('#step').click();
  await textIs('#edge-count', 'Edge 2');
  assert(await undo.isDisabled(), 'a simulation edge does not add an edit');

  await el('[data-signal="d"]').click();
  // Issue Undo before the input request gets a Worker turn. Save is queued
  // after both commands, so it also checks which revision reaches disk.
  await el('#component-value').evaluate(input => {
    input.value = '0';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const canvas = document.querySelector('#schematic');
    canvas.focus();
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
  });
  assert.equal((await saved()).nodes.find(node => node.id === 'd').value, '1');
  assert(await redo.isEnabled() && await undo.isDisabled(), 'queued Undo follows the pending edit');
  const finishRouteCount = await page.evaluateHandle(async () => {
    const { CanvasLayout } = await import('/web/canvas-layout.ts');
    const rebuild = CanvasLayout.prototype.rebuildLines;
    let count = 0;
    CanvasLayout.prototype.rebuildLines = function (...args) {
      count++;
      return rebuild.apply(this, args);
    };
    return () => {
      CanvasLayout.prototype.rebuildLines = rebuild;
      return count;
    };
  });
  await field('#component-value', '0');
  await signal('d', '0');
  await undo.click();
  await signal('d', '1');
  await redo.click();
  await signal('d', '0');
  await signal('q', '1');
  await textIs('#edge-count', 'Edge 2');
  assert.equal(await finishRouteCount.evaluate(finish => finish()), 0,
    'editing, undoing, and redoing a live input reuse the existing wire routes');

  await field('#component-label', 'Data');
  await page.getByTitle('Inspect Data').waitFor();
  await undo.click();
  await page.getByTitle('Inspect D', {exact:true}).waitFor();
  assert.equal(await el('#component-label').inputValue(), 'D');
  // A failed resize and a no-op keep the pending redo.
  await field('#component-size', '400');
  await el('#toast.error').waitFor();
  await field('#component-size', '100');
  assert(await redo.isEnabled());
  await redo.click();
  await page.getByTitle('Inspect Data').waitFor();
  await field('#component-size', '175');
  const checkpoint = await saved();
  await undo.click();
  assert.equal(await el('#component-size').inputValue(), '100');
  await redo.click();
  assert.equal(await el('#component-size').inputValue(), '175');

  await el('[data-signal="nq"]').click();
  await el('#delete-component').click();
  await textIs('#counts', '8 components · 10 wires');
  await undo.click();
  await signal('nq', '0');
  await signal('q', '1');
  await textIs('#edge-count', 'Edge 2');
  assert.equal(await el('#component-label').inputValue(), 'Q̅', 'undo restores the deleted selection');
  assert.deepEqual(await saved(), checkpoint, 'undo restores every deleted wire, point and node in file order');
  await el('#file').setInputFiles({name: 'broken.json', mimeType:'application/json', buffer:Buffer.from('null')});
  await el('#toast.error').waitFor();
  assert(await redo.isEnabled(), 'a failed import preserves history');

  // A successful new edit from this saved revision branches away from deletion.
  await el('#rename').click();
  await field('#circuit-name', 'Held D');
  await textIs('#project-title', 'Held D');
  assert(await redo.isDisabled());
  await undo.click();
  await textIs('#project-title', checkpoint.name);
  await undo.click(); // Move away from the exported revision, keeping the size and rename available for Redo.
  let prompts = 0;
  page.on('dialog', dialog => { prompts++; void dialog.dismiss(); });
  await el('#new').click();
  await el('#sheet-panel[aria-busy="true"]').waitFor({ state: 'hidden' });
  assert.equal(prompts, 0, 'New keeps unexported work without asking to replace it');
  await textIs('#counts', '0 components · 0 wires');
  assert(await undo.isDisabled() && await redo.isDisabled(), 'the new project starts its own history');
  await switchProject(checkpoint.name);
  await textIs('#edge-count', 'Edge 0');
  assert(await redo.isEnabled(), 'returning to the previous project restores its redo branch');
  await redo.click();
  assert.deepEqual(await saved(), checkpoint);
  await redo.click();
  await textIs('#project-title', 'Held D');
  await switchProject('Untitled circuit');
  assert(await undo.isDisabled() && await redo.isDisabled());
  const warnsOnLeave = () => page.evaluate(() =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await el('#new-part').click();
  const partName = el('#new-part-name');
  const suggestedName = await partName.inputValue();
  assert.equal(await warnsOnLeave(), false, 'a suggested subcircuit name can be dismissed without a warning');
  await partName.fill('Register file');
  assert(await warnsOnLeave(), 'reloading would discard the typed subcircuit name');
  await partName.fill(suggestedName);
  assert.equal(await warnsOnLeave(), false, 'restoring the suggested name clears the warning');
  await el('#new-part-cancel').click();
  const unnamed = { version: 1, name: 'Unnamed terminals', nodes: [
    { id: 'in', kind: 'Input', label: '', width: 1, x: 120, y: 120, value: '1' },
    { id: 'out', kind: 'Output', label: '', width: 1, x: 360, y: 120 },
  ], wires: [{ from: { node: 'in', pin: 0 }, to: { node: 'out', pin: 0 }, points: [] }] };
  await uploadCircuit(unnamed, 'terminals.json');
  await signal('out', '1');
  const names = () => el('.signal-row span').allTextContents();
  assert.deepEqual(await names(), ['Input', 'Output'], 'unnamed terminals have the same names in the monitor and on the canvas');
  await page.getByTitle('Inspect Output', { exact: true }).click();
  const terminalLabel = el('#component-label');
  for (const blank of ['', '   ']) {
    await terminalLabel.fill('Provisional');
    await terminalLabel.fill(blank);
    await terminalLabel.press('Tab');
    assert.equal(await terminalLabel.inputValue(), '', 'a blank draft preserves the original empty label');
    assert(await undo.isDisabled(), 'abandoning the label edit keeps the imported circuit clean');
  }
  await field('#component-label', 'Result');
  await page.getByTitle('Inspect Result', { exact: true }).waitFor();
  await field('#component-label', '');
  await page.getByTitle('Inspect Output', { exact: true }).waitFor();
  assert.equal(await terminalLabel.inputValue(), 'Output', 'clearing a named terminal restores its component name');
  await undo.click();
  await page.getByTitle('Inspect Result', { exact: true }).waitFor();
  await undo.click();
  assert.deepEqual(await names(), ['Input', 'Output']);
  assert.deepEqual(await saved(), unnamed, 'display names leave the saved labels intact');
  await page.getByTitle('Inspect Input', { exact: true }).click();
  await el('#schematic').focus();
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(modifier + '+c');
  await page.keyboard.press(modifier + '+v');
  assert.equal((await saved()).nodes.at(-1).label, 'Input 2', 'a copy uses the name shown for an unnamed terminal');
  await undo.click();
  await page.getByTitle('Inspect Input', { exact: true }).click();
  await field('#component-label', 'Enable');
  await page.getByTitle('Inspect Enable', { exact: true }).waitFor();
  let exports = 0;
  page.on('download', () => exports++);
  await el('#component-value').fill('2');
  await el('#save').click();
  assert.match(await el('#toast').innerText(), /binary digits/i, 'Save keeps the validation error visible');
  assert.equal(exports, 0, 'a rejected Save does not download the project');
  await el('#component-value').fill('0');
  const corrected = await saved(() => el('#save').evaluate(button => button.click()));
  assert.equal(corrected.nodes[0].value, '0', 'Save commits a focused draft even when activation leaves focus in the input');
  assert.equal(exports, 1, 'only the corrected circuit is downloaded');
  await el('#component-label').fill('Unsaved label');
  await el('#new').evaluate(button => button.click());
  await textIs('#project-title', 'Untitled circuit');
  await switchProject(unnamed.name);
  assert.equal((await saved()).nodes[0].label, 'Unsaved label', 'New commits a draft even when activation keeps focus in the inspector');
  await page.getByTitle('Inspect Unsaved label', { exact: true }).click();
  await el('#component-label').fill('Edited again');
  await uploadCircuit({ ...unnamed, name: 'Replacement' }, 'replacement.json');
  await textIs('#project-title', 'Replacement');
  assert.equal((await saved()).nodes[0].label, '', 'a focused edit stays with the outgoing project');
  await switchProject(unnamed.name);
  assert.equal((await saved()).nodes[0].label, 'Edited again', 'Open commits the outgoing project’s focused draft');
  assert.equal(prompts, 0, 'opening and switching projects preserve edits without discard prompts');
  await page.getByTitle('Inspect Edited again', { exact: true }).click();
  await el('#component-value').fill('2');
  await (await openProjects()).filter({ hasText: 'Replacement' }).click();
  await el('#sheet-panel[aria-busy="true"]').waitFor({ state: 'hidden' });
  assert.equal(await el('#project-title').textContent(), unnamed.name, 'a rejected inspector edit keeps the current project open');
  await el('#component-label').fill('Temporary label');
  await undo.evaluate(button => button.click());
  const afterDraftUndo = await saved();
  assert.equal(afterDraftUndo.nodes[0].label, 'Edited again',
    'Undo activated with focus in the inspector reverses the draft before touching older edits');
  await redo.click();
  assert.equal((await saved()).nodes[0].label, 'Temporary label');
  await el('#component-value').fill('2');
  await undo.click();
  await el('#toast.error').waitFor();
  assert.equal(await el('#component-value').inputValue(), '0');
  assert.equal(await el('#component-label').inputValue(), 'Temporary label',
    'Undo dismisses a rejected inspector draft without reverting the preceding component edit');
  await undo.click();
  const editedInput = page.getByTitle('Inspect Edited again', {exact: true});
  await editedInput.waitFor();
  await textIs('#autosave-status', 'Saved in this browser');
  const afterUndo = prompts;
  await page.reload();
  await editedInput.click();
  assert.equal(prompts, afterUndo, 'an autosaved Undo survives reload without a discard prompt');

  await el('#component-label').fill('Focused draft');
  const dialog = page.waitForEvent('dialog', { timeout: 3000 });
  await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
  assert.equal((await dialog).type(), 'beforeunload');
  assert.equal(await el('#component-label').inputValue(), 'Focused draft');
  await saved();
  await textIs('#autosave-status', 'Saved in this browser');
  const afterSave = prompts;
  await page.reload();
  await page.getByTitle('Inspect Focused draft', {exact: true}).waitFor();
  assert.equal(prompts, afterSave, 'a saved circuit can be reloaded without a discard prompt');

  const netLabel = 'Address\r\nBus';
  const linked = { version: 1, name: 'Imported tunnel labels', nodes: [
    { id: 'i', kind: 'Input', x: 0, y: 0, width: 1, value: '1', label: 'I' },
    { id: 't', kind: 'Tunnel', x: 200, y: 0, width: 1, label: netLabel },
    { id: 'u', kind: 'Tunnel', x: 0, y: 120, width: 1, label: netLabel },
    { id: 'p', kind: 'Probe', x: 200, y: 120, width: 1, label: 'P' },
  ], wires: [
    { from: { node: 'i', pin: 0 }, to: { node: 't', pin: 0 }, points: [] },
    { from: { node: 'u', pin: 0 }, to: { node: 'p', pin: 0 }, points: [] },
  ] };
  await uploadCircuit(linked, 'tunnels.json');
  await signal('p', '1');
  await click(200, 0);
  const tunnelLabel = el('#component-label');
  assert.equal(await tunnelLabel.inputValue(), 'AddressBus');
  await tunnelLabel.press('End');
  await tunnelLabel.pressSequentially('x');
  await tunnelLabel.press('Backspace');
  assert(await undo.isDisabled(), 'restoring the displayed label leaves the circuit clean');
  await tunnelLabel.press('Tab');
  assert.deepEqual(await saved(), linked, 'abandoning a label edit preserves the exact tunnel connection');
  await signal('p', '1');
  await field('#component-label', 'Other bus');
  await signal('p', 'Z');
  await undo.click();
  await signal('p', '1');
  assert.deepEqual(await saved(), linked);

  await page.goto(origin + '/?example=d-flip-flop');
  await page.getByTitle('Inspect D', {exact: true}).click();
  const input = el('#component-value');
  for (const command of ['#step', '#run']) {
    await input.fill('2');
    await el(command).click();
    await el('#toast.error').waitFor();
    await saved(); // Wait for commands already issued to the Worker.
    assert.equal(await el('#edge-count').textContent(), 'Edge 0', 'an invalid input cannot clock the flip-flop');
    assert.equal(await el('#run-status').innerText(), 'Paused', 'an invalid input cannot start the clock');
  }
  await input.fill('0');
  await el('#step').evaluate(button => button.click());
  await textIs('#edge-count', 'Edge 1');
  assert.equal(await el('[data-signal="q"]').textContent(), '0',
    'a focus-preserving Step captures the value shown in the inspector');
  await el('#step').click();
  await textIs('#edge-count', 'Edge 2');
  await input.fill('1');
  await el('#run').evaluate(button => button.click());
  await signal('q', '1');
  await input.fill('2');
  await el('#run').click();
  await textIs('#run-status', 'Paused');

  // Undo on the parent can change which definition a selected child block uses,
  // even when its component ID and kind stay the same.
  await saved();
  const port = { id: 'pin', kind: 'Output', label: 'Out', width: 1, x: 360, y: 100 };
  const leaves = ['A', 'B'].map(id => ({ id, circuit: { version: 1, name: id, nodes: [port], wires: [] } }));
  const block = (id, partId) => ({ id, kind: 'Subcircuit', label: id, width: 1, x: 120, y: 100, partId });
  const wrapper = id => ({ version: 1, name: 'Wrapper', nodes: [block('child', id), port], wires: [], parts: leaves });
  await uploadCircuit({ version: 1, name: 'History board', nodes: [block('sheet', 'wrap')], wires: [],
    parts: [{ id: 'wrap', circuit: wrapper('A') }] }, 'history-board.json');
  await textIs('#project-title', 'History board');
  const action = name => page.getByRole('button', { name, exact: true });
  async function updatePart(data) {
    const chooser = page.waitForEvent('filechooser');
    await action('Update all instances').click();
    await (await chooser).setFiles({ name: 'part.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
  }
  await click(120, 100);
  await updatePart(wrapper('B'));
  await textIs('#toast', 'Subcircuit definition updated.');
  await action('Edit subcircuit').click();
  await page.getByRole('tab', { name: 'sheet', selected: true }).waitFor();
  await click(120, 100);
  await textIs('.selection-title small', 'B');
  await switchProject('Replacement');
  assert(await undo.isDisabled() && await redo.isDisabled());
  await switchProject('History board');
  await page.getByRole('tab', { name: 'sheet', selected: true }).waitFor();
  await textIs('.selection-title small', 'B');
  await undo.click();
  await textIs('.selection-title small', 'A');
  assert.equal((await saved(() => action('Save part source').click())).name, 'A');
  await updatePart({ ...leaves[0].circuit, name: 'Updated A' });
  await textIs('.selection-title small', 'Updated A');
  const library = (await saved()).parts[0].circuit.parts;
  assert.deepEqual(library.map(part => [part.id, part.circuit.name]), [['A', 'Updated A'], ['B', 'B']]);
  console.log('Document history passed input, layout, wiring, saved revisions, and held latch checks.');
});
