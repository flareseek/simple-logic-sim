import assert from 'node:assert/strict';
import { withBrowser } from './browser-session.mjs';
import { workbench } from './workbench.mjs';

const contact = { id: 'contact', kind: 'Switch', label: 'Contact', width: 1, x: 120, y: 96, value: '0' };
const leaf = { version: 1, name: 'Leaf', nodes: [contact], wires: [] };
const module = { version: 1, name: 'Module', nodes: [], wires: [], parts: [{ id: 'leaf', circuit: leaf }] };
const source = {
  version: 1, name: 'Switch board',
  nodes: [
    { id: 'in', kind: 'Input', label: 'Power', width: 1, x: 120, y: 96, value: '0' },
    { id: 'out', kind: 'Output', label: 'Lamp', width: 1, x: 480, y: 192 },
  ],
  wires: [{ from: { node: 'in', pin: 0 }, to: { node: 'out', pin: 0 }, points: [{ x: 300, y: 96 }] }],
  parts: [{ id: 'module', circuit: module }],
  runtime: { trigger: { signal: { node: 'in', pin: 0 }, edge: 'rising' } },
};

const title = (page, name) => page.locator('#project-title').getByText(name, { exact: true }).waitFor();
const signal = (page, id, value) =>
  page.locator('[data-signal="' + id + '"]').getByText(value, { exact: true }).waitFor();
const savedInBrowser = page => page.locator('#autosave-status').getByText('Saved in this browser', { exact: true }).waitFor();

await withBrowser(async (page, _version, origin) => {
  const { uploadCircuit, openProjects, switchProject } = workbench(page);
  const picker = page.locator('#projects-dialog');
  const current = picker.locator('button[data-project-id][aria-current="true"]');
  const saved = () => savedInBrowser(page);
  async function importProject(name, label) {
    await uploadCircuit({ ...leaf, name, nodes: [{ ...contact, label }] }, name + '.logic.json');
    await page.getByTitle('Inspect ' + label, { exact: true }).waitFor();
    await saved();
  }
  async function remove(id, accept) {
    const button = picker.locator('button[data-delete-project="' + id + '"]');
    assert.equal(await button.count(), 1, 'each saved project has its own delete button');
    const [type] = await Promise.all([
      page.waitForEvent('dialog').then(async dialog => {
        if (accept) await dialog.accept();
        else await dialog.dismiss();
        return dialog.type();
      }),
      button.click(),
    ]);
    assert.equal(type, 'confirm');
    if (accept) await picker.locator('button[data-project-id="' + id + '"]').waitFor({ state: 'detached' });
    assert(await picker.isVisible(), 'Projects remains open after confirming or canceling deletion');
  }

  await page.goto(origin);
  await page.locator('#engine-status').getByText('Engine ready', { exact: true }).waitFor();
  await importProject('Twins', 'First copy');
  const other = await page.context().newPage();
  await other.goto(origin);
  await other.getByTitle('Inspect First copy', { exact: true }).waitFor();
  await importProject('Remaining', 'Survivor');
  await workbench(other).switchProject('Remaining'); // The other tab now caches the first copy's history.
  await importProject('Twins', 'Second copy');
  await page.getByTitle('Inspect Second copy', { exact: true }).click();
  await page.locator('#component-label').fill('Edited copy');
  await page.locator('#component-label').press('Enter');
  await page.getByTitle('Inspect Edited copy', { exact: true }).waitFor();
  await saved();

  const choices = await openProjects();
  const twins = choices.filter({ hasText: 'Twins' });
  assert.equal(await twins.count(), 2);
  const firstId = await twins.and(page.locator(':not([aria-current])')).getAttribute('data-project-id');
  const secondId = await current.getAttribute('data-project-id');
  const remainingId = await choices.filter({ hasText: 'Remaining' }).getAttribute('data-project-id');
  await remove(firstId, false);
  assert.equal(await choices.count(), 3, 'canceling preserves both same-name copies');
  await remove(firstId, true);
  assert.equal(await current.getAttribute('data-project-id'), secondId);
  await picker.getByRole('button', { name: 'Close' }).click();
  await page.getByTitle('Inspect Edited copy', { exact: true }).waitFor();
  await page.locator('#undo').click();
  await page.getByTitle('Inspect Second copy', { exact: true }).waitFor();
  await saved();

  const remoteChoices = await workbench(other).openProjects();
  assert.equal(await remoteChoices.count(), 2, 'the other tab drops the deleted project from its inactive cache');
  assert.equal(await remoteChoices.and(other.locator('[data-project-id="' + firstId + '"]')).count(), 0);
  await remoteChoices.and(other.locator('[data-project-id="' + secondId + '"]')).click();
  await other.getByTitle('Inspect Second copy', { exact: true }).waitFor();
  await switchProject('Remaining');
  await switchProject('Twins');
  await page.reload();
  await page.getByTitle('Inspect Second copy', { exact: true }).waitFor();
  await openProjects();
  assert.equal(await choices.count(), 2, 'switching and reloading keep the deleted project out of the list');
  assert.equal(await current.getAttribute('data-project-id'), secondId);

  await remove(secondId, true);
  await title(page, 'Remaining');
  assert.equal(await current.getAttribute('data-project-id'), remainingId);
  assert.equal(await current.innerText(), 'Remaining');
  const deleteRemaining = picker.getByRole('button', { name: 'Delete Remaining', exact: true });
  assert.equal(await deleteRemaining.innerText(), '');
  assert(await deleteRemaining.locator('svg').isVisible(), 'the delete button shows its icon');
  await workbench(other).switchProject('Remaining');
  const afterSwitch = await workbench(other).openProjects();
  assert.equal(await afterSwitch.count(), 1, 'leaving a project deleted by another tab must not resave it');
  assert.equal(await afterSwitch.getAttribute('data-project-id'), remainingId);
  await other.close();
  await remove(remainingId, true);
  async function checkEmpty() {
    await picker.locator('#projects-status').getByText(/no projects/i).waitFor();
    assert.equal(await choices.count(), 0, 'the untouched blank circuit has no saved entry');
    await title(page, 'Untitled circuit');
    assert.equal(await page.locator('#counts').textContent(), '0 components · 0 wires');
    assert(await page.locator('#undo').isDisabled());
  }
  await checkEmpty();
  await page.reload();
  await page.locator('#engine-status').getByText('Engine ready', { exact: true }).waitFor();
  await page.locator('#project-picker').click();
  await checkEmpty();
  await picker.getByRole('button', { name: 'Close' }).click();
  await page.locator('#rename').click();
  await page.locator('#circuit-name').fill('Fresh project');
  await page.locator('#circuit-name').press('Enter');
  await saved();
  await openProjects();
  assert.equal(await choices.count(), 1, 'the first edit saves precisely one fresh project');
  const freshId = await choices.filter({ hasText: 'Fresh project' }).getAttribute('data-project-id');
  assert(![firstId, secondId, remainingId].includes(freshId));
});

