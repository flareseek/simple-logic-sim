import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';

await withBrowser(async (page, _version, origin) => {
  await page.setViewportSize({ width: 1600, height: 940 });
  await page.goto(origin + '/?example=d-latch');
  const el = selector => page.locator(selector);
  const textIs = (selector, text) => el(selector).getByText(text, { exact: true }).waitFor();
  const signal = (id, value) => textIs('[data-signal="' + id + '"]', value);
  const field = async (id, value) => {
    await el(id).fill(value);
    await el(id).press('Enter');
  };
  async function saved() {
    const [download] = await Promise.all([page.waitForEvent('download'), el('#save').click()]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks));
  }
  const undo = el('#undo'), redo = el('#redo');
  await signal('d', '1');
  assert.equal(await undo.count(), 1, 'the editor exposes its Undo command');
  assert(await undo.isDisabled() && await redo.isDisabled());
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
  await field('#component-value', '0');
  await signal('d', '0');
  await undo.click();
  await signal('d', '1');
  await redo.click();
  await signal('d', '0');
  await signal('q', '1');
  await textIs('#edge-count', 'Edge 2');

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
  let prompts = 0;
  page.on('dialog', dialog => { prompts++; void dialog.dismiss(); });
  await el('#new').click();
  assert.equal(prompts, 1, 'undoing away from a saved revision prompts before opening another file');
  assert(await redo.isEnabled(), 'a cancelled replacement preserves redo');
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
  await el('#new').click();
  await textIs('#counts', '0 components · 0 wires');
  assert.equal(prompts, 1, 'returning to the saved revision makes it clean');
  assert(await undo.isDisabled() && await redo.isDisabled(), 'the new document starts a new history');
  console.log('Document history passed input, layout, wiring, saved revisions, and held latch checks.');
});