async function archiveConflictingEdit(page, origin) {
  async function rename(tab, name) {
    await tab.locator('#rename').click();
    await tab.locator('#circuit-name').fill(name);
    await tab.locator('#circuit-name').press('Enter');
    await title(tab, name);
  }
  await page.goto(origin);
  await rename(page, 'Shared project');
  await savedInBrowser(page);
  const other = await page.context().newPage();
  await other.goto(origin);
  await title(other, 'Shared project');
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
      const request = put.call(this, value, ...args);
      if (value?.document?.name === 'Local edit')
        request.addEventListener('success', () => this.transaction.abort(), { once: true });
      return request;
    };
    window.restoreDraftWrites = () => { IDBObjectStore.prototype.put = put; };
  });
  await rename(page, 'Local edit');
  await page.locator('#autosave-status').getByText(/use Save/i).waitFor();
  await page.locator('#new').click();
  await title(page, 'Untitled circuit');
  await savedInBrowser(page);
  await rename(other, 'Remote edit');
  await savedInBrowser(other);
  await page.evaluate(() => window.restoreDraftWrites());
  return other;
}

await withBrowser(async (page, _version, origin) => {
  const other = await archiveConflictingEdit(page, origin);
  const remoteChoices = await workbench(other).openProjects();
  const savedId = await remoteChoices.and(other.locator('[aria-current="true"]')).getAttribute('data-project-id');
  const choices = await workbench(page).openProjects();
  const local = choices.filter({ hasText: 'Local edit' });
  const localId = await local.getAttribute('data-project-id');
  page.once('dialog', dialog => dialog.accept());
  await page.locator('button[data-delete-project="' + localId + '"]').click();
  await local.waitFor({ state: 'detached' });
  const remote = choices.filter({ hasText: 'Remote edit' });
  assert.equal(await remote.count(), 1, 'discarding a local-only edit preserves the newer version saved in another tab');
  assert.equal(await remote.getAttribute('data-project-id'), savedId);
  await other.close();
  await remote.click();
  await title(page, 'Remote edit');
  await page.reload();
  await title(page, 'Remote edit');
});

// A tab can recover write access after another tab has saved the same project.
await withBrowser(async (page, _version, origin) => {
  const other = await archiveConflictingEdit(page, origin);
  const { switchProject, openProjects } = workbench(page);
  await switchProject('Local edit');
  await savedInBrowser(page);
  await page.reload();
  await title(page, 'Local edit');
  const choices = await openProjects();
  const remote = choices.filter({ hasText: 'Remote edit' });
  assert.equal(await remote.count(), 1, 'restoring a local-only edit keeps the other tab’s saved project');
  await remote.click();
  await title(page, 'Remote edit');
  await other.close();
});

await withBrowser(async (page, _version, origin) => {
  page.context().setDefaultTimeout(30000);
  await page.setViewportSize({ width: 1500, height: 900 });
  page.on('dialog', dialog => dialog.accept());
  const { save, uploadCircuit, switchProject, openProjects } = workbench(page);
  let downloads = 0;
  page.on('download', () => { downloads++; });
  const saved = () => savedInBrowser(page);
  const field = async (id, value) => {
    await page.locator(id).fill(value);
    await page.locator(id).press('Enter');
  };

  const legacy = { ...source, name: 'Legacy board' };
  await page.evaluate(async document => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('logicbench-autosave', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('drafts').createIndex('revision', 'revision');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction('drafts', 'readwrite');
    tx.objectStore('drafts').put({ document, revision: 'before-projects', needsExport: true }, '/');
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, legacy);
  await page.goto(origin);
  await title(page, legacy.name);
  await uploadCircuit(source, 'switch-board.logic.json');
  await title(page, source.name);
  await saved();
  await page.reload();
  await title(page, source.name);
  await signal(page, 'out', '0');

  // Keep the editing tab's history while another tab reads the last committed input.
  let reader = await page.context().newPage();
  async function checkInput(value) {
    await signal(page, 'out', value);
    await saved();
    await reader.goto(origin);
    await title(reader, source.name);
    await signal(reader, 'out', value);
  }
  await page.getByTitle('Inspect Power', { exact: true }).click();
  await field('#component-value', '1');
  await checkInput('1');
  await page.locator('#undo').click();
  await reader.locator('#autosave-status').getByText('Another tab saved a newer circuit', { exact: true }).waitFor();
  assert.equal((await workbench(reader).save()).nodes[0].value, '1', 'a stale tab downloads its own circuit');
  await reader.close();
  reader = await page.context().newPage();
  // The downloaded older revision must not replace the undone revision that Home now opens.
  await checkInput('0');
  await page.locator('#redo').click();
  await checkInput('1');

  // Reload from a nested definition. Its entire owning project must reopen.
  for (const name of ['Module', 'Leaf'])
    await page.getByRole('button', { name: 'Edit ' + name, exact: true }).click();
  await page.getByTitle('Inspect Contact', { exact: true }).click();
  await field('#component-size', '175');
  await page.locator('#component-size[value="175"]').waitFor();
  await saved();
  await page.reload();
  await title(page, source.name);
  await signal(page, 'out', '1');
  const expected = structuredClone(source);
  expected.nodes[0].value = '1';
  expected.parts[0].circuit.parts[0].circuit.nodes[0].sizePercent = 175;
  assert.equal(downloads, 0, 'autosave keeps work in the browser without starting a file download');
  assert.deepEqual(await save(), expected, 'manual Save downloads the recovered project with its wiring, runtime and nested edits');

  // A successful put request can still lose its transaction before reaching disk.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      request.addEventListener('success', () => this.transaction.abort(), { once: true });
      return request;
    };
  });
  await page.getByTitle('Inspect Power', { exact: true }).click();
  await field('#component-value', '0');
  await signal(page, 'out', '0');
  await page.locator('#autosave-status').getByText(/use Save/i).waitFor();
  await reader.goto(origin);
  await signal(reader, 'out', '1');
  await page.locator('#new').click();
  await title(page, 'Untitled circuit');
  assert(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))),
    'an outgoing project still held only in memory warns before closing the tab');
  await switchProject(source.name);
  await signal(page, 'out', '0');
  assert.equal((await save()).nodes[0].value, '0', 'manual Save can recover the edit after browser storage fails');

  // Merely visiting the example leaves the home project intact.
  await page.goto(origin + '/?example=d-latch');
  await title(page, 'D latch');
  await page.goto(origin);
  await title(page, source.name);
  await page.goto(origin + '/?example=d-latch');
  await title(page, 'D latch');
  await page.getByTitle('Inspect D', { exact: true }).click();
  await field('#component-value', '0');
  await signal(page, 'd', '0');
  await saved();
  assert.equal(new URL(page.url()).searchParams.has('example'), false);
  await page.reload();
  await title(page, 'D latch');
  await signal(page, 'd', '0');

  await page.goto(origin + '/?example=d-latch');
  await signal(page, 'd', '1');
  await page.locator('#examples').click();
  await page.locator('[data-example="d-flip-flop"]').click();
  await title(page, 'D flip-flop');
  await saved();
  await page.reload();
  await title(page, 'D flip-flop');

  await page.goto(origin + '/?example=d-latch');
  await title(page, 'D latch');
  await page.locator('#new').click();
  await title(page, 'Untitled circuit');
  await saved();
  await page.reload();
  await title(page, 'Untitled circuit');
  await reader.goto(origin);
  await reader.locator('#engine-status').getByText('Engine ready', { exact: true }).waitFor();
  assert.equal(await reader.locator('#counts').textContent(), '0 components · 0 wires');

  await switchProject('D flip-flop');
  await switchProject(legacy.name);
  assert.deepEqual(await save(), legacy, 'the previous single-project autosave remains available after several switches and reloads');
  await switchProject(source.name);
  assert.deepEqual(await save(), expected, 'the edited file remains independently recoverable after opening New and Examples');

  const duplicate = { ...source, nodes: [{ ...source.nodes[0], label: 'Second copy' }], wires: [] };
  await uploadCircuit(duplicate, 'switch-board.logic.json');
  await page.getByTitle('Inspect Second copy', { exact: true }).waitFor();
  await saved();
  const copies = (await openProjects()).filter({ hasText: source.name });
  assert.equal(await copies.count(), 2, 'two imports with the same filename and project title have separate entries');
  assert.equal(new Set(await copies.locator('span').allTextContents()).size, 2, 'same-name files have distinguishable labels');
  const currentCopy = copies.and(page.locator('[aria-current="true"]'));
  const secondId = await currentCopy.getAttribute('data-project-id');
  await copies.and(page.locator(':not([aria-current="true"])')).click();
  await signal(page, 'out', '1');
  await page.reload();
  await signal(page, 'out', '1');
  assert.deepEqual(await save(), expected, 'reload reopens the selected one of two identically named files');
  await page.getByTitle('Inspect Power', { exact: true }).click();
  await field('#component-label', 'Local label');
  await page.getByTitle('Inspect Local label', { exact: true }).waitFor();
  await page.locator('#undo').click();
  await page.getByTitle('Inspect Power', { exact: true }).waitFor();
  assert(await page.locator('#redo').isEnabled());
  await saved();
  const projects = await openProjects();
  const firstId = await projects.and(page.locator('[aria-current="true"]')).getAttribute('data-project-id');
  await projects.and(page.locator('[data-project-id="' + secondId + '"]')).click();
  await page.getByTitle('Inspect Second copy', { exact: true }).waitFor();
  assert.deepEqual(await save(), duplicate);

  // A cached history belongs to a particular revision of the file.
  const otherProjects = await workbench(reader).openProjects();
  await otherProjects.and(reader.locator('[data-project-id="' + firstId + '"]')).click();
  await reader.getByTitle('Inspect Power', { exact: true }).click();
  await reader.locator('#component-label').fill('Remote label');
  await reader.locator('#component-label').press('Enter');
  await reader.getByTitle('Inspect Remote label', { exact: true }).waitFor();
  await reader.locator('#autosave-status').getByText('Saved in this browser', { exact: true }).waitFor();
  await (await openProjects()).and(page.locator('[data-project-id="' + firstId + '"]')).click();
  await page.getByTitle('Inspect Remote label', { exact: true }).waitFor();
  assert(await page.locator('#undo').isDisabled() && await page.locator('#redo').isDisabled(),
    'switching to a project updated in another tab reads its new revision with fresh history');
  await reader.close();
});

console.log('Browser autosave passed project deletion, legacy recovery, independent projects, reload, nested edits, history, downloads and example links.');
